/**
 * Rain and night-glare shading for the glass.
 *
 * Implemented as a custom ShaderMaterial on the glass mesh in the 3D view:
 *  - droplets: hash-based, animated, with refraction-style distortion and
 *    specular highlights;
 *  - water film: a thin moving sheen over the whole pane;
 *  - residual streaks: a per-fragment trail left after the blade passes, faded
 *    by the wiper's coverage mask;
 *  - night glare: an oncoming headlamp modelled as an area light; its
 *    specular response on droplets is sum-of-Gaussians by angular distance,
 *    which is what reads as "glare through a wet windscreen".
 */
import * as THREE from 'three';
import type { CoverageResult } from '../../core/types';

export interface RainUniforms {
  uTime: { value: number };
  uRain: { value: number };
  uFilm: { value: number };
  uResidual: { value: number };
  uHeadlight: { value: number };
  uHeadlightDir: { value: THREE.Vector3 };
  uHeadlightColor: { value: THREE.Color };
  uCoverage: { value: THREE.Texture | null };
  uHasCoverage: { value: number };
  uWipeAge: { value: number };
  uGlassTint: { value: THREE.Color };
  uNight: { value: number };
}

export function createRainUniforms(): RainUniforms {
  return {
    uTime: { value: 0 },
    uRain: { value: 0.55 },
    uFilm: { value: 0.35 },
    uResidual: { value: 0.5 },
    uHeadlight: { value: 0 },
    uHeadlightDir: { value: new THREE.Vector3(-0.65, -0.12, -0.75).normalize() },
    uHeadlightColor: { value: new THREE.Color('#ffe9c4') },
    uCoverage: { value: null },
    uHasCoverage: { value: 0 },
    uWipeAge: { value: 0 },
    uGlassTint: { value: new THREE.Color('#9fc4d8') },
    uNight: { value: 0 },
  };
}

const VERT = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vWorldPos;
  varying vec3 vNormalW;
  void main() {
    vUv = uv;
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    vNormalW = normalize(mat3(modelMatrix) * normal);
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const FRAG = /* glsl */ `
  precision highp float;
  varying vec2 vUv;
  varying vec3 vWorldPos;
  varying vec3 vNormalW;

  uniform float uTime;
  uniform float uRain;
  uniform float uFilm;
  uniform float uResidual;
  uniform float uHeadlight;
  uniform vec3 uHeadlightDir;
  uniform vec3 uHeadlightColor;
  uniform sampler2D uCoverage;
  uniform float uHasCoverage;
  uniform float uWipeAge;
  uniform vec3 uGlassTint;
  uniform float uNight;

  float hash(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }

  float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    float a = hash(i);
    float b = hash(i + vec2(1.0, 0.0));
    float c = hash(i + vec2(0.0, 1.0));
    float d = hash(i + vec2(1.0, 1.0));
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(a, b, u.x) + (c - a) * u.y * (1.0 - u.x) + (d - b) * u.x * u.y;
  }

  // one layer of droplets; returns (coverage mask, height, normal-perturb)
  vec3 droplets(vec2 uv, float scale, float speed, float seed) {
    vec2 p = uv * scale + vec2(seed, seed * 0.7);
    p.y -= uTime * speed;
    vec2 i = floor(p);
    vec2 f = fract(p) - 0.5;
    float h = hash(i + seed);
    if (h < 0.55) return vec3(0.0);
    vec2 centre = vec2(hash(i + 1.3), hash(i + 2.7)) - 0.5;
    float r = 0.06 + 0.14 * hash(i + 4.1);
    float d = length(f - centre * 0.6);
    // teardrop: stretched along the motion direction
    float dd = length(vec2((f.x - centre.x * 0.6), (f.y - centre.y * 0.6) * 1.6));
    float mask = smoothstep(r, r * 0.65, dd);
    vec3 n = normalize(vec3((f.x - centre.x), (f.y - centre.y) * 1.6, 0.35));
    return vec3(mask, r, 1.0) * mask + vec3(0.0, 0.0, 0.0);
  }

  void main() {
    vec2 uv = vUv;
    vec3 N = normalize(vNormalW);
    vec3 V = normalize(cameraPosition - vWorldPos);

    // wipe mask: coverage raster (1 = wiped clean, 0 = still wet)
    float wiped = 1.0;
    if (uHasCoverage > 0.5) {
      wiped = texture2D(uCoverage, vec2(uv.x, uv.y)).r;
    }
    float wetMask = 1.0 - wiped;

    // film layer: thin sheen everywhere, stronger where not wiped
    float filmNoise = noise(uv * 40.0 + vec2(0.0, uTime * 0.25));
    float film = uFilm * (0.25 + 0.55 * filmNoise) * (0.35 + 0.65 * wetMask);

    // droplets: two scales, denser where not wiped
    float dropMask = 0.0;
    vec3 dropN = vec3(0.0);
    for (int k = 0; k < 3; k++) {
      float sc = 18.0 + float(k) * 26.0;
      float sp = 0.016 + float(k) * 0.012;
      vec3 d = droplets(uv, sc, sp, float(k) * 13.0);
      float vis = mix(0.25, 1.0, wetMask);
      dropMask += d.x * vis;
      dropN += vec3(d.x * (fract(uv.x * sc * 3.0) - 0.5), d.x * 0.4, d.x * 0.2);
    }
    dropMask = clamp(dropMask, 0.0, 1.0) * uRain;

    // residual streaks: where the blade just passed, a faint smear along the
    // stroke direction; modelled as low-frequency noise modulated by wetMask
    float streak = uResidual * (0.5 + 0.5 * sin(uv.y * 90.0 + uv.x * 12.0 + uWipeAge * 3.0));
    streak *= wetMask * (0.4 + 0.6 * filmNoise);

    // perturbed normal from droplets + film
    vec3 Np = normalize(N + dropN * 0.6 * uRain + vec3(0.0, 0.0, film * 0.12));

    // base glass shading: dark tint by night, transparent daytime
    vec3 dayBase = mix(uGlassTint * 0.9 + vec3(0.04, 0.06, 0.09), vec3(0.03, 0.05, 0.07), uNight);
    vec3 col = dayBase;

    // oncoming headlight: wide specular lobe + glare bloom on droplets
    vec3 L = normalize(-uHeadlightDir);
    float spec = pow(max(dot(reflect(-L, Np), V), 0.0), 24.0);
    float glareLobe = pow(max(dot(reflect(-L, Np), V), 0.0), 3.0);
    vec3 hl = uHeadlightColor * uHeadlight * 2.4;
    col += hl * (spec * (1.0 + 2.2 * dropMask) + glareLobe * 0.55 + 0.18);
    // two broad lamp reflections low on the glass, as from oncoming headlamps
    float lampV = exp(-pow((uv.x - 0.30) * 5.2, 2.0)) + exp(-pow((uv.x - 0.70) * 5.2, 2.0));
    float lampH = smoothstep(0.82, 0.30, uv.y);
    col += hl * lampV * lampH * 0.9;
    // broad ambient scatter from the lamp on the film
    col += hl * film * 0.55;

    // thin-film sheen from the sky
    float fres = pow(1.0 - max(dot(Np, V), 0.0), 3.0);
    col += vec3(0.25, 0.35, 0.5) * fres * (0.15 + 0.4 * film) * (1.0 - uNight * 0.6);

    // droplets sparkle
    col += vec3(0.8, 0.9, 1.0) * dropMask * 0.28 * (1.0 - uNight * 0.5);

    // residual smear darkens/brightens slightly per streak
    col = mix(col, col * 1.15 + vec3(0.02), streak * 0.25);

    // alpha: glass is translucent, wet areas more opaque
    float alpha = 0.30 + 0.35 * film + 0.45 * dropMask + 0.18 * streak;
    alpha += uNight * 0.05;
    gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.95));
  }
`;

export function createRainMaterial(uniforms: RainUniforms): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: uniforms as unknown as Record<string, THREE.IUniform>,
    vertexShader: VERT,
    fragmentShader: FRAG,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
}

/** Texture from the coverage raster (R channel = wiped fraction). */
export function coverageTexture(cov: CoverageResult): THREE.DataTexture {
  const g = cov.grid;
  const data = new Uint8Array(g.nu * g.nv);
  for (let j = 0; j < g.nv; j++) {
    for (let i = 0; i < g.nu; i++) {
      data[j * g.nu + i] = Math.round(255 * clamp01(g.wiped[j * g.nu + i]));
    }
  }
  const tex = new THREE.DataTexture(data, g.nu, g.nv, THREE.RedFormat, THREE.UnsignedByteType);
  tex.needsUpdate = true;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);
