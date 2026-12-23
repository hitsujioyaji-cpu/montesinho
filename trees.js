// Trees grown in tree_workshop/ (this file is copied from there), scaled one by one to the LiDAR height and crown radius.
// Each tree has three versions; the shader fades between them by its distance from the eye, so nothing pops.
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

const RANGE = { near: [-1, 32], mid: [32, 115], far: [115, 1e5] };      // metres from the eye
const FADE = 0.12;                                                       // width of a fade, as a part of its distance
const eye = { value: new THREE.Vector3() };

const DECL = `uniform vec3 uTreeEye; uniform vec2 uBand; varying vec2 vBand;\n`;
const BAND = (fade) => `
  { vec3 foot = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
    float dd = distance(foot, uTreeEye);
    vBand = vec2(uBand.x < 0.0 ? 1.0 : smoothstep(uBand.x * ${(1 - fade).toFixed(2)}, uBand.x, dd),
                 uBand.y > 9e4 ? 0.0 : smoothstep(uBand.y * ${(1 - fade).toFixed(2)}, uBand.y, dd));
    if (vBand.x <= 0.0 || vBand.y >= 1.0) transformed = vec3(0.0); }`;
const FDECL = `varying vec2 vBand;
float ign(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }\n`;
const FBAND = `{ float dn = ign(gl_FragCoord.xy); if (dn >= vBand.x || dn < vBand.y) discard; }\n`;
// small leaves would vanish with distance as the picture shrinks: raise their alpha to keep the crown's cover
const ALPHA = `{ vec2 tx = vMapUv * 1024.0; float ml = max(0.0, 0.5 * log2(max(dot(dFdx(tx), dFdx(tx)), dot(dFdy(tx), dFdy(tx)))));
  diffuseColor.a *= 1.0 + ml * 0.28; }\n`;

function material(leaf, lod, map, normalMap, time) {
  const band = { value: new THREE.Vector2(...RANGE[lod]) };
  const m = new THREE.MeshStandardMaterial({ map, roughness: leaf ? 0.75 : 0.95, vertexColors: true, envMapIntensity: leaf ? 0.45 : 0.6,
    side: leaf ? THREE.DoubleSide : THREE.FrontSide, alphaTest: leaf ? 0.5 : 0, normalMap: leaf || lod !== "near" ? null : normalMap });
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, { uTreeEye: eye, uBand: band, uTime: time });
    sh.vertexShader = DECL + (leaf ? "uniform float uTime;\n" : "") + sh.vertexShader.replace("#include <begin_vertex>", `#include <begin_vertex>
  ${leaf && lod === "near" ? "transformed.xz += 0.006 * vec2(sin(uTime * 1.7 + position.y * 9.0 + position.x * 7.0), sin(uTime * 1.3 + position.z * 8.0 + position.y * 5.0));" : ""}${BAND(FADE)}`);
    sh.fragmentShader = FDECL + sh.fragmentShader.replace("#include <map_fragment>", FBAND + "#include <map_fragment>\n" + (leaf ? ALPHA : ""));
    // leaves are lit as one rounded crown: the same normal on both faces, plus the sun shining through them
    if (leaf) sh.fragmentShader = sh.fragmentShader
      .replace("#include <normal_fragment_begin>", "float faceDirection = 1.0; vec3 normal = normalize(vNormal); vec3 nonPerturbedNormal = normal;")
      // no gloss: on leaves turned from the eye it came out as a pale film
      .replace("#include <lights_physical_fragment>", "#include <lights_physical_fragment>\n  material.specularColor = vec3(0.012); material.specularF90 = 0.0;")
      .replace("#include <lights_fragment_end>", `#include <lights_fragment_end>
  #if NUM_DIR_LIGHTS > 0
    reflectedLight.directDiffuse += diffuseColor.rgb * vec3(1.05, 1.1, 0.55) * directLight.color * 0.10 * pow(max(0.0, dot(-geometryViewDir, directionalLights[0].direction)), 2.0);
  #endif`);
  };
  m.customProgramCacheKey = () => `tree-${leaf}-${lod}`;
  return m;
}

// close trees throw the shadow of their middle version, which is much lighter to draw
function shadowMaterial(leaf, lod, map) {
  const band = { value: new THREE.Vector2(lod === "mid" ? -1 : RANGE[lod][0], RANGE[lod][1]) };
  const m = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, map: leaf ? map : null, alphaTest: leaf ? 0.4 : 0, side: leaf ? THREE.DoubleSide : THREE.FrontSide });
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, { uTreeEye: eye, uBand: band });
    sh.vertexShader = DECL + sh.vertexShader.replace("#include <begin_vertex>", "#include <begin_vertex>" + BAND(FADE));
    sh.fragmentShader = FDECL + sh.fragmentShader.replace("#include <map_fragment>", FBAND + "#include <map_fragment>\n" + (leaf ? ALPHA : ""));
  };
  m.customProgramCacheKey = () => `treeshadow-${leaf}-${lod}`;
  return m;
}

export async function loadSpecies(base, file, time) {
  for (let tries = 4; ; tries--) {
    let json;
    try {
      const res = await fetch(base + file, { cache: "no-cache" });
      if (!res.ok) throw new Error(`${file}: HTTP ${res.status}`);
      json = await res.json();
    } catch (e) { if (tries <= 1) throw e; await new Promise((r) => setTimeout(r, 400)); continue; }
    return makeSpecies(json, base, time);
  }
}

// json: a species as glTF JSON. old: an earlier result for the same species, whose pictures and materials are reused.
export async function makeSpecies(json, base, time = { value: 0 }, old = null) {
  const extras = json.extras;
  // pictures load separately (retried, and the normal map is not in the glTF)
  const [leafUrl, barkUrl] = json.images.map((i) => i.uri);
  delete json.textures; delete json.images; json.materials.forEach((m) => delete m.pbrMetallicRoughness.baseColorTexture);
  const pic = async (url, srgb, tries = 4) => {
    try {
      const t = await new THREE.TextureLoader().loadAsync(base + url);
      t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 4; t.flipY = false;
      return t;
    } catch (e) { if (tries <= 1) throw e; return pic(url, srgb, tries - 1); }
  };
  const [leaves, bark, barkNor, gltf] = await Promise.all([...(old ? [0, 0, 0] : [pic(leafUrl, true), pic(barkUrl, true), pic(barkUrl.replace(".jpg", "_nor.jpg"), false)]),
    new GLTFLoader().parseAsync(JSON.stringify(json), "")]);
  const geo = {};
  gltf.scene.traverse((o) => { if (o.isMesh) geo[json.meshes[gltf.parser.associations.get(o).meshes].name] = o.geometry; });
  const mats = old?.mats ?? {};
  if (!old) for (const lod of Object.keys(RANGE)) for (const part of ["leaves", "wood"])
    mats[`${lod}.${part}`] = [material(part === "leaves", lod, part === "leaves" ? leaves : bark, barkNor, time), shadowMaterial(part === "leaves", lod, leaves)];
  return { geo, mats, variants: extras.variants, tone: extras.tone, bark_tint: extras.bark_tint };
}

// The variant whose size and shape is nearest: small trees are young ones, slim ones grew inside the wood.
export function pickVariant(variants, h, r) {
  let best, score = 1e9;
  for (const [name, v] of Object.entries(variants)) {
    const s = Math.abs(Math.log(h / v.height)) * 0.8 + Math.abs(Math.log(r / h / v.grown_ratio));
    if (s < score) { score = s; best = name; }
  }
  return best;
}

// list: [{ x, y, z (foot, three.js metres), h, r, turn, color }]. Returns a group with update(eyePosition).
export function plantTrees(species, list) {
  const group = new THREE.Group(); group.name = "trees";
  const TILE = { near: 40, mid: 75, far: 200 }, cells = [];
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), p = new THREE.Vector3(), s = new THREE.Vector3();
  const barkCol = new THREE.Color();
  for (const lod of Object.keys(RANGE)) {
    const T = TILE[lod], bins = new Map();
    for (const t of list) {
      const key = `${Math.floor(t.x / T)},${Math.floor(t.z / T)},${t.variant ??= pickVariant(species.variants, t.h, t.r)}`;
      (bins.get(key) ?? bins.set(key, []).get(key)).push(t);
    }
    for (const [key, ts] of bins) {
      const variant = key.split(",")[2], c = new THREE.Vector3();
      ts.forEach((t) => c.add(p.set(t.x, t.y, t.z))); c.divideScalar(ts.length);
      const cell = new THREE.Group(); cell.position.copy(c);
      for (const part of ["leaves", "wood"]) {
        const [mat, depth] = species.mats[`${lod}.${part}`];
        const im = new THREE.InstancedMesh(species.geo[`${variant}.${lod}.${part}`], mat, ts.length);
        im.customDepthMaterial = depth;
        ts.forEach((t, n) => {
          im.setMatrixAt(n, m.compose(p.set(t.x, t.y, t.z).sub(c), q.setFromAxisAngle(up, t.turn), s.set(t.r, t.h, t.r)));
          im.setColorAt(n, part === "leaves" ? t.color : barkCol.setRGB(...(species.bark_tint ?? [0.5, 0.43, 0.36])));
        });
        im.castShadow = lod !== "near"; im.receiveShadow = true; im.computeBoundingSphere();
        cell.add(im);
      }
      cell.userData = { lod, reach: Math.max(...ts.map((t) => p.set(t.x, t.y, t.z).distanceTo(c))) };
      cells.push(cell); group.add(cell);
    }
  }
  group.userData.update = (at) => {
    eye.value.copy(at);
    for (const c of cells) {
      const d = c.position.distanceTo(at), [a, b] = RANGE[c.userData.lod];
      c.visible = d - c.userData.reach < b && (c.userData.lod === "mid" || d + c.userData.reach > a * (1 - FADE));
    }
  };
  group.userData.dispose = () => group.traverse((o) => o.isInstancedMesh && o.dispose());
  return group;
}
