/**
 * 3D view: the windscreen, linkage and blades in the real vehicle frame
 * (X forward, Y left, Z up). The glass mesh uses the rain/glare shader; the
 * linkage lives in the developed plane and is lifted onto the glass surface
 * through the chart mapping, so the 3D view and the chart agree exactly.
 */
import * as THREE from 'three';
import type { ChartPoint, CoverageResult, LinkageResult, WiperScheme } from '../core/types';
import { createSurface } from '../core/glass';
import type { Surface } from '../core/glass';
import { createRainMaterial, createRainUniforms, coverageTexture, type RainUniforms } from './shaders/rain';
import { clamp } from '../core/math';

export interface View3DOptions {
  rain: number;
  film: number;
  headlight: number;
  night: number;
  speed: 'low' | 'high';
  running: boolean;
}

export class View3D {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  private container: HTMLElement;
  private glassMesh: THREE.Mesh | null = null;
  private headlightSprite: THREE.Sprite | null = null;
  private glassMaterial: THREE.ShaderMaterial;
  private rainUniforms: RainUniforms = createRainUniforms();
  private linkageGroup = new THREE.Group();
  private bladeGroup = new THREE.Group();
  private raf = 0;
  private lastTime = 0;
  private controls: OrbitLike;
  private surface: Surface | null = null;
  private scheme: WiperScheme | null = null;
  private linkage: LinkageResult | null = null;
  private coverageTex: THREE.DataTexture | null = null;
  private options: View3DOptions = { rain: 0.55, film: 0.35, headlight: 0.5, night: 0, speed: 'low', running: true };
  private t = 0;
  private resizeObs: ResizeObserver | null = null;
  private onFrameCb: ((bladeDeg: number[], pressure: number[][], crank: number) => void) | null = null;

  constructor(container: HTMLElement) {
    this.container = container;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    this.renderer.setClearColor(0x05070c, 1);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.35;
    container.appendChild(this.renderer.domElement);
    this.renderer.domElement.style.display = 'block';
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';

    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.FogExp2(0x05070c, 0.12);
    this.camera = new THREE.PerspectiveCamera(38, 1, 0.02, 60);
    this.camera.position.set(-2.1, 1.55, 2.35);
    this.controls = new OrbitLike(this.camera, this.renderer.domElement, new THREE.Vector3(1.1, 0, 1.35));

    this.glassMaterial = createRainMaterial(this.rainUniforms);
    this.scene.add(this.linkageGroup);
    this.scene.add(this.bladeGroup);
    this.addLights();
    this.resize();
    this.resizeObs = new ResizeObserver(() => this.resize());
    this.resizeObs.observe(container);
    this.loop();
  }

  private addLights() {
    const amb = new THREE.HemisphereLight(0x8fb2d8, 0x141c28, 2.2);
    this.scene.add(amb);
    const key = new THREE.DirectionalLight(0xdce9ff, 2.6);
    key.position.set(-1.5, 3, -2.5);
    this.scene.add(key);
    const rim = new THREE.DirectionalLight(0x7fa8e0, 1.5);
    rim.position.set(3, 1.5, 2);
    this.scene.add(rim);
    const fill = new THREE.DirectionalLight(0xa8c4e8, 1.0);
    fill.position.set(0, -1.5, 1.5);
    this.scene.add(fill);
  }

  /** A subtle cowl lip behind the glass for depth cues, no pillars. */
  private addCabin() {
    const dashMat = new THREE.MeshStandardMaterial({ color: 0x10161f, roughness: 0.9, metalness: 0.1 });
    if (!this.surface) return;
    const b = this.surface.bounds();
    const low = this.chartTo3D(b.sx0 - 0.02, (b.sy0 + b.sy1) / 2, 0);
    const dash = new THREE.Mesh(new THREE.BoxGeometry(0.18, b.sy1 - b.sy0, 0.09), dashMat);
    dash.position.set(low.x - 0.05, low.y, low.z - 0.04);
    this.scene.add(dash);
  }

  setScheme(scheme: WiperScheme) {
    this.scheme = scheme;
    this.surface = createSurface(scheme.glass);
    this.addCabin();
    this.rebuildGlass();
    this.rebuildLinkage();
    this.frameCamera();
  }

  setAnalysis(linkage: LinkageResult | null, coverage: CoverageResult | null) {
    this.linkage = linkage;
    if (coverage) {
      if (this.coverageTex) this.coverageTex.dispose();
      this.coverageTex = coverageTexture(coverage);
      this.rainUniforms.uCoverage.value = this.coverageTex;
      this.rainUniforms.uHasCoverage.value = 1;
    }
    this.rebuildLinkage();
  }

  setOptions(opts: Partial<View3DOptions>) {
    this.options = { ...this.options, ...opts };
    this.rainUniforms.uRain.value = this.options.rain;
    this.rainUniforms.uFilm.value = this.options.film;
    this.rainUniforms.uHeadlight.value = this.options.headlight;
    this.rainUniforms.uNight.value = this.options.night;
    if (this.headlightSprite) {
      this.headlightSprite.visible = this.options.headlight > 0.02;
      const s = 0.6 + 2.4 * this.options.headlight;
      this.headlightSprite.scale.set(s, s, 1);
      (this.headlightSprite.material as THREE.SpriteMaterial).opacity = 0.25 + 0.7 * this.options.headlight;
    }
  }

  onFrame(cb: (bladeDeg: number[], pressure: number[][], crank: number) => void) {
    this.onFrameCb = cb;
  }

  /** Set the blade pose directly (from the analysis / animation). */
  setBladePose(bladeDeg: number[], crankDeg: number) {
    this.poseBlades(bladeDeg);
    void crankDeg;
  }

  private rebuildGlass() {
    if (!this.surface || !this.scheme) return;
    if (this.glassMesh) {
      this.scene.remove(this.glassMesh);
      this.glassMesh.geometry.dispose();
    }
    const m = this.surface.buildMesh(140, 140);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(m.positions, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(m.normals, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(m.uvs, 2));
    geo.setIndex(new THREE.BufferAttribute(m.indices, 1));
    geo.computeBoundingSphere();
    this.glassMesh = new THREE.Mesh(geo, this.glassMaterial);
    this.glassMesh.renderOrder = 2;
    this.scene.add(this.glassMesh);
    // oncoming-lamp glow, placed ahead of the glass on the road side
    if (this.headlightSprite) { this.scene.remove(this.headlightSprite); this.headlightSprite.material.dispose(); }
    const ctex = makeGlowTexture();
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: ctex, color: 0xffe6bf, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
    const bb = this.surface.bounds();
    const mid = this.chartTo3D((bb.sx0 + bb.sx1) / 2, (bb.sy0 + bb.sy1) / 2);
    sprite.position.set(mid.x + 3.2, mid.y - 0.4, mid.z - 0.9);
    sprite.visible = this.options.headlight > 0.02;
    this.scene.add(sprite);
    this.headlightSprite = sprite;

    // a thin dark frame around the glass for context
    const frame = new THREE.Mesh(
      new THREE.RingGeometry(0.02, 0.05, 4, 1),
      new THREE.MeshBasicMaterial({ color: 0x0a0f18 }),
    );
    frame.visible = false;
    this.scene.add(frame);
  }

  private rebuildLinkage() {
    while (this.linkageGroup.children.length) {
      const c = this.linkageGroup.children.pop();
      if (c) {
        this.linkageGroup.remove(c);
        disposeTree(c);
      }
    }
    while (this.bladeGroup.children.length) {
      const c = this.bladeGroup.children.pop();
      if (c) this.bladeGroup.remove(c);
    }
  }

  /** Map a chart point to 3D on the glass surface. */
  chartTo3D(sx: number, sy: number, offset = 0.008) {
    if (!this.surface) return new THREE.Vector3();
    const s = this.surface.sample(sx, sy);
    return new THREE.Vector3(s.p.x + s.n.x * offset, s.p.y + s.n.y * offset, s.p.z + s.n.z * offset);
  }

  /** Lift the linkage onto the glass for the current crank angle. */
  setFrame(crankDeg: number) {
    if (!this.scheme || !this.linkage) return;
    const spec = this.scheme.linkage;
    const L = this.linkage;
    while (this.linkageGroup.children.length) {
      const c = this.linkageGroup.children.pop();
      if (c) disposeTree(c);
    }
    const mat = new THREE.MeshStandardMaterial({ color: 0x9fc2ff, roughness: 0.35, metalness: 0.6 });
    const spindles = spec.kind === 'fourbar' ? [spec.spindle] : spec.spindles;
    const idx = Math.max(0, Math.min(L.crankDeg.length - 1, Math.round((crankDeg / 360) * (L.crankDeg.length - 1))));
    if (spec.kind === 'fourbar') {
      const psi = L.leverDeg[0][idx];
      if (!Number.isFinite(psi)) return;
      const pin = crankPin3(spec.motor, spec.crank, spec.crankPhaseDeg, spec.crankSense, crankDeg);
      const leverEnd = {
        sx: spec.spindle.at.sx + Math.cos((psi * Math.PI) / 180) * spec.spindle.lever,
        sy: spec.spindle.at.sy + Math.sin((psi * Math.PI) / 180) * spec.spindle.lever,
      };
      this.addLink(this.chartTo3D(spec.motor.sx, spec.motor.sy), this.chartTo3D(pin.sx, pin.sy), mat, 0.012);
      this.addLink(this.chartTo3D(pin.sx, pin.sy), this.chartTo3D(leverEnd.sx, leverEnd.sy), mat, 0.012);
      this.addLink(this.chartTo3D(leverEnd.sx, leverEnd.sy), this.chartTo3D(spec.spindle.at.sx, spec.spindle.at.sy), mat, 0.012);
    } else {
      for (let k = 0; k < 2; k++) {
        const sp = spindles[k];
        const psi = L.leverDeg[k][idx];
        if (!Number.isFinite(psi)) continue;
        const pin = crankPin3(spec.motor, spec.pinSeparation / 2, spec.crankPhaseDeg, spec.crankSense, crankDeg + (k ? 180 : 0));
        const leverEnd = {
          sx: sp.at.sx + Math.cos((psi * Math.PI) / 180) * sp.lever,
          sy: sp.at.sy + Math.sin((psi * Math.PI) / 180) * sp.lever,
        };
        const m = new THREE.MeshStandardMaterial({ color: k ? 0xffa0b8 : 0x9fc2ff, roughness: 0.35, metalness: 0.6 });
        this.addLink(this.chartTo3D(spec.motor.sx, spec.motor.sy), this.chartTo3D(pin.sx, pin.sy), m, 0.01);
        this.addLink(this.chartTo3D(pin.sx, pin.sy), this.chartTo3D(leverEnd.sx, leverEnd.sy), m, 0.01);
        this.addLink(this.chartTo3D(leverEnd.sx, leverEnd.sy), this.chartTo3D(sp.at.sx, sp.at.sy), m, 0.01);
      }
    }
    // spindle bosses
    for (const sp of spindles) {
      const boss = new THREE.Mesh(
        new THREE.CylinderGeometry(0.035, 0.045, 0.03, 20),
        new THREE.MeshStandardMaterial({ color: 0x1a2433, roughness: 0.6, metalness: 0.5 }),
      );
      const p = this.chartTo3D(sp.at.sx, sp.at.sy, 0.0);
      boss.position.copy(p);
      boss.rotation.x = Math.PI / 2;
      this.linkageGroup.add(boss);
    }
  }

  private addLink(a: THREE.Vector3, b: THREE.Vector3, mat: THREE.Material, radius: number) {
    const dir = new THREE.Vector3().subVectors(b, a);
    const len = dir.length();
    if (len < 1e-6) return;
    const geo = new THREE.CylinderGeometry(radius, radius, len, 10);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.copy(a).addScaledVector(dir, 0.5);
    mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.clone().normalize());
    this.linkageGroup.add(mesh);
  }

  private poseBlades(bladeDeg: number[]) {
    if (!this.scheme) return;
    while (this.bladeGroup.children.length) {
      const c = this.bladeGroup.children.pop();
      if (c) disposeTree(c);
    }
    const spec = this.scheme.linkage;
    const spindles = spec.kind === 'fourbar' ? [spec.spindle] : spec.spindles;
    spindles.forEach((sp, i) => {
      const deg = bladeDeg[i] ?? sp.blade.mountDeg;
      const a = (deg * Math.PI) / 180;
      const inner = this.chartTo3D(
        sp.at.sx + Math.cos(a) * sp.blade.innerRadius,
        sp.at.sy + Math.sin(a) * sp.blade.innerRadius,
        0.014,
      );
      const outer = this.chartTo3D(
        sp.at.sx + Math.cos(a) * sp.blade.outerRadius,
        sp.at.sy + Math.sin(a) * sp.blade.outerRadius,
        0.014,
      );
      const dir = new THREE.Vector3().subVectors(outer, inner);
      const len = dir.length();
      // blade body: a flat box along the contact line
      const geo = new THREE.BoxGeometry(len, sp.blade.halfWidth * 2, 0.018);
      const mesh = new THREE.Mesh(
        geo,
        new THREE.MeshStandardMaterial({ color: 0xe8eef7, roughness: 0.4, metalness: 0.1 }),
      );
      mesh.position.copy(inner).addScaledVector(dir, 0.5);
      mesh.quaternion.setFromUnitVectors(new THREE.Vector3(1, 0, 0), dir.clone().normalize());
      this.bladeGroup.add(mesh);
      // rubber lip underneath
      const lipGeo = new THREE.BoxGeometry(len, 0.006, 0.006);
      const lip = new THREE.Mesh(lipGeo, new THREE.MeshStandardMaterial({ color: 0x14181f, roughness: 0.9 }));
      lip.position.copy(mesh.position);
      lip.quaternion.copy(mesh.quaternion);
      lip.translateY(-sp.blade.halfWidth - 0.004);
      this.bladeGroup.add(lip);
    });
  }

  private frameCamera() {
    if (!this.surface) return;
    const b = this.surface.bounds();
    const centre = this.chartTo3D((b.sx0 + b.sx1) / 2, (b.sy0 + b.sy1) / 2);
    this.controls.setTarget(centre);
    // stand behind and above the driver's side, looking forward at the screen
    const span = Math.max(b.sx1 - b.sx0, b.sy1 - b.sy0);
    const back = Math.max(1.4, span * 1.7);
    this.camera.position.set(centre.x - back * 0.92, centre.z + span * 0.16, centre.y - back * 0.28);
    this.camera.lookAt(centre);
    this.controls.syncFromCamera();
  }

  resize() {
    const rect = this.container.getBoundingClientRect();
    const w = Math.max(1, rect.width);
    const h = Math.max(1, rect.height);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  private loop = () => {
    this.raf = requestAnimationFrame(this.loop);
    const now = performance.now();
    const dt = this.lastTime ? Math.min(0.1, (now - this.lastTime) / 1000) : 0.016;
    this.lastTime = now;
    this.rainUniforms.uTime.value += dt;
    if (this.options.running) {
      this.t += dt;
    }
    if (this.scheme && this.linkage) {
      const cpm = this.options.speed === 'high' ? this.scheme.speed.highCyclesPerMin : this.scheme.speed.lowCyclesPerMin;
      const cycle = Math.max(0.5, 60 / cpm);
      const phase = (this.t % cycle) / cycle;
      const crank = phase * 360;
      this.setFrame(crank);
      // blade pose comes from the analysis if present, else follows the lever
      const L = this.linkage;
      const idx = Math.max(0, Math.min(L.crankDeg.length - 1, Math.round((crank / 360) * (L.crankDeg.length - 1))));
      const degs = L.bladeDeg.map((arr) => {
        const v = arr[idx];
        if (!Number.isFinite(v)) return 0;
        // gentle reversal jitter near the stroke ends
        const u = phase < 0.5 ? phase / 0.5 : (1 - phase) / 0.5;
        const edge = Math.max(0, 1 - Math.min(u, 1 - u) * 14);
        const jitter = Math.sin(this.t * 38) * this.scheme!.speed.flipAmplitudeDeg * edge;
        return v + jitter;
      });
      this.poseBlades(degs);
      this.onFrameCb?.(degs, [], crank);
    }
    this.renderer.render(this.scene, this.camera);
  };

  dispose() {
    cancelAnimationFrame(this.raf);
    this.resizeObs?.disconnect();
    this.coverageTex?.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }

  getCanvas(): HTMLCanvasElement {
    return this.renderer.domElement;
  }

  /** Snapshot as PNG data URL for the report. */
  snapshot(): string {
    this.renderer.render(this.scene, this.camera);
    return this.renderer.domElement.toDataURL('image/png');
  }

  setCameraPreset(preset: 'front' | 'side' | 'driver' | 'iso') {
    if (!this.surface) return;
    const b = this.surface.bounds();
    const centre = this.chartTo3D((b.sx0 + b.sx1) / 2, (b.sy0 + b.sy1) / 2);
    this.controls.setTarget(centre);
    const span = Math.max(b.sx1 - b.sx0, b.sy1 - b.sy0);
    if (preset === 'front') this.camera.position.set(centre.x + Math.max(1.2, span * 1.4), centre.z, centre.y);
    else if (preset === 'side') this.camera.position.set(centre.x + 0.05, centre.z + 0.05, centre.y + Math.max(1.6, span * 1.7));
    else if (preset === 'driver') this.camera.position.set(centre.x - Math.max(0.85, span * 0.75), centre.z - 0.28, centre.y + 0.25);
    else this.camera.position.set(centre.x - Math.max(1.0, span * 1.1), centre.z + span * 0.3, centre.y - span * 0.55);
    this.camera.lookAt(centre);
    this.controls.syncFromCamera();
  }
}

function makeGlowTexture(): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.18, 'rgba(255,246,225,0.75)');
  grad.addColorStop(0.5, 'rgba(255,220,160,0.18)');
  grad.addColorStop(1, 'rgba(255,200,120,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(c);
  tex.needsUpdate = true;
  return tex;
}

function crankPin3(motor: ChartPoint, a: number, phase: number, sense: number, thetaDeg: number): ChartPoint {
  const ang = ((phase + sense * thetaDeg) * Math.PI) / 180;
  return { sx: motor.sx + Math.cos(ang) * a, sy: motor.sy + Math.sin(ang) * a };
}

function disposeTree(obj: THREE.Object3D) {
  obj.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.geometry) m.geometry.dispose();
    const mat = m.material as THREE.Material | THREE.Material[] | undefined;
    if (Array.isArray(mat)) mat.forEach((x) => x.dispose());
    else mat?.dispose();
  });
}

/**
 * Minimal orbit control: drag to rotate about the target, wheel to dolly.
 * Kept in-house to avoid pulling in the three examples bundle for one feature.
 */
class OrbitLike {
  private target: THREE.Vector3;
  private spherical = { radius: 1, theta: 0, phi: 0 };
  private dragging = false;
  private last = { x: 0, y: 0 };
  private camera: THREE.PerspectiveCamera;

  constructor(camera: THREE.PerspectiveCamera, el: HTMLElement, target: THREE.Vector3) {
    this.camera = camera;
    this.target = target;
    this.syncFromCamera();
    el.addEventListener('pointerdown', (e) => {
      this.dragging = true;
      this.last = { x: e.clientX, y: e.clientY };
      el.setPointerCapture(e.pointerId);
    });
    el.addEventListener('pointerup', (e) => {
      this.dragging = false;
      try {
        el.releasePointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
    });
    el.addEventListener('pointermove', (e) => {
      if (!this.dragging) return;
      const dx = e.clientX - this.last.x;
      const dy = e.clientY - this.last.y;
      this.last = { x: e.clientX, y: e.clientY };
      this.spherical.theta -= dx * 0.006;
      this.spherical.phi = clamp(this.spherical.phi + dy * 0.006, 0.15, Math.PI - 0.15);
      this.apply();
    });
    el.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.spherical.radius = clamp(this.spherical.radius * Math.exp(e.deltaY * 0.0012), 0.25, 8);
      this.apply();
    }, { passive: false });
  }

  setTarget(t: THREE.Vector3) {
    this.target.copy(t);
    this.syncFromCamera();
  }

  syncFromCamera() {
    const off = new THREE.Vector3().subVectors(this.camera.position, this.target);
    this.spherical.radius = off.length();
    this.spherical.phi = Math.acos(clamp(off.z / this.spherical.radius, -1, 1));
    this.spherical.theta = Math.atan2(off.y, off.x);
    this.apply();
  }

  private apply() {
    const { radius, theta, phi } = this.spherical;
    this.camera.position.set(
      this.target.x + radius * Math.sin(phi) * Math.cos(theta),
      this.target.y + radius * Math.sin(phi) * Math.sin(theta),
      this.target.z + radius * Math.cos(phi),
    );
    this.camera.lookAt(this.target);
    this.camera.updateProjectionMatrix();
  }
}
