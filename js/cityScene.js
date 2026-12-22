/**
 * AeroGrid 3D — Modern Dubai / New York Waterfront Skyline
 * ------------------------------------------------------------
 * Sunlit coastal metropolis with:
 *   • 5 iconic hero landmarks (Burj-style Y-spiral supertall, One WTC-style
 *     chamfered glass obelisk, Cayan-style twisting helix tower, Burj Al Arab-
 *     style offshore sail tower with helipad, Manhattan Art-Deco setback tower)
 *   • Paired twin towers joined by an elevated glass skybridge
 *   • Shimmering animated harbor water, seawall promenade, palm trees,
 *     marina piers, bobbing luxury yachts & a cruising yacht
 *   • Twin-pylon cable-stayed bridge with animated cross-harbor traffic
 *   • Synchronized PBR facade textures (color + roughness + bump maps)
 *   • Central oasis park, infinity-pool condos, yellow cabs, buses, helicopter,
 *     sun-disc gradient sky dome, and drifting horizon clouds
 *
 * Swap the procedural city with any external .glb file in 1 line:
 *   Set SCENE_CONFIG.cityGlbUrl = './assets/city.glb' in js/config.js
 *
 * Returned handle: { root: THREE.Group, bounds, update(dt), dispose() }
 */

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { SCENE_CONFIG } from './config.js';

/** Deterministic PRNG (Mulberry32) so the procedural skyline stays balanced. */
function createRng(seed) {
  let t = seed >>> 0;
  return function next() {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

function shadeHex(hex, lightnessOffset) {
  const c = new THREE.Color(hex);
  c.offsetHSL(0, 0, lightnessOffset);
  return `#${c.getHexString()}`;
}

/** Position and orient a cylinder segment connecting two 3D points cleanly. */
function makeCableMesh(a, b, radius, material, sharedGeo) {
  const dir = new THREE.Vector3().subVectors(b, a);
  const length = dir.length();
  const mesh = new THREE.Mesh(sharedGeo, material);
  mesh.position.copy(a).addScaledVector(dir, 0.5);
  mesh.scale.set(radius, length, radius);
  mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
  return mesh;
}

// ---------------------------------------------------------------------------
// Environment: Sun-Disc Sky Dome, PMREM Reflections & Soft Coastal Lighting
// ---------------------------------------------------------------------------

function setupEnvironment(scene, renderer) {
  const disposables = [];

  scene.background = new THREE.Color(SCENE_CONFIG.skyHorizonColor);
  scene.fog = new THREE.FogExp2(SCENE_CONFIG.fogColor, SCENE_CONFIG.fogDensity);

  const sunPos = new THREE.Vector3(105, 165, 85);
  const sunDir = sunPos.clone().normalize();

  // Camera-following gradient sky dome with soft sun halo & bright sun disc
  const skyGeo = new THREE.SphereGeometry(520, 40, 20);
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      topColor: { value: new THREE.Color(SCENE_CONFIG.skyTopColor) },
      horizonColor: { value: new THREE.Color(SCENE_CONFIG.skyHorizonColor) },
      groundColor: { value: new THREE.Color(SCENE_CONFIG.skyGroundColor) },
      sunDir: { value: sunDir },
      exponent: { value: 0.58 },
    },
    vertexShader: /* glsl */ `
      varying vec3 vWorldPos;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 topColor;
      uniform vec3 horizonColor;
      uniform vec3 groundColor;
      uniform vec3 sunDir;
      uniform float exponent;
      varying vec3 vWorldPos;
      void main() {
        vec3 dir = normalize(vWorldPos - cameraPosition);
        float h = dir.y;
        vec3 col = h > 0.0
          ? mix(horizonColor, topColor, pow(clamp(h, 0.0, 1.0), exponent))
          : mix(horizonColor, groundColor, clamp(-h * 5.0, 0.0, 1.0));
        float sunAmt = max(dot(dir, normalize(sunDir)), 0.0);
        col += vec3(1.0, 0.94, 0.80) * pow(sunAmt, 14.0) * 0.22;
        col += vec3(1.0, 0.98, 0.92) * smoothstep(0.9985, 0.9996, sunAmt) * 1.15;
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
  const sky = new THREE.Mesh(skyGeo, skyMat);
  sky.renderOrder = -1;
  sky.frustumCulled = false;
  sky.onBeforeRender = (_r, _s, camera) => {
    sky.position.copy(camera.position);
    sky.updateMatrixWorld();
  };
  scene.add(sky);
  disposables.push(skyGeo, skyMat);

  // PMREM image-based lighting makes curtain-wall glass & water gleam naturally
  if (renderer) {
    const pmrem = new THREE.PMREMGenerator(renderer);
    const room = new RoomEnvironment();
    const envRT = pmrem.fromScene(room, 0.04);
    scene.environment = envRT.texture;
    scene.environmentIntensity = 0.72;
    room.dispose?.();
    pmrem.dispose();
    disposables.push(envRT);
  }

  const hemiLight = new THREE.HemisphereLight(0xe6f2ff, 0xc2b9a5, 1.15);
  hemiLight.position.set(0, 180, 0);
  scene.add(hemiLight);

  const sunLight = new THREE.DirectionalLight(0xfff4e0, 3.1);
  sunLight.position.copy(sunPos);
  sunLight.castShadow = true;
  sunLight.shadow.mapSize.set(2048, 2048);
  sunLight.shadow.camera.left = -135;
  sunLight.shadow.camera.right = 135;
  sunLight.shadow.camera.top = 135;
  sunLight.shadow.camera.bottom = -135;
  sunLight.shadow.camera.near = 20;
  sunLight.shadow.camera.far = 420;
  sunLight.shadow.bias = -0.0004;
  sunLight.shadow.normalBias = 0.035;
  sunLight.shadow.radius = 2.5;
  scene.add(sunLight);

  const fillLight = new THREE.DirectionalLight(0xc8e0ff, 0.65);
  fillLight.position.set(-90, 65, -95);
  scene.add(fillLight);

  return {
    dispose() {
      for (const d of disposables) d.dispose?.();
    },
  };
}

// ---------------------------------------------------------------------------
// Synchronized PBR Facade Textures (Color + Roughness + Bump Maps)
// ---------------------------------------------------------------------------

const FACADE_PALETTES = {
  burjSilver: {
    wall: '#9aa8b8', slab: '#dde4ec', mullion: '#bcc8d4',
    glassTop: '#e8f3fc', glassBottom: '#7fa4c8', glassVariance: 0.05,
    blind: '#f5f8fc', blindChance: 0.03,
    cols: 12, rows: 20, padX: 0.06, padTop: 0.06, padBottom: 0.06,
    winW: 1.05, floorH: 1.45, glassRough: 24, wallRough: 110, metalness: 0.78, env: 1.5,
  },
  glassAzure: {
    wall: '#2f5376', slab: '#c6d6e6', mullion: '#3a6289',
    glassTop: '#cde4fa', glassBottom: '#4e82b6', glassVariance: 0.06,
    blind: '#e6f0fa', blindChance: 0.05,
    cols: 10, rows: 18, padX: 0.05, padTop: 0.07, padBottom: 0.07,
    winW: 1.2, floorH: 1.45, glassRough: 22, wallRough: 125, metalness: 0.74, env: 1.45,
  },
  glassEmerald: {
    wall: '#2b5f66', slab: '#d7e6e8', mullion: '#36727a',
    glassTop: '#cceeea', glassBottom: '#499397', glassVariance: 0.06,
    blind: '#e9f5f3', blindChance: 0.04,
    cols: 10, rows: 18, padX: 0.05, padTop: 0.08, padBottom: 0.08,
    winW: 1.2, floorH: 1.45, glassRough: 24, wallRough: 130, metalness: 0.68, env: 1.4,
  },
  glassChampagne: {
    wall: '#968773', slab: '#e6dfd3', mullion: '#b0a28f',
    glassTop: '#f2ece0', glassBottom: '#8c8c80', glassVariance: 0.06,
    blind: '#f7f2e8', blindChance: 0.06,
    cols: 8, rows: 16, padX: 0.06, padTop: 0.08, padBottom: 0.08,
    winW: 1.35, floorH: 1.5, glassRough: 24, wallRough: 135, metalness: 0.72, env: 1.4,
  },
  glassSteel: {
    wall: '#687482', slab: '#8b96a3', mullion: '#54606d',
    glassTop: '#dce6f0', glassBottom: '#6a7f96', glassVariance: 0.07,
    blind: '#edf2f7', blindChance: 0.06,
    cols: 10, rows: 18, padX: 0.06, padTop: 0.09, padBottom: 0.09,
    winW: 1.25, floorH: 1.45, glassRough: 26, wallRough: 140, metalness: 0.68, env: 1.35,
  },
  artDecoLimestone: {
    wall: '#dfd0b4', slab: '#cbb997', mullion: '#b5a280',
    glassTop: '#a2b7cb', glassBottom: '#435a70', glassVariance: 0.08,
    blind: '#f1e9d8', blindChance: 0.14,
    cols: 6, rows: 14, padX: 0.22, padTop: 0.18, padBottom: 0.16,
    winW: 1.45, floorH: 1.5, glassRough: 34, wallRough: 225, metalness: 0.18, env: 0.85,
  },
  modernWhite: {
    wall: '#f2f0ec', slab: '#dad6ce', mullion: '#c9c4bc',
    glassTop: '#b7cee3', glassBottom: '#55708a', glassVariance: 0.07,
    blind: '#ece8e0', blindChance: 0.12,
    cols: 6, rows: 12, padX: 0.16, padTop: 0.18, padBottom: 0.16,
    winW: 1.55, floorH: 1.55, glassRough: 32, wallRough: 210, metalness: 0.22, env: 0.9,
  },
  nycBrick: {
    wall: '#b06a50', slab: '#995941', mullion: null,
    glassTop: '#b2c7d9', glassBottom: '#44586c', glassVariance: 0.08,
    blind: '#f0e4d6', blindChance: 0.18,
    cols: 5, rows: 10, padX: 0.23, padTop: 0.22, padBottom: 0.18,
    winW: 1.55, floorH: 1.55, glassRough: 36, wallRough: 235, metalness: 0.12, env: 0.7,
  },
  podiumGlass: {
    wall: '#e4e8ec', slab: '#cdd3d9', mullion: '#b6bec7',
    glassTop: '#d6e6f3', glassBottom: '#6585a3', glassVariance: 0.05,
    blind: '#f4f6f8', blindChance: 0.0,
    cols: 4, rows: 3, padX: 0.07, padTop: 0.14, padBottom: 0.06,
    winW: 2.3, floorH: 1.9, glassRough: 26, wallRough: 195, metalness: 0.38, env: 1.15,
  },
};

function createFacadeMaterial(p, seed) {
  const rng = createRng(seed);
  const W = 512;
  const H = 512;

  const cCanvas = document.createElement('canvas');
  cCanvas.width = W;
  cCanvas.height = H;
  const cCtx = cCanvas.getContext('2d');

  const rCanvas = document.createElement('canvas');
  rCanvas.width = W;
  rCanvas.height = H;
  const rCtx = rCanvas.getContext('2d');

  const bCanvas = document.createElement('canvas');
  bCanvas.width = W;
  bCanvas.height = H;
  const bCtx = bCanvas.getContext('2d');

  // Fill structural walls (matte in roughnessMap, raised in bumpMap)
  cCtx.fillStyle = p.wall;
  cCtx.fillRect(0, 0, W, H);
  const wallR = p.wallRough;
  rCtx.fillStyle = `rgb(${wallR},${wallR},${wallR})`;
  rCtx.fillRect(0, 0, W, H);
  bCtx.fillStyle = 'rgb(210,210,210)';
  bCtx.fillRect(0, 0, W, H);

  const cellW = W / p.cols;
  const cellH = H / p.rows;
  const padX = cellW * p.padX;
  const padTop = cellH * p.padTop;
  const padBottom = cellH * p.padBottom;
  const glassR = p.glassRough;

  for (let r = 0; r < p.rows; r += 1) {
    for (let c = 0; c < p.cols; c += 1) {
      const x = c * cellW + padX;
      const y = r * cellH + padTop;
      const w = cellW - padX * 2;
      const h = cellH - padTop - padBottom;

      // Color gradient simulating sky reflection across each pane
      const shade = (rng() - 0.5) * p.glassVariance;
      const grad = cCtx.createLinearGradient(0, y, 0, y + h);
      grad.addColorStop(0, shadeHex(p.glassTop, shade));
      grad.addColorStop(1, shadeHex(p.glassBottom, shade));
      cCtx.fillStyle = grad;
      cCtx.fillRect(x, y, w, h);

      // Shiny glass in roughnessMap, recessed in bumpMap
      rCtx.fillStyle = `rgb(${glassR},${glassR},${glassR})`;
      rCtx.fillRect(x, y, w, h);
      bCtx.fillStyle = 'rgb(55,55,55)';
      bCtx.fillRect(x, y, w, h);

      // Occasional drawn window blinds
      if (rng() < p.blindChance) {
        const bh = h * (0.25 + rng() * 0.55);
        cCtx.fillStyle = p.blind;
        cCtx.globalAlpha = 0.85;
        cCtx.fillRect(x, y, w, bh);
        cCtx.globalAlpha = 1;
        rCtx.fillStyle = 'rgb(165,165,165)';
        rCtx.fillRect(x, y, w, bh);
      }

      // Vertical mullion bar dividing curtain-wall panes
      if (p.mullion) {
        cCtx.fillStyle = p.mullion;
        cCtx.fillRect(x + w * 0.5 - 1, y, 2, h);
        rCtx.fillStyle = `rgb(${wallR},${wallR},${wallR})`;
        rCtx.fillRect(x + w * 0.5 - 1, y, 2, h);
        bCtx.fillStyle = 'rgb(200,200,200)';
        bCtx.fillRect(x + w * 0.5 - 1, y, 2, h);
      }
    }
  }

  // Crisp horizontal floor slabs / spandrel ledges
  const slabH = Math.max(2, cellH * 0.08);
  cCtx.fillStyle = p.slab;
  rCtx.fillStyle = `rgb(${wallR},${wallR},${wallR})`;
  bCtx.fillStyle = 'rgb(245,245,245)';
  for (let r = 0; r < p.rows; r += 1) {
    cCtx.fillRect(0, r * cellH, W, slabH);
    rCtx.fillRect(0, r * cellH, W, slabH);
    bCtx.fillRect(0, r * cellH, W, slabH);
  }

  const configureTex = (canvas, isColor) => {
    const tex = new THREE.CanvasTexture(canvas);
    if (isColor) tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.anisotropy = 8;
    return tex;
  };

  const map = configureTex(cCanvas, true);
  const roughnessMap = configureTex(rCanvas, false);
  const bumpMap = configureTex(bCanvas, false);

  const material = new THREE.MeshStandardMaterial({
    map,
    roughnessMap,
    roughness: 1.0, // Driven directly by roughnessMap
    bumpMap,
    bumpScale: 0.14,
    metalness: p.metalness,
    envMapIntensity: p.env,
  });

  return {
    material,
    textures: [map, roughnessMap, bumpMap],
    tileW: p.cols * p.winW,
    tileH: p.rows * p.floorH,
  };
}

/** Procedural tileable water ripple bump texture. */
function createWaterBumpTexture() {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(size, size);
  const data = img.data;

  for (let y = 0; y < size; y += 1) {
    const v = (y / size) * Math.PI * 2;
    for (let x = 0; x < size; x += 1) {
      const u = (x / size) * Math.PI * 2;
      const w1 = Math.sin(u * 6 + v * 2);
      const w2 = Math.sin(u * 3 - v * 7) * 0.65;
      const w3 = Math.cos(u * 11 + v * 9) * 0.35;
      const w4 = Math.sin(v * 14 - u * 4) * 0.25;
      const n = (w1 + w2 + w3 + w4) / 2.25;
      const val = Math.floor(128 + n * 70);
      const idx = (y * size + x) * 4;
      data[idx] = val;
      data[idx + 1] = val;
      data[idx + 2] = val;
      data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(36, 36);
  return tex;
}

/** Procedural helipad "H" disc texture. */
function createHelipadTexture() {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = '#3f4752';
  ctx.fillRect(0, 0, size, size);

  ctx.strokeStyle = '#f8fafc';
  ctx.lineWidth = 10;
  ctx.beginPath();
  ctx.arc(size / 2, size / 2, 102, 0, Math.PI * 2);
  ctx.stroke();

  ctx.strokeStyle = '#facc15';
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.arc(size / 2, size / 2, 82, 0, Math.PI * 2);
  ctx.stroke();

  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(88, 66, 20, 124);
  ctx.fillRect(148, 66, 20, 124);
  ctx.fillRect(88, 118, 80, 20);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/** Box geometry with world-scaled side UVs so windows keep uniform real scale. */
function makeFacadeBox(w, h, d, tileW, tileH) {
  const geo = new THREE.BoxGeometry(w, h, d);
  const uv = geo.attributes.uv;
  const faceDims = [[d, h], [d, h], null, null, [w, h], [w, h]];
  for (let f = 0; f < 6; f += 1) {
    const dims = faceDims[f];
    for (let v = 0; v < 4; v += 1) {
      const i = f * 4 + v;
      if (!dims) {
        uv.setXY(i, 0.01, 0.01);
      } else {
        uv.setXY(i, (uv.getX(i) * dims[0]) / tileW, (uv.getY(i) * dims[1]) / tileH);
      }
    }
  }
  uv.needsUpdate = true;
  return geo;
}

/** Tapered cylinder / octagonal obelisk with world-scaled side UVs. */
function makeFacadeCylinder(rTop, rBottom, h, tileW, tileH, radialSegments = 28) {
  const geo = new THREE.CylinderGeometry(rTop, rBottom, h, radialSegments, 1, false);
  const uv = geo.attributes.uv;
  const torsoCount = (radialSegments + 1) * 2;
  const circumference = 2 * Math.PI * ((rTop + rBottom) * 0.5);
  for (let i = 0; i < uv.count; i += 1) {
    if (i < torsoCount) {
      uv.setXY(i, (uv.getX(i) * circumference) / tileW, (uv.getY(i) * h) / tileH);
    } else {
      uv.setXY(i, 0.01, 0.01);
    }
  }
  uv.needsUpdate = true;
  return geo;
}

// ---------------------------------------------------------------------------
// Modern Waterfront City Builder
// ---------------------------------------------------------------------------

function buildProceduralCity() {
  const root = new THREE.Group();
  root.name = 'ModernWaterfrontCity';
  const rng = createRng(20261222);

  const disposables = [];
  const track = (item) => {
    disposables.push(item);
    return item;
  };

  // --- Shared Facade Materials ---
  const facades = {};
  let seed = 131;
  for (const [key, palette] of Object.entries(FACADE_PALETTES)) {
    const f = createFacadeMaterial(palette, seed);
    seed += 97;
    track(f.material);
    f.textures.forEach(track);
    facades[key] = f;
  }

  const std = (params) => track(new THREE.MeshStandardMaterial(params));

  const whiteSteelMat = std({ color: 0xf4f7fa, roughness: 0.3, metalness: 0.45 });
  const brightAluminumMat = std({ color: 0xdce4ec, roughness: 0.22, metalness: 0.85, envMapIntensity: 1.3 });
  const cableMat = std({ color: 0xf8fafc, roughness: 0.28, metalness: 0.3 });
  const roofMat = std({ color: 0xc2c7cd, roughness: 0.9, metalness: 0.06 });
  const hvacMat = std({ color: 0xd5dae0, roughness: 0.58, metalness: 0.32 });
  const poolMat = std({ color: 0x26b4e8, roughness: 0.06, metalness: 0.2, envMapIntensity: 1.5 });
  const beaconMat = std({ color: 0xff4d4d, emissive: 0xff1e1e, emissiveIntensity: 1.6 });

  const seawallMat = std({ color: 0xe2ddd2, roughness: 0.88 });
  const promenadeMat = std({ color: 0xdcd5c7, roughness: 0.9 });
  const sidewalkMat = std({ color: 0xd6d2ca, roughness: 0.92 });
  const asphaltMat = std({ color: 0x4c525b, roughness: 0.94 });
  const whiteLineMat = std({ color: 0xf6f6f2, roughness: 0.7 });
  const yellowLineMat = std({ color: 0xf2bf30, roughness: 0.72 });
  const pierWoodMat = std({ color: 0xa68966, roughness: 0.88 });
  const grassMat = std({ color: 0x76b15d, roughness: 0.95 });
  const pathMat = std({ color: 0xe8e0cf, roughness: 0.9 });
  const sandMat = std({ color: 0xe7d9be, roughness: 0.95 });
  const foamMat = std({ color: 0xf0f8ff, roughness: 0.4, transparent: true, opacity: 0.72 });

  const trunkMat = std({ color: 0x7b5c42, roughness: 0.95 });
  const foliageMat = std({ color: 0xffffff, roughness: 0.88 });
  const palmTrunkMat = std({ color: 0x927150, roughness: 0.92 });
  const palmFrondMat = std({ color: 0x4d9442, roughness: 0.82, side: THREE.DoubleSide });
  const poleMat = std({ color: 0x47525e, roughness: 0.45, metalness: 0.65 });
  const lampHeadMat = std({ color: 0xf1f5f9, roughness: 0.35, metalness: 0.35 });

  const sailGlassMat = std({
    color: 0x6ec3ec,
    roughness: 0.1,
    metalness: 0.62,
    envMapIntensity: 1.55,
  });
  const skybridgeGlassMat = std({
    color: 0xb9ddf5,
    roughness: 0.1,
    metalness: 0.65,
    transparent: true,
    opacity: 0.88,
    envMapIntensity: 1.4,
  });

  const helipadTex = track(createHelipadTexture());
  const helipadMat = std({ map: helipadTex, roughness: 0.75, metalness: 0.1 });

  const waterBump = track(createWaterBumpTexture());
  const waterMat = std({
    color: 0x3289b8,
    roughness: 0.12,
    metalness: 0.24,
    bumpMap: waterBump,
    bumpScale: 0.28,
    envMapIntensity: 1.5,
  });

  const unitBox = track(new THREE.BoxGeometry(1, 1, 1));
  const unitCyl = track(new THREE.CylinderGeometry(1, 1, 1, 24));
  const unitCylThin = track(new THREE.CylinderGeometry(1, 1, 1, 8));
  const beaconGeo = track(new THREE.SphereGeometry(0.28, 10, 8));

  const addMesh = (
    geo,
    mat,
    x,
    y,
    z,
    sx = 1,
    sy = 1,
    sz = 1,
    cast = true,
    receive = true,
    parent = root
  ) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    m.scale.set(sx, sy, sz);
    m.castShadow = cast;
    m.receiveShadow = receive;
    parent.add(m);
    return m;
  };

  const addFacadeBlock = (x, baseY, z, w, h, d, key, roof = roofMat, parent = root) => {
    const f = facades[key] ?? facades.burjSilver;
    const geo = track(makeFacadeBox(w, h, d, f.tileW, f.tileH));
    addMesh(geo, f.material, x, baseY + h * 0.5, z, 1, 1, 1, true, true, parent);
    addMesh(
      unitBox,
      roof,
      x,
      baseY + h + 0.1,
      z,
      w + 0.18,
      0.2,
      d + 0.18,
      false,
      true,
      parent
    );
    return baseY + h + 0.2;
  };

  const addFacadeCylinder = (x, baseY, z, rTop, rBottom, h, key, segs = 28, rotY = 0) => {
    const f = facades[key] ?? facades.burjSilver;
    const geo = track(makeFacadeCylinder(rTop, rBottom, h, f.tileW, f.tileH, segs));
    const m = new THREE.Mesh(geo, f.material);
    m.position.set(x, baseY + h * 0.5, z);
    m.rotation.y = rotY;
    m.castShadow = true;
    m.receiveShadow = true;
    root.add(m);

    const cap = addMesh(unitCyl, roofMat, x, baseY + h + 0.1, z, rTop + 0.12, 0.2, rTop + 0.12, false, true);
    cap.rotation.y = rotY;
    return baseY + h + 0.2;
  };

  const beacons = [];
  const addBeacon = (x, y, z) => {
    const b = addMesh(beaconGeo, beaconMat, x, y, z, 1, 1, 1, false, false);
    beacons.push({ mesh: b, phase: rng() * Math.PI * 2 });
  };

  const addRooftopDetails = (x, topY, z, w, d) => {
    const count = 1 + Math.floor(rng() * 3);
    for (let i = 0; i < count; i += 1) {
      const sx = 0.9 + rng() * 1.1;
      const sz = 0.9 + rng() * 1.1;
      const sy = 0.5 + rng() * 0.7;
      addMesh(
        unitBox,
        hvacMat,
        x + (rng() - 0.5) * Math.max(0, w - sx - 0.9),
        topY + sy * 0.5,
        z + (rng() - 0.5) * Math.max(0, d - sz - 0.9),
        sx,
        sy,
        sz
      );
    }
  };

  // --- Shared Coordinates ---
  const blockSize = 15;
  const streetWidth = 5;
  const pitch = blockSize + streetWidth; // 20
  const gridMinX = -3;
  const gridMaxX = 3;
  const gridMinZ = -3;
  const gridMaxZ = 1;

  // --- 1. Coastal Ocean / Harbor Water ---
  const waterMesh = new THREE.Mesh(track(new THREE.PlaneGeometry(1400, 1400)), waterMat);
  waterMesh.rotation.x = -Math.PI / 2;
  waterMesh.position.y = -0.35;
  waterMesh.receiveShadow = true;
  root.add(waterMesh);

  // --- 2. City Peninsula Landmass, Seawall & Waterfront Promenade ---
  const landMinX = -82;
  const landMaxX = 82;
  const landMinZ = -80;
  const landMaxZ = 44;
  const landW = landMaxX - landMinX;
  const landD = landMaxZ - landMinZ;
  const landCX = (landMinX + landMaxX) * 0.5;
  const landCZ = (landMinZ + landMaxZ) * 0.5;

  // Deep seawall slab so edges plunge cleanly into the water
  addMesh(unitBox, seawallMat, landCX, -0.78, landCZ, landW, 1.56, landD, false, true);
  // Subtle white waterline foam strip on the south harbor wall
  addMesh(unitBox, foamMat, landCX, -0.31, landMaxZ + 0.55, landW + 2.5, 0.04, 1.1, false, false);
  // Urban asphalt base covering street grid footprint
  addMesh(unitBox, asphaltMat, 0, -0.01, -18.75, 145, 0.06, 107.5, false, true);
  // South waterfront boardwalk promenade (z = 32.5 .. 44)
  addMesh(unitBox, promenadeMat, landCX, 0.14, 38.25, landW - 0.5, 0.28, 11.5, false, true);
  // Seawall coping wall / balustrade strip along water edge
  addMesh(unitBox, whiteSteelMat, landCX, 0.52, landMaxZ - 0.35, landW - 0.5, 0.52, 0.55, true, true);
  // Distant northern coastal green hillside backdrop (frames north horizon nicely)
  addMesh(unitBox, grassMat, 0, 0.02, -76, landW, 0.2, 8.5, false, true);

  // --- 3. Hero Landmark Builders ---

  /** Hero 1: Burj-style Y-plan spiral supertall spire at (0, -20). */
  const buildBurjSpire = (cx, cz) => {
    const baseY = 0.26;
    // Landscaped reflection plinth
    addMesh(unitCyl, seawallMat, cx, baseY + 0.15, cz, 7.2, 0.3, 7.2, false, true);
    addMesh(unitCyl, poolMat, cx, baseY + 0.24, cz, 6.4, 0.14, 6.4, false, true);

    const coreF = facades.burjSilver;
    // Central hexagonal spine rising high
    addFacadeCylinder(cx, baseY, cz, 1.4, 2.2, 82, 'burjSilver', 6, 0);

    // 3 radial Y-shaped wings stepping back in staggered helical tiers
    const wingAngles = [0, (Math.PI * 2) / 3, (Math.PI * 4) / 3];
    const wingTiers = 8;
    const baseHeight = 76;

    wingAngles.forEach((angle, wIdx) => {
      const wingGroup = new THREE.Group();
      wingGroup.position.set(cx, baseY, cz);
      wingGroup.rotation.y = angle;
      root.add(wingGroup);

      // Each wing drops a bit earlier so the silhouette spirals smoothly upward
      const maxH = baseHeight - wIdx * 5.2;
      for (let t = 0; t < wingTiers; t += 1) {
        const frac = t / wingTiers;
        const tierH = (maxH / wingTiers) * 1.03;
        const tierBase = t * (maxH / wingTiers);
        const wingLen = Math.max(1.3, 4.9 * (1 - frac * 0.72));
        const wingThick = Math.max(1.05, 2.5 * (1 - frac * 0.56));

        const boxGeo = track(makeFacadeBox(wingThick, tierH, wingLen, coreF.tileW, coreF.tileH));
        addMesh(boxGeo, coreF.material, 0, tierBase + tierH * 0.5, wingLen * 0.5, 1, 1, 1, true, true, wingGroup);

        // Rounded outer glass nose
        const noseR = wingThick * 0.5;
        const noseGeo = track(makeFacadeCylinder(noseR, noseR, tierH, coreF.tileW, coreF.tileH, 14));
        addMesh(noseGeo, coreF.material, 0, tierBase + tierH * 0.5, wingLen, 1, 1, 1, true, true, wingGroup);

        // Crisp metallic setback cap
        addMesh(unitBox, brightAluminumMat, 0, tierBase + tierH + 0.08, wingLen * 0.5, wingThick + 0.14, 0.16, wingLen + 0.14, false, true, wingGroup);
        addMesh(unitCyl, brightAluminumMat, 0, tierBase + tierH + 0.08, wingLen, noseR + 0.07, 0.16, noseR + 0.07, false, true, wingGroup);
      }
    });

    // Multi-stage telescopic silver spire reaching y = 110
    const spireStages = [
      { y: 82.2, rT: 0.9, rB: 1.35, h: 9 },
      { y: 91.2, rT: 0.45, rB: 0.85, h: 8 },
      { y: 99.2, rT: 0.12, rB: 0.4, h: 11 },
    ];
    for (const s of spireStages) {
      const g = track(new THREE.CylinderGeometry(s.rT, s.rB, s.h, 16));
      addMesh(g, brightAluminumMat, cx, baseY + s.y + s.h * 0.5, cz);
    }
    addBeacon(cx, baseY + 110.5, cz);
  };

  /** Hero 2: One WTC-style chamfered octagonal glass obelisk at (20, -20). */
  const buildOneWTC = (cx, cz) => {
    const baseY = 0.26;
    // Tall fortified glass podium
    const podiumTop = addFacadeBlock(cx, baseY, cz, 11.2, 10.5, 11.2, 'podiumGlass', whiteSteelMat);
    // Tapered chamfered octagonal glass shaft
    const shaftTop = addFacadeCylinder(cx, podiumTop, cz, 3.85, 5.55, 58, 'glassAzure', 8, Math.PI / 8);
    // Parapet ring + communications drum
    const drum = addMesh(unitCyl, whiteSteelMat, cx, shaftTop + 0.7, cz, 3.9, 1.4, 3.9);
    drum.rotation.y = Math.PI / 8;
    addMesh(unitCyl, brightAluminumMat, cx, shaftTop + 2.1, cz, 2.35, 1.5, 2.35);
    addMesh(unitCyl, whiteSteelMat, cx, shaftTop + 2.95, cz, 2.9, 0.24, 2.9);
    // Tall needle antenna spire
    const mast = track(new THREE.CylinderGeometry(0.14, 0.55, 16.5, 14));
    addMesh(mast, brightAluminumMat, cx, shaftTop + 11.1, cz);
    addBeacon(cx, shaftTop + 19.6, cz);
  };

  /** Hero 3: Cayan-style twisting 90° helix tower at (20, 20). */
  const buildTwistingTower = (cx, cz) => {
    const baseY = 0.26;
    const podiumTop = addFacadeBlock(cx, baseY, cz, 10.6, 4.4, 10.6, 'podiumGlass', whiteSteelMat);
    const f = facades.glassEmerald;
    const modules = 22;
    const modH = 2.25;
    const modGeo = track(makeFacadeBox(7.2, modH - 0.14, 6.2, f.tileW, f.tileH));

    for (let i = 0; i < modules; i += 1) {
      const y = podiumTop + i * modH;
      const rotY = (i / (modules - 1)) * (Math.PI * 0.5);
      const glassSlice = new THREE.Mesh(modGeo, f.material);
      glassSlice.position.set(cx, y + modH * 0.5, cz);
      glassSlice.rotation.y = rotY;
      glassSlice.castShadow = true;
      glassSlice.receiveShadow = true;
      root.add(glassSlice);

      const slab = new THREE.Mesh(unitBox, whiteSteelMat);
      slab.position.set(cx, y + modH, cz);
      slab.scale.set(7.7, 0.22, 6.7);
      slab.rotation.y = rotY;
      slab.castShadow = true;
      slab.receiveShadow = true;
      root.add(slab);
    }

    const topY = podiumTop + modules * modH + 0.12;
    // Crown cutout frame
    const crown = addMesh(unitBox, whiteSteelMat, cx, topY + 0.9, cz, 6.4, 1.8, 5.2);
    crown.rotation.y = Math.PI * 0.5;
    // Rooftop infinity pool strip
    const pool = addMesh(unitBox, poolMat, cx, topY + 1.82, cz, 4.2, 0.08, 2.2, false, true);
    pool.rotation.y = Math.PI * 0.5;
  };

  /** Hero 4: Burj Al Arab-style offshore sail tower on a palm island at (-32, 62). */
  const buildSailIsland = (cx, cz) => {
    // Circular island platform + sandy beach rim + foam ring
    addMesh(unitCyl, foamMat, cx, -0.31, cz, 14.4, 0.04, 14.4, false, false);
    addMesh(unitCyl, sandMat, cx, -0.1, cz, 13.5, 0.52, 13.5, false, true);
    addMesh(unitCyl, seawallMat, cx, 0.15, cz, 11.4, 0.6, 11.4, false, true);
    addMesh(unitCyl, grassMat, cx, 0.42, cz, 10.6, 0.16, 10.6, false, true);

    // Causeway bridge linking mainland promenade (z = 44) to island rim (z = 51)
    addMesh(unitBox, seawallMat, cx, 0.45, 47.4, 5.0, 0.35, 11.5, true, true);
    addMesh(unitBox, asphaltMat, cx, 0.64, 47.4, 3.6, 0.06, 11.5, false, true);
    addMesh(unitBox, whiteSteelMat, cx - 2.35, 0.85, 47.4, 0.3, 0.55, 11.5);
    addMesh(unitBox, whiteSteelMat, cx + 2.35, 0.85, 47.4, 0.3, 0.55, 11.5);
    for (let pz = 42.5; pz <= 51.5; pz += 3) {
      addMesh(unitCyl, seawallMat, cx - 1.7, -0.2, pz, 0.35, 1.3, 0.35);
      addMesh(unitCyl, seawallMat, cx + 1.7, -0.2, pz, 0.35, 1.3, 0.35);
    }

    // Sweeping sail tower body
    const sailGroup = new THREE.Group();
    sailGroup.position.set(cx, 0.5, cz + 0.5);
    sailGroup.rotation.y = Math.PI * 0.12;
    root.add(sailGroup);

    const shape = new THREE.Shape();
    shape.moveTo(-2.4, 0);
    shape.lineTo(2.4, 0);
    shape.bezierCurveTo(10.5, 16, 9.2, 36, 0.6, 48);
    shape.lineTo(-2.4, 50);
    shape.lineTo(-2.4, 0);

    const sailGeo = track(
      new THREE.ExtrudeGeometry(shape, {
        depth: 5.4,
        bevelEnabled: true,
        bevelSize: 0.2,
        bevelThickness: 0.2,
        bevelSegments: 2,
      })
    );
    sailGeo.translate(0, 0, -2.7);
    const sailMesh = new THREE.Mesh(sailGeo, sailGlassMat);
    sailMesh.castShadow = true;
    sailMesh.receiveShadow = true;
    sailGroup.add(sailMesh);

    // Crisp white rear spine & structural exoskeleton V-ribs
    addMesh(unitBox, whiteSteelMat, -2.55, 25.5, 0, 0.9, 51, 5.9, true, true, sailGroup);
    // Horizontal crossbars wrapping the curved sail face
    const ribLevels = [
      { y: 12, x: 5.6 },
      { y: 22, x: 7.4 },
      { y: 32, x: 6.4 },
      { y: 40, x: 3.9 },
    ];
    for (const rib of ribLevels) {
      addMesh(unitBox, whiteSteelMat, rib.x * 0.45, rib.y, 0, rib.x + 1.8, 0.48, 6.2, true, true, sailGroup);
    }
    // Sweeping outer diagonal struts
    const pTop = new THREE.Vector3(-1.2, 48.5, 0);
    const pMidR = new THREE.Vector3(7.4, 22.5, 0);
    const pBotL = new THREE.Vector3(-1.2, 0.5, 0);
    for (const zOff of [-3.05, 3.05]) {
      const s1 = makeCableMesh(
        new THREE.Vector3(pTop.x, pTop.y, zOff),
        new THREE.Vector3(pMidR.x, pMidR.y, zOff),
        0.34,
        whiteSteelMat,
        unitCylThin
      );
      const s2 = makeCableMesh(
        new THREE.Vector3(pMidR.x, pMidR.y, zOff),
        new THREE.Vector3(pBotL.x, pBotL.y, zOff),
        0.34,
        whiteSteelMat,
        unitCylThin
      );
      sailGroup.add(s1, s2);
    }

    // Cantilevered circular helipad projecting near the top
    addMesh(unitCyl, whiteSteelMat, 5.6, 41.8, 0, 2.55, 0.35, 2.55, true, true, sailGroup);
    addMesh(unitCyl, helipadMat, 5.6, 42.02, 0, 2.25, 0.1, 2.25, false, true, sailGroup);
    const hStrut = makeCableMesh(
      new THREE.Vector3(2.2, 38.4, 0),
      new THREE.Vector3(5.6, 41.65, 0),
      0.26,
      whiteSteelMat,
      unitCylThin
    );
    sailGroup.add(hStrut);

    // Tall sail mast & beacon
    const mastGeo = track(new THREE.CylinderGeometry(0.1, 0.34, 14, 10));
    addMesh(mastGeo, brightAluminumMat, -2.55, 57.5, 0, 1, 1, 1, true, false, sailGroup);
    addBeacon(cx - 2.35, 65.2, cz + 1.45);
  };

  /** Hero 5: Manhattan Art-Deco limestone setback tower at (-40, 0). */
  const buildArtDecoTower = (cx, cz) => {
    const baseY = 0.26;
    let top = addFacadeBlock(cx, baseY, cz, 11.4, 16, 11.4, 'artDecoLimestone', roofMat);
    top = addFacadeBlock(cx, top, cz, 9.0, 15, 9.0, 'artDecoLimestone', roofMat);
    top = addFacadeBlock(cx, top, cz, 6.6, 13, 6.6, 'artDecoLimestone', roofMat);
    top = addFacadeBlock(cx, top, cz, 4.4, 8, 4.4, 'artDecoLimestone', brightAluminumMat);

    // Vertical corner pilasters along the lower setbacks for crisp Art-Deco relief
    for (const sx of [-5.55, 5.55]) {
      for (const sz of [-5.55, 5.55]) {
        addMesh(unitBox, whiteSteelMat, cx + sx, baseY + 8, cz + sz, 0.48, 16.2, 0.48);
      }
    }

    // Stepped metallic crown + silver needle spire
    top = addFacadeBlock(cx, top, cz, 3.0, 3.4, 3.0, 'burjSilver', brightAluminumMat);
    addMesh(unitCyl, brightAluminumMat, cx, top + 1.8, cz, 1.1, 3.6, 1.1);
    const needle = track(new THREE.CylinderGeometry(0.08, 0.36, 12.5, 10));
    addMesh(needle, brightAluminumMat, cx, top + 9.8, cz);
    addBeacon(cx, top + 16.2, cz);
  };

  /** Hero 6: Paired Twin Towers at (40, -20) & (40, 0) linked by a glass skybridge over z = -10. */
  const buildTwinTowersWithSkybridge = (cx, czNorth, czSouth) => {
    const baseY = 0.26;
    for (const cz of [czNorth, czSouth]) {
      const pTop = addFacadeBlock(cx, baseY, cz, 10.6, 4.5, 10.6, 'podiumGlass', roofMat);
      const tTop = addFacadeBlock(cx, pTop, cz, 8.2, 40, 8.2, 'glassSteel', brightAluminumMat);
      addFacadeBlock(cx, tTop, cz, 6.0, 4.5, 6.0, 'glassChampagne', brightAluminumMat);
      // Corner steel diagrid framing fins
      for (const ox of [-4.15, 4.15]) {
        for (const oz of [-4.15, 4.15]) {
          addMesh(unitBox, whiteSteelMat, cx + ox, pTop + 20, cz + oz, 0.42, 40.4, 0.42);
        }
      }
      addMesh(unitCyl, brightAluminumMat, cx, tTop + 8.5, cz, 0.14, 8, 0.14);
      addBeacon(cx, tTop + 12.6, cz);
    }

    // Elevated glass skybridge spanning cleanly over the street at z = -10
    const bridgeZ = (czNorth + czSouth) * 0.5;
    const bridgeY = 26.5;
    const bridgeLen = Math.abs(czSouth - czNorth) - 7.8;
    addMesh(unitBox, whiteSteelMat, cx, bridgeY - 1.55, bridgeZ, 4.2, 0.42, bridgeLen);
    addMesh(unitBox, whiteSteelMat, cx, bridgeY + 1.55, bridgeZ, 4.2, 0.35, bridgeLen);
    addMesh(unitBox, skybridgeGlassMat, cx, bridgeY, bridgeZ, 3.8, 2.75, bridgeLen);
    // Support angled struts bracing the skybridge back to both towers
    for (const sDir of [-1, 1]) {
      const anchor = new THREE.Vector3(cx, bridgeY - 5.2, bridgeZ + sDir * (bridgeLen * 0.48));
      const mid = new THREE.Vector3(cx, bridgeY - 1.6, bridgeZ + sDir * (bridgeLen * 0.14));
      root.add(makeCableMesh(anchor, mid, 0.24, whiteSteelMat, unitCylThin));
    }
  };

  // --- 4. Signature Twin-Pylon Cable-Stayed Bridge (z = 84) ---
  const bridgeZ = 84;
  const bridgeDeckY = 7.8;
  const bridgeHalfSpan = 104;
  const bridgeW = 6.2;

  const buildCableStayedBridge = () => {
    // Deck + asphalt lanes + side barriers
    addMesh(unitBox, whiteSteelMat, 0, bridgeDeckY - 0.45, bridgeZ, bridgeHalfSpan * 2, 0.9, bridgeW + 0.8);
    addMesh(unitBox, asphaltMat, 0, bridgeDeckY + 0.04, bridgeZ, bridgeHalfSpan * 2, 0.12, bridgeW - 0.6, false, true);
    addMesh(unitBox, whiteSteelMat, 0, bridgeDeckY + 0.42, bridgeZ - bridgeW * 0.5, bridgeHalfSpan * 2, 0.72, 0.38);
    addMesh(unitBox, whiteSteelMat, 0, bridgeDeckY + 0.42, bridgeZ + bridgeW * 0.5, bridgeHalfSpan * 2, 0.72, 0.38);
    // Double yellow centerline on bridge
    addMesh(unitBox, yellowLineMat, 0, bridgeDeckY + 0.12, bridgeZ - 0.14, bridgeHalfSpan * 2, 0.03, 0.14, false, false);
    addMesh(unitBox, yellowLineMat, 0, bridgeDeckY + 0.12, bridgeZ + 0.14, bridgeHalfSpan * 2, 0.03, 0.14, false, false);

    // Coastal concrete abutment piers at both ends + mid-span support columns
    for (const px of [-96, -70, 70, 96]) {
      addMesh(unitBox, seawallMat, px, bridgeDeckY * 0.5 - 0.6, bridgeZ, 2.2, bridgeDeckY + 1.2, bridgeW - 0.4);
    }

    // Twin iconic A-frame / diamond white steel pylons
    for (const pylonX of [-38, 38]) {
      // Water concrete footing
      addMesh(unitBox, seawallMat, pylonX, 0.15, bridgeZ, 4.4, 2.2, bridgeW + 3.2);

      // Slanted A-frame legs converging cleanly at y = 35
      const apex = new THREE.Vector3(pylonX, 35.5, bridgeZ);
      const footN = new THREE.Vector3(pylonX, 0.6, bridgeZ - bridgeW * 0.75);
      const footS = new THREE.Vector3(pylonX, 0.6, bridgeZ + bridgeW * 0.75);
      const legGeo = track(new THREE.BoxGeometry(1.15, 1, 1.05));
      for (const foot of [footN, footS]) {
        const leg = makeCableMesh(foot, apex, 1.0, whiteSteelMat, legGeo);
        leg.castShadow = true;
        leg.receiveShadow = true;
        root.add(leg);
      }
      // Crossbeam connecting pylon legs above the deck
      addMesh(unitBox, whiteSteelMat, pylonX, 23, bridgeZ, 1.1, 1.0, 5.2);
      addMesh(unitBox, whiteSteelMat, pylonX, 35.6, bridgeZ, 1.6, 0.9, 1.6);
      addBeacon(pylonX, 36.4, bridgeZ);

      // Fan of taut white steel stay cables stretching to both sides of the deck
      const cableOffsets = [6, 11, 16, 21, 26, 31];
      for (const dx of cableOffsets) {
        for (const side of [-1, 1]) {
          const anchorTop = new THREE.Vector3(
            pylonX,
            34.6 - (dx - 6) * 0.24,
            bridgeZ + side * 0.45
          );
          const anchorDeckL = new THREE.Vector3(pylonX - dx, bridgeDeckY + 0.4, bridgeZ + side * (bridgeW * 0.48));
          const anchorDeckR = new THREE.Vector3(pylonX + dx, bridgeDeckY + 0.4, bridgeZ + side * (bridgeW * 0.48));
          root.add(makeCableMesh(anchorTop, anchorDeckL, 0.08, cableMat, unitCylThin));
          root.add(makeCableMesh(anchorTop, anchorDeckR, 0.08, cableMat, unitCylThin));
        }
      }
    }
  };

  // --- 5. Marina Piers & Luxury Yachts ---
  const mooredYachts = [];
  const yachtHullMat = std({ color: 0xf8fafc, roughness: 0.25, metalness: 0.12 });
  const yachtTrimMat = std({ color: 0x1e3a5f, roughness: 0.2, metalness: 0.4 });
  const yachtGlassMat = std({ color: 0x1e293b, roughness: 0.1, metalness: 0.72 });
  const hullGeo = track(new THREE.BoxGeometry(1.5, 0.55, 4.4));
  const bowGeo = track(new THREE.ConeGeometry(0.95, 1.7, 4));
  bowGeo.rotateX(Math.PI / 2);
  bowGeo.rotateZ(Math.PI / 4);

  const createYacht = (scale = 1) => {
    const g = new THREE.Group();
    const hull = new THREE.Mesh(hullGeo, yachtHullMat);
    hull.position.y = 0.22;
    hull.castShadow = true;
    const stripe = new THREE.Mesh(unitBox, yachtTrimMat);
    stripe.scale.set(1.54, 0.14, 4.42);
    stripe.position.y = 0.34;
    const bow = new THREE.Mesh(bowGeo, yachtHullMat);
    bow.scale.set(0.95, 0.4, 1.0);
    bow.position.set(0, 0.22, 2.95);
    bow.castShadow = true;
    const cabin = new THREE.Mesh(unitBox, yachtHullMat);
    cabin.scale.set(1.12, 0.45, 2.3);
    cabin.position.set(0, 0.65, -0.35);
    cabin.castShadow = true;
    const win = new THREE.Mesh(unitBox, yachtGlassMat);
    win.scale.set(1.16, 0.22, 1.45);
    win.position.set(0, 0.69, -0.05);
    const upperDeck = new THREE.Mesh(unitBox, yachtHullMat);
    upperDeck.scale.set(0.84, 0.26, 1.2);
    upperDeck.position.set(0, 0.96, -0.65);
    g.add(hull, stripe, bow, cabin, win, upperDeck);
    g.scale.setScalar(scale);
    return g;
  };

  for (const pierX of [10, 34]) {
    addMesh(unitBox, pierWoodMat, pierX, 0.08, 53, 2.2, 0.24, 18.5, true, true);
    for (let pz = 46; pz <= 61; pz += 5) {
      addMesh(unitCyl, poleMat, pierX - 0.9, -0.35, pz, 0.16, 1.2, 0.16);
      addMesh(unitCyl, poleMat, pierX + 0.9, -0.35, pz, 0.16, 1.2, 0.16);
    }
    const moorings = [
      { ox: -3.2, z: 49, rotY: Math.PI / 2, sc: 0.95 },
      { ox: 3.2, z: 54, rotY: -Math.PI / 2, sc: 1.08 },
      { ox: -3.2, z: 58.5, rotY: Math.PI / 2, sc: 1.02 },
    ];
    for (const m of moorings) {
      const y = createYacht(m.sc);
      y.position.set(pierX + m.ox, -0.34, m.z);
      y.rotation.y = m.rotY;
      root.add(y);
      mooredYachts.push({ obj: y, phase: rng() * Math.PI * 2, baseY: -0.34 });
    }
  }

  // Cruising luxury yacht gliding east-west across open harbor between piers & bridge
  const cruisingYacht = createYacht(1.32);
  cruisingYacht.position.set(42, -0.33, 71);
  cruisingYacht.rotation.y = Math.PI / 2;
  root.add(cruisingYacht);

  // --- 6. Build Hero Landmarks & Bridge ---
  buildBurjSpire(0, -20);
  buildOneWTC(20, -20);
  buildTwistingTower(20, 20);
  buildArtDecoTower(-40, 0);
  buildTwinTowersWithSkybridge(40, -20, 0);
  buildSailIsland(-32, 62);
  buildCableStayedBridge();

  // --- 7. Remaining City Blocks, Central Oasis Park & Luxury Waterfront Towers ---
  const heroBlocks = new Set(['0,-1', '1,-1', '1,1', '-2,0', '2,-1', '2,0']);
  const parkBlocks = new Set(['0,0', '-1,0', '-3,1', '3,-2']);

  const sidewalkGeo = track(new THREE.BoxGeometry(blockSize, 0.25, blockSize));
  const treePositions = [];
  const palmPositions = [];
  const addTree = (x, z, scale) => treePositions.push({ x, z, scale });
  const addPalm = (x, z, scale, rotY = rng() * Math.PI * 2) => palmPositions.push({ x, z, scale, rotY });

  // Palm-lined waterfront promenade
  for (let px = -76; px <= 76; px += 9.5) {
    if (Math.abs(px + 32) < 5.5) continue; // Keep causeway entrance clear
    addPalm(px, 37.5, 0.92 + rng() * 0.26);
  }
  // Palm ring on offshore sail island
  for (let i = 0; i < 9; i += 1) {
    const a = (i / 9) * Math.PI * 2;
    const ix = -32 + Math.cos(a) * 8.6;
    const iz = 62 + Math.sin(a) * 8.6;
    if (Math.abs(ix + 32) < 2.8 && iz < 56) continue;
    addPalm(ix, iz, 0.8 + rng() * 0.24);
  }

  const addParkContents = (cx, cz, isMain) => {
    addMesh(
      track(new THREE.BoxGeometry(blockSize - 1.4, 0.14, blockSize - 1.4)),
      grassMat,
      cx,
      0.32,
      cz,
      1,
      1,
      1,
      false,
      true
    );
    addMesh(unitBox, pathMat, cx, 0.4, cz, blockSize - 1.4, 0.04, 1.5, false, true);
    addMesh(unitBox, pathMat, cx, 0.4, cz, 1.5, 0.04, blockSize - 1.4, false, true);

    if (isMain) {
      // Fountain plaza in east central park block (0, 0)
      addMesh(unitCyl, seawallMat, cx, 0.5, cz, 3.6, 0.36, 3.6);
      addMesh(unitCyl, poolMat, cx, 0.62, cz, 3.15, 0.2, 3.15, false, true);
      addMesh(unitCyl, seawallMat, cx, 1.25, cz, 0.34, 1.5, 0.34);
      addMesh(unitCyl, seawallMat, cx, 2.0, cz, 1.15, 0.18, 1.15);
      addMesh(unitCyl, poolMat, cx, 2.1, cz, 0.96, 0.06, 0.96, false, false);
    } else if (cx === -20 && cz === 0) {
      // Reflecting lagoon in west central park block (-1, 0)
      addMesh(unitCyl, seawallMat, cx, 0.38, cz, 3.8, 0.16, 2.8, false, true);
      addMesh(unitCyl, poolMat, cx, 0.44, cz, 3.45, 0.06, 2.45, false, true);
    }

    const corners = [
      [-5.1, -5.1], [5.1, -5.1], [-5.1, 5.1], [5.1, 5.1],
      [-5.1, -2.0], [5.1, 2.0], [-2.0, 5.1], [2.0, -5.1],
    ];
    for (const [ox, oz] of corners) {
      addTree(cx + ox + (rng() - 0.5) * 0.6, cz + oz + (rng() - 0.5) * 0.6, 0.85 + rng() * 0.42);
    }
  };

  const downtownFacades = ['glassAzure', 'glassSteel', 'glassChampagne', 'glassEmerald', 'burjSilver', 'modernWhite'];
  const midtownFacades = ['modernWhite', 'artDecoLimestone', 'glassSteel', 'nycBrick', 'glassChampagne'];
  const pick = (arr) => arr[Math.floor(rng() * arr.length)];

  for (let gx = gridMinX; gx <= gridMaxX; gx += 1) {
    for (let gz = gridMinZ; gz <= gridMaxZ; gz += 1) {
      const cx = gx * pitch;
      const cz = gz * pitch;
      const pad = new THREE.Mesh(sidewalkGeo, sidewalkMat);
      pad.position.set(cx, 0.125, cz);
      pad.receiveShadow = true;
      root.add(pad);

      const key = `${gx},${gz}`;
      if (heroBlocks.has(key)) continue;
      if (parkBlocks.has(key)) {
        addParkContents(cx, cz, gx === 0 && gz === 0);
        continue;
      }

      const distCore = Math.hypot(gx, gz + 0.5);
      const isDowntown = distCore <= 2.2 || gz === 1;
      const baseY = 0.25;

      const lots = isDowntown
        ? rng() < 0.42
          ? [{ ox: 0, oz: 0, w: 9.8, d: 9.8 }]
          : [
              { ox: -3.2, oz: -2.9, w: 5.5, d: 5.6 },
              { ox: 3.1, oz: 2.8, w: 5.6, d: 5.5 },
              { ox: 3.2, oz: -3.2, w: 4.5, d: 4.2 },
            ]
        : [
            { ox: -3.3, oz: -3.0, w: 5.4, d: 5.4 },
            { ox: 3.2, oz: -3.0, w: 5.2, d: 5.4 },
            { ox: -0.1, oz: 3.2, w: 10.2, d: 4.8 },
          ];

      for (const lot of lots) {
        const bx = cx + lot.ox;
        const bz = cz + lot.oz;
        const w = lot.w * (0.88 + rng() * 0.12);
        const d = lot.d * (0.88 + rng() * 0.12);

        if (isDowntown) {
          const H = 18 + rng() * 28;
          const fac = pick(downtownFacades);
          const podTop = addFacadeBlock(bx, baseY, bz, w, 3.2, d, 'podiumGlass', roofMat);
          const style = rng();
          if (style < 0.24) {
            const r = Math.min(w, d) * 0.4;
            const tTop = addFacadeCylinder(bx, podTop, bz, r, r, H, fac, 24);
            addRooftopDetails(bx, tTop, bz, r * 1.15, r * 1.15);
          } else if (style < 0.62) {
            let tTop = addFacadeBlock(bx, podTop, bz, w * 0.84, H * 0.66, d * 0.84, fac);
            // Luxury setback terrace pool!
            if (rng() < 0.55) {
              addMesh(unitBox, poolMat, bx, tTop + 0.04, bz + d * 0.34, w * 0.52, 0.08, 1.3, false, true);
            }
            tTop = addFacadeBlock(bx, tTop, bz, w * 0.64, H * 0.34, d * 0.64, fac);
            if (rng() < 0.3 && Math.min(w, d) * 0.64 > 3.2) {
              addMesh(unitCyl, helipadMat, bx, tTop + 0.05, bz, 1.45, 0.1, 1.45, false, true);
            } else {
              addRooftopDetails(bx, tTop, bz, w * 0.6, d * 0.6);
            }
          } else {
            const tTop = addFacadeBlock(bx, podTop, bz, w * 0.86, H, d * 0.86, fac);
            addFacadeBlock(bx, tTop, bz, w * 0.68, 2.0, d * 0.68, 'burjSilver');
          }
        } else {
          const H = 8 + rng() * 14;
          const fac = pick(midtownFacades);
          const tTop = addFacadeBlock(bx, baseY, bz, w, H, d, fac);
          addRooftopDetails(bx, tTop, bz, w, d);
        }
      }

      // Street trees along block edges
      const edge = blockSize * 0.5 - 0.8;
      for (let s = -edge + 1.5; s <= edge - 1.5; s += 4.2) {
        if (rng() < 0.45) addTree(cx + s, cz - edge, 0.68 + rng() * 0.28);
        if (rng() < 0.45) addTree(cx + s, cz + edge, 0.68 + rng() * 0.28);
      }
    }
  }

  // --- 8. Boulevard Markings: Double Yellow Centerlines, Dashes, Crosswalks & Streetlights ---
  const dummy = new THREE.Object3D();
  const dashPositions = [];
  const yellowPositions = [];
  const lampPositions = [];
  const stripePositions = [];

  for (let i = gridMinX; i <= gridMaxX + 1; i += 1) {
    const roadX = (i - 0.5) * pitch;
    for (let z = -70; z <= 30; z += 4.0) {
      const mod = Math.abs(((z + 10) % pitch) + pitch) % pitch;
      if (mod < 3.6 || mod > pitch - 3.6) continue;
      yellowPositions.push({ x: roadX - 0.14, z, rotY: 0 });
      yellowPositions.push({ x: roadX + 0.14, z, rotY: 0 });
      dashPositions.push({ x: roadX - 1.35, z, rotY: 0 });
      dashPositions.push({ x: roadX + 1.35, z, rotY: 0 });
    }
    if (Math.abs(roadX) <= 52) {
      for (let z = -64; z <= 26; z += 20) {
        lampPositions.push({ x: roadX - 2.85, z });
      }
    }
  }

  for (let j = gridMinZ; j <= gridMaxZ + 1; j += 1) {
    const roadZ = (j - 0.5) * pitch;
    for (let x = -70; x <= 70; x += 4.0) {
      const mod = Math.abs(((x + 10) % pitch) + pitch) % pitch;
      if (mod < 3.6 || mod > pitch - 3.6) continue;
      yellowPositions.push({ x, z: roadZ - 0.14, rotY: Math.PI / 2 });
      yellowPositions.push({ x, z: roadZ + 0.14, rotY: Math.PI / 2 });
    }
    for (let i = gridMinX; i <= gridMaxX + 1; i += 1) {
      const ix = (i - 0.5) * pitch;
      for (let s = -1.8; s <= 1.85; s += 0.72) {
        stripePositions.push({ x: ix + s, z: roadZ - 3.3, rotY: 0 });
        stripePositions.push({ x: ix + s, z: roadZ + 3.3, rotY: 0 });
        stripePositions.push({ x: ix - 3.3, z: roadZ + s, rotY: Math.PI / 2 });
        stripePositions.push({ x: ix + 3.3, z: roadZ + s, rotY: Math.PI / 2 });
      }
    }
  }

  const dashGeo = track(new THREE.BoxGeometry(0.11, 0.02, 1.8));
  const yellowGeo = track(new THREE.BoxGeometry(0.11, 0.02, 3.8));
  const stripeGeo = track(new THREE.BoxGeometry(0.34, 0.02, 1.45));

  const placeInstances = (geo, mat, list, y) => {
    if (list.length === 0) return;
    const inst = new THREE.InstancedMesh(geo, mat, list.length);
    list.forEach((p, idx) => {
      dummy.position.set(p.x, y, p.z);
      dummy.rotation.set(0, p.rotY || 0, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      inst.setMatrixAt(idx, dummy.matrix);
    });
    inst.instanceMatrix.needsUpdate = true;
    inst.receiveShadow = true;
    root.add(inst);
  };

  placeInstances(yellowGeo, yellowLineMat, yellowPositions, 0.032);
  placeInstances(dashGeo, whiteLineMat, dashPositions, 0.032);
  placeInstances(stripeGeo, whiteLineMat, stripePositions, 0.034);

  // Sleek streetlights
  if (lampPositions.length > 0) {
    const poleGeo = track(new THREE.CylinderGeometry(0.06, 0.085, 3.4, 6));
    const headGeo = track(new THREE.BoxGeometry(0.24, 0.12, 0.56));
    const poleInst = new THREE.InstancedMesh(poleGeo, poleMat, lampPositions.length);
    const headInst = new THREE.InstancedMesh(headGeo, lampHeadMat, lampPositions.length);
    lampPositions.forEach((lp, idx) => {
      dummy.position.set(lp.x, 1.95, lp.z);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      poleInst.setMatrixAt(idx, dummy.matrix);

      dummy.position.set(lp.x, 3.65, lp.z);
      dummy.updateMatrix();
      headInst.setMatrixAt(idx, dummy.matrix);
    });
    poleInst.instanceMatrix.needsUpdate = true;
    headInst.instanceMatrix.needsUpdate = true;
    poleInst.castShadow = true;
    root.add(poleInst, headInst);
  }

  // --- 9. Park Trees & Waterfront Palm Trees ---
  if (treePositions.length > 0) {
    const trunkGeo = track(new THREE.CylinderGeometry(0.11, 0.17, 1.25, 6));
    const crownGeo = track(new THREE.IcosahedronGeometry(1, 1));
    const trunkInst = new THREE.InstancedMesh(trunkGeo, trunkMat, treePositions.length);
    const crownInst = new THREE.InstancedMesh(crownGeo, foliageMat, treePositions.length);
    trunkInst.castShadow = true;
    crownInst.castShadow = true;
    crownInst.receiveShadow = true;

    const greens = [0x4c8a3f, 0x5f9a4a, 0x72a854, 0x629944, 0x82b45d].map((h) => new THREE.Color(h));
    treePositions.forEach((t, idx) => {
      dummy.position.set(t.x, 0.28 + 0.6 * t.scale, t.z);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.setScalar(t.scale);
      dummy.updateMatrix();
      trunkInst.setMatrixAt(idx, dummy.matrix);

      dummy.position.set(t.x, 0.28 + 1.8 * t.scale, t.z);
      dummy.rotation.set(rng() * 0.35, rng() * Math.PI, 0);
      dummy.scale.set(t.scale * 1.05, t.scale * (0.95 + rng() * 0.3), t.scale * 1.05);
      dummy.updateMatrix();
      crownInst.setMatrixAt(idx, dummy.matrix);
      crownInst.setColorAt(idx, greens[Math.floor(rng() * greens.length)]);
    });
    trunkInst.instanceMatrix.needsUpdate = true;
    crownInst.instanceMatrix.needsUpdate = true;
    if (crownInst.instanceColor) crownInst.instanceColor.needsUpdate = true;
    root.add(trunkInst, crownInst);
  }

  // Palm trees built from slim curved segments + arched frond blades
  const frondGeo = track(new THREE.ConeGeometry(0.45, 2.35, 3));
  frondGeo.scale(1, 1, 0.14);
  frondGeo.rotateX(Math.PI * 0.39);
  frondGeo.translate(0, 0, 1.05);
  const palmSegGeo = track(new THREE.CylinderGeometry(0.11, 0.16, 4.2, 6));
  palmSegGeo.translate(0, 2.1, 0);

  for (const p of palmPositions) {
    const pg = new THREE.Group();
    pg.position.set(p.x, p.z > 48 ? 0.45 : 0.28, p.z);
    pg.rotation.y = p.rotY;
    pg.scale.setScalar(p.scale);

    const trunk = new THREE.Mesh(palmSegGeo, palmTrunkMat);
    trunk.rotation.z = 0.1;
    trunk.castShadow = true;
    pg.add(trunk);

    const crownTop = new THREE.Group();
    crownTop.position.set(-0.42, 4.15, 0);
    for (let f = 0; f < 6; f += 1) {
      const frond = new THREE.Mesh(frondGeo, palmFrondMat);
      frond.rotation.y = (f / 6) * Math.PI * 2;
      frond.rotation.x = 0.18 + (f % 2) * 0.12;
      frond.castShadow = true;
      crownTop.add(frond);
    }
    pg.add(crownTop);
    root.add(pg);
  }

  // --- 10. Animated Traffic (Cars + NYC Yellow Cabs + Buses) & Bridge Traffic ---
  const carBodyGeo = track(new THREE.BoxGeometry(0.92, 0.38, 1.98));
  const carCabinGeo = track(new THREE.BoxGeometry(0.8, 0.32, 1.02));
  const busBodyGeo = track(new THREE.BoxGeometry(1.12, 0.96, 3.8));
  const carGlassMat = std({ color: 0x223040, roughness: 0.12, metalness: 0.72 });
  const cabYellowMat = std({ color: 0xfacc15, roughness: 0.32, metalness: 0.35 });
  const carMats = [
    0xf5f5f2, 0xd93a3a, 0x2563eb, 0xb8bec5, 0x1f242c, 0x16a34a,
  ].map((c) => std({ color: c, roughness: 0.32, metalness: 0.5 }));
  const busMat = std({ color: 0xf1f5f9, roughness: 0.4, metalness: 0.25 });

  const makeVehicle = (type) => {
    const g = new THREE.Group();
    if (type === 'bus') {
      const body = new THREE.Mesh(busBodyGeo, busMat);
      body.position.y = 0.58;
      body.castShadow = true;
      const win = new THREE.Mesh(unitBox, carGlassMat);
      win.scale.set(1.16, 0.34, 3.35);
      win.position.y = 0.74;
      g.add(body, win);
    } else {
      const mat = type === 'cab' ? cabYellowMat : pick(carMats);
      const body = new THREE.Mesh(carBodyGeo, mat);
      body.position.y = 0.32;
      body.castShadow = true;
      const cabin = new THREE.Mesh(carCabinGeo, carGlassMat);
      cabin.position.set(0, 0.66, -0.1);
      cabin.castShadow = true;
      g.add(body, cabin);
    }
    return g;
  };

  const vehicles = [];
  const avenueCoords = [-50, -30, -10, 10, 30, 50];
  avenueCoords.forEach((coord) => {
    for (let k = 0; k < 4; k += 1) {
      const dir = k % 2 === 0 ? 1 : -1;
      const type = rng() < 0.28 ? 'cab' : rng() < 0.14 ? 'bus' : 'car';
      const v = makeVehicle(type);
      v.position.set(coord + dir * 1.15, 0.04, -68 + rng() * 96);
      v.rotation.y = dir > 0 ? 0 : Math.PI;
      root.add(v);
      vehicles.push({ obj: v, axis: 'z', min: -68, max: 28, dir, speed: type === 'bus' ? 5.5 : 7 + rng() * 5 });
    }
  });

  // East-West boulevard traffic including waterfront road (z = 30)
  for (const roadZ of [-30, -10, 10, 30]) {
    for (let k = 0; k < 5; k += 1) {
      const dir = k % 2 === 0 ? 1 : -1;
      const type = rng() < 0.3 ? 'cab' : 'car';
      const v = makeVehicle(type);
      v.position.set(-68 + rng() * 136, 0.04, roadZ - dir * 1.15);
      v.rotation.y = dir > 0 ? Math.PI / 2 : -Math.PI / 2;
      root.add(v);
      vehicles.push({ obj: v, axis: 'x', min: -68, max: 68, dir, speed: 7 + rng() * 5.5 });
    }
  }

  // Animated cars gliding across the cable-stayed bridge deck
  for (let k = 0; k < 10; k += 1) {
    const dir = k % 2 === 0 ? 1 : -1;
    const type = rng() < 0.32 ? 'cab' : 'car';
    const v = makeVehicle(type);
    v.position.set(-98 + rng() * 196, bridgeDeckY + 0.12, bridgeZ - dir * 1.25);
    v.rotation.y = dir > 0 ? Math.PI / 2 : -Math.PI / 2;
    root.add(v);
    vehicles.push({ obj: v, axis: 'x', min: -98, max: 98, dir, speed: 9.5 + rng() * 5 });
  }

  // --- 11. Circling Skyline Helicopter ---
  const heli = new THREE.Group();
  const heliBody = new THREE.Mesh(unitBox, whiteSteelMat);
  heliBody.scale.set(0.85, 0.68, 2.1);
  const heliNose = new THREE.Mesh(track(new THREE.SphereGeometry(0.45, 10, 8)), carGlassMat);
  heliNose.position.set(0, 0.02, 0.92);
  const heliTail = new THREE.Mesh(unitBox, whiteSteelMat);
  heliTail.scale.set(0.22, 0.22, 2.2);
  heliTail.position.set(0, 0.12, -1.9);
  const heliRotor = new THREE.Mesh(unitBox, poleMat);
  heliRotor.scale.set(3.8, 0.05, 0.18);
  heliRotor.position.set(0, 0.56, 0);
  const heliRotor2 = new THREE.Mesh(unitBox, poleMat);
  heliRotor2.scale.set(0.18, 0.05, 3.8);
  heliRotor2.position.set(0, 0.56, 0);
  const rotorGroup = new THREE.Group();
  rotorGroup.add(heliRotor, heliRotor2);
  heli.add(heliBody, heliNose, heliTail, rotorGroup);
  heli.position.set(52, 74, 0);
  root.add(heli);

  // --- 12. Soft Horizon Clouds ---
  const cloudRoot = new THREE.Group();
  const cloudGeo = track(new THREE.IcosahedronGeometry(1, 2));
  const cloudMat = std({
    color: 0xffffff,
    roughness: 1,
    emissive: 0xe6eff8,
    emissiveIntensity: 0.42,
    fog: false,
  });
  for (let c = 0; c < 14; c += 1) {
    const angle = (c / 14) * Math.PI * 2 + rng() * 0.35;
    const radius = 230 + rng() * 125;
    const cluster = new THREE.Group();
    cluster.position.set(Math.cos(angle) * radius, 88 + rng() * 44, Math.sin(angle) * radius);
    const puffs = 4 + Math.floor(rng() * 4);
    for (let p = 0; p < puffs; p += 1) {
      const puff = new THREE.Mesh(cloudGeo, cloudMat);
      const s = 7 + rng() * 8;
      puff.position.set((rng() - 0.5) * 26, (rng() - 0.3) * 4.5, (rng() - 0.5) * 12);
      puff.scale.set(s * 1.45, s * 0.65, s);
      cluster.add(puff);
    }
    cloudRoot.add(cluster);
  }
  root.add(cloudRoot);

  let elapsed = 0;

  return {
    root,
    bounds: SCENE_CONFIG.cityBounds,
    update(dt) {
      elapsed += dt;

      // Scroll harbor water ripples smoothly
      waterBump.offset.x += dt * 0.028;
      waterBump.offset.y += dt * 0.016;

      // Bob moored luxury yachts gently on waves
      for (const y of mooredYachts) {
        y.obj.position.y = y.baseY + Math.sin(elapsed * 1.4 + y.phase) * 0.06;
        y.obj.rotation.x = Math.sin(elapsed * 1.1 + y.phase) * 0.015;
      }

      // Glide cruising yacht east-west across open harbor
      cruisingYacht.position.x += dt * 4.2;
      if (cruisingYacht.position.x > 88) cruisingYacht.position.x = 6;
      cruisingYacht.position.y = -0.33 + Math.sin(elapsed * 1.6) * 0.05;

      // Advance city & bridge vehicles
      for (const v of vehicles) {
        const p = v.obj.position;
        if (v.axis === 'z') {
          p.z += v.dir * v.speed * dt;
          if (p.z > v.max) p.z = v.min;
          if (p.z < v.min) p.z = v.max;
        } else {
          p.x += v.dir * v.speed * dt;
          if (p.x > v.max) p.x = v.min;
          if (p.x < v.min) p.x = v.max;
        }
      }

      // Orbit helicopter high above the skyline
      const hAngle = elapsed * 0.14;
      heli.position.set(Math.cos(hAngle) * 52, 74 + Math.sin(elapsed * 0.8) * 1.2, -6 + Math.sin(hAngle) * 44);
      heli.rotation.y = -hAngle;
      rotorGroup.rotation.y += dt * 22;

      // Drift horizon clouds slowly
      cloudRoot.rotation.y += dt * 0.0035;

      // Pulse aviation warning beacons on supertall spires
      for (const b of beacons) {
        const s = 0.72 + 0.42 * (0.5 + 0.5 * Math.sin(elapsed * 2.5 + b.phase));
        b.mesh.scale.setScalar(s);
      }
    },
    dispose() {
      for (const item of disposables) item.dispose?.();
    },
  };
}

// ---------------------------------------------------------------------------
// External GLB City
// ---------------------------------------------------------------------------

async function loadGLBCity(glbUrl, onProgress) {
  const loader = new GLTFLoader();
  const gltf = await loader.loadAsync(glbUrl, onProgress);
  const model = gltf.scene;

  const box = new THREE.Box3().setFromObject(model);
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const maxHorizontal = Math.max(size.x, size.z, 0.001);
  const targetSpan = 175;
  const scaleFactor = targetSpan / maxHorizontal;

  model.scale.setScalar(scaleFactor);
  model.position.set(
    -center.x * scaleFactor,
    -box.min.y * scaleFactor,
    -center.z * scaleFactor
  );

  model.traverse((child) => {
    if (child.isMesh) {
      child.castShadow = true;
      child.receiveShadow = true;
    }
  });

  const root = new THREE.Group();
  root.name = 'GLBCity';
  root.add(model);

  return {
    root,
    bounds: SCENE_CONFIG.cityBounds,
    update() {},
    dispose() {
      root.traverse((child) => {
        if (child.isMesh) {
          child.geometry?.dispose();
          if (Array.isArray(child.material)) {
            child.material.forEach((m) => m.dispose());
          } else {
            child.material?.dispose();
          }
        }
      });
    },
  };
}

/**
 * Main entry point used by app.js.
 * Sets up sunlit sky/reflections and loads either a .glb model or the procedural skyline.
 */
export async function loadCityScene(
  scene,
  { glbUrl = SCENE_CONFIG.cityGlbUrl, onProgress, renderer = null } = {}
) {
  const env = setupEnvironment(scene, renderer);

  const city = glbUrl ? await loadGLBCity(glbUrl, onProgress) : buildProceduralCity();

  scene.add(city.root);
  const cityDispose = city.dispose.bind(city);
  city.dispose = () => {
    cityDispose();
    env.dispose();
  };
  return city;
}
