// Old town / village walk-through (Lagos, Montesinho, ...: the site comes from data/scene.json). Local metres: X east, Y north, 0..SIZE. three.js: x = X - H, z = H - Y.
import * as THREE from "three";
import { MapControls } from "three/addons/controls/MapControls.js";
import { Sky } from "three/addons/objects/Sky.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

const $ = (id) => document.getElementById(id);
const MAX_ATLAS = 8; // street-photo atlases the wall shader can use
const EYE = 1.7, WALK = 3.2, RUN = 8, RADIUS = 0.35;

// ---------------------------------------------------------------- loading with progress
const parts = { terrain: [0, 6.0e5], scene: [0, 5.8e6], ortho: [0, 4.2e6] }; // expected sizes, for the bar
function showProgress() {
  const got = Object.values(parts).reduce((a, p) => a + p[0], 0);
  const all = Object.values(parts).reduce((a, p) => a + Math.max(p[0], p[1]), 0);
  $("prog").style.width = `${Math.min(100, (100 * got) / all).toFixed(1)}%`;
  $("status").textContent = `Loading the ${PLACE}… ${(got / 1e6).toFixed(1)} of ${(all / 1e6).toFixed(1)} MB`;
}
async function fetchBytes(url, key, tries = 3) {
  try { return await fetchOnce(url, key); }
  catch (err) { if (tries <= 1) throw err; parts[key][0] = 0; return fetchBytes(url, key, tries - 1); }
}
async function fetchOnce(url, key) {
  const res = await fetch(url, { cache: "no-cache" }); // always revalidate: data files keep their names between versions
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  const len = Number(res.headers.get("Content-Length")) || parts[key][1];
  parts[key][1] = len;
  const reader = res.body.getReader();
  const chunks = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    parts[key][0] += value.length;
    showProgress();
  }
  return new Blob(chunks);
}

// ---------------------------------------------------------------- renderer, scene, sky
const canvas = $("view");
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
renderer.setSize(innerWidth, innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.85;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(70, innerWidth / innerHeight, 0.1, 5000);
const sky = new Sky();
sky.scale.setScalar(4500);
sky.material.uniforms.turbidity.value = 4;
sky.material.uniforms.rayleigh.value = 1.2;
sky.material.uniforms.mieCoefficient.value = 0.004;
sky.material.uniforms.mieDirectionalG.value = 0.8;
scene.add(sky);
const pmrem = new THREE.PMREMGenerator(renderer);
const skyScene = new THREE.Scene();
const skyForEnv = new Sky();
skyForEnv.scale.setScalar(4500);
for (const k of ["turbidity", "rayleigh", "mieCoefficient", "mieDirectionalG"])
  skyForEnv.material.uniforms[k].value = sky.material.uniforms[k].value;
skyScene.add(skyForEnv);
let envRT = null;

const sun = new THREE.DirectionalLight(0xfff1dc, 3.2);
sun.castShadow = true;
sun.shadow.mapSize.set(4096, 4096);
Object.assign(sun.shadow.camera, { left: -140, right: 140, top: 140, bottom: -140, near: 1, far: 1500 });
sun.shadow.bias = -0.0008;
sun.shadow.normalBias = 0.12;
scene.add(sun, sun.target);
const hemi = new THREE.HemisphereLight(0xcfe3ff, 0xb59c7a, 0.55);
scene.add(hemi);
scene.fog = new THREE.Fog(0xd3dde6, 300, 2200);
const sunDir = new THREE.Vector3();

function setSun(hour) {
  // Lagos (37.1 N) in summer: sunrise ~6:30 in the east-north-east, noon altitude ~73 deg
  const t = (hour - 6.5) / 13.5;
  const elev = Math.max(2, 73 * Math.sin(Math.PI * t));
  const azim = 70 + 220 * t; // degrees clockwise from north
  const phi = THREE.MathUtils.degToRad(90 - elev), theta = THREE.MathUtils.degToRad(azim);
  sunDir.set(Math.sin(phi) * Math.sin(theta), Math.cos(phi), -Math.sin(phi) * Math.cos(theta));
  sky.material.uniforms.sunPosition.value.copy(sunDir);
  skyForEnv.material.uniforms.sunPosition.value.copy(sunDir);
  const low = 1 - Math.min(1, elev / 25);
  sun.color.setRGB(1, 0.93 - 0.25 * low, 0.84 - 0.42 * low);
  sun.intensity = 1.2 + 2.2 * Math.min(1, elev / 30);
  hemi.intensity = 0.25 + 0.35 * Math.min(1, elev / 30);
  if (envRT) envRT.dispose();
  envRT = pmrem.fromScene(skyScene);
  scene.environment = envRT.texture;
  scene.environmentIntensity = 0.55;
  hemi.userData.base = null;
  $("sunv").textContent = `${String(Math.floor(hour)).padStart(2, "0")}:${String(Math.round((hour % 1) * 60)).padStart(2, "0")}`;
}

// ---------------------------------------------------------------- shared GLSL
const GLSL_NOISE = /* glsl */ `
float h21(vec2 p){ p = fract(p*vec2(123.34,456.21)); p += dot(p,p+45.32); return fract(p.x*p.y); }
float vnoise(vec2 p){ vec2 i=floor(p), f=fract(p); vec2 u=f*f*(3.0-2.0*f);
  return mix(mix(h21(i),h21(i+vec2(1,0)),u.x), mix(h21(i+vec2(0,1)),h21(i+vec2(1,1)),u.x), u.y); }
vec3 lin(vec3 c){ return pow(c, vec3(2.2)); }
// nearest and second-nearest cell distance and a random id of the nearest cell (rubble stones, setts)
vec3 cells(vec2 p){ vec2 i=floor(p), f=fract(p); float d1=8.0, d2=8.0, id=0.0;
  for(int y=-1;y<=1;y++) for(int x=-1;x<=1;x++){ vec2 o=vec2(x,y); vec2 c=o+vec2(h21(i+o),h21(i+o+17.0))*0.8+0.1;
    float d=length(c-f); if(d<d1){d2=d1;d1=d;id=h21(i+o+3.7);} else if(d<d2) d2=d; }
  return vec3(d1,d2,id); }
`;

// what the ground is at a point (metres, x east, y north): cover weights from the maps made by
// ground_and_trees.py, with ragged, natural borders. Shared by the terrain and by the grass on it.
const GLSL_COVER = /* glsl */ `
uniform sampler2D uGMask, uGMask2;
struct Cover { float dry, lush, bare, litter, gravel, scrub; };
Cover coverAt(vec2 wp){
  float n1 = vnoise(wp*0.55), n2 = vnoise(wp*2.1 + 9.0), n3 = vnoise(wp*6.7 + 31.0);
  vec2 jit = (vec2(vnoise(wp*0.9), vnoise(wp*0.9 + 17.3)) - 0.5) * 2.2;
  vec2 uv = (wp + jit) / uSize;
  vec3 a = textureLod(uGMask, uv, 0.0).rgb; vec2 b = textureLod(uGMask2, uv, 0.0).rg;
  float n = (0.5*n1 + 0.3*n2 + 0.2*n3 - 0.5) * 0.9;
  Cover c;
  c.lush = smoothstep(0.28, 0.72, a.r + n);    c.scrub = smoothstep(0.28, 0.72, a.g - n);
  c.litter = smoothstep(0.25, 0.80, a.b + n);  c.gravel = smoothstep(0.30, 0.70, b.r - n);
  c.bare = smoothstep(0.30, 0.75, b.g + 0.8*n + 0.35*smoothstep(0.62, 0.8, vnoise(wp*0.21 + 5.0)));  // worn spots in the dry grass
  c.scrub *= 1.0 - 0.7*c.litter;
  c.lush = max(c.lush, 0.45*c.litter*smoothstep(0.45, 0.7, vnoise(wp*0.33 + 40.0)));    // grass comes through the leaves
  float s = c.lush + c.scrub + c.litter + c.gravel + c.bare;
  if (s > 1.0) { c.lush /= s; c.scrub /= s; c.litter /= s; c.gravel /= s; c.bare /= s; s = 1.0; }
  c.dry = 1.0 - s;
  return c; }
// real colours of the covers (sRGB), as the village's photos show them
const vec3 C_DRY = vec3(0.56,0.47,0.30), C_LUSH = vec3(0.31,0.36,0.17), C_BARE = vec3(0.45,0.37,0.27),
           C_LITTER = vec3(0.37,0.31,0.20), C_GRAVEL = vec3(0.50,0.45,0.36), C_SCRUB = vec3(0.37,0.36,0.21);
`;

// ---------------------------------------------------------------- world build
let SIZE, N, H, heights, blocked, BLK;
// site style from scene.json: "lagos" (whitewash, barrel tiles, sea) or "stone" (mountain village:
// granite and schist rubble walls, slate roofs, cobbled and earth lanes, no sea)
let STONE = false;
const PLACE = document.body.dataset.place || "town";   // word used in the status messages
const STONE_DEF = () => (STONE ? "#define STONE 1\n" : "");
// finer ground (0.25 m) where terrace walls stand, in its own rotated grid (scene.json meta.terraces)
let fine = null;
function digUnderFloors() {         // the same digging in the main terrain, for buildings away from the finer ground
  const st = SIZE / (N - 1);
  for (const lm of insides) {
    const j0 = Math.round(lm.origin[0] / st), i0 = Math.round(lm.origin[1] / st), R = Math.ceil(25 / st);
    for (let i = Math.max(0, i0 - R); i <= Math.min(N - 1, i0 + R); i++)
      for (let j = Math.max(0, j0 - R); j <= Math.min(N - 1, j0 + R); j++) {
        const [x, y] = localXY(lm, j * st, i * st);
        if (lm.inside.dug.some(([a, b, c, d]) => x > a && x < c && y > b && y < d)) heights[i * N + j] = Math.min(heights[i * N + j], lm.z0 - 0.5);
      }
  }
}
function setFine(t) {
  if (!t) return;
  const [ox, oy] = t.origin, h = Float32Array.from(t.h_cm, (v) => v / 100 + t.z0);
  fine = { ...t, h, uv: (X, Y) => [((X - ox) * t.x_axis[0] + (Y - oy) * t.x_axis[1] - t.x0) / t.step, ((X - ox) * t.y_axis[0] + (Y - oy) * t.y_axis[1] - t.y0) / t.step],
    xy: (u, v) => { const a = t.x0 + u * t.step, b = t.y0 + v * t.step; return [ox + a * t.x_axis[0] + b * t.y_axis[0], oy + a * t.x_axis[1] + b * t.y_axis[1]]; } };
  for (const lm of insides)            // the real ground is dug away under the floors (inside.dug: rectangles within the walls)
    for (let k = 0; k < h.length; k++) {
      const [x, y] = localXY(lm, ...fine.xy(k % t.nx, Math.floor(k / t.nx)));
      if (lm.inside.dug.some(([a, b, c, d]) => x > a && x < c && y > b && y < d)) h[k] = Math.min(h[k], lm.z0 - 0.5);
    }
}
const fineCut = (k) => {            // true where a cell crosses a terrace wall: no ground is drawn there
  const { h, zone: z, nx } = fine, c = [k, k + 1, k + nx, k + nx + 1], v = c.map((i) => h[i]);
  return c.some((i) => z[i] !== z[k]) && Math.max(...v) - Math.min(...v) > 0.6;
};
function fineAt(X, Y) {
  const [u, v] = fine.uv(X, Y), { nx, ny, h } = fine;
  if (!(u >= 0 && v >= 0 && u < nx - 1 && v < ny - 1)) return null;
  const i = Math.floor(u), j = Math.floor(v), a = u - i, b = v - j, k = j * nx + i;
  if (fineCut(k)) return h[k + (a > 0.5 ? 1 : 0) + (b > 0.5 ? nx : 0)];
  return (h[k] * (1 - a) + h[k + 1] * a) * (1 - b) + (h[k + nx] * (1 - a) + h[k + nx + 1] * a) * b;
}
function buildFine(material) {      // draw it, and sink the coarse ground under it
  const { nx, ny, h, xy } = fine, pos = [], uv = [], idx = [];
  for (let j = 0, k = 0; j < ny; j++)
    for (let i = 0; i < nx; i++, k++) {
      const [X, Y] = xy(i, j);
      pos.push(X - H, h[k] + 0.012, H - Y); uv.push(X / SIZE, Y / SIZE);
      if (i < nx - 1 && j < ny - 1 && !fineCut(k)) idx.push(k, k + 1, k + nx, k + 1, k + nx + 1, k + nx);
    }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  const m = new THREE.Mesh(g, material);
  m.receiveShadow = true;
  return m;
}
function sinkUnderFine() {
  const { nx, ny, step, uv } = fine, m = 1.45 / step;
  const c = [[0, 0], [nx, 0], [0, ny], [nx, ny]].map(([i, j]) => fine.xy(i, j)), r = (k, f) => f(...c.map((p) => p[k]));
  for (let Y = Math.floor(r(1, Math.min)); Y <= r(1, Math.max); Y++)
    for (let X = Math.floor(r(0, Math.min)); X <= r(0, Math.max); X++) {
      const [u, v] = uv(X, Y);
      if (u > m && v > m && u < nx - 1 - m && v < ny - 1 - m) heights[Y * N + X] -= 6;
      else { const f = fineAt(X, Y); if (f !== null) heights[Y * N + X] = Math.min(heights[Y * N + X], f - 0.05); }
    }
}
// buildings you can walk into (landmark "inside" in site.json): floors [x0, y0, x1, y1, height] in the building's own frame
let insides = [];
const localXY = (lm, X, Y) => { const a = X - lm.origin[0], b = Y - lm.origin[1]; return [a * lm.x_axis[0] + b * lm.x_axis[1], a * lm.y_axis[0] + b * lm.y_axis[1]]; };
const modelXY = (lm, x, y) => [lm.origin[0] + x * lm.x_axis[0] + y * lm.y_axis[0], lm.origin[1] + x * lm.x_axis[1] + y * lm.y_axis[1]];
function floorAt(X, Y) {
  for (const lm of insides) {
    if (Math.abs(X - lm.origin[0]) > 40 || Math.abs(Y - lm.origin[1]) > 40) continue;
    const [x, y] = localXY(lm, X, Y);
    for (const [a, b, c, d, z] of lm.inside.floors) if (x >= a && x <= c && y >= b && y <= d) return lm.z0 + z;
  }
  return null;
}
const hAt = (X, Y) => {
  if (insides.length) { const z = floorAt(X, Y); if (z !== null) return z; }
  const f = fine && fineAt(X, Y);
  if (f !== null) return f;
  const j = THREE.MathUtils.clamp(X, 0, SIZE - 0.001), i = THREE.MathUtils.clamp(Y, 0, SIZE - 0.001);
  const j0 = Math.floor(j), i0 = Math.floor(i), fj = j - j0, fi = i - i0, k = i0 * N + j0;
  return (heights[k] * (1 - fj) + heights[k + 1] * fj) * (1 - fi) + (heights[k + N] * (1 - fj) + heights[k + N + 1] * fj) * fi;
};

function buildTerrain(orthoTex, streetTex, ground) {
  const pos = new Float32Array(N * N * 3), uv = new Float32Array(N * N * 2);
  for (let i = 0, k = 0; i < N; i++)
    for (let j = 0; j < N; j++, k++) {
      pos[3 * k] = j - H; pos[3 * k + 1] = heights[k]; pos[3 * k + 2] = H - i;
      uv[2 * k] = j / (N - 1); uv[2 * k + 1] = i / (N - 1);
    }
  const idx = new Uint32Array((N - 1) * (N - 1) * 6);
  for (let i = 0, t = 0; i < N - 1; i++)
    for (let j = 0; j < N - 1; j++) {
      const a = i * N + j, b = a + 1, c = a + N, d = c + 1;
      idx.set([a, b, c, b, d, c], t); t += 6;
    }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  g.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  g.computeVertexNormals();
  const mat = new THREE.MeshStandardMaterial({ map: orthoTex, roughness: 1.0, envMapIntensity: 0.6 });
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uStreet = { value: streetTex };
    if (STONE) sh.uniforms.uWall = { value: streetTex.userData.wall };
    sh.uniforms.uSize = { value: SIZE };
    let gdef = "";
    if (ground) {   // tiling ground textures blended by the LiDAR/photo ground-cover mask (ground_and_trees.py)
      gdef = "#define GROUND 1\n";
      sh.uniforms.uGMask = { value: ground.mask };
      sh.uniforms.uGMask2 = { value: ground.mask2 };
      sh.uniforms.uGA = { value: ground.tex };
      sh.uniforms.uGNA = { value: ground.nor };
      sh.uniforms.uGM = { value: GROUND_KINDS.map((k) => new THREE.Vector4(...ground.desc[k].mean_linear, ground.desc[k].size_m)) };
      sh.vertexShader = sh.vertexShader.replace("void main() {", "varying float vUp; varying vec3 vWN;\nvoid main() {\n  vUp = normal.y; vWN = normal;");
    }
    sh.fragmentShader = sh.fragmentShader
      .replace("void main() {", `${STONE_DEF()}${gdef}uniform sampler2D uStreet${STONE ? ", uWall" : ""}; uniform float uSize;\n${GLSL_NOISE}
vec2 voro(vec2 p){ return cells(p).xy; }
#ifdef GROUND
varying float vUp; varying vec3 vWN;
uniform mediump sampler2DArray uGA, uGNA;
uniform vec4 uGM[${GROUND_KINDS.length}];
${GLSL_COVER}
vec3 gN = vec3(0.0, 0.0, 1.0);   // the ground's tangent-space normal (x east, y north), used in the normal pass
float gNs = 0.0;                  // how much of it to apply
// one ground texture at its real size without a visible repeat: broad noise picks between shifted copies
// of the texture, and the change-over follows its own light and dark. Returns the colour as a ratio to the
// texture's mean; n gets the normal.
vec3 gtex(int l, vec2 wp, vec2 wx, vec2 wy, out vec3 n){
  vec4 m = uGM[l]; vec2 uv = wp / m.w, dx = wx / m.w, dy = wy / m.w;
  float k = 8.0 * vnoise(wp / (m.w * 1.7) + float(l) * 7.0), i = floor(k), f = k - i;
  vec2 oa = fract(sin(vec2(3.1, 7.3) * (i + 1.0)) * 43.7), ob = fract(sin(vec2(3.1, 7.3) * (i + 2.0)) * 43.7);
  vec3 a = textureGrad(uGA, vec3(uv + oa, float(l)), dx, dy).rgb, b = textureGrad(uGA, vec3(uv + ob, float(l)), dx, dy).rgb;
  float t = smoothstep(0.2, 0.8, f - 0.3 * dot(a - b, vec3(1.0)));
  n = mix(textureGrad(uGNA, vec3(uv + oa, float(l)), dx, dy).xyz, textureGrad(uGNA, vec3(uv + ob, float(l)), dx, dy).xyz, t) * 2.0 - 1.0;
  return mix(a, b, t) / m.rgb;
}
#endif
void main() {`)
      .replace("#include <map_fragment>", `#include <map_fragment>
{ vec2 wp = vMapUv * uSize;
  vec4 sm = texture2D(uStreet, vMapUv);
  vec3 base = diffuseColor.rgb;
  // the photo has the sun's shadows baked in: keep its hue, pull its brightness towards the middle
  float lum = dot(base, vec3(0.2126,0.7152,0.0722));
  base = base / max(lum, 0.004) * mix(lum, 0.22, 0.6);
#ifdef GROUND
  {
    const vec3 LW = vec3(0.2126,0.7152,0.0722);
    Cover cv = coverAt(wp);
    float rock = smoothstep(0.80, 0.62, vUp + 0.12 * (vnoise(wp * 0.35) - 0.5)), soil = 1.0 - rock;
    float w[6]; w[0] = (cv.dry + 0.35*cv.scrub) * soil; w[1] = (cv.lush + 0.65*cv.scrub) * soil; w[2] = cv.bare * soil;
    w[3] = cv.litter * soil; w[4] = rock; w[5] = cv.gravel * soil;
    float patchy = vnoise(wp * 0.13 + 3.0), fine = vnoise(wp * 0.7 + 60.0);
    vec3 tint[6];
    tint[0] = lin(mix(C_DRY * 0.86, C_DRY * 1.08, patchy)) ;
    tint[1] = lin(mix(mix(C_LUSH, C_SCRUB, cv.scrub / max(cv.lush + cv.scrub, 0.01)), C_DRY * 0.8, 0.42 * smoothstep(0.5, 0.9, 0.6*patchy + 0.4*fine)));
    tint[2] = lin(C_BARE * (0.9 + 0.2 * patchy)); tint[3] = lin(C_LITTER * (0.88 + 0.24 * patchy));
    tint[4] = uGM[4].rgb * 0.9; tint[5] = lin(C_GRAVEL * (0.92 + 0.14 * patchy));
    vec3 sum = vec3(0.0), nsum = vec3(0.0); float ws = 0.0; vec2 wx = dFdx(wp), wy = dFdy(wp);
    for (int l = 0; l < 6; l++) {
      if (w[l] < 0.02) continue;
      vec3 n, c = gtex(l, wp, wx, wy, n); float cl = dot(c, LW);
      float ww = w[l] * w[l] * (0.25 + cl * cl);             // the lighter, higher parts of a texture win at a border
      sum += ww * tint[l] * clamp(mix(vec3(cl), c, 0.65), 0.0, 2.4); nsum += ww * n; ws += ww;
    }
    base = sum / max(ws, 1e-4); gN = nsum / max(ws, 1e-4); gNs = 1.0;
    // the photo adds only light and dark (furrows, paths, damp ground), never its colour
    float ll = dot(textureLod(map, vMapUv, 2.0).rgb, LW), lb = dot(textureLod(map, vMapUv, 6.5).rgb, LW);
    base *= clamp(pow(max(ll, 0.01) / max(lb, 0.01), 0.45), 0.72, 1.3);
    base *= 0.9 + 0.2 * vnoise(wp * 0.02);
  }
#else
  float dn = 0.5*vnoise(wp*1.3) + 0.5*vnoise(wp*4.7);
  base *= 0.86 + 0.28*dn;
#endif
  // calcada portuguesa: small pale limestone setts with dark joints, faded out where too small to see
  float px = max(fwidth(wp.x), fwidth(wp.y));
#ifdef STONE
  // granite setts, worn and uneven, with earth, grit and a little moss in the joints
#ifdef GROUND
  { // ragged edges: grass and grit creep in over the sides of the lanes
    float e = 0.55*vnoise(wp*1.1 + 80.0) + 0.45*vnoise(wp*4.3 + 12.0);
    vec2 q = (vec2(vnoise(wp*0.8 + 50.0), vnoise(wp*0.8 + 71.0)) - 0.5) * 1.2 / uSize;
    sm = texture2D(uStreet, vMapUv + q);
    sm.rgb = smoothstep(0.2 + 0.5*e, 0.45 + 0.5*e, sm.rgb);
  }
#endif
  const float SETT = 0.125;
  { float a = length(dFdx(wp)), b = length(dFdy(wp)); px = pow(max(a, b), 0.6) * pow(min(a, b), 0.4); }
  float detail = 1.0 - smoothstep(0.03, 0.10, px);
  // uneven courses of roughly square cubes: v = (rounded distance in from the joint, id)
  vec2 sp = wp + 0.16*vec2(vnoise(wp*0.9), vnoise(wp*0.9 + 9.0)) + 0.02*vec2(vnoise(wp*9.0), vnoise(wp*9.0 + 4.0));
  float row = floor(sp.y/SETT), cx = sp.x/(SETT*(0.95 + 0.35*h21(vec2(row, 3.0)))) + 7.0*h21(vec2(row, 8.0)), col = floor(cx);
  vec2 cf = abs(vec2(fract(cx), fract(sp.y/SETT)) - 0.5) * 2.0; float sid = h21(vec2(col, row) + 0.7);
  float inset = 1.0 - pow(pow(cf.x, 5.0) + pow(cf.y, 5.0), 0.2) - 0.10*sid;
  float edge = mix(0.8, smoothstep(0.02, 0.16, inset), detail), worn = vnoise(wp*0.35 + 21.0), dirt = vnoise(wp*1.6 + 5.0);
  float tone = mix(0.5, sid, detail);
  vec3 stone = lin(mix(vec3(0.38,0.35,0.30), vec3(0.55,0.515,0.45), 0.75*tone + 0.25*worn));
  stone *= 0.86 + 0.28*(0.6*vnoise(wp*0.7 + 15.0) + 0.4*vnoise(wp*2.9 + 27.0));
  stone *= 1.0 + 0.22*detail*(vnoise(wp*38.0) - 0.5);
  // moss and grass fill the joints, thickest along the edges where nobody walks, in patches elsewhere
  float mid = textureLod(uStreet, vMapUv, 3.0).r;
  float moss = clamp(smoothstep(0.95, 0.45, mid) * (0.35 + 0.9*vnoise(wp*1.9 + 33.0)) + 0.7*smoothstep(0.5, 0.85, 0.55*worn + 0.45*dirt) - 0.12, 0.0, 1.0);
  float foot = smoothstep(0.03, 0.42, texture2D(uWall, vMapUv + 0.5*(vec2(vnoise(wp*1.7), vnoise(wp*1.7 + 40.0)) - 0.5)/uSize).r);
  moss = clamp(moss + foot * (0.35 + 0.9*vnoise(wp*1.3 + 60.0)), 0.0, 1.0);
  edge = mix(0.8 - 0.35*moss, smoothstep(0.02 + 0.06*moss*vnoise(wp*7.0), 0.15 + 0.30*moss*vnoise(wp*7.0), inset), detail);
  vec3 joint = lin(mix(vec3(0.27,0.23,0.17), vec3(0.23,0.25,0.12), moss));
  vec3 cob = mix(joint, stone, edge);
  // thick moss and grass over the setts at the foot of the walls
  cob = mix(cob, lin(mix(vec3(0.27,0.29,0.13), vec3(0.38,0.37,0.20), vnoise(wp*6.0))) * (0.75 + 0.5*vnoise(wp*31.0)), 0.8*smoothstep(0.62, 1.0, foot*(0.55 + 0.75*vnoise(wp*2.3 + 7.0)) + 0.25*(1.0 - edge)*moss));
  cob = mix(cob, lin(vec3(0.46,0.41,0.33)) * (0.9 + 0.2*dirt), 0.4*smoothstep(0.6, 0.9, 0.6*dirt + 0.4*worn));  // grit swept over them
  vec3 asph = lin(vec3(0.45,0.42,0.37)) * (0.88 + 0.12*dirt + 0.25*(vnoise(wp*26.0) - 0.5)*detail + 0.14*worn);   // old pale tar and grit
  vec3 earth = lin(vec3(0.52,0.44,0.33)) * (0.82 + 0.22*dirt + 0.22*(vnoise(wp*19.0) - 0.5) + 0.1*worn);
  earth = mix(earth, base, 0.3);
  diffuseColor.rgb = mix(mix(mix(base, earth, sm.b), cob, sm.r), asph, sm.g);
#ifdef GROUND
  { // relief: rounded tops on the setts, grain on earth and tar
    float onS = sm.r * (1.0 - sm.g), hh = (smoothstep(0.0, 0.35, inset) * 0.010 + 0.004*sid) * detail;
    vec3 P = vec3(wp, 0.0); vec2 hx = vec2(dFdx(hh), dFdy(hh)), px1 = dFdx(wp), py1 = dFdy(wp);
    float det = px1.x*py1.y - px1.y*py1.x; vec2 gr = abs(det) > 1e-12 ? vec2(hx.x*py1.y - hx.y*px1.y, hx.y*px1.x - hx.x*py1.x) / det : vec2(0.0);
    gN = mix(gN, normalize(vec3(-clamp(gr, -1.2, 1.2), 1.0)), clamp(onS, 0.0, 1.0));
    gNs *= 1.0 - 0.6*clamp(sm.g + sm.b, 0.0, 1.0);
  }
#endif
#else
  float detail = 1.0 - smoothstep(0.02, 0.06, px);
  vec2 v = voro(wp/0.13);
  float edge = mix(0.75, smoothstep(0.03, 0.11, v.y - v.x), detail);
  float tone = mix(0.5, h21(floor(wp/0.13)), detail);
  vec3 stone = lin(mix(vec3(0.78,0.75,0.68), vec3(0.88,0.86,0.80), tone));
  vec3 cob = mix(lin(vec3(0.52,0.49,0.44)), stone, edge);
  cob *= mix(vec3(1.0), clamp(base*3.0, 0.6, 1.2), 0.3);
  vec3 asph = lin(vec3(0.26,0.26,0.27)) * (0.85 + 0.3*vnoise(wp*3.0));
  asph = mix(asph, base, 0.3);
  diffuseColor.rgb = mix(mix(base, cob, sm.r), asph, sm.g);
#endif
}`)
      .replace("#include <normal_fragment_maps>", `#include <normal_fragment_maps>
#ifdef GROUND
  { // tangent frame on the terrain: x east, y north (the textures' u and v), z the terrain's normal
    vec3 Nw = normalize(vWN);
    vec3 T = normalize(vec3(1.0, 0.0, 0.0) - Nw * Nw.x);
    vec3 B = cross(Nw, T);
    vec3 n = normalize(mix(vec3(0.0, 0.0, 1.0), normalize(gN), gNs));
    vec3 nw = normalize(T * n.x + B * n.y + Nw * n.z);
    normal = normalize((viewMatrix * vec4(nw, 0.0)).xyz);
  }
#endif`);
  };
  const mesh = new THREE.Mesh(g, mat);
  mesh.receiveShadow = true;
  return mesh;
}

function buildStreetMask(streets, buildings, pavedArea, ground, squares) {
  const S = 3072, k = S / SIZE;
  const c = document.createElement("canvas");
  c.width = c.height = S;
  const x = c.getContext("2d");
  x.fillStyle = "#000"; x.fillRect(0, 0, S, S);
  x.lineCap = x.lineJoin = "round";
  // the lanes between houses are paved even where OSM has no street: pave a band round every building
  // (4 m in a town, 2.5 m of setts in a village)
  x.strokeStyle = "#ff0000"; x.lineWidth = (STONE ? (pavedArea ? 3 : 5) : 8) * k;
  for (const b of buildings) {
    x.beginPath();
    b.r[0].forEach(([X, Y], n) => (n ? x.lineTo(X * k, (SIZE - Y) * k) : x.moveTo(X * k, (SIZE - Y) * k)));
    x.closePath(); x.stroke();
  }
  const asphalt = new Set(["primary", "secondary", "tertiary", "unclassified"]);
  // in a village, field tracks and footpaths are earth (blue channel), streets are setts (red)
  const earth = new Set(["track", "path", "footway", "bridleway"]);
  const paint = (s, pass) => (pass ? "#00ff00" : STONE && earth.has(s.k) ? "#0000ff" : "#ff0000");
  x.globalCompositeOperation = "lighter";
  for (const s of streets)
    if (STONE && earth.has(s.k)) {
      x.strokeStyle = paint(s, false); x.lineWidth = Math.max(s.w, 2) * k;
      x.beginPath();
      s.p.forEach(([X, Y], n) => (n ? x.lineTo(X * k, (SIZE - Y) * k) : x.moveTo(X * k, (SIZE - Y) * k)));
      x.stroke();
    }
  x.globalCompositeOperation = "source-over";
  for (const pass of [false, true])
    for (const s of streets) {
      if (asphalt.has(s.k) !== pass || (STONE && earth.has(s.k))) continue;
      x.strokeStyle = x.fillStyle = paint(s, pass);
      x.beginPath();
      s.p.forEach(([X, Y], n) => (n ? x.lineTo(X * k, (SIZE - Y) * k) : x.moveTo(X * k, (SIZE - Y) * k)));
      if (s.w === 0) x.fill();
      else { x.lineWidth = s.w * k; x.stroke(); }
    }
  if (pavedArea) {
    // inside the village everything paved is granite setts (every street photo shows them): the through road,
    // the squares and the swept yards, which the aerial photo shows as pale ground (ground2.png, red)
    x.save();
    x.beginPath();
    pavedArea.forEach(([X, Y], n) => (n ? x.lineTo(X * k, (SIZE - Y) * k) : x.moveTo(X * k, (SIZE - Y) * k)));
    x.closePath(); x.clip();
    x.globalCompositeOperation = "source-over";
    x.strokeStyle = x.fillStyle = "#ff0000";
    for (const r of squares || []) {        // squares seen paved in photos
      x.beginPath(); r.forEach(([X, Y], n) => (n ? x.lineTo(X * k, (SIZE - Y) * k) : x.moveTo(X * k, (SIZE - Y) * k))); x.fill();
    }
    for (const s of streets) {
      if (earth.has(s.k) || s.w === 0) continue;
      x.beginPath(); x.lineWidth = s.w * k;
      s.p.forEach(([X, Y], n) => (n ? x.lineTo(X * k, (SIZE - Y) * k) : x.moveTo(X * k, (SIZE - Y) * k)));
      x.stroke();
    }
    if (ground) {
      const q = document.createElement("canvas"), n = ground.mask2.image.width;
      q.width = q.height = n;
      const y = q.getContext("2d");
      y.drawImage(ground.mask2.image, 0, 0);
      const d = y.getImageData(0, 0, n, n);
      for (let i = 0; i < d.data.length; i += 4) { d.data[i] = Math.min(255, Math.max(0, (d.data[i] - 50) * 2.6)); d.data[i + 1] = d.data[i + 2] = 0; }
      y.putImageData(d, 0, 0);
      x.globalCompositeOperation = "lighter";
      x.imageSmoothingEnabled = true;
      x.drawImage(q, 0, 0, S, S);
    }
    x.restore();
  }
  const t = new THREE.CanvasTexture(c);
  t.anisotropy = renderer.capabilities.getMaxAnisotropy();
  if (STONE) {
    const w = document.createElement("canvas"), n = 2048, q = n / SIZE;
    w.width = w.height = n;
    const y = w.getContext("2d");
    y.fillStyle = "#000"; y.fillRect(0, 0, n, n);
    y.filter = `blur(${0.55 * q}px)`; y.fillStyle = "#fff";
    y.beginPath();
    for (const b of buildings) { b.r[0].forEach(([X, Y], i) => (i ? y.lineTo(X * q, (SIZE - Y) * q) : y.moveTo(X * q, (SIZE - Y) * q))); y.closePath(); }
    y.fill();
    t.userData.wall = new THREE.CanvasTexture(w);
  }
  return t;
}

function ringPieces(ring) {
  // town-wall rings: one piece per edge, in the same form as the exported building pieces
  return ring.map(([X1, Y1], a) => {
    const [X2, Y2] = ring[(a + 1) % ring.length];
    return [X1, Y1, X2, Y2, 0, Math.hypot(X2 - X1, Y2 - Y1), -999];
  });
}

function wallQuads(pieces, g, t, seed, kind, out, photoOf) {
  // one vertical quad per wall piece; uv = (distance along the whole edge, height above ground);
  // info = (edge length, height, seed, kind). A piece against a neighbour is hidden up to the neighbour's
  // top and drawn as a blank party wall above it (kind 2). photoOf(piece index) gives the piece's
  // street-photo tile [atlas, x, y, w, h] (pixels) or nothing.
  const H2 = t - g;
  // a per-building outward nudge of 0.5-3.5 cm, so coincident walls of two buildings never flicker. A corner
  // moves along the mitre of its two walls, so that no slit of daylight opens between them.
  const off = 0.005 + 0.03 * seed, at = new Map(), key = (X, Y) => X.toFixed(2) + "," + Y.toFixed(2);
  for (const [X1, Y1, X2, Y2] of pieces) {
    const l = Math.hypot(X2 - X1, Y2 - Y1);
    if (l < 0.02) continue;
    for (const k of [key(X1, Y1), key(X2, Y2)]) at.set(k, [...(at.get(k) || []), [(Y2 - Y1) / l, (X1 - X2) / l]]);
  }
  const nudge = (X, Y, n) => {
    const a = at.get(key(X, Y));
    if (a.length !== 2) return [n[0] * off, n[1] * off];
    const m = off / Math.max(0.3, 1 + a[0][0] * a[1][0] + a[0][1] * a[1][1]);
    return [(a[0][0] + a[1][0]) * m, (a[0][1] + a[1][1]) * m];
  };
  pieces.forEach(([X1, Y1, X2, Y2, s0, L, nb], pi) => {
    const dx = X2 - X1, dy = Y2 - Y1, len = Math.hypot(dx, dy);
    if (len < 0.02) return;
    const party = nb > -999;
    if (party && nb >= t - 0.05) return;
    const ph = !party && photoOf ? photoOf(pi) : null;
    const nx = dy / len, nz = dx / len; // outward normal in three.js space for a counter-clockwise ring
    const bot = party ? nb : g - 1.5;
    const k = party && kind === 0 ? 2 : kind;
    const n = [dy / len, -dx / len], [ox, oy] = nudge(X1, Y1, n), [px, py] = nudge(X2, Y2, n);
    const quad = [[X1 + ox - H, bot, H - Y1 - oy], [X2 + px - H, bot, H - Y2 - py],
                  [X2 + px - H, t, H - Y2 - py], [X1 + ox - H, t, H - Y1 - oy]];
    const uvq = [[s0, bot - g], [s0 + len, bot - g], [s0 + len, H2], [s0, H2]];
    const loc = [0, 1, 1, 0];
    for (const q of [0, 1, 2, 0, 2, 3]) {
      out.p.push(...quad[q]); out.n.push(nx, 0, nz); out.uv.push(...uvq[q]); out.info.push(L, H2, seed, k);
      if (out.atl) { out.atl.push(ph ? ph[0] : -1); out.rect.push(...(ph ? ph.slice(1) : [0, 0, 0, 0])); out.loc.push(loc[q]); }
    }
  });
}

function roofTris(rings, top, out) {
  const contour = rings[0].map(([X, Y]) => new THREE.Vector2(X, Y));
  const holes = rings.slice(1).map((r) => r.map(([X, Y]) => new THREE.Vector2(X, Y)));
  const faces = THREE.ShapeUtils.triangulateShape(contour, holes);
  const all = contour.concat(...holes);
  for (const f of faces) {
    let [a, b, c] = f.map((i) => all[i]);
    if ((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x) < 0) [b, c] = [c, b]; // counter-clockwise from above
    for (const p of [a, b, c]) { out.p.push(p.x - H, top, H - p.y); out.uv.push(p.x / SIZE, p.y / SIZE); }
  }
}

// Barrel roof tiles (telha de canudo): 8 columns x 6 courses = 1.76 m x 2.04 m, seamless
const TILE_W = 1.76, TILE_H = 2.04;
function makeTileTexture() {
  const S = 1024, cols = 8, rows = 6, cw = S / cols, rh = S / rows;
  const c = document.createElement("canvas");
  c.width = c.height = S;
  const x = c.getContext("2d");
  x.fillStyle = "#4a2416"; x.fillRect(0, 0, S, S);
  let s = 7;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  for (let r = rows; r >= -1; r--)                     // draw from the bottom so upper courses overlap lower ones
    for (let k = -1; k <= cols; k++) {
      const cap = (k & 1) === 1;                        // alternate channel (concave) and cap (convex) tiles
      const off = (r & 1) * rh * 0.5;
      const x0 = k * cw, y0 = r * rh + off - rh * 0.18, w = cw * (cap ? 1.12 : 0.98), h = rh * 1.18;
      const hue = 12 + rnd() * 14, sat = 48 + rnd() * 22, lig = (cap ? 44 : 34) + rnd() * 14;
      const g = x.createLinearGradient(x0, 0, x0 + w, 0);
      const edge = `hsl(${hue},${sat}%,${lig - (cap ? 16 : -6)}%)`, mid = `hsl(${hue},${sat}%,${lig + (cap ? 8 : -6)}%)`;
      g.addColorStop(0, edge); g.addColorStop(0.5, mid); g.addColorStop(1, edge);
      for (const dx of [0, S, -S])
        for (const dy of [0, S, -S]) {
          x.fillStyle = g;
          x.save(); x.translate(dx + (cap ? -cw * 0.06 : cw * 0.01), dy);
          x.beginPath(); x.roundRect(x0, y0, w, h, cw * 0.25); x.fill();
          x.fillStyle = "rgba(20,8,4,0.35)"; x.fillRect(x0, y0 + h - rh * 0.07, w, rh * 0.07);   // shadow of the course above
          if (rnd() < 0.12) { x.fillStyle = `rgba(${70 + rnd() * 40},${70 + rnd() * 30},40,0.25)`;  // lichen / grime
            x.beginPath(); x.ellipse(x0 + w * rnd(), y0 + h * rnd(), cw * 0.3, rh * 0.15, 0, 0, 7); x.fill(); }
          x.restore();
        }
    }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = renderer.capabilities.getMaxAnisotropy();
  return t;
}

// Slate (lousa) for mountain villages: 8 columns x 6 courses of rough grey-blue slabs = 2.4 m x 1.5 m, seamless
const SLATE_W = 2.4, SLATE_H = 1.5;
function makeSlateTexture() {
  const S = 1024, cols = 8, rows = 6, cw = S / cols, rh = S / rows;
  const c = document.createElement("canvas");
  c.width = c.height = S;
  const x = c.getContext("2d");
  x.fillStyle = "#1b1d20"; x.fillRect(0, 0, S, S);
  let s = 11;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  for (let r = rows; r >= -1; r--)
    for (let k = -1; k <= cols; k++) {
      const off = (r & 1) * cw * 0.5 + (rnd() - 0.5) * cw * 0.2;
      const x0 = k * cw + off + cw * 0.03, w = cw * (0.9 + rnd() * 0.12), y0 = r * rh - rh * 0.25, h = rh * 1.25;
      const lig = 22 + rnd() * 14, hue = 200 + rnd() * 30, sat = 4 + rnd() * 8;
      for (const dx of [0, S, -S])
        for (const dy of [0, S, -S]) {
          x.save(); x.translate(dx, dy);
          x.fillStyle = `hsl(${hue},${sat}%,${lig}%)`;
          x.beginPath();                                            // a slightly ragged slab
          x.moveTo(x0 + rnd() * 4, y0); x.lineTo(x0 + w - rnd() * 4, y0);
          x.lineTo(x0 + w - rnd() * 6, y0 + h - rnd() * 8); x.lineTo(x0 + rnd() * 6, y0 + h - rnd() * 6); x.fill();
          x.fillStyle = "rgba(0,0,0,0.4)"; x.fillRect(x0, y0 + h - rh * 0.06, w, rh * 0.06);   // shadow of the course above
          if (rnd() < 0.25) { x.fillStyle = `rgba(${150 + rnd() * 60},${150 + rnd() * 50},${90 + rnd() * 40},0.22)`;  // lichen
            x.beginPath(); x.ellipse(x0 + w * rnd(), y0 + h * rnd(), cw * (0.1 + rnd() * 0.2), rh * 0.1, 0, 0, 7); x.fill(); }
          x.restore();
        }
    }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = renderer.capabilities.getMaxAnisotropy();
  return t;
}

function pitchedTris(roof, out, rc) {
  const lin = rc ? rc.map((c) => ((c / 255 + 0.055) / 1.055) ** 2.4) : [0, 0, 0];   // clay roof: its own colour in the photo
  // exported hipped roof (local X, Y, Z triples + triangle indices), turned to face up
  const v = roof.v, f = roof.f;
  for (let t = 0; t < f.length; t += 3) {
    let [a, b, c] = [f[t], f[t + 1], f[t + 2]].map((i) => [v[3 * i], v[3 * i + 1], v[3 * i + 2]]);
    if ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]) < 0) [b, c] = [c, b];
    for (const [X, Y, Z] of [a, b, c]) { out.p.push(X - H, Z, H - Y); out.uv.push(X / SIZE, Y / SIZE); out.rc.push(...lin, rc ? 1 : 0); }
  }
}

function buildTown(data, orthoTex, facades, wallTex) {
  const W = { p: [], n: [], uv: [], info: [], col: [], atl: [], rect: [], loc: [] }, R = { p: [], uv: [] }, P = { p: [], uv: [], rc: [] };
  const rnd = (i) => { const s = Math.sin(i * 12.9898 + 4.1) * 43758.5453; return s - Math.floor(s); };
  const photos = facades && facades.meta.n === data.buildings.length ? facades.meta.pieces : {};
  data.buildings.forEach((b, i) => {
    const seed = rnd(i + 1);
    const n0 = W.p.length;
    const mine = photos[i] ? new Map(photos[i].map(([pi, ...rest]) => [pi, rest])) : null;
    wallQuads(b.e, b.g, b.t, seed, 0, W, mine ? (pi) => mine.get(pi) : null);
    const c = b.c || [-1, -1, -1];          // facade colour sampled from street photos, if any
    for (let k = n0; k < W.p.length; k += 3) W.col.push(...c);
    if (b.roof) pitchedTris(b.roof, P, wallTex && wallTex.clay ? b.rc : null);
    else roofTris(b.r, b.t, R);
  });
  data.walls.forEach((w, i) => {
    const n0 = W.p.length;
    wallQuads(ringPieces(w.r[0]), w.g, w.t, rnd(i + 999), 1, W, null);
    for (let k = n0; k < W.p.length; k += 3) W.col.push(-1, -1, -1);
    roofTris(w.r, w.t, R);
  });
  const wg = new THREE.BufferGeometry();
  wg.setAttribute("position", new THREE.Float32BufferAttribute(W.p, 3));
  wg.setAttribute("normal", new THREE.Float32BufferAttribute(W.n, 3));
  wg.setAttribute("uv", new THREE.Float32BufferAttribute(W.uv, 2));
  wg.setAttribute("aInfo", new THREE.Float32BufferAttribute(W.info, 4));
  wg.setAttribute("aCol", new THREE.Float32BufferAttribute(W.col, 3));
  wg.setAttribute("aAtl", new THREE.Float32BufferAttribute(W.atl, 1));
  wg.setAttribute("aRect", new THREE.Float32BufferAttribute(W.rect, 4));
  wg.setAttribute("aLoc", new THREE.Float32BufferAttribute(W.loc, 1));
  const wm = new THREE.MeshStandardMaterial({ roughness: 0.9 });
  // street-photo atlases (up to 4); a missing one is a 1x1 grey placeholder
  const atl = [...Array(MAX_ATLAS).keys()].map((k) => (facades && facades.tex[k]) || new THREE.DataTexture(new Uint8Array([200, 200, 200, 255]), 1, 1));
  atl.forEach((t) => { t.needsUpdate = true; });
  const asz = [...Array(MAX_ATLAS).keys()].map((k) => new THREE.Vector2(...((facades && facades.meta.atlases[k]) || [1, 1])));
  const WALLTEX = STONE && wallTex;   // PBR wall materials (walls/walls.json): village sites only
  wm.onBeforeCompile = (sh) => {
    atl.forEach((t, k) => { sh.uniforms[`uF${k}`] = { value: t }; sh.uniforms[`uFS${k}`] = { value: asz[k] }; });
    if (WALLTEX) {
      sh.uniforms.uWC = { value: wallTex.col };
      sh.uniforms.uWN = { value: wallTex.nor };
      sh.uniforms.uWA = { value: wallTex.aor };
      sh.uniforms.uWT = { value: wallTex.tiles };
    }
    sh.vertexShader = sh.vertexShader
      .replace("void main() {", `attribute vec4 aInfo; attribute vec3 aCol; attribute float aAtl; attribute vec4 aRect; attribute float aLoc;
flat varying vec4 vInfo; varying vec2 vF; flat varying vec3 vCol; flat varying float vAtl; flat varying vec4 vRect; varying float vLoc;
void main() {`)
      .replace("#include <uv_vertex>", "#include <uv_vertex>\nvInfo = aInfo; vF = uv; vCol = aCol; vAtl = aAtl; vRect = aRect; vLoc = aLoc;");
    sh.fragmentShader = sh.fragmentShader
      .replace("void main() {", `${STONE_DEF()}${WALLTEX ? "#define WALLTEX 1\n" : ""}flat varying vec4 vInfo; varying vec2 vF; flat varying vec3 vCol; flat varying float vAtl; flat varying vec4 vRect; varying float vLoc;
${[...Array(MAX_ATLAS).keys()].map((k) => `uniform sampler2D uF${k}; uniform vec2 uFS${k};`).join("\n")}
vec3 gWN = vec3(0.0, 0.0, 1.0);    // wall relief from the PBR normal maps (tangent space: x along, y up)
float gWNs = 0.0;
#ifdef WALLTEX
precision highp sampler2DArray;
uniform sampler2DArray uWC; uniform sampler2DArray uWN; uniform sampler2DArray uWA; uniform float uWT[5];
// one wall material: colour (linear), ambient occlusion and roughness; adds its normal to gWN.
// flip: the texture turned 180 degrees (hides repeats between houses), its relief turned with it.
vec3 wallPBR(float m, vec2 uv, bool flip, out float ao, out float rough, out vec3 nt) {
  if (flip) uv = -uv;
  vec3 c = texture(uWC, vec3(uv, m)).rgb;
  vec2 ar = texture(uWA, vec3(uv, m)).rg;
  nt = texture(uWN, vec3(uv, m)).xyz * 2.0 - 1.0;
  if (flip) nt.xy = -nt.xy;
  ao = ar.r; rough = ar.g;
  return c;
}
#endif
vec3 facadePhoto(float a, vec2 px) {   // px in atlas pixels, y down
${[...Array(MAX_ATLAS).keys()].map((k) => `  if (a < ${k}.5) return texture2D(uF${k}, vec2(px.x / uFS${k}.x, 1.0 - px.y / uFS${k}.y)).rgb;`).join("\n")}
  return vec3(0.8);
}
vec3 photoGlow = vec3(0.0);
${GLSL_NOISE}\nvoid main() {\nfloat fRough = 0.9;`)
      .replace("#include <color_fragment>", `#include <color_fragment>
{ float s = vF.x, v = vF.y, L = vInfo.x, Hh = vInfo.y, seed = vInfo.z, kind = vInfo.w;
  vec3 col;
  if (kind > 0.5 && kind < 1.5) {  // town wall: coursed sandstone blocks (kind 2 = blank party wall)
    float row = floor(v/0.45); float off = mod(row,2.0)*0.5;
    vec2 b = vec2(fract(s/0.9+off), fract(v/0.45));
    float joint = max(step(b.x,0.05), step(b.y,0.09));
    float n = h21(vec2(floor(s/0.9+off), row));
    col = mix(vec3(0.74,0.63,0.47), vec3(0.60,0.50,0.38), n) * (1.0 - 0.32*joint);
    col *= 0.9 + 0.2*vnoise(vec2(s*0.4, v*0.8));
    if (v > Hh - 0.6) col *= 1.08;
  } else {
#ifdef STONE
    // village house: granite and schist rubble laid in rough courses, a few small deep-set windows with
    // timber frames, plank doors, granite quoins at the house ends. Each 6-10 m of frontage is one house.
    float hw0 = 6.0 + 4.0*h21(vec2(seed*17.0, 1.7));
    float house = floor(s / hw0), hs = s - house*hw0;
    float hseed = fract(seed*7.31 + house*0.6180339);
#ifdef WALLTEX
    // PBR wall material per house, from its seed: mostly granite rubble, then coursed schist and granite
    // blocks, a few lime-rendered houses. UVs are metres: one texture repeat covers uWT[m] metres; each house
    // gets its own offset, a half of them the texture turned 180 degrees, and a slight change of tone.
    float mr = fract(hseed*5.17 + 0.31);
    float mat = mr < 0.55 ? 0.0 : mr < 0.75 ? 1.0 : mr < 0.9 ? 2.0 : 3.0;
    bool flip = fract(hseed*13.7) > 0.5;
    float tm = mat < 0.5 ? uWT[0] : mat < 1.5 ? uWT[1] : mat < 2.5 ? uWT[2] : uWT[3];
    float wao, wro; vec3 wn;
    vec3 wc = wallPBR(mat, vec2(s, v) / tm + hseed*vec2(7.31, 3.17), flip, wao, wro, wn);
    wc *= (0.9 + 0.2*fract(hseed*29.1)) * mix(1.0, wao, 0.85);
    if (vCol.r >= 0.0) wc = mix(wc, lin(vCol) * (dot(wc, vec3(0.333)) / max(dot(lin(vCol), vec3(0.333)), 0.02)), 0.6);
    col = pow(max(wc, 0.0), vec3(1.0/2.2));                 // the shader works in sRGB until lin() below
    gWN = wn; gWNs = 1.0; fRough = wro;
    col *= 1.0 - 0.15*smoothstep(1.0, 0.0, v);           // damp and moss near the ground
    col = mix(col, col*vec3(0.85,0.95,0.75), 0.35*smoothstep(0.6, 0.0, v)*vnoise(vec2(s*1.3, 0.5)));
    vec3 granite = vec3(0.50,0.47,0.42);
    float dao, dro; vec3 dn;
    vec3 dressed = pow(max(wallPBR(4.0, vec2(s, v) / uWT[4] + hseed*vec2(2.3, 5.1), false, dao, dro, dn) * mix(1.0, dao, 0.85), 0.0), vec3(1.0/2.2));
#else
    // rubble: irregular stones, wider than tall, from a stretched cell pattern
    vec2 sp = vec2(s / 0.42, v / 0.22) + vec2(seed*31.0, 0.0);
    vec3 cv = cells(sp);
    float n = cv.z;
    vec3 granite = vec3(0.50,0.47,0.42), schist = vec3(0.37,0.33,0.28), rust = vec3(0.49,0.38,0.27);
    vec3 stone = n < 0.42 ? granite : n < 0.78 ? schist : rust;
    stone *= 0.8 + 0.3*fract(n*7.13);
    stone *= 0.82 + 0.3*vnoise(vec2(s*3.1, v*3.1)) * (0.7 + 0.3*vnoise(vec2(s*11.0, v*11.0)));
    float e = (cv.y - cv.x) * 0.2;                    // distance to the joint, roughly in metres
    col = mix(vec3(0.16,0.14,0.12), stone*(0.8 + 0.2*smoothstep(0.0, 0.06, e)), smoothstep(0.006, 0.022, e));
    col *= 1.0 - 0.15*smoothstep(1.0, 0.0, v);           // damp and moss near the ground
    col = mix(col, col*vec3(0.85,0.95,0.75), 0.35*smoothstep(0.6, 0.0, v)*vnoise(vec2(s*1.3, 0.5)));
#endif
    // quoins: big alternating granite blocks at the ends of each house
    float qd = min(hs, hw0 - hs);
    if (kind < 1.5 && qd < 0.55 && L > 2.0) {
      float qr = floor(v / 0.4); float qw = mod(qr, 2.0) < 0.5 ? 0.55 : 0.32;
      if (qd < qw) { float qe = min(qw - qd, min(fract(v/0.4), 1.0 - fract(v/0.4))*0.4);
#ifdef WALLTEX
        col = mix(vec3(0.24,0.22,0.19), dressed*(0.94 + 0.12*h21(vec2(qr, hseed))), smoothstep(0.012, 0.03, qe));
        gWN = dn; fRough = dro; }
#else
        col = mix(vec3(0.24,0.22,0.19), granite*(0.92 + 0.12*h21(vec2(qr, hseed))), smoothstep(0.012, 0.03, qe)); }
#endif
    }
    float span = L > hw0 ? hw0 : L;
    float nWin = kind > 1.5 ? 0.0 : floor(span / 3.8);
    if (nWin >= 1.0 && v > 0.0 && v < Hh - 0.6) {
      float base = L > hw0 ? hs : s;
      float sp = span / nWin, wi = floor(base / sp), lx = base - (wi + 0.5)*sp;
      float fl = floor(v / 2.8), ly = v - fl*2.8;
      float r = h21(vec2(wi + hseed*97.0, fl + 3.0));
      float hw = 0.36, yb = 1.05, yt = 2.0; bool door = false;
      if (fl < 0.5) { if (r < 0.4) { door = true; hw = 0.5; yb = 0.0; yt = 2.05; } else if (r > 0.7) hw = -1.0; }
      else if (r > 0.75) hw = -1.0;
      float ax = abs(lx);
      if (hw > 0.0) {
        if (ax < hw + 0.16 && ly > yb - 0.16 && ly < yt + 0.18) {           // dressed granite surround
          float le = min(hw + 0.16 - ax, min(ly - (yb - 0.16), yt + 0.18 - ly));
#ifdef WALLTEX
          col = mix(vec3(0.3,0.28,0.25), dressed*1.05, smoothstep(0.01, 0.025, le)); gWN = dn; fRough = dro; }
#else
          col = mix(vec3(0.3,0.28,0.25), granite*1.08, smoothstep(0.01, 0.025, le)); }
#endif
        if (ax < hw && ly > yb && ly < yt) {
          gWNs = 0.0;                                     // timber and glass: no stone relief
          float b3 = fract(hseed*53.0 + wi*0.21);
          vec3 wood = b3 < 0.45 ? vec3(0.26,0.15,0.08) : b3 < 0.75 ? vec3(0.44,0.13,0.08) : vec3(0.34,0.26,0.18);
          if (door) { col = wood * (0.8 + 0.25*step(0.08, fract(lx/0.14 + 0.5)));       // vertical planks
                      col *= 0.8 + 0.2*h21(vec2(floor(lx/0.14), hseed)); fRough = 0.8; }
          else { col = vec3(0.05,0.06,0.07); fRough = 0.25;                              // dark glass
                 if (hw - ax < 0.06 || abs(lx) < 0.025 || ly - yb < 0.06 || yt - ly < 0.06 || abs(ly - (yb + yt)*0.5) < 0.025)
                   col = wood * 1.1; }                                                   // timber frame and bars
        }
      }
    }
#else
    // a long frontage is a row of houses: each 5.5-9 m wide with its own paint and openings
    float hw0 = 5.5 + 3.5*h21(vec2(seed*17.0, 1.7));
    float house = floor(s / hw0), hs = s - house*hw0;
    float hseed = fract(seed*7.31 + house*0.6180339);
    float a = fract(hseed*13.7), b2 = fract(hseed*71.3);
    vec3 wall = a<0.6 ? vec3(0.91,0.90,0.86) : a<0.72 ? vec3(0.94,0.80,0.50) : a<0.82 ? vec3(0.93,0.77,0.70)
              : a<0.91 ? vec3(0.79,0.85,0.89) : vec3(0.87,0.67,0.50);
    if (vCol.r >= 0.0) wall = vCol;                       // real colour from street-level photos
    vec3 trim = b2<0.38 ? vec3(0.17,0.33,0.64) : b2<0.6 ? vec3(0.82,0.62,0.24) : b2<0.8 ? vec3(0.58,0.57,0.53) : vec3(0.30,0.46,0.33);
    vec3 shut = b2<0.5 ? vec3(0.16,0.34,0.22) : vec3(0.36,0.22,0.13);
    col = wall * (0.93 + 0.07*vnoise(vec2(s*0.7, v*0.35)));
    col *= 1.0 - 0.12*smoothstep(1.2, 0.0, v);         // grime near the ground
    if (v < 0.75) col = trim * 0.92;                     // barra: painted base band
    if (v > Hh - 0.35 && v < Hh - 0.05) col = vec3(0.97); // cornice
    if (kind < 1.5 && L > hw0 && hs < 0.22) col = mix(col, vec3(0.97), 0.9);     // pilaster between houses
    float span = L > hw0 ? hw0 : L;
    float nWin = kind > 1.5 ? 0.0 : floor(span / 3.1);
    if (nWin >= 1.0 && v > 0.0 && v < Hh - 0.8) {
      float base = L > hw0 ? hs : s;
      float sp = span / nWin, wi = floor(base / sp), lx = base - (wi + 0.5)*sp;
      float fl = floor(v / 3.0), ly = v - fl*3.0;
      float r = h21(vec2(wi + hseed*97.0, fl + 3.0));
      float hw = 0.48, yb = 1.0, yt = 2.35; bool door = false;
      if (fl < 0.5) { if (r < 0.35) { door = true; hw = 0.55; yb = 0.0; yt = 2.4; } else if (r > 0.8) hw = -1.0; }
      else if (r > 0.92) hw = -1.0;
      float ax = abs(lx);
      if (hw > 0.0) {
        if (ax < hw + 0.12 && ly > yb - 0.12 && ly < yt + 0.12) col = vec3(0.97);       // stone surround
        if (ax < hw && ly > yb && ly < yt) {
          if (door) { col = vec3(0.32,0.19,0.10) * (0.75 + 0.25*h21(vec2(wi, hseed)));
                      if (abs(lx) < 0.03 || abs(ly - 1.6) < 0.03) col *= 0.6; fRough = 0.6; }
          else { col = vec3(0.05,0.06,0.075); fRough = 0.25;
                 if (abs(lx) < 0.035 || abs(ly - (yb + 0.62*(yt-yb))) < 0.03) col = vec3(0.92); }
        }
        if (!door && fl > 0.5 && fract(hseed*31.0 + wi*0.37) < 0.4 && ax >= hw + 0.12 && ax < 2.0*hw + 0.12
            && ly > yb && ly < yt) col = shut * (0.85 + 0.15*step(0.5, fract(ly*6.0)));
      }
    }
#endif
  }
  diffuseColor.rgb = lin(col);
  if (vAtl > -0.5) {                // real street photo of this wall: replaces the generated facade
    float tv = clamp(1.0 - v / Hh, 0.0, 1.0);
    vec2 px = vRect.xy + vec2(clamp(vLoc, 0.002, 0.998) * vRect.z, tv * vRect.w);
    vec3 photo = facadePhoto(vAtl, px);
    diffuseColor.rgb = photo;
    fRough = 0.85;
    gWNs = 0.0;
    photoGlow = photo * 0.3;        // the photo already carries daylight: keep it readable in shade
  }
}`)
      .replace("#include <roughnessmap_fragment>", "#include <roughnessmap_fragment>\nroughnessFactor = fRough;")
      .replace("#include <emissivemap_fragment>", "#include <emissivemap_fragment>\ntotalEmissiveRadiance += photoGlow;")
      .replace("#include <normal_fragment_maps>", `#include <normal_fragment_maps>
  if (gWNs > 0.0) {   // cotangent frame from the wall's metre UVs (u along the wall, v up)
    vec3 dp1 = dFdx(-vViewPosition), dp2 = dFdy(-vViewPosition);
    vec2 du1 = dFdx(vF), du2 = dFdy(vF);
    vec3 d2p = cross(dp2, normal), d1p = cross(normal, dp1);
    vec3 T = d2p*du1.x + d1p*du2.x, B = d2p*du1.y + d1p*du2.y;
    float im = inversesqrt(max(max(dot(T, T), dot(B, B)), 1e-12));
    normal = normalize(mat3(T*im, B*im, normal) * normalize(mix(vec3(0.0, 0.0, 1.0), gWN, gWNs)));
  }`);
  };
  const walls = new THREE.Mesh(wg, wm);
  walls.castShadow = walls.receiveShadow = true;

  const rg = new THREE.BufferGeometry();
  rg.setAttribute("position", new THREE.Float32BufferAttribute(R.p, 3));
  rg.setAttribute("uv", new THREE.Float32BufferAttribute(R.uv, 2));
  rg.computeVertexNormals();
  const fm = new THREE.MeshStandardMaterial({ map: orthoTex, roughness: 0.9 });
  fm.onBeforeCompile = (sh) => {
    sh.fragmentShader = sh.fragmentShader
      .replace("void main() {", `${GLSL_NOISE}\nvoid main() {`)
      .replace("#include <map_fragment>", `
{ // flat terraces (acoteias): the photo's colour without its blur, lifted, plus fine plaster grain
  vec3 c = textureLod(map, vMapUv, 3.0).rgb;
  float l = dot(c, vec3(0.2126,0.7152,0.0722));
  c = c / max(l, 0.004) * mix(l, 0.45, 0.55);
  vec2 wp = vMapUv * ${SIZE.toFixed(1)};
  diffuseColor.rgb = c * (0.92 + 0.08 * vnoise(wp * 3.0) + 0.04 * vnoise(wp * 11.0));
}`);
  };
  const roofs = new THREE.Mesh(rg, fm);
  roofs.castShadow = roofs.receiveShadow = true;

  // pitched roofs: photo colour with barrel-tile courses running along the slope
  const pg = new THREE.BufferGeometry();
  pg.setAttribute("position", new THREE.Float32BufferAttribute(P.p, 3));
  pg.setAttribute("uv", new THREE.Float32BufferAttribute(P.uv, 2));
  pg.setAttribute("aClay", new THREE.Float32BufferAttribute(P.rc, 4));
  const shift = data.meta.roof_shift || [0, 0], clayTex = wallTex && wallTex.clay;   // roofs sit off their outlines in the photo
  pg.computeVertexNormals();
  const pm = new THREE.MeshStandardMaterial({ map: orthoTex, roughness: 0.75, side: THREE.DoubleSide });
  const tileTex = STONE ? makeSlateTexture() : makeTileTexture();
  const [TW, TH, TINT] = STONE ? [SLATE_W, SLATE_H, 0.2] : [TILE_W, TILE_H, 0.45];
  pm.onBeforeCompile = (sh) => {
    sh.uniforms.uTile = { value: tileTex };
    sh.uniforms.uClay = { value: clayTex || tileTex };
    sh.vertexShader = sh.vertexShader
      .replace("void main() {", "attribute vec4 aClay; varying vec4 vClay; varying vec3 vWP; varying vec3 vWN;\nvoid main() {")
      .replace("#include <project_vertex>", "#include <project_vertex>\nvWP = (modelMatrix*vec4(transformed,1.0)).xyz; vWN = normalize(mat3(modelMatrix)*objectNormal); vClay = aClay;");
    sh.fragmentShader = sh.fragmentShader
      .replace("void main() {", `uniform sampler2D uTile, uClay; varying vec4 vClay; varying vec3 vWP; varying vec3 vWN;\n${GLSL_NOISE}\nvoid main() {`)
      .replace("#include <map_fragment>", `
{ // roof colour: the photo averaged over ~10 m (no blurry detail), as a tint for crisp modelled tiles
  vec3 tint = textureLod(map, vMapUv + vec2(${(shift[0] / SIZE).toFixed(6)}, ${(shift[1] / SIZE).toFixed(6)}), 5.0).rgb;
  float tl = dot(tint, vec3(0.2126,0.7152,0.0722));
  vec3 chroma = tint / max(tl, 0.004);
  vec2 h = vWN.xz; float sl = length(h);
  vec2 down = sl > 0.05 ? h / sl : vec2(0.0, 1.0), across = vec2(-down.y, down.x);
  float stretch = 1.0 / max(vWN.y, 0.4);                      // distance along the slope, not on the ground
  vec2 tuv = vec2(dot(vWP.xz, across) / ${TW.toFixed(2)}, dot(vWP.xz, down) * stretch / ${TH.toFixed(2)});
  vec3 tile = texture2D(uTile, tuv).rgb;
  float bt = dot(tile, vec3(0.2126,0.7152,0.0722));
  vec3 painted = mix(tile, bt * chroma * 0.95, ${TINT.toFixed(2)});   // keep tile detail, take this roof's hue
  if (vClay.a > 0.5) {            // old clay canal tiles, 6 m of real roof per repeat, leaning to this roof's colour
    vec3 ct = texture2D(uClay, vec2(dot(vWP.xz, across), -dot(vWP.xz, down) * stretch) / 6.0).rgb;
    vec3 cm = textureLod(uClay, vec2(0.5), 10.0).rgb;
    vec3 want = vClay.rgb / max(dot(vClay.rgb, vec3(0.2126,0.7152,0.0722)), 0.004), has = cm / max(dot(cm, vec3(0.2126,0.7152,0.0722)), 0.004);
    painted = ct * mix(vec3(1.0), want / has, 0.3);      // the aerial photo is hazy: only lean towards it
    float pl = dot(painted, vec3(0.2126,0.7152,0.0722));
    painted = max(mix(vec3(pl), painted, 1.45), 0.0) * vec3(0.80, 0.70, 0.62);
  }
  diffuseColor.rgb = painted * (0.9 + 0.2 * vnoise(vWP.xz * 0.15));
}`);
  };
  const pitched = new THREE.Mesh(pg, pm);
  pitched.castShadow = pitched.receiveShadow = true;
  return [walls, roofs, pitched];
}

function buildWater() {
  const g = new THREE.PlaneGeometry(SIZE, SIZE, 1, 1);
  g.rotateX(-Math.PI / 2);
  const m = new THREE.MeshStandardMaterial({ color: 0x0f4a55, roughness: 0.08, metalness: 0.1 });
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = clock.uni;
    sh.vertexShader = sh.vertexShader.replace("void main() {", "varying vec3 vW;\nvoid main() {")
      .replace("#include <project_vertex>", "#include <project_vertex>\nvW = (modelMatrix*vec4(transformed,1.0)).xyz;");
    sh.fragmentShader = sh.fragmentShader
      .replace("void main() {", `uniform float uTime; varying vec3 vW;\n${GLSL_NOISE}\nvoid main() {`)
      .replace("#include <normal_fragment_maps>", `#include <normal_fragment_maps>
{ vec2 p = vW.xz*0.35; float t = uTime*0.6;
  float nx = vnoise(p+vec2(t,0.0)) - vnoise(p*1.9-vec2(0.0,t)); float nz = vnoise(p.yx+vec2(0.0,t*0.8)) - vnoise(p*2.3+vec2(t,0.0));
  normal = normalize(normal + (viewMatrix*vec4(nx*0.12, 0.0, nz*0.12, 0.0)).xyz); }`);
  };
  const w = new THREE.Mesh(g, m);
  w.position.y = 0.05;
  w.receiveShadow = true;
  return w;
}

function buildBlocked(data) {
  // 0.5 m collision grid: buildings, town walls, water, the edge of the model
  BLK = 2;
  const S = SIZE * BLK, c = document.createElement("canvas");
  c.width = c.height = S;
  const x = c.getContext("2d");
  x.fillStyle = "#fff"; x.fillRect(0, 0, S, S);
  x.fillStyle = "#000";
  for (const o of [...data.buildings, ...data.walls, ...(data.landmarks || []).filter((l) => !l.solid).map((l) => ({ r: [l.footprint_local] }))]) {
    x.beginPath();
    for (const ring of o.r) ring.forEach(([X, Y], n) => (n ? x.lineTo(X * BLK, (SIZE - Y) * BLK) : x.moveTo(X * BLK, (SIZE - Y) * BLK)));
    x.fill("evenodd");
  }
  for (const lm of insides) {      // floors are open, furniture is not
    const rect = ([a, b, c, d]) => { x.beginPath(); [[a, b], [c, b], [c, d], [a, d]].forEach(([u, v], n) => { const [X, Y] = modelXY(lm, u, v); n ? x.lineTo(X * BLK, (SIZE - Y) * BLK) : x.moveTo(X * BLK, (SIZE - Y) * BLK); }); x.fill(); };
    x.fillStyle = "#fff"; lm.inside.floors.forEach(rect);
    x.fillStyle = "#000"; lm.inside.solid.forEach(rect);
  }
  for (const lm of data.landmarks || []) for (const [a, b, c, d] of lm.solid || []) {   // open grounds (a cemetery): only these rectangles stop you
    x.beginPath(); [[a, b], [c, b], [c, d], [a, d]].forEach(([u, v], n) => { const [X, Y] = modelXY(lm, u, v); n ? x.lineTo(X * BLK, (SIZE - Y) * BLK) : x.moveTo(X * BLK, (SIZE - Y) * BLK); }); x.fill();
  }
  if (fine) {                      // the terrace walls stop the walker (gaps in them are gates)
    x.strokeStyle = "#000"; x.lineCap = "butt";
    for (const w of fine.walls) {
      x.beginPath(); x.lineWidth = Math.max(w.t, 0.5) * BLK;
      w.line.forEach(([a, b], n) => { const [X, Y] = fine.xy((a - fine.x0) / fine.step, (b - fine.y0) / fine.step); n ? x.lineTo(X * BLK, (SIZE - Y) * BLK) : x.moveTo(X * BLK, (SIZE - Y) * BLK); });
      x.stroke();
    }
  }
  const img = x.getImageData(0, 0, S, S).data;
  blocked = new Uint8Array(S * S);
  for (let r = 0; r < S; r++)
    for (let q = 0; q < S; q++) {
      const Y = SIZE - (r + 0.5) / BLK, X = (q + 0.5) / BLK;
      blocked[r * S + q] = img[4 * (r * S + q)] < 128 || hAt(X, Y) < 0.2 || X < 3 || Y < 3 || X > SIZE - 3 || Y > SIZE - 3 ? 1 : 0;
    }
}
const isBlocked = (X, Y) => {
  const S = SIZE * BLK, q = Math.floor(X * BLK), r = Math.floor((SIZE - Y) * BLK);
  return q < 0 || r < 0 || q >= S || r >= S || blocked[r * S + q] === 1;
};
const free = (X, Y) => ![[RADIUS, 0], [-RADIUS, 0], [0, RADIUS], [0, -RADIUS], [0, 0]].some(([a, b]) => isBlocked(X + a, Y + b));

// ---------------------------------------------------------------- controls
const clock = { uni: { value: 0 }, last: performance.now() };
// bird's-eye view: map-style controls (drag slides over the ground, scroll zooms towards the cursor,
// right-drag or Ctrl+drag turns and tilts), from just above the roofs up to the whole town
const orbit = new MapControls(camera, canvas);
orbit.enabled = false;
orbit.enableDamping = true;
orbit.dampingFactor = 0.09;
orbit.screenSpacePanning = false;
orbit.zoomToCursor = true;
orbit.maxPolarAngle = Math.PI * 0.46;
orbit.minDistance = 14;
orbit.maxDistance = 1800;
const keys = new Set();
const me = { X: 0, Y: 0, eye: 0 };
let mode = "intro"; // intro | walk | aerial | fly (a camera move between them)
const REDUCED = matchMedia("(prefers-reduced-motion: reduce)").matches;

addEventListener("keydown", (e) => {
  if (e.target instanceof HTMLInputElement) return;
  keys.add(e.code);
  if (e.code === "KeyM") {
    if (mode === "walk") setMode("aerial");
    else if (mode === "aerial") landAtCentre();
  }
});
addEventListener("keyup", (e) => keys.delete(e.code));
addEventListener("blur", () => keys.clear());

function hint(text) {
  const h = $("hint");
  h.textContent = text;
  h.hidden = !text;
}

const AERIAL_HINT = "Drag to move · scroll to zoom · right-drag or Ctrl+drag to turn · double-click to land";

function setMode(m) {
  $("intro").hidden = true;
  $("hud").hidden = false;
  if (m === "walk") return enterWalk();
  // rise from where we stand to a view over the spot, facing the same way
  if (document.pointerLockElement) document.exitPointerLock();
  const look = new THREE.Vector3();
  camera.getWorldDirection(look);
  const head = flat(look);
  const ground = new THREE.Vector3(me.X - H, hAt(me.X, me.Y), H - me.Y);
  const to = ground.clone().addScaledVector(head, -230).setY(ground.y + 240);
  $("cross").style.display = "none";
  $("mode").textContent = "Walk here";
  hint(AERIAL_HINT);
  fly(camera.position.clone().addScaledVector(look, 20), to, ground, 1.3, enterAerial);
}

function enterWalk() {
  mode = "walk";
  orbit.enabled = false;
  $("cross").style.display = "block";
  camera.position.set(me.X - H, me.eye, H - me.Y);
  const d = new THREE.Vector3();
  camera.getWorldDirection(d);
  view.yaw = Math.atan2(-d.x, -d.z); // level the view, keep the heading
  view.pitch = 0;
  applyView();
  $("mode").textContent = "Bird's-eye view";
  hint("Drag to look around · W A S D to walk · M for bird's-eye view");
}

function enterAerial() {
  mode = "aerial";
  orbit.enabled = true;
  orbit.update();
  $("mode").textContent = "Walk here";
}

const flat = (v) => { const f = new THREE.Vector3(v.x, 0, v.z); return f.lengthSq() < 1e-8 ? f.set(0, 0, -1) : f.normalize(); };

// ---- camera moves: glide the eye and the point it looks at, eased, then hand over to a mode
let flight = null;
function fly(lookFrom, posTo, lookTo, seconds, done) {
  mode = "fly";
  orbit.enabled = false;
  flight = { p0: camera.position.clone(), p1: posTo, t0: lookFrom, t1: lookTo, dur: REDUCED ? 0.01 : seconds, t: 0, done };
}
function advanceFlight(dt) {
  const f = flight;
  f.t = Math.min(1, f.t + dt / f.dur);
  const e = f.t < 0.5 ? 4 * f.t ** 3 : 1 - (-2 * f.t + 2) ** 3 / 2; // ease in and out
  camera.position.lerpVectors(f.p0, f.p1, e);
  const look = new THREE.Vector3().lerpVectors(f.t0, f.t1, e);
  camera.lookAt(look);
  orbit.target.copy(look);
  if (f.t >= 1) { flight = null; f.done(); }
}

// land on a spot: glide down to eye height, keep facing the way the view faces
function landAt(X, Y) {
  const look = new THREE.Vector3();
  camera.getWorldDirection(look);
  const head = flat(look);
  placeAt(X, Y);
  const eye = new THREE.Vector3(me.X - H, me.eye, H - me.Y);
  hint("");
  fly(orbit.target.clone(), eye, eye.clone().addScaledVector(head, 12), 1.5, enterWalk);
}
function landAtCentre() {
  landAt(orbit.target.x + H, H - orbit.target.z);
}

// glide the bird's-eye view sideways so it looks at (X, Y), keeping height and angle
function glideTo(X, Y, seconds = 0.7) {
  const to = new THREE.Vector3(X - H, hAt(X, Y), H - Y);
  const pos = camera.position.clone().add(to.clone().sub(orbit.target));
  fly(orbit.target.clone(), pos, to, seconds, enterAerial);
}
// "Go to" buttons: fly the bird's-eye view to each hand-modelled landmark, seen from the south-west
function visitLandmark(lm) {
  const fp = lm.footprint_local;
  let X = 0, Y = 0, ext = 0;
  for (const [x, y] of fp) { X += x / fp.length; Y += y / fp.length; }
  for (const [x, y] of fp) ext = Math.max(ext, Math.hypot(x - X, y - Y));
  const d = Math.max(22, ext * 4.5), el = 0.62;                   // distance and elevation angle
  const to = new THREE.Vector3(X - H, hAt(X, Y) + 2, H - Y);
  const pos = to.clone().add(new THREE.Vector3(-0.6 * Math.cos(el) * d, Math.sin(el) * d, 0.8 * Math.cos(el) * d));
  const look = new THREE.Vector3();
  camera.getWorldDirection(look);
  const from = mode !== "walk" ? orbit.target.clone() : camera.position.clone().addScaledVector(look, 20);
  hint(AERIAL_HINT);
  fly(from, pos, to, 1.6, enterAerial);
}
function addLandmarkButtons(list) {
  if (!list.length) return;
  const row = document.createElement("div");
  row.className = "row goto";
  row.innerHTML = "<small>Go to</small>";
  for (const lm of list) {
    const b = document.createElement("button");
    b.className = "ghost";
    b.textContent = lm.name;
    b.onclick = () => { if (mode !== "intro") visitLandmark(lm); };
    row.append(b);
  }
  $("ctrl").append(row);
  for (const lm of list.filter((l) => l.live)) {
    const look = document.createElement("div");
    look.className = "row goto";
    look.innerHTML = "<small></small>";
    look.firstChild.textContent = `Look inside: ${lm.name}`;
    const add = (text, fn) => { const b = document.createElement("button"); b.className = "ghost"; b.textContent = text; b.onclick = () => { if (mode !== "intro") fn(b); }; look.append(b); };
    const [cx, cy] = modelXY(lm, ...lm.inside.middle);
    for (const k in PARTS) { const text = lm.inside.labels?.[k] || PARTS[k]; add(text[0], (b) => {
      const p = lm.live.part[k];
      p.open = !p.open;
      b.textContent = text[p.open ? 1 : 0];
      b.setAttribute("aria-pressed", p.open);
      const at = mode === "walk" ? [me.X, me.Y] : [orbit.target.x + H, H - orbit.target.z];
      if (p.open && Math.hypot(at[0] - cx, at[1] - cy) > 30) visitInside(lm, cx, cy);
    }); }
    add("Walk in", () => {
      flight = null;                    // a camera flight still under way would carry you off again
      const go = () => {
        placeAt(...modelXY(lm, ...lm.inside.stand));
        view.yaw = Math.atan2(lm.x_axis[1], lm.x_axis[0]) - Math.PI / 2 + (lm.inside.look || 0); view.pitch = 0.02;      // facing the altar
        camera.position.set(me.X - H, me.eye, H - me.Y);
        applyView();
      };
      if (mode !== "walk") enterWalk();
      go();
    });
    $("ctrl").append(look);
  }
}
function visitInside(lm, X, Y) {           // from the south, high enough to see over the walls
  const to = new THREE.Vector3(X - H, hAt(X, Y), H - Y), pos = to.clone().add(new THREE.Vector3(...(lm.inside.from || [-3, 17, 15]))), look = new THREE.Vector3();
  camera.getWorldDirection(look);
  fly(mode !== "walk" ? orbit.target.clone() : camera.position.clone().addScaledVector(look, 20), pos, to, 1.6, enterAerial);
}
function shiftView(dx, dz) {
  orbit.target.x += dx; orbit.target.z += dz;
  camera.position.x += dx; camera.position.z += dz;
}

// bird's-eye keyboard: W A S D / arrows slide, Q E turn, R F (or + -) zoom; speed grows with height
function stepAerial(dt) {
  const k = (...codes) => codes.some((c) => keys.has(c));
  const f = k("KeyW", "ArrowUp") - k("KeyS", "ArrowDown");
  const r = k("KeyD", "ArrowRight") - k("KeyA", "ArrowLeft");
  const turnK = k("KeyQ") - k("KeyE");
  const zoomK = k("KeyF", "Minus", "NumpadSubtract") - k("KeyR", "Equal", "NumpadAdd");
  if (!(f || r || turnK || zoomK)) return;
  const off = camera.position.clone().sub(orbit.target);
  const dist = off.length();
  const fast = k("ShiftLeft", "ShiftRight") ? 2.5 : 1;
  if (f || r) {
    const fwd = flat(off.clone().negate());
    const sp = (Math.max(30, dist) * 0.8 * fast * dt) / Math.hypot(f, r);
    shiftView((fwd.x * f - fwd.z * r) * sp, (fwd.z * f + fwd.x * r) * sp);
  }
  if (turnK) {
    off.applyAxisAngle(new THREE.Vector3(0, 1, 0), turnK * 1.3 * dt);
    camera.position.copy(orbit.target).add(off);
  }
  if (zoomK) {
    off.setLength(THREE.MathUtils.clamp(dist * Math.exp(zoomK * 1.4 * fast * dt), orbit.minDistance, orbit.maxDistance));
    camera.position.copy(orbit.target).add(off);
  }
}

// keep the bird's-eye view over the model, its centre on the ground and the eye above the roofs
function keepAerialInBounds() {
  const t = orbit.target;
  shiftView(THREE.MathUtils.clamp(t.x, -H, H) - t.x, THREE.MathUtils.clamp(t.z, -H, H) - t.z);
  const dy = (hAt(t.x + H, H - t.z) - t.y) * 0.15;
  t.y += dy; camera.position.y += dy;
  const floor = hAt(camera.position.x + H, H - camera.position.z) + 12;
  if (camera.position.y < floor) camera.position.y = floor;
}
// looking around: drag with mouse or finger; double-click captures the mouse where the browser allows it
const view = { yaw: 0, pitch: 0, drag: null };
function applyView() {
  camera.rotation.order = "YXZ";
  camera.rotation.set(view.pitch, view.yaw, 0);
}
function turn(dx, dy) {
  view.yaw -= dx * 0.0032;
  view.pitch = THREE.MathUtils.clamp(view.pitch - dy * 0.0032, -1.45, 1.45);
  applyView();
}
canvas.addEventListener("pointerdown", (e) => {
  if (mode !== "walk") return;
  view.drag = { x: e.clientX, y: e.clientY, id: e.pointerId };
  canvas.setPointerCapture(e.pointerId);
  hint("");
});
canvas.addEventListener("pointermove", (e) => {
  if (mode !== "walk") return;
  if (document.pointerLockElement === canvas) return turn(e.movementX, e.movementY);
  if (!view.drag || view.drag.id !== e.pointerId) return;
  turn(e.clientX - view.drag.x, e.clientY - view.drag.y);
  view.drag.x = e.clientX; view.drag.y = e.clientY;
});
const endDrag = () => { view.drag = null; };
canvas.addEventListener("pointerup", endDrag);
canvas.addEventListener("pointercancel", endDrag);
canvas.addEventListener("dblclick", () => {
  if (mode !== "walk" || document.pointerLockElement) return;
  try { const p = canvas.requestPointerLock(); if (p && p.catch) p.catch(() => {}); } catch (_) { /* not allowed here: dragging still works */ }
});
// on-screen arrows (touch screens) press the same keys
for (const b of document.querySelectorAll("#pad [data-k]")) {
  const k = b.dataset.k;
  b.addEventListener("pointerdown", (e) => { e.preventDefault(); keys.add(k); });
  for (const ev of ["pointerup", "pointerleave", "pointercancel"]) b.addEventListener(ev, () => keys.delete(k));
}
canvas.addEventListener("dblclick", (e) => {
  if (mode !== "aerial") return;
  const ray = new THREE.Raycaster();
  ray.setFromCamera(new THREE.Vector2((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1), camera);
  const p = ray.ray.origin.clone(), d = ray.ray.direction;
  for (let s = 0; s < 9000; s++) {               // march the ray down to the terrain
    p.addScaledVector(d, 1);
    const X = p.x + H, Y = H - p.z;
    if (X < 0 || Y < 0 || X > SIZE || Y > SIZE) continue;
    if (p.y <= hAt(X, Y) + 0.5) { landAt(X, Y); return; }
  }
});

function placeAt(X, Y) {
  // nearest free spot (spiral search on the 0.5 m grid)
  for (let r = 0; r < 120; r += 0.5)
    for (let a = 0; a < 16; a++) {
      const x = X + r * Math.cos((a * Math.PI) / 8), y = Y + r * Math.sin((a * Math.PI) / 8);
      if (free(x, y)) { me.X = x; me.Y = y; me.eye = hAt(x, y) + EYE; return; }
    }
}

function openSpot(cx, cy, span) {
  // the most open place near (cx, cy): a square rather than a lane, and the heading with the longest view
  let best = [cx, cy, 0];
  const clear = (X, Y, rMax) => {
    for (let r = 1; r <= rMax; r++)
      for (let a = 0; a < 12; a++)
        if (isBlocked(X + r * Math.cos((a * Math.PI) / 6), Y + r * Math.sin((a * Math.PI) / 6))) return r;
    return rMax;
  };
  for (let X = cx - span; X <= cx + span; X += 3)
    for (let Y = cy - span; Y <= cy + span; Y += 3) {
      const c = clear(X, Y, 25);
      if (c > best[2]) best = [X, Y, c];
    }
  let yaw = 0, far = 0;
  for (let a = 0; a < 32; a++) {
    const ang = (a * Math.PI) / 16;
    let r = 1;
    while (r < 300 && !isBlocked(best[0] + r * Math.cos(ang), best[1] + r * Math.sin(ang))) r += 1;
    if (r > far) { far = r; yaw = ang; }
  }
  return { X: best[0], Y: best[1], yaw }; // yaw: angle from east, counter-clockwise
}

function step(dt) {
  if (mode === "aerial") return stepAerial(dt);
  if (mode !== "walk") return;
  const f = (keys.has("KeyW") || keys.has("ArrowUp")) - (keys.has("KeyS") || keys.has("ArrowDown"));
  const r = (keys.has("KeyD") || keys.has("ArrowRight")) - (keys.has("KeyA") || keys.has("ArrowLeft"));
  if (f || r) {
    const dir = new THREE.Vector3();
    camera.getWorldDirection(dir);
    const fx = dir.x, fy = -dir.z, len = Math.hypot(fx, fy) || 1;
    const sp = (keys.has("ShiftLeft") || keys.has("ShiftRight") ? RUN : WALK) * dt / Math.hypot(f, r);
    const mx = ((fx * f + fy * r) / len) * sp, my = ((fy * f - fx * r) / len) * sp;
    if (free(me.X + mx, me.Y)) me.X += mx;
    if (free(me.X, me.Y + my)) me.Y += my;
  }
  const target = hAt(me.X, me.Y) + EYE;
  me.eye += (target - me.eye) * Math.min(1, dt * 10);
  camera.position.set(me.X - H, me.eye, H - me.Y);
}

// ---------------------------------------------------------------- minimap
const mini = $("mini"), mctx = mini.getContext("2d");
let miniBg = null;
function drawMini() {
  if (!miniBg) return;
  const S = mini.width, k = S / SIZE;
  mctx.drawImage(miniBg, 0, 0, S, S);
  if (mode === "aerial" || mode === "fly") {
    // the patch of ground in view: the four screen corners projected onto the ground plane
    const gy = orbit.target.y, o = camera.position, pts = [];
    for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      const d = new THREE.Vector3(sx, sy, 0.5).unproject(camera).sub(o).normalize();
      const t = d.y < -0.02 ? Math.min((gy - o.y) / d.y, 4000) : 4000;
      const g = o.clone().addScaledVector(d.y < -0.02 ? d : flat(d), t);
      pts.push([(g.x + H) * k, (H - g.z) * k]);
    }
    mctx.fillStyle = "rgba(255,255,255,.28)"; mctx.strokeStyle = "rgba(255,255,255,.9)"; mctx.lineWidth = 2;
    mctx.beginPath(); pts.forEach(([x, y], i) => (i ? mctx.lineTo(x, y) : mctx.moveTo(x, y)));
    mctx.closePath(); mctx.fill(); mctx.stroke();
    const cx = (orbit.target.x + H) * k, cy = (H - orbit.target.z) * k;
    mctx.fillStyle = "#c4532e"; mctx.strokeStyle = "#fff"; mctx.lineWidth = 3;
    mctx.beginPath(); mctx.arc(cx, cy, 6, 0, Math.PI * 2); mctx.fill(); mctx.stroke();
    return;
  }
  const X = me.X, Y = me.Y;
  const dir = new THREE.Vector3();
  camera.getWorldDirection(dir);
  const ang = Math.atan2(-dir.z, dir.x);
  const px = X * k, py = (SIZE - Y) * k;
  mctx.fillStyle = "rgba(255,255,255,.35)";
  mctx.beginPath(); mctx.moveTo(px, py);
  mctx.arc(px, py, 46, -ang - 0.6, -ang + 0.6); mctx.closePath(); mctx.fill();
  mctx.fillStyle = "#c4532e"; mctx.strokeStyle = "#fff"; mctx.lineWidth = 3;
  mctx.beginPath(); mctx.arc(px, py, 8, 0, Math.PI * 2); mctx.fill(); mctx.stroke();
}
// the minimap: on foot a click jumps there; in the bird's-eye view a click glides there and a drag slides along
const miniXY = (e) => {
  const b = mini.getBoundingClientRect();
  return [THREE.MathUtils.clamp(((e.clientX - b.left) / b.width) * SIZE, 0, SIZE), THREE.MathUtils.clamp(SIZE - ((e.clientY - b.top) / b.height) * SIZE, 0, SIZE)];
};
let miniDrag = null;
mini.addEventListener("pointerdown", (e) => {
  const [X, Y] = miniXY(e);
  if (mode === "walk") { placeAt(X, Y); camera.position.set(me.X - H, me.eye, H - me.Y); return; }
  if (mode !== "aerial") return;
  miniDrag = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: false };
  mini.setPointerCapture(e.pointerId);
  glideTo(X, Y);
});
mini.addEventListener("pointermove", (e) => {
  if (!miniDrag || miniDrag.id !== e.pointerId) return;
  if (!miniDrag.moved && Math.hypot(e.clientX - miniDrag.x, e.clientY - miniDrag.y) < 4) return;
  miniDrag.moved = true;
  if (flight) { flight = null; enterAerial(); }   // a real drag takes over from the glide
  const [X, Y] = miniXY(e);
  shiftView(X - H - orbit.target.x, H - Y - orbit.target.z);
});
const endMini = () => { miniDrag = null; };
mini.addEventListener("pointerup", endMini);
mini.addEventListener("pointercancel", endMini);

// ---------------------------------------------------------------- start
async function decodeTerrain(blob) {
  // terrain.png: centimetres above -100 m in 16 bits (R high byte, G low byte), north row first
  const bmp = await createImageBitmap(blob, { colorSpaceConversion: "none", premultiplyAlpha: "none" });
  const c = document.createElement("canvas");
  c.width = bmp.width; c.height = bmp.height;
  const x = c.getContext("2d", { willReadFrequently: true });
  x.drawImage(bmp, 0, 0);
  const px = x.getImageData(0, 0, c.width, c.height).data;
  const out = new Float32Array(N * N);
  for (let i = 0; i < N; i++)            // i = row from the south
    for (let j = 0; j < N; j++) {
      const k = 4 * ((N - 1 - i) * N + j);
      out[i * N + j] = (px[k] * 256 + px[k + 1]) / 100 - 100;
    }
  return out;
}

// a landmark with an interior: parts named "roof|..." and "south|..." lift away, "doorl|..." and "doorr|..." swing inwards
// (inside.labels renames a button, inside.look turns the walk-in view from local +X, inside.door.fixed: the door is not in the south part)
const PARTS = { roof: ["Lift the roof", "Put the roof back", [0, 14, 0]], south: ["Open the south side", "Close the south side", [0, 0, 14]] };
function openUp(lm, root) {
  const nodes = [...root.children], part = {};
  const take = (name, px = 0, pz = 0) => {
    const g = new THREE.Group();
    g.position.set(px, 0, pz);
    for (const o of nodes) if (o.name.startsWith(name)) { o.position.x -= px; o.position.z -= pz; g.add(o); }
    root.add(g);
    return g;
  };
  for (const k in PARTS) part[k] = { g: take(k), open: false, t: 0 };
  const [l, r] = lm.inside.door.hinges, fixed = lm.inside.door.fixed;
  const doors = [[take("doorl", l[0], -l[1]), 1], [take("doorr", r[0], -r[1]), -1]];
  root.traverse((o) => {
    if (o.isMesh && o.material.name === "MT_Glass") { o.castShadow = false; Object.assign(o.material, { transparent: true, opacity: 0.45, depthWrite: false }); }
  });
  let swing = 0;
  lm.live = {
    part,
    update(dt) {
      for (const k in PARTS) {
        const p = part[k], to = p.open ? 1 : 0;
        if (p.t !== to) {
          p.t = REDUCED ? to : THREE.MathUtils.clamp(p.t + Math.sign(to - p.t) * dt / 1.4, 0, 1);
          const e = p.t * p.t * (3 - 2 * p.t);
          p.g.position.set(...PARTS[k][2].map((v) => v * e));
          p.g.visible = p.t < 1;
        }
      }
      const [x, y] = localXY(lm, me.X, me.Y), [dx, dy, near] = lm.inside.door.near;      // the door opens as you come up to it, or once you are inside
      const want = mode === "walk" && (Math.hypot(x - dx, y - dy) < near || (part.south.open && !fixed)) ? 1 : 0;
      if (swing !== want) {
        swing = THREE.MathUtils.clamp(swing + Math.sign(want - swing) * dt / 0.9, 0, 1);
        for (const [g, s] of doors) g.rotation.y = s * swing * swing * (3 - 2 * swing) * 1.53;
      }
      for (const [g] of doors) g.visible = fixed || part.south.t < 0.02;
    },
  };
}

async function loadLandmarks(list) {
  // hand-modelled buildings (IngeTrazo GLB: X along x_axis, Y along y_axis, Z up -> glTF x, y=up, z=-Y)
  const loader = new GLTFLoader();
  for (const lm of list) {
    try {
      const blob = await fetchBytes(lm.glb, "scene", 4);
      // glTF JSON with embedded buffers; textures (if any) sit beside it as .jpg files. Fetch them here, with
      // fetchBytes' retries: GLTFLoader tries each image once and leaves the surface white if it fails
      // (antivirus web shields and flaky connections drop some image downloads).
      const base = lm.glb.replace(/[^/]*$/, "");
      const json = JSON.parse(await blob.text());
      await Promise.all((json.images || []).map(async (im) => {
        if (!im.uri || im.uri.startsWith("data:")) return;
        try { im.uri = URL.createObjectURL(await fetchBytes(base + im.uri, "scene", 5)); }
        catch (err) { console.warn(`landmark ${lm.name}: texture ${im.uri} not loaded`, err); }
      }));
      const gltf = await loader.parseAsync(JSON.stringify(json), base);
      const root = gltf.scene;
      root.getObjectByName("Engineer")?.removeFromParent();          // IngeTrazo's 1.7 m scale figure
      root.traverse((o) => {
        if (o.isMesh) {
          o.castShadow = o.receiveShadow = true;
          for (const m of [].concat(o.material)) {
            if (lm.srgb_colours && !m.userData.fixed) {   // IngeTrazo writes sRGB colours where glTF expects linear ones
              m.color.convertSRGBToLinear();
              m.userData.fixed = true;
            }
            if (!m.roughnessMap) m.roughness = Math.max(m.roughness ?? 0.9, 0.75);
            m.metalness = 0;
            for (const t of [m.map, m.normalMap, m.roughnessMap]) if (t) t.anisotropy = renderer.capabilities.getMaxAnisotropy();
          }
        }
      });
      const [ax, ay] = lm.x_axis, [bx, by] = lm.y_axis, [ox, oy] = lm.origin;
      const holder = new THREE.Group();
      holder.matrixAutoUpdate = false;
      holder.matrix.makeBasis(new THREE.Vector3(ax, 0, -ay), new THREE.Vector3(0, 1, 0), new THREE.Vector3(-bx, 0, by))
        .setPosition(ox - H, lm.z0, H - oy);
      holder.add(root);
      if (lm.inside) openUp(lm, root);
      scene.add(holder);
    } catch (err) {
      console.warn(`landmark ${lm.name} not loaded`, err);
    }
  }
}

// ---------------------------------------------------------------- ground cover and trees (optional files)
const GROUND_KINDS = ["dry", "lush", "scrub", "litter", "rock", "gravel"];   // order used in the terrain shader ("scrub" = stony earth)
async function loadGround() {
  try {
    const res = await fetch("data/ground.json", { cache: "no-cache" });
    if (!res.ok) return null;
    const desc = await res.json();
    // all the ground textures in two texture arrays (a fragment shader may only use 16 separate textures)
    const S = 1024;
    const stack = async (key, colorSpace) => {
      const px = new Uint8Array(S * S * 4 * GROUND_KINDS.length);
      await Promise.all(GROUND_KINDS.map(async (k, l) => {
        const bmp = await createImageBitmap(await fetchBytes(desc[k][key], "ortho", 5));   // retried: big downloads sometimes reset
        const c = document.createElement("canvas");
        c.width = c.height = S;
        const x = c.getContext("2d", { willReadFrequently: true });
        x.translate(0, S); x.scale(1, -1);             // first row at the bottom, as for ordinary textures
        x.drawImage(bmp, 0, 0, S, S);
        px.set(x.getImageData(0, 0, S, S).data, l * S * S * 4);
      }));
      const t = new THREE.DataArrayTexture(px, S, S, GROUND_KINDS.length);
      t.colorSpace = colorSpace;
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter;
      t.generateMipmaps = true;
      t.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
      t.needsUpdate = true;
      return t;
    };
    const map = async (file) => {
      const t = await new THREE.TextureLoader().loadAsync(URL.createObjectURL(await fetchBytes(file, "ortho", 4)));
      t.colorSpace = THREE.NoColorSpace;
      return t;
    };
    const [tex, nor, mask, mask2] = await Promise.all([stack("file", THREE.SRGBColorSpace), stack("nor", THREE.NoColorSpace),
      map("data/ground.png"), map("data/ground2.png")]);
    return { desc, tex, nor, mask, mask2 };
  } catch (err) {
    console.warn("ground textures not loaded", err);
    return null;
  }
}

// ---------------------------------------------------------------- grass and stones round the walker
// A fixed set of tufts that follows the eye: the vertex shader wraps each one into a square round the
// camera, stands it on the terrain, and makes it green grass, straw, heath or nothing from the cover maps.
function buildUndergrowth(ground, streetTex) {
  const rnd = (() => { let a = 12345; return () => { a = (a * 1664525 + 1013904223) >>> 0; return a / 4294967296; }; })();
  const hTex = new THREE.DataTexture(heights, N, N, THREE.RedFormat, THREE.FloatType);
  hTex.needsUpdate = true;
  const bs = SIZE * BLK, free8 = new Uint8Array(bs * bs);
  for (let k = 0; k < free8.length; k++) free8[k] = blocked[k] ? 0 : 255;
  for (const lm of insides) for (const [a, b, c, d] of lm.inside.floors)          // nor on a building's floors
    for (let u = a; u <= c; u += 0.2) for (let v = b; v <= d; v += 0.2) { const [X, Y] = modelXY(lm, u, v); free8[Math.floor((SIZE - Y) * BLK) * bs + Math.floor(X * BLK)] = 0; }
  if (fine) for (let k = 0; k < fine.zone.length; k++)          // no grass on paved floors (zone 4)
    if (fine.zone[k] === "4") { const [X, Y] = fine.xy(k % fine.nx, Math.floor(k / fine.nx)); free8[Math.floor((SIZE - Y) * BLK) * bs + Math.floor(X * BLK)] = 0; }
  const bTex = new THREE.DataTexture(free8, bs, bs, THREE.RedFormat, THREE.UnsignedByteType);
  bTex.needsUpdate = true;
  const tuft = (blades, spread, width) => {
    const p = [], n = [], tip = [];
    for (let i = 0; i < blades; i++) {
      const a = rnd() * 6.283, r = Math.sqrt(rnd()) * spread, x = Math.cos(a) * r, z = Math.sin(a) * r;
      const f = rnd() * 6.283, h = 0.55 + 0.45 * rnd(), lean = 0.12 + 0.38 * rnd(), w = width * (0.7 + 0.6 * rnd());
      const cx = Math.cos(f), cz = Math.sin(f), at = (t, s) => [x + cz * w * s * (1 - 0.35 * t) + cx * lean * h * t * t, h * t, z - cx * w * s * (1 - 0.35 * t) + cz * lean * h * t * t];
      const q = [at(0, -1), at(0, 1), at(0.55, 1), at(0.55, -1), at(1, 0)];
      for (const k of [0, 1, 2, 0, 2, 3, 3, 2, 4]) { p.push(...q[k]); n.push(cx, 0, cz); tip.push([0, 0, 0.55, 0.55, 1][k]); }
    }
    const g = new THREE.InstancedBufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(p, 3));
    g.setAttribute("normal", new THREE.Float32BufferAttribute(n, 3));
    g.setAttribute("aTip", new THREE.Float32BufferAttribute(tip, 1));
    return g;
  };
  const stone = () => {
    const src = new THREE.IcosahedronGeometry(1, 1), P = src.attributes.position, g = new THREE.InstancedBufferGeometry();
    for (let k = 0; k < P.count; k++) {
      const [x, y, z] = [P.getX(k), P.getY(k), P.getZ(k)], f = 0.8 + 0.22 * Math.sin(3.1 * x + 1) * Math.sin(2.7 * z + 2) + 0.14 * Math.sin(5 * y + 3 * x);
      P.setXYZ(k, x * f * 1.15, y * f * 0.62, z * f * 0.9);
    }
    src.computeVertexNormals();
    g.setAttribute("position", P); g.setAttribute("normal", src.attributes.normal);
    g.setAttribute("aTip", new THREE.Float32BufferAttribute(new Float32Array(P.count).fill(1), 1));
    return g;
  };
  const eye = { value: new THREE.Vector2() }, shared = { uSize: { value: SIZE }, uGMask: { value: ground.mask }, uGMask2: { value: ground.mask2 },
    uStreet: { value: streetTex }, uHgt: { value: hTex }, uFree: { value: bTex }, uWall: { value: streetTex.userData.wall }, uEye: eye, uTime: clock.uni };
  if (fine) {
    const t = new THREE.DataTexture(fine.h, fine.nx, fine.ny, THREE.RedFormat, THREE.FloatType);
    t.needsUpdate = true;
    Object.assign(shared, { uFine: { value: t }, uFineO: { value: new THREE.Vector4(...fine.origin, fine.x0, fine.y0) }, uFineA: { value: new THREE.Vector4(...fine.x_axis, ...fine.y_axis) } });
  }
  const make = (g, count, box, isStone, size) => {
    const o = new Float32Array(count * 2), r = new Float32Array(count * 4);
    for (let i = 0; i < o.length; i++) o[i] = rnd();
    for (let i = 0; i < r.length; i++) r[i] = rnd();
    g.setAttribute("aOff", new THREE.InstancedBufferAttribute(o, 2));
    g.setAttribute("aRnd", new THREE.InstancedBufferAttribute(r, 4));
    g.instanceCount = count;
    const m = new THREE.MeshStandardMaterial({ roughness: 0.95, envMapIntensity: 0.6, side: isStone ? THREE.FrontSide : THREE.DoubleSide });
    m.customProgramCacheKey = () => "undergrowth" + isStone;
    m.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, shared, { uBox: { value: box }, uScale: { value: size } });
      sh.vertexShader = sh.vertexShader.replace("void main() {", `attribute vec2 aOff; attribute vec4 aRnd; attribute float aTip;
uniform float uSize, uBox, uScale, uTime; uniform vec2 uEye; uniform sampler2D uStreet, uFree, uWall; uniform highp sampler2D uHgt;
varying vec3 vGC;
${GLSL_NOISE}${GLSL_COVER}
${fine ? `uniform highp sampler2D uFine; uniform vec4 uFineO, uFineA;` : ""}
float hgt(vec2 p){
${fine ? `{ vec2 d = p - uFineO.xy, g = (vec2(dot(d, uFineA.xy), dot(d, uFineA.zw)) - uFineO.zw) / ${fine.step.toFixed(4)}; ivec2 s = textureSize(uFine, 0), i = ivec2(floor(g)); vec2 f = fract(g);
  if (all(greaterThanEqual(i, ivec2(0))) && all(lessThan(i, s - 1)))
    return mix(mix(texelFetch(uFine, i, 0).r, texelFetch(uFine, i + ivec2(1,0), 0).r, f.x), mix(texelFetch(uFine, i + ivec2(0,1), 0).r, texelFetch(uFine, i + ivec2(1,1), 0).r, f.x), f.y); }` : ""}
  vec2 q = clamp(p, 0.0, uSize - 0.01) * float(${N - 1}) / uSize; ivec2 i = ivec2(q); vec2 f = q - vec2(i);
  return mix(mix(texelFetch(uHgt, i, 0).r, texelFetch(uHgt, i + ivec2(1,0), 0).r, f.x),
             mix(texelFetch(uHgt, i + ivec2(0,1), 0).r, texelFetch(uHgt, i + ivec2(1,1), 0).r, f.x), f.y); }
void main() {`)
        .replace("#include <beginnormal_vertex>", `
  vec2 wp = uEye + mod(aOff * uBox - uEye + 0.5 * uBox, uBox) - 0.5 * uBox;
  Cover cv = coverAt(wp);
  vec3 sm = textureLod(uStreet, wp / uSize, 0.0).rgb;
  float lane = max(sm.r, max(sm.g, sm.b)), open = textureLod(uFree, vec2(wp.x, uSize - wp.y) / uSize, 0.0).r;
  float inside = step(1.0, wp.x) * step(1.0, wp.y) * step(wp.x, uSize - 1.0) * step(wp.y, uSize - 1.0) * step(0.5, open);
  float z0 = hgt(wp), steep = length(vec2(hgt(wp + vec2(0.7,0.0)) - z0, hgt(wp + vec2(0.0,0.7)) - z0)) / 0.7;
  float fade = 1.0 - smoothstep(0.36 * uBox, 0.5 * uBox, distance(wp, uEye));
  float ca = cos(aRnd.x * 6.283), sa = sin(aRnd.x * 6.283); mat2 rot = mat2(ca, -sa, sa, ca);
  float clump = vnoise(wp * 0.8 + 90.0);
${isStone ? `
  float want = 0.25*cv.dry + 0.9*cv.bare + 0.55*cv.scrub + 0.35*cv.gravel + 0.12*cv.lush + 0.15*cv.litter + 0.7*smoothstep(0.7, 1.1, steep);
  want *= (1.0 - 0.93 * smoothstep(0.1, 0.5, lane)) * (0.4 + 1.2 * clump);
  float sz = uScale * (0.03 + 0.05 * aRnd.z + 0.22 * pow(aRnd.w, 9.0)) * step(aRnd.y, want) * inside * fade;
  vec3 gscale = vec3(sz, sz * (0.7 + 0.6 * aRnd.x), sz);
  vGC = lin(mix(vec3(0.43,0.41,0.36), vec3(0.62,0.58,0.50), fract(aRnd.w * 7.7)));
  vGC = mix(vGC, lin(vec3(0.42,0.43,0.25)), 0.4 * step(0.6, fract(aRnd.z * 5.3)));
  objectNormal.xz = rot * objectNormal.xz;` : `
  float grassy = 0.75*cv.dry + 1.0*cv.lush + 0.9*cv.scrub + 0.22*cv.litter + 0.10*cv.bare + 0.05*cv.gravel;
  grassy *= (1.0 - smoothstep(0.25, 0.75, lane)) * (1.0 - smoothstep(0.75, 1.2, steep));
  grassy *= mix(0.35 + 1.1 * clump, 1.0, cv.lush);
  float foot = lane * smoothstep(0.08, 0.35, textureLod(uWall, wp / uSize, 0.0).r) * smoothstep(0.35, 0.75, clump);
  grassy = max(grassy, 0.9 * foot);
  float kind = foot > 0.02 ? -1.0 : aRnd.z * (cv.dry + cv.lush + cv.scrub + 0.3*cv.litter + 0.001);
  bool isL = kind < cv.lush, isS = !isL && kind < cv.lush + cv.scrub;
  float hh = isL ? 0.09 + 0.13 * aRnd.w * (0.5 + clump) : isS ? 0.18 + 0.28 * aRnd.w : 0.10 + 0.24 * aRnd.w * (0.4 + clump);
  hh *= step(aRnd.y, grassy) * inside * fade * mix(1.0, 0.45, smoothstep(0.05, 0.3, lane));
  float thin = mix(0.5, 1.0, smoothstep(4.0, 22.0, distance(wp, uEye)));          // the coarse tufts are finer close by
  vec3 gscale = vec3(step(0.001, hh) * uScale * thin, hh, step(0.001, hh) * uScale * thin);
  vec3 cc = isL ? mix(C_LUSH * 1.02, vec3(0.42,0.46,0.22), aRnd.w) : isS ? mix(vec3(0.30,0.31,0.17), vec3(0.45,0.37,0.26), step(0.72, aRnd.w)) : mix(C_DRY * 0.92, vec3(0.72,0.62,0.41), aRnd.w);
  if (isL && aRnd.x > 0.86) cc = C_DRY;                        // dead stalks among the green
  vGC = lin(cc) * mix(0.55, 1.15, aTip);
  objectNormal = normalize(vec3(rot * objectNormal.xz * 0.35, 1.0).xzy);`}
#include <beginnormal_vertex>`.replace("#include <beginnormal_vertex>", ""))
        .replace("#include <begin_vertex>", `vec3 transformed = position * gscale;
  transformed.xz = rot * transformed.xz;
  ${isStone ? "" : "transformed.xz += aTip * aTip * hh * 0.16 * vec2(sin(uTime * 1.7 + wp.x * 0.5 + wp.y * 0.3), cos(uTime * 1.3 + wp.y * 0.6));"}
  transformed += vec3(wp.x - 0.5 * uSize, z0 - ${isStone ? "0.25 * gscale.y" : "0.015"}, 0.5 * uSize - wp.y);`);
      // objectNormal has to exist before the code above uses it
      sh.vertexShader = sh.vertexShader.replace("\n  vec2 wp = uEye + mod(", "\n  vec3 objectNormal = normal;\n  vec2 wp = uEye + mod(");
      sh.fragmentShader = sh.fragmentShader.replace("void main() {", "varying vec3 vGC;\nvoid main() {")
        .replace("#include <color_fragment>", "diffuseColor.rgb = vGC;")
        .replace("#include <normal_fragment_begin>", `#include <normal_fragment_begin>\n${isStone ? "" : "normal = normalize(vNormal);   // both faces of a blade take the light of the ground under it"}`);
    };
    const mesh = new THREE.Mesh(g, m);
    mesh.frustumCulled = false;
    mesh.receiveShadow = true;
    return mesh;
  };
  const light = matchMedia("(pointer: coarse)").matches ? 0.4 : 1;   // phones and tablets: fewer
  const group = new THREE.Group();
  group.add(make(tuft(7, 0.13, 0.0045), Math.round(24000 * light), 26, false, 1),      // dense and fine at your feet
            make(tuft(6, 0.22, 0.011), Math.round(34000 * light), 90, false, 1.25),    // coarser out to 45 m
            make(stone(), Math.round(5000 * light), 80, true, 1));
  group.userData.update = () => {
    const X = camera.position.x + H, Y = H - camera.position.z;
    eye.value.set(X, Y);
    group.visible = camera.position.y - hAt(X, Y) < 40;
  };
  return group;
}

function crownGeometry(clumps) {
  // a crown as a cluster of lumpy clumps (each its own rounded shading), inside a unit sphere;
  // clumps = 0: one lumpy ball, for trees far away
  const rnd = (k) => { const x = Math.sin(k * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); };
  const parts = [];
  const spots = [[0, clumps ? 0.1 : 0, 0, clumps ? 0.62 : 0.95]];
  for (let i = 0; i < clumps; i++) {
    const a = rnd(i) * 6.283, e = -0.35 + 0.95 * rnd(i + 20), d = 0.42 + 0.12 * rnd(i + 40);
    spots.push([Math.cos(a) * Math.cos(e) * d, Math.sin(e) * d * 0.9, Math.sin(a) * Math.cos(e) * d, 0.38 + 0.14 * rnd(i + 60)]);
  }
  spots.forEach(([x, y, z, r], i) => {
    const g = new THREE.IcosahedronGeometry(1, 1);
    const p = g.attributes.position, v = new THREE.Vector3();
    for (let k = 0; k < p.count; k++) {
      v.fromBufferAttribute(p, k);
      const f = 1 + 0.12 * Math.sin(5 * v.x + i) * Math.sin(4 * v.y + 2 * i) * Math.sin(6 * v.z + 1);
      p.setXYZ(k, x + v.x * r * f, y + v.y * r * f * 0.85, z + v.z * r * f);
    }
    g.deleteAttribute("uv");
    g.computeVertexNormals();
    // clump normals point out of the clump, bent towards out of the whole crown: soft, rounded light
    const nrm = g.attributes.normal;
    for (let k = 0; k < p.count; k++) {
      v.fromBufferAttribute(p, k).normalize();
      const n = new THREE.Vector3().fromBufferAttribute(nrm, k).lerp(v, 0.45).normalize();
      nrm.setXYZ(k, n.x, n.y, n.z);
    }
    parts.push(g);
  });
  return mergeGeometries(parts);
}

// Trees grown in tree_workshop/, each scaled to its LiDAR height and crown radius (all sweet chestnuts for now).
let grown = null;
async function grownTrees(t, F, count) {
  const { loadSpecies, plantTrees } = await import("./trees.js?v=6");
  // each tree's likely kind (tree_kinds.json, same order as trees.json); without it, or if it is out of date, all are chestnuts
  let kinds = null;
  for (let tries = 4; tries && !kinds; tries--)
    try { const res = await fetch("data/tree_kinds.json", { cache: "no-cache" }); if (!res.ok) break; kinds = await res.json(); } catch (e) { console.warn("tree kinds not loaded", e); }
  if (kinds && kinds.k.length !== count) { console.warn("tree_kinds.json does not match trees.json"); kinds = null; }
  const names = kinds ? [...new Set(kinds.draw)] : ["sweet_chestnut"], lists = Object.fromEntries(names.map((n) => [n, []]));
  const all = await Promise.all(names.map((n) => loadSpecies("trees/", n + ".gltf.json", clock.uni))), species = Object.fromEntries(names.map((n, i) => [n, all[i]]));
  const hsl = {}, clamp = THREE.MathUtils.clamp;
  for (let i = 0; i < count; i++) {
    const [X, Y, h, r, R, G, B] = t.slice(i * F, i * F + 7), rnd = Math.abs(Math.sin(i * 12.9898) * 43758.5453) % 1;
    const name = kinds ? kinds.draw[+kinds.k[i]] : names[0], { hue, sat, light } = species[name].tone;
    const color = new THREE.Color().setRGB(R / 255, G / 255, B / 255, THREE.SRGBColorSpace);
    color.getHSL(hsl, THREE.SRGBColorSpace);            // the photo's colour of this crown, brightened (it is in partial shade) and kept within its kind's greens
    color.setHSL(clamp(hsl.h - 0.05, ...hue) + 0.02 * rnd, clamp(hsl.s, ...sat), clamp(hsl.l * 2.2, ...light), THREE.SRGBColorSpace);
    lists[name].push({ x: X - H, y: hAt(X, Y) - 0.1, z: H - Y, h: h + 0.1, r, turn: rnd * 6.283, color });
  }
  grown = new THREE.Group(); grown.name = "trees";
  const parts = names.map((n) => plantTrees(species[n], lists[n])); parts.forEach((p, i) => { p.name = names[i]; }); grown.add(...parts);
  grown.userData.update = (at) => parts.forEach((p) => p.userData.update(at));
  console.log(`trees: ${names.map((n) => `${lists[n].length} ${n}`).join(", ")}`);
  return grown;
}

async function loadTrees() {
  try {
    const res = await fetch("data/trees.json", { cache: "no-cache" });
    if (!res.ok) return [];
    const { t, fields } = await res.json();
    const F = fields.length, count = t.length / F;
    if (STONE && wantGrown()) {
      try { slowWatch = { t, F, count, ms: [] }; return [await grownTrees(t, F, count)]; }
      catch (err) { console.warn("detailed trees not loaded, using the plain ones", err); grown = slowWatch = null; }
    }
    return plainTrees(t, F, count);
  } catch (err) {
    console.warn("trees not loaded", err);
    return [];
  }
}
// The trees from tree_workshop/ are for PCs and tablets (iPad); phones and slow machines get the plain round ones, without
// downloading the others. ?trees=new or ?trees=old overrules this.
let slowWatch = null;
const SLOW_KEY = "montesinho-trees-slow";   // the older "montesinho-trees" could be set by a window that was only in the background
function wantGrown() {
  const wish = new URLSearchParams(location.search).get("trees");
  if (wish === "new" || wish === "old") return wish === "new";
  let slow = null; try { slow = localStorage.getItem(SLOW_KEY); } catch (e) { /* storage blocked */ }
  if (slow && Date.now() - slow < 30 * 864e5) return false;             // this machine was too slow for them within the last month
  if (navigator.deviceMemory < 4 || navigator.connection?.saveData) return false;
  if (!matchMedia("(pointer: coarse)").matches) return !(navigator.hardwareConcurrency < 4);
  if (Math.min(screen.width, screen.height) < 700) return false;        // a phone
  // A tablet that runs out of memory reloads the page without a word: leave a mark while trying, and if it is still there next time, stop.
  try {
    if (localStorage.getItem("montesinho-trees-try")) { localStorage.removeItem("montesinho-trees-try"); localStorage.setItem(SLOW_KEY, Date.now()); return false; }
    localStorage.setItem("montesinho-trees-try", "1");
    const clear = () => localStorage.removeItem("montesinho-trees-try");
    addEventListener("pagehide", clear); document.addEventListener("visibilitychange", () => document.hidden && clear());
    setTimeout(clear, 120000);
  } catch (e) { /* storage blocked */ }
  return true;
}
// If the first seconds of real use run below about 24 frames a second, change to the plain trees. Remember it only if that really helped:
// if the plain trees are just as slow, something else was the cause, and the next visit tries the detailed ones again.
function watchSpeed(ms) {
  const w = slowWatch;
  if (document.hidden || !document.hasFocus() || mode === "intro" || ms > 500) { w.ms.length = 0; return; }   // browsers slow down windows in the background: that says nothing about the machine
  w.ms.push(ms);
  const n = w.ms.length;
  if (n < 12 || n < 90 && w.ms.reduce((a, b) => a + b, 0) < 3000) return;     // 90 frames or 3 seconds, whichever comes first
  const v = w.ms.slice(Math.floor(n / 3)).sort((a, b) => a - b), mid = v[v.length >> 1];   // the first frames are still compiling and uploading
  w.ms.length = 0;
  if (w.before) {                                                             // already on the plain trees: did it help?
    if (!w.settled) { w.settled = true; return; }                             // the first round is still compiling and uploading
    slowWatch = null;
    const helped = mid < 0.7 * w.before;
    console.log(`trees: plain ones ${Math.round(mid)} ms a frame, ${helped ? "keeping them" : "no faster, so the detailed ones come back next time"}`);
    if (helped) try { localStorage.setItem(SLOW_KEY, Date.now()); } catch (e) { /* storage blocked */ }
    return;
  }
  if (mid < 42) { if ((w.good = (w.good || 0) + 1) >= 8) slowWatch = null; w.bad = 0; return; }
  if ((w.bad = (w.bad || 0) + 1) < 2) return;                                 // slow twice in a row
  slowWatch = null;
  if (new URLSearchParams(location.search).get("trees") === "new") return;
  console.log(`trees: ${Math.round(mid)} ms a frame, changing to the plain trees`);
  scene.remove(grown); grown.children.forEach((g) => g.userData.dispose());
  grown.traverse((o) => { if (o.isMesh) { o.geometry.dispose(); o.material.map?.dispose(); o.material.normalMap?.dispose(); o.material.dispose(); o.customDepthMaterial?.dispose(); } });
  grown = null;
  scene.add(...plainTrees(w.t, w.F, w.count));
  slowWatch = { before: mid, ms: [] };
}
function plainTrees(t, F, count) {
  const crownGeo = crownGeometry(7), farGeo = crownGeometry(0);
  const trunkGeo = new THREE.CylinderGeometry(0.75, 1, 1, 7, 1, true).translate(0, 0.5, 0);
  const crownMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9, envMapIntensity: 0.35 });
  crownMat.onBeforeCompile = (sh) => {
    // leafy clumps: object-space noise darkens pockets; lower parts of the crown sit in its own shade
    sh.vertexShader = sh.vertexShader.replace("void main() {", "varying vec3 vOP;\nvoid main() {\n  vOP = position;");
    sh.fragmentShader = sh.fragmentShader
      .replace("void main() {", `varying vec3 vOP;\n${GLSL_NOISE}\nvoid main() {`)
      .replace("#include <color_fragment>", `#include <color_fragment>
  { // leaves: fine noise darkens gaps between them; towards the outline, gaps open up to the sky
  float n = 0.55*vnoise(vOP.xz*9.0 + vOP.y*6.1) + 0.3*vnoise(vOP.zy*19.0 + 4.0) + 0.15*vnoise(vOP.xy*41.0);
  float facing = abs(dot(normalize(vNormal), normalize(vViewPosition)));
  if (n < 0.7 * smoothstep(0.6, 0.05, facing)) discard;
  diffuseColor.rgb *= (0.3 + 1.3*n*n) * (0.55 + 0.45*smoothstep(-0.9, 0.7, vOP.y)); }`);
  };
  const trunkMat = new THREE.MeshStandardMaterial({ color: 0x3a3229, roughness: 1 });
  // tiles of 120 m, so the camera skips the ones out of view; full crowns only near the eye
  const T = 120, NEAR = 170, nt = Math.ceil(SIZE / T), tiles = Array.from({ length: nt * nt }, () => []);
  for (let i = 0; i < count; i++) {
    const X = t[i * F], Y = t[i * F + 1];
    tiles[Math.min(nt - 1, Math.floor(Y / T)) * nt + Math.min(nt - 1, Math.floor(X / T))].push(i);
  }
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0), col = new THREE.Color(), hsl = {};
  const out = [];
  for (const ids of tiles) {
    if (!ids.length) continue;
    const crowns = new THREE.InstancedMesh(crownGeo, crownMat, ids.length);
    const far = new THREE.InstancedMesh(farGeo, crownMat, ids.length);
    const trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, ids.length);
    // instances sit relative to the tile's centre (the LOD measures its distance from there)
    const cX = ids.reduce((a, i) => a + t[i * F], 0) / ids.length, cY = ids.reduce((a, i) => a + t[i * F + 1], 0) / ids.length;
    const cz = hAt(cX, cY), c = new THREE.Vector3(cX - H, cz, H - cY);
    ids.forEach((i, n) => {
      const [X, Y, h, r, R, G, B] = t.slice(i * F, i * F + 7);
      const rnd = Math.abs(Math.sin(i * 12.9898) * 43758.5453) % 1;
      const z = hAt(X, Y) - 0.3;
      // chestnuts and oaks: round crowns from about a quarter of the height up, top at the LiDAR height
      const half = Math.max(0.8, (h - Math.max(1.5, h * (0.2 + 0.1 * rnd))) / 2, 0.8 * r);
      const cy = Math.max(h - half, 1.4 + 0.75 * half);
      const bottom = cy - half;
      q.setFromAxisAngle(up, rnd * 6.283);
      m.compose(p.set(X - H, z + cy, H - Y).sub(c), q, s.set(r * (0.92 + 0.16 * rnd), half, r * (1.08 - 0.16 * rnd)));
      crowns.setMatrixAt(n, m);
      far.setMatrixAt(n, m);
      // the photo's colour of this crown, brightened: the photo has it in partial shade
      col.setRGB(R / 255, G / 255, B / 255, THREE.SRGBColorSpace);
      col.getHSL(hsl, THREE.SRGBColorSpace);
      col.setHSL(THREE.MathUtils.clamp(hsl.h, 0.2, 0.3) + 0.02 * rnd, THREE.MathUtils.clamp(hsl.s, 0.3, 0.5), THREE.MathUtils.clamp(hsl.l * 1.7, 0.17, 0.3), THREE.SRGBColorSpace);
      crowns.setColorAt(n, col);
      far.setColorAt(n, col);
      const tr = 0.07 + 0.014 * h;
      m.compose(p.set(X - H, z, H - Y).sub(c), q, s.set(tr, bottom + half * 0.6, tr));
      trunks.setMatrixAt(n, m);
    });
    for (const im of [crowns, far, trunks]) {
      im.castShadow = im.receiveShadow = true;
      im.computeBoundingSphere();
    }
    const lod = new THREE.LOD();
    lod.addLevel(crowns, 0);
    lod.addLevel(far, NEAR);
    lod.position.copy(c);
    trunks.position.copy(c);
    out.push(lod, trunks);
  }
  console.log(`trees: ${count}`);
  return out;
}

async function loadWalls() {
  // optional: PBR materials for the generated village-house walls (prepare_walls.py)
  try {
    const res = await fetch("walls/walls.json", { cache: "no-cache" });
    if (!res.ok) return null;
    const desc = await res.json();
    const mats = desc.materials;
    async function arrayOf(key, srgb) {
      const bmps = await Promise.all(mats.map(async (m) => createImageBitmap(await fetchBytes(m[key], "ortho", 5))));
      const w = bmps[0].width, h = bmps[0].height;
      const cv = document.createElement("canvas"); cv.width = w; cv.height = h;
      const cx = cv.getContext("2d", { willReadFrequently: true });
      const data = new Uint8Array(w * h * 4 * bmps.length);
      bmps.forEach((b, i) => {
        cx.setTransform(1, 0, 0, -1, 0, h);   // bottom row first: texture v runs up the wall
        cx.drawImage(b, 0, 0, w, h);
        data.set(cx.getImageData(0, 0, w, h).data, i * w * h * 4);
      });
      const t = new THREE.DataArrayTexture(data, w, h, bmps.length);
      t.format = THREE.RGBAFormat; t.type = THREE.UnsignedByteType;
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true;
      t.anisotropy = renderer.capabilities.getMaxAnisotropy();
      t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
      t.needsUpdate = true;
      return t;
    }
    const [col, nor, aor] = await Promise.all([arrayOf("col", true), arrayOf("nor", false), arrayOf("ao_r", false)]);
    let clay = null;                         // old clay roof tiles, for the roofs the aerial photo shows in clay
    if (desc.clay_roof) {
      clay = await new THREE.TextureLoader().loadAsync(URL.createObjectURL(await fetchBytes(desc.clay_roof, "ortho", 5)));
      clay.wrapS = clay.wrapT = THREE.RepeatWrapping; clay.colorSpace = THREE.SRGBColorSpace;
      clay.anisotropy = renderer.capabilities.getMaxAnisotropy();
    }
    return { col, nor, aor, clay, tiles: mats.map((m) => m.tile_m) };
  } catch (err) {
    console.warn("wall materials not loaded", err);
    return null;
  }
}

async function loadFacades() {
  // optional: wall textures projected from Mapillary street photos
  try {
    const res = await fetch("data/facades.json");
    if (!res.ok) return null;
    const meta = await res.json();
    $("status").textContent = "Loading street photos…";
    const tex = await Promise.all(meta.atlases.slice(0, MAX_ATLAS).map(async (_, k) => {
      const blob = await fetchBytes(`data/facade_${k}.jpg`, "ortho", 6);
      const t = await new THREE.TextureLoader().loadAsync(URL.createObjectURL(blob));
      t.colorSpace = THREE.SRGBColorSpace;
      t.anisotropy = renderer.capabilities.getMaxAnisotropy();
      return t;
    }));
    return { meta, tex };
  } catch (err) {
    console.warn("street-photo facades not loaded", err);
    return null;
  }
}

async function start() {
  const [tb, sb, ob] = await Promise.all([
    fetchBytes("data/terrain.png", "terrain"), fetchBytes("data/scene.json", "scene"), fetchBytes("data/ortho.jpg", "ortho")]);
  $("status").textContent = `Building the ${PLACE}…`;
  await new Promise((r) => setTimeout(r, 30));
  const data = JSON.parse(await sb.text());
  SIZE = data.meta.size; N = data.meta.n; H = SIZE / 2;
  STONE = data.meta.style === "stone";
  heights = await decodeTerrain(tb);
  insides = (data.landmarks || []).filter((l) => l.inside);
  digUnderFloors();
  setFine((data.meta.terraces || [])[0]);
  if (fine) sinkUnderFine();
  const orthoTex = await new THREE.TextureLoader().loadAsync(URL.createObjectURL(ob));
  orthoTex.colorSpace = THREE.SRGBColorSpace;
  orthoTex.anisotropy = renderer.capabilities.getMaxAnisotropy();
  miniBg = await createImageBitmap(ob, { resizeWidth: 392, resizeHeight: 392 });

  const facades = await loadFacades();
  const ground = await loadGround();
  const wallTex = STONE ? await loadWalls() : null;
  const streetTex = buildStreetMask(data.streets, data.buildings, data.meta.paved_area, ground, data.meta.squares);
  const land = buildTerrain(orthoTex, streetTex, ground);
  scene.add(land, ...buildTown(data, orthoTex, facades, wallTex));
  if (fine) scene.add(buildFine(land.material));
  scene.add(...(await loadTrees()));
  if (!STONE) scene.add(buildWater());   // the sea at Lagos; a mountain village has none
  await loadLandmarks(data.landmarks || []);
  buildBlocked(data);
  if (ground) scene.add(undergrowth = buildUndergrowth(ground, streetTex));
  const spot = openSpot(...data.meta.spawn, 90);
  placeAt(spot.X, spot.Y);
  setSun(Number($("sun").value));
  camera.position.set(me.X - H, me.eye, H - me.Y);
  view.yaw = spot.yaw - Math.PI / 2; // spot.yaw is from east, counter-clockwise; camera yaw 0 looks north
  applyView();

  $("status").textContent = "Ready.";
  $("prog").style.width = "100%";
  $("enter").disabled = $("aerial").disabled = false;
  $("enter").onclick = () => setMode("walk");
  $("aerial").onclick = () => setMode("aerial");
  $("mode").onclick = () => { if (mode === "walk") setMode("aerial"); else if (mode === "aerial") landAtCentre(); };
  addLandmarkButtons(data.landmarks || []);
  let pending = 0;
  $("sun").oninput = (e) => { cancelAnimationFrame(pending); pending = requestAnimationFrame(() => setSun(Number(e.target.value))); };
  renderer.setAnimationLoop(frame);
  window.lagos = { me, camera, view, orbit, scene, renderer, placeAt, hAt, landAt, glideTo, undergrowth, get mode() { return mode; } }; // handy from the browser console
}

// indoors the light has bounced off limewash and wood: less of it, and warm instead of sky blue
const indoors = { k: 0, sky: hemi.color.clone(), ground: hemi.groundColor.clone() };
function indoorLight(dt) {
  if (!insides.length) return;
  const want = mode === "walk" && floorAt(me.X, me.Y) !== null && insides.some((l) => { const [x, y] = localXY(l, me.X, me.Y), [a, b, c, d] = l.inside.room; return x > a && x < c && y > b && y < d && !l.live?.part.roof.open; }) ? 1 : 0;
  if (indoors.k === want && !want) return;
  const u = hemi.userData;            // setSun clears u.base whenever it sets new outdoor values
  if (!u.base) u.base = { i: hemi.intensity, e: scene.environmentIntensity };
  indoors.k = THREE.MathUtils.clamp(indoors.k + Math.sign(want - indoors.k) * dt / 0.8, 0, 1);
  const k = indoors.k, o = u.base;
  hemi.color.copy(indoors.sky).lerp(WARM, k); hemi.groundColor.copy(indoors.ground).lerp(WARM2, k);
  hemi.intensity = o.i * (1 + 2.6 * k); scene.environmentIntensity = o.e * (1 - 0.65 * k);
  if (!k) u.base = null;
}
const WARM = new THREE.Color(1.0, 0.93, 0.82), WARM2 = new THREE.Color(0.62, 0.5, 0.38);

let undergrowth = null;
function frame(now) {
  if (slowWatch) watchSpeed(now - clock.last);
  const dt = Math.min(0.05, (now - clock.last) / 1000);
  clock.last = now;
  clock.uni.value = now / 1000;
  step(dt);
  if (flight) advanceFlight(dt);
  if (mode === "aerial") { orbit.update(); keepAerialInBounds(); }
  for (const lm of insides) lm.live?.update(dt);
  indoorLight(dt);
  adaptToHeight();
  if (undergrowth) undergrowth.userData.update();
  if (grown) grown.userData.update(camera.position);
  sky.position.copy(camera.position); // the sky box travels with the eye, so high views stay inside it
  renderer.render(scene, camera);
  drawMini();
}

// fog, clipping planes and the sun's shadow box follow the eye's height: tight and crisp on foot,
// wide and clear over the whole town
let lastExt = 0;
function adaptToHeight() {
  const alt = Math.max(0, camera.position.y - hAt(camera.position.x + H, H - camera.position.z));
  scene.fog.near = 120 + 4 * alt;
  scene.fog.far = 1600 + 6 * alt;
  const near = Math.max(0.1, alt / 400), far = 5000 + 3 * alt;
  if (Math.abs(camera.near - near) > camera.near * 0.15 || Math.abs(camera.far - far) > 200) {
    camera.near = near; camera.far = far;
    camera.updateProjectionMatrix();
  }
  const focus = mode === "walk" ? camera.position : orbit.target;
  const ext = Math.min(900, Math.round((140 + alt * 1.2) / 40) * 40);
  const d = ext <= 160 ? 600 : 300 + ext * 1.2;
  sun.target.position.set(focus.x, hAt(focus.x + H, H - focus.z), focus.z);   // on the ground, also in the mountains
  sun.position.copy(sun.target.position).addScaledVector(sunDir, d);
  if (ext !== lastExt) {
    lastExt = ext;
    const sc = sun.shadow.camera;
    Object.assign(sc, { left: -ext, right: ext, top: ext, bottom: -ext, far: ext <= 160 ? 1500 : 2 * d });
    sc.updateProjectionMatrix();
    sun.shadow.bias = -0.0008 * 1500 / sc.far; // the same depth margin in metres at every size
  }
}

addEventListener("resize", () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});

start().catch((err) => {
  $("status").textContent = `Could not load the ${PLACE}: ${err.message}`;
  console.error(err);
});
