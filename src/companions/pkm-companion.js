// 2D-Kreatur (Begleiter): brings a creature from Portals in 2D (?pkm=1) into the 3D worlds as a
// chunky, glowing 3D voxelized companion. Reads the player's saved team from localStorage
// ('portals.pkm.save') if present; otherwise picks a starter/biome-matched creature from SPECIES.
// Two draw calls total: one face-culled merged voxel mesh + one elemental sparkle trail.
import * as THREE from 'three';
import { creature } from '../pkm/sprites.js';
import { hasPkmSave, pickPkmCompanion } from '../pkm/bridge.js';

export { hasPkmSave };
const TAU = Math.PI * 2;
const Y = new THREE.Vector3(0, 1, 0);
const sstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const mix = (a, b, t) => a + (b - a) * t;

// Extrudes the 16x16 (or 24x24) 2D sprite canvas into a single face-culled 3D voxel BufferGeometry
// with sRGB->linear vertex colours. Thin, chunky silhouette (depth = 2 voxels, slightly thicker in the core).
function buildVoxelGeometry(sp) {
  const cvs = creature(sp);
  const N = cvs.width;
  const data = cvs.getContext('2d').getImageData(0, 0, N, N).data;
  const solid = (x, y) => x >= 0 && x < N && y >= 0 && y < N && data[(y * N + x) * 4 + 3] > 128;

  const pos = [], nor = [], col = [], idx = [];
  const tmpC = new THREE.Color();
  const s = (sp.big ? 0.92 : 0.78) / N;   // world metres per pixel
  const half = N * 0.5;
  let vCount = 0;

  const pushFace = (a, b, c, d, nx, ny, nz, r, g, bl) => {
    const base = vCount;
    pos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2], d[0], d[1], d[2]);
    for (let k = 0; k < 4; k++) { nor.push(nx, ny, nz); col.push(r, g, bl); }
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
    vCount += 4;
  };

  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      if (!solid(x, y)) continue;
      const i = (y * N + x) * 4;
      tmpC.setRGB(data[i] / 255, data[i + 1] / 255, data[i + 2] / 255, THREE.SRGBColorSpace);
      const r = tmpC.r, g = tmpC.g, bl = tmpC.b;

      // Slightly plumper thickness for interior pixels so the creature reads as sculptural in 3D
      const inner = solid(x - 1, y) && solid(x + 1, y) && solid(x, y - 1) && solid(x, y + 1);
      const hz = (inner ? 1.35 : 0.85) * s;
      const x0 = (x - half) * s, x1 = (x + 1 - half) * s;
      const y1 = (half - y) * s, y0 = (half - (y + 1)) * s;
      const z0 = -hz, z1 = hz;

      // Front (+Z) & Back (-Z) always visible
      pushFace([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], 0, 0, 1, r, g, bl);
      pushFace([x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], 0, 0, -1, r * 0.88, g * 0.88, bl * 0.88);
      // Side faces only where neighbor is empty (or thinner)
      if (!solid(x - 1, y)) pushFace([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], -1, 0, 0, r * 0.82, g * 0.82, bl * 0.82);
      if (!solid(x + 1, y)) pushFace([x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], 1, 0, 0, r * 0.92, g * 0.92, bl * 0.92);
      if (!solid(x, y - 1)) pushFace([x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0], 0, 1, 0, Math.min(1, r * 1.08), Math.min(1, g * 1.08), Math.min(1, bl * 1.08));
      if (!solid(x, y + 1)) pushFace([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], 0, -1, 0, r * 0.72, g * 0.72, bl * 0.72);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.setIndex(idx);
  geo.computeBoundingSphere();
  return geo;
}

export default {
  id: 'pkm-creature',
  name: '2D-Kreatur',
  build(ctx) {
    const picked = pickPkmCompanion(ctx.rng, ctx.world);
    const sp = picked.sp;
    const K = picked.kind;

    const group = new THREE.Group();
    group.name = 'pkm-companion:' + sp.id;

    // 1. Voxelized 3D creature mesh (1 draw call)
    const voxelGeo = buildVoxelGeometry(sp);
    const voxelMat = ctx.lit(new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.42,
      metalness: 0.08,
      emissive: new THREE.Color(K.main),
      emissiveIntensity: 0.16,
    }));
    const body = new THREE.Mesh(voxelGeo, voxelMat);
    group.add(body);

    // 2. Elemental sparkle trail (1 draw call, GPU-animated Points)
    const NP = 28;
    const pSeed = new Float32Array(NP * 4);
    const pPos = new Float32Array(NP * 3);
    const r = ctx.rng;
    for (let i = 0; i < NP; i++) {
      pSeed[i * 4] = r() * TAU;           // angle
      pSeed[i * 4 + 1] = r();             // phase
      pSeed[i * 4 + 2] = 0.55 + r() * 0.9; // speed
      pSeed[i * 4 + 3] = 0.25 + r() * 0.55; // radius
    }
    const sparkGeo = new THREE.BufferGeometry();
    sparkGeo.setAttribute('position', new THREE.BufferAttribute(pPos, 3));
    sparkGeo.setAttribute('aSeed', new THREE.BufferAttribute(pSeed, 4));
    const sparkMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uTime: { value: 0 },
        uPos: { value: new THREE.Vector3() },
        uWind: { value: new THREE.Vector3(0, 0, -1) },
        uColA: { value: new THREE.Color(K.main) },
        uColB: { value: new THREE.Color(K.light) },
        uBoost: { value: 1 },
        uScale: { value: 1 },
      },
      vertexShader: /* glsl */`
        attribute vec4 aSeed;
        uniform float uTime, uBoost, uScale;
        uniform vec3 uPos, uWind;
        varying float vLife;
        varying float vMix;
        void main() {
          float f = fract(uTime * 0.65 * aSeed.z + aSeed.y);
          vLife = sin(f * 3.14159265);
          vMix = aSeed.y;
          float ang = aSeed.x + f * 4.2;
          float rad = aSeed.w * (0.35 + 0.85 * f) * uScale;
          vec3 off = vec3(cos(ang) * rad, sin(ang * 1.3) * rad * 0.65 + f * 0.22 * uScale, sin(ang) * rad);
          vec3 p = uPos + off + uWind * (f * 1.4 * uScale);
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          gl_Position = projectionMatrix * mv;
          gl_PointSize = clamp((24.0 * uScale * (0.5 + 0.5 * vLife) * uBoost) / max(0.8, -mv.z), 2.0, 22.0);
        }
      `,
      fragmentShader: /* glsl */`
        precision highp float;
        uniform vec3 uColA, uColB;
        uniform float uBoost;
        varying float vLife, vMix;
        void main() {
          vec2 d = gl_PointCoord - 0.5;
          float r2 = dot(d, d);
          if (r2 > 0.25) discard;
          float glow = exp(-r2 * 16.0);
          vec3 col = mix(uColA, uColB, vMix) * (1.2 + 0.8 * uBoost);
          gl_FragColor = vec4(col, glow * vLife * 0.85);
        }
      `,
    });
    const sparks = new THREE.Points(sparkGeo, sparkMat);
    sparks.frustumCulled = false;
    group.add(sparks);

    const side = ctx.rng.chance(0.5) ? 1 : -1;
    const P = new THREE.Vector3(), curPos = new THREE.Vector3(), portalPos = new THREE.Vector3();
    const camF = new THREE.Vector3(), camR = new THREE.Vector3(), camU = new THREE.Vector3(), lookPos = new THREE.Vector3();
    const Q = new THREE.Quaternion(), Qspin = new THREE.Quaternion(), M = new THREE.Matrix4(), E = new THREE.Euler();
    let snap = true;

    return {
      object: group,
      creature: { id: sp.id, name: sp.name, kind: K.name, color: K.main, level: picked.level, fromSave: picked.fromSave },
      update(dt, time, s) {
        if (!s.path) return;
        const media = s.world?.media || [];
        const shrink = media.includes('tiny') ? 0.55 : media.includes('interior') ? 0.78 : 1;
        const g = 1 - sstep(10, 38, s.remaining);
        const lead = mix(4.1, 2.1, g) * shrink;
        const left = Math.max(0, s.remaining - lead);

        const cam = s.camera;
        if (cam) {
          cam.getWorldDirection(camF);
          camR.crossVectors(camF, Y);
          if (camR.lengthSq() < 1e-6) camR.set(1, 0, 0); else camR.normalize();
          camU.crossVectors(camR, camF).normalize();

          // Wingman position ~17 deg off crosshair so it stays clearly in frame wherever the player looks/steers
          const swayX = (side * 1.28 + Math.sin(time * 1.2) * 0.26) * shrink;
          const bobY = (0.14 + Math.sin(time * 2.7) * 0.2) * shrink;
          P.copy(cam.position)
            .addScaledVector(camF, 4.1 * shrink)
            .addScaledVector(camR, swayX)
            .addScaledVector(camU, bobY);

          if (g > 0.001) {
            s.ahead(2.2 * shrink, portalPos);
            P.lerp(portalPos, g * 0.85);
          }
        } else {
          s.ahead(lead, P);
          P.y += 0.35 * shrink + Math.sin(time * 2.7) * 0.2 * shrink;
        }

        if (snap || s.entered < 0.08 || curPos.distanceToSquared(P) > 900) {
          curPos.copy(P);
          snap = false;
        } else {
          curPos.lerp(P, 1 - Math.exp(-Math.max(dt, 0.016) * 8.5));
        }

        const enterT = sstep(0, 0.65, s.entered);
        const exitT = sstep(-0.2, 1.3, left);
        const scale = Math.max(1e-4, 1.48 * shrink * s.presence * enterT * exitT * (1 + 0.16 * g));

        body.position.copy(curPos);
        body.scale.setScalar(scale);

        // Face partly toward the viewer and partly ahead along the gaze so the 3D voxel face & eyes are clearly readable
        if (cam) {
          lookPos.copy(curPos).addScaledVector(camF, 4).lerp(cam.position, 0.58 + 0.14 * Math.sin(time * 0.95));
          M.lookAt(lookPos, curPos, Y);
          Q.setFromRotationMatrix(M);
        } else {
          Q.identity();
        }
        const enterSpin = (1 - sstep(0, 1.2, s.entered)) * TAU;
        const turnBank = Math.max(-0.35, Math.min(0.35, -(s.turn || 0) * 0.55));
        E.set(Math.sin(time * 2.7) * 0.09, enterSpin + Math.sin(time * 1.4) * 0.18, turnBank);
        Qspin.setFromEuler(E);
        body.quaternion.copy(Q).multiply(Qspin);

        // Vibrant self-lit glow so the creature stands out in both bright and dark worlds
        const flare = Math.max(1 - sstep(0, 2.0, s.entered), g);
        voxelMat.emissiveIntensity = 0.26 + 0.36 * flare;

        const U = sparkMat.uniforms;
        U.uTime.value = time;
        U.uPos.value.copy(curPos);
        if (cam) U.uWind.value.copy(camF).multiplyScalar(-1);
        U.uBoost.value = 1.15 + 1.4 * flare;
        U.uScale.value = scale;

        group.visible = s.presence > 0.01 && scale > 0.005;
      },
      onSwap() { snap = true; },
    };
  },
};
