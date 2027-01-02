import { alignIndicator, attachIndicator } from "./logic-indicator.js";
import { chipBoardPins } from "./logic-chip-layout.js";
import { detailLogicChip } from "./logic-chip-model.js";
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { byId, chipSpec, pinsOf } from "./catalog.js";
import { modelAssetURL } from "./model-assets.js";
import { isByteBoard } from "./catalog.js";
import { terminalSocket } from "./terminal-sockets.js";
import { multimeterMode, MULTIMETER_MODES } from "./meters.js";
import { getPortalStartupGeneration, notifyPortalResourceProgress } from "./embed-bridge.js";

const loader = new GLTFLoader();
const templateCache = new Map();

async function template(modelId) {
  if (templateCache.has(modelId)) return templateCache.get(modelId);
  const generation = getPortalStartupGeneration();
  notifyPortalResourceProgress("component", "loading", undefined, generation);
  try {
    const entry = byId(modelId);
    if (!entry) throw new Error("unknown model: " + modelId);
    const gltf = await loader.loadAsync(modelAssetURL(`components/${entry.glb}`));
    const src = gltf.scene;
    // This prefab already matches the catalog's X coordinates. Undo the export
    // reflection before cloning so the labels, knobs and sockets stay together.
    if (modelId === "Student Source") {
      const mirror = src.getObjectByName("X_MIRROR");
      if (mirror) mirror.scale.x = Math.abs(mirror.scale.x);
    }
    src.traverse((o) => {
      if (o.isMesh) {
        o.castShadow = true;
        o.receiveShadow = true;
        if (o.material && o.material.map) o.material.map.colorSpace = THREE.SRGBColorSpace;
        // Electro06 stores a gray emission color but Unity disables _EMISSION.
        // Correct the shipped GLB before both preview and scene clones are made.
        if (modelId === "Student Source" && o.material?.name === "Electro06") {
          o.material.emissive.setHex(0x000000);
        }
      }
    });
    // Only template boards need generated sockets. Never overlay a second
    // set on a board with authored terminals (including both byte boards).
    const chipPins = entry.pins?.length ? null : chipBoardPins(modelId, chipSpec(modelId));
    if (chipPins || modelId === "Schmitt Trigger") detailLogicChip(src, entry.FriendlyName, chipPins);
    if (modelId === "Logic Input" || modelId === "Logic Output") alignIndicator(src, modelId === "Logic Input");
    templateCache.set(modelId, src);
    notifyPortalResourceProgress("component", "ready", undefined, generation);
    return src;
  } catch (error) {
    notifyPortalResourceProgress("component", "failed", error, generation);
    throw error;
  }
}

// Place soft light behind the opaque socket surface, not a translucent
// sphere over its cap. Three overlapping sprites follow the post at any pitch.
function pinLight(opacity) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 64;
  const ctx = canvas.getContext('2d');
  const gradient = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  gradient.addColorStop(0, '#ffda32');
  gradient.addColorStop(0.48, '#ffd02c9a');
  gradient.addColorStop(1, '#ffcf2200');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 64, 64);
  return new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(canvas), opacity,
    depthWrite: false, blending: THREE.NormalBlending, toneMapped: false });
}
const pinMatIdle = pinLight(0.32);
const pinMatHot = pinLight(0.49);

// Procedural posts are only a fallback for assets without authored sockets.
const POST_R = 0.0045;
const POST_H = 0.022;
const postGeo = new THREE.CylinderGeometry(POST_R, POST_R * 1.25, POST_H, 12);
const postTipGeo = new THREE.SphereGeometry(POST_R * 0.9, 10, 8);
const postMatRed = new THREE.MeshStandardMaterial({ color: 0xc23b32, roughness: 0.5, metalness: 0.1 });
const postMatBlack = new THREE.MeshStandardMaterial({ color: 0x2c2c30, roughness: 0.5, metalness: 0.1 });
const postTipMat = new THREE.MeshStandardMaterial({ color: 0xb8bec8, roughness: 0.35, metalness: 0.85 });
const PIN_NAME_RE = /^pin/i;
const levelRing = new THREE.RingGeometry(0.0045, 0.009, 24);
const levelIn = new THREE.MeshBasicMaterial({ color: 0x59ff65, toneMapped: false });
const levelOut = new THREE.MeshBasicMaterial({ color: 0xff542d, toneMapped: false });

function addLevelIndicator(group, point, index, output) {
  const ring = new THREE.Mesh(levelRing, output ? levelOut : levelIn);
  ring.name = `Level ${index}`;
  ring.userData.pinIndex = index;
  ring.rotation.x = -Math.PI / 2;
  ring.position.copy(point);
  ring.position.y += 0.0024;
  ring.visible = false;
  ring.raycast = () => {};
  group.add(ring);
  return ring;
}

const gateStrip = (color, emissive) => new THREE.MeshStandardMaterial({
  color, emissive, emissiveIntensity: emissive ? 1.5 : 0, side: THREE.DoubleSide,
  polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
});
const gateLow = gateStrip(0x304043, 0);
const gateInputHigh = gateStrip(0x59ff65, 0x33ff41);
const gateOutputHigh = gateStrip(0xff542d, 0xff3611);

function bindGateLights(group, clone) {
  const lights = [];
  // Unity's serialized Displays order is not the numeric order of the strips.
  const names = group.userData.pinLocal.length === 2 ? ["Input", "Output"] : ["Input_2", "Input_1", "Output"];
  for (const [pin, name] of names.entries()) {
    const mesh = clone.getObjectByName(name) ?? clone.getObjectByName(name.replace("_", " "));
    if (!mesh?.isMesh) continue;
    const output = name === "Output";
    mesh.material = gateLow;
    lights.push({ mesh, pin, key: output ? "状态" : `输入${pin}`, low: gateLow, high: output ? gateOutputHigh : gateInputHigh });
  }
  group.userData.gateLights = lights;
}

// --- 烧毁警示箭头（Unity CircuitComponent.RenderArrow 一比一）---
// 几何抽自 unity/Assets/Circuits/Effects/Arrows/Arrow.FBX（6 顶点 8 三角，
// FBX 厘米 Z-up → Unity 米 Y-up：(x,y,z)→(x,z,-y)）；颜色 Arrow-Broken.mat
// _Color=(1,0,0,1) 纯红；位置 Arrow Position.prefab 根 localPosition=
// (0, ArrowHeight=0.07, 0)（CircuitComponent.cs:44/94 覆盖同值）；
// 浮动动画 Arrow Animation.anim：y 0→0.03→0 线性 2s 循环（app.js loop 驱动）。
// Unity Durability<0.9 橙色预警箭头因 pe_sim 引擎无 Durability 输出不实现。
const BREAK_ARROW_VERTS = [
  -0.0983, 0.4094, 0.0992, 0.0983, 0.4094, 0.0992, // 底方截面四角（y=0.4094）
  -0.0983, 0.4094, -0.0992, 0.0983, 0.4094, -0.0992,
  0, 0.7507, 0, // 上锥顶
  0, -0.0028, 0, // 下锥尖
];
const BREAK_ARROW_FACES = [
  2, 0, 4, 3, 2, 4, 1, 3, 4, 0, 1, 4, // 上锥 4 面
  0, 2, 5, 2, 3, 5, 3, 1, 5, 1, 0, 5, // 下锥 4 面
];
const breakArrowGeo = new THREE.BufferGeometry();
breakArrowGeo.setAttribute("position", new THREE.Float32BufferAttribute(BREAK_ARROW_VERTS, 3));
breakArrowGeo.setIndex(BREAK_ARROW_FACES);
const breakArrowMat = new THREE.MeshBasicMaterial({
  color: 0xff0000, // Arrow-Broken.mat: r=1, g=0, b=0, a=1
  side: THREE.DoubleSide, // FBX 面序在 Y-up 转换后法线朝向不定，双面渲染
});

// Build a placed component: GLB clone + pin anchor pick spheres + selection box.
export async function createComponent(modelId, { pickable = true } = {}) {
  const group = new THREE.Group();
  group.name = modelId;
  const src = await template(modelId);
  const clone = src.clone(true);

  // bounding box (for outline + label height)
  const box = new THREE.Box3().setFromObject(clone);
  const size = box.getSize(new THREE.Vector3());
  group.userData.size = size;

  // Keep the prefab's origin for placement and rotation. Use real socket tips
  // in component space so picking and the two ends of each wire agree.
  group.add(clone);
  if (modelId === "Logic Input" || modelId === "Logic Output") attachIndicator(group, modelId === "Logic Input");

  const pins = pinsOf(modelId);
  const spec = chipSpec(modelId);
  const sockets = pins.map((pin, i) => spec
    ? clone.getObjectByName(`Pin_${i + 1}`) ?? clone.getObjectByName(`Pin ${i + 1}`)
    : terminalSocket(clone, pin));
  for (const [i, socket] of sockets.entries()) {
    if (!socket) continue;
    const bounds = new THREE.Box3().setFromObject(socket, true);
    if (bounds.isEmpty()) continue;
    const point = bounds.getCenter(new THREE.Vector3());
    // Generated chips have a thin metal ring at the top, not a full post.
    point.y = bounds.max.y - Math.min(0.002, (bounds.max.y - bounds.min.y) * 0.2);
    if (modelId === "Multimeter") {
      // The probe's wire exits the side of the housing, not its top centre.
      const exit = socket.children.find((node) => /^Wire[ _]Position(?:_\d+)?$/.test(node.name));
      exit?.getWorldPosition(point);
      if (i === 0) group.userData.meterProbe = { socket, tip: socket.worldToLocal(point.clone()) };
    }
    pins[i].position = group.worldToLocal(point).toArray();
  }
  if (modelId === "Multimeter") group.userData.meterKnob = clone.getObjectByName("SwitchKnob") ?? clone.getObjectByName("对象055");
  if (modelId === "Slide Rheostat") group.userData.slider = clone.getObjectByName("Slider");
  group.userData.pinMarkers = [];
  const anchors = new THREE.Group();
  anchors.name = "pins";
  group.add(anchors);
  // A successfully matched socket can have an authored name without 'Pin'.
  let glbHasPinMesh = sockets.some(Boolean);
  clone.traverse((o) => {
    if (o.isMesh && PIN_NAME_RE.test(o.name || "")) glbHasPinMesh = true;
  });
  for (let i = 0; i < pins.length; i++) {
    const [px, py, pz] = pins[i].position;
    if (!glbHasPinMesh) {
      // 香蕉插头座（常驻可见）：正极红/负极黑，顶金属帽；导线端点落在柱顶
      const bodyMat = pins[i].isPositive ? postMatRed : postMatBlack;
      const post = new THREE.Mesh(postGeo, bodyMat);
      post.position.set(px, py - POST_H / 4, pz);
      post.castShadow = true;
      post.userData.pinIndex = i;
      post.userData.pinName = pins[i].name;
      post.userData.isPin = true;
      anchors.add(post);
      const tip = new THREE.Mesh(postTipGeo, postTipMat);
      tip.position.set(px, py + POST_H / 4, pz);
      tip.userData.pinIndex = i;
      tip.userData.pinName = pins[i].name;
      tip.userData.isPin = true;
      anchors.add(tip);
    }
    // pickPin projects the anchor itself; the glow must never intercept hits.
    const marker = new THREE.Group();
    for (const dy of [0, -0.008, -0.016]) {
      const glow = new THREE.Sprite(pinMatIdle);
      glow.position.y = dy;
      glow.scale.setScalar(0.027);
      glow.raycast = () => {};
      marker.add(glow);
    }
    marker.position.set(px, py, pz);
    marker.userData.pinIndex = i;
    marker.userData.pinName = pins[i].name;
    marker.userData.isPin = true;
    marker.visible = false; // shown on hover / wire mode
    anchors.add(marker);
    group.userData.pinMarkers.push(marker);
  }
  // The marker and the wire must track the same vector when a probe moves.
  group.userData.pinLocal = group.userData.pinMarkers.map((marker) => marker.position);
  group.userData.pinNames = pins.map((p) => p.name);
  if (spec && !isByteBoard(modelId)) {
    group.userData.levelIndicators = group.userData.pinLocal.map((point, i) =>
      addLevelIndicator(group, point, i, spec.outputs.includes(i)));
  }
  if (modelId.endsWith(" Gate")) bindGateLights(group, clone);
  group.userData.pickable = pickable;
  // 烧毁警示箭头：默认隐藏，app.js updateArrows 按 el.broken 显示并驱动浮动
  const arrow = new THREE.Mesh(breakArrowGeo, breakArrowMat);
  arrow.name = "breakArrow";
  arrow.position.set(0, 0.07, 0); // Arrow Position.prefab 根 (0, ArrowHeight, 0)
  arrow.visible = false;
  arrow.raycast = () => {}; // 警示标记不参与拾取
  group.add(arrow);
  group.userData.arrow = arrow;
  return group;
}

// Both moving nodes are nested in X_MIRROR models. Their exported local X
// translations are negated; the parent transforms still supply scale and yaw.
// Return true only if an existing wire needs to be rerouted.
export function syncComponentPose(el, group) {
  const data = group.userData;
  if (el.modelId === "Slide Rheostat" && data.slider && !el.broken) {
    const position = THREE.MathUtils.clamp(Number(el.properties.滑块位置) || 0, 0, 1);
    data.slider.position.x = -(0.05 - 0.1 * position);
  }
  if (el.modelId !== "Multimeter") return false;
  const mode = multimeterMode(el);
  if (mode === data.meterMode) return false;
  data.meterMode = mode;
  if (data.meterKnob) data.meterKnob.rotation.y = THREE.MathUtils.degToRad(MULTIMETER_MODES[mode].angle);
  if (!data.meterProbe) return false;
  const { socket, tip } = data.meterProbe;
  const x = mode === 7 ? 0.0325 : 0.0455;
  if (socket.position.x === -x) return false;
  socket.position.x = -x;
  const anchor = data.pinLocal[0];
  group.worldToLocal(socket.localToWorld(anchor.copy(tip)));
  return true;
}

export function pinWorld(group, index) {
  const local = group.userData.pinLocal[index];
  if (!local) return null;
  return group.localToWorld(local.clone());
}

export function setPinsVisible(group, visible) {
  for (const marker of group.userData.pinMarkers) {
    marker.userData.show = visible;
    marker.visible = visible || !!marker.userData.hot;
  }
}

export function highlightPin(marker, on) {
  marker.userData.hot = on;
  marker.visible = on || !!marker.userData.show;
  for (const glow of marker.children) glow.material = on ? pinMatHot : pinMatIdle;
}

// ---- offscreen palette thumbnails ---------------------------------------
let _thumbRig = null;
const thumbCache = new Map();

function thumbRig() {
  if (_thumbRig) return _thumbRig;
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(1);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.1;
  const scene = new THREE.Scene();
  const cam = new THREE.PerspectiveCamera(32, 1, 0.01, 20);
  scene.add(new THREE.HemisphereLight(0xffffff, 0x9aa3b2, 1.6));
  const key = new THREE.DirectionalLight(0xffffff, 2.4);
  key.position.set(1.4, 2.2, 1.8);
  scene.add(key);
  const fill = new THREE.DirectionalLight(0xdce8ff, 0.9);
  fill.position.set(-1.6, 1.1, -1.4);
  scene.add(fill);
  _thumbRig = { renderer, scene, cam };
  return _thumbRig;
}

export async function thumbnail(modelId, w = 240, h = 160) {
  if (modelId === "Square Source") {
    const icon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 120"><circle cx="80" cy="58" r="46" fill="none" stroke="#154378" stroke-width="5"/><path d="M55 65V39h19v48h21V60h10" fill="none" stroke="#154378" stroke-width="6" stroke-linejoin="round" stroke-linecap="round"/></svg>`;
    return `data:image/svg+xml,${encodeURIComponent(icon)}`;
  }
  if (thumbCache.has(modelId)) return thumbCache.get(modelId);
  const src = await template(modelId);
  const { renderer, scene, cam } = thumbRig();
  renderer.setSize(w, h, false);
  cam.aspect = w / h;
  cam.updateProjectionMatrix();
  const clone = src.clone(true);
  const box = new THREE.Box3().setFromObject(clone);
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  clone.position.sub(center);
  scene.add(clone);
  const r = Math.max(size.x, size.y, size.z) || 1;
  let dist = r;
  const corners = [];
  for (const x of [-size.x / 2, size.x / 2]) {
    for (const y of [-size.y / 2, size.y / 2]) {
      for (const z of [-size.z / 2, size.z / 2]) corners.push(new THREE.Vector3(x, y, z));
    }
  }
  const logic = byId(modelId)?.Categories?.includes("逻辑电路");
  const crop = logic ? 0.96 : 0.88;
  for (let attempt = 0; attempt < 20; attempt++) {
    cam.position.set(dist * (logic ? 0.48 : 0.7), dist * (logic ? 0.76 : 0.6), dist * (logic ? -0.88 : 0.88));
    cam.lookAt(0, 0, 0);
    cam.updateMatrixWorld(true);
    const fits = corners.every((corner) => {
      const projected = corner.clone().project(cam);
      return Math.abs(projected.x) <= crop && Math.abs(projected.y) <= crop && projected.z < 1;
    });
    if (fits) break;
    dist *= 1.12;
  }
  renderer.render(scene, cam);
  const url = renderer.domElement.toDataURL("image/png");
  scene.remove(clone);
  thumbCache.set(modelId, url);
  return url;
}

export function pinMeshAt(group, point) {
  const markers = group.userData.pinMarkers;
  if (!markers) return null;
  let best = null;
  let bestD = POST_R * 3.5;
  const p = point.clone();
  group.worldToLocal(p);
  for (const m of markers) {
    const d = m.position.distanceTo(p);
    if (d < bestD) {
      bestD = d;
      best = m;
    }
  }
  return best;
}
