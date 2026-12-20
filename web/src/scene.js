import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { notifyPortalProgress } from "./embed-bridge.js";

export const TABLE_Y = 0.78; // room.glb table top height (metres, Y-up)
export const TABLE_BOUNDS = { x: 0.78, z: 0.72 }; // half extents of usable table area

export function initScene(canvas) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.1;

  const scene = new THREE.Scene();
  // 天空渐变：窗外应看到明亮的天光，而非一块死板的纯色。
  scene.background = makeSkyTexture(renderer);

  // Image-based lighting for realistic wood / metal / plastic.
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.38;

  const DEFAULT_CAM = new THREE.Vector3(0, 1.65, -0.65);
  const DEFAULT_TARGET = new THREE.Vector3(0, 0.78, 0.1);
  const camera = new THREE.PerspectiveCamera(40, window.innerWidth / window.innerHeight, 0.02, 100);
  camera.position.copy(DEFAULT_CAM);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.copy(DEFAULT_TARGET);
  controls.enableDamping = false;
  // Custom gestures own pan/zoom so OrbitControls cannot intercept wiring.
  controls.enableRotate = false;
  controls.enablePan = false;
  controls.enableZoom = false;
  controls.minDistance = 0.55;
  controls.maxDistance = 3.2;
  controls.update();

  // 灯光：偏氛围化的室内光。窗口侧（+Z）暖白平行光在桌面形成一片暖光池，
  // 环境光压低，整体对比更强，接近 Unity 客户端的观感。
  const hemi = new THREE.HemisphereLight(0x9a9d8e, 0x5b5346, 0.55);
  scene.add(hemi);

  // Unity LH→GLB RH 镜像：方向向量 x 取反
  const mirrorDir = (v) => v.set(-v.x, v.y, v.z);
  const qToDir = (x, y, z, w) => {
    const q = new THREE.Quaternion(x, y, z, w);
    return new THREE.Vector3(0, 0, 1).applyQuaternion(q); // Unity light forward = +Z
  };

  // 平行光1（367406135）：色(1,0.941,0.741) 强度0.5 rot(-0.483,0.224,-0.129,-0.837)
  const key = new THREE.DirectionalLight(0xfff0bd, 0.5);
  key.position.copy(mirrorDir(qToDir(-0.4829629, 0.22414394, -0.12940957, -0.83651626)));
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  const s = 4.5;
  key.shadow.camera.left = -s;
  key.shadow.camera.right = s;
  key.shadow.camera.top = s;
  key.shadow.camera.bottom = -s;
  key.shadow.camera.near = 0.5;
  key.shadow.camera.far = 12;
  key.shadow.bias = -0.0005;
  scene.add(key);

  // 平行光2（1370817081）：色(1,0.984,0.890) 强度1 pos(0,3,14.38) rot(0.016,-0.326,0.944,0.048)
  const fill = new THREE.DirectionalLight(0xfffae3, 1.0);
  const d2 = mirrorDir(qToDir(0.016420886, -0.3262683, 0.94393986, 0.047507923));
  fill.position.set(0, 3, 14.38).add(d2.multiplyScalar(5));
  scene.add(fill);

  const roomGroup = new THREE.Group();
  scene.add(roomGroup);

  return { renderer, scene, camera, controls, roomGroup, DEFAULT_CAM, DEFAULT_TARGET };
}

// 阴天天空：偏灰白的柔和天光，靠地平线略暖——接近 Unity 客户端窗外的阴天观感。
function makeSkyTexture(renderer) {
  const c = document.createElement("canvas");
  c.width = 4;
  c.height = 256;
  const ctx = c.getContext("2d");
  const g = ctx.createLinearGradient(0, 0, 0, 256);
  g.addColorStop(0.0, "#c4ccd2");
  g.addColorStop(0.5, "#d6dbe0");
  g.addColorStop(0.82, "#e3e2dd");
  g.addColorStop(1.0, "#d7d3c8");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 4, 256);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}


export async function loadRoom(roomGroup) {
  notifyPortalProgress("scene", "loading");
  const loader = new GLTFLoader();
  const gltf = await loader.loadAsync(`${import.meta.env.BASE_URL}assets/room.glb`);
  const root = gltf.scene;
  // GLB 与 Unity 客户端左右镜像：X 翻转回 Unity 朝向（百叶帘在左、窗帘在右、
  // 与客户端截图一致）。翻转会使面片绕序反向，故室内网格统一双面渲染。
  root.scale.x = -1;
  root.traverse((o) => {
    if (o.isMesh) {
      o.castShadow = true;
      o.receiveShadow = true;
      if (o.material) {
        o.material.side = THREE.DoubleSide;
        if (o.material.map) o.material.map.colorSpace = THREE.SRGBColorSpace;
      }
      // 桌面/地板哑光化：GLB 自带 roughness 0.5/0.636 配环境贴图反光刺眼，
      // 压高光保留漫反射纹理（table-0: Table001，floor-0）
      if (o.material?.name === "table-0") {
        o.material.roughness = 0.95;
        o.material.metalness = 0.0;
        o.material.envMapIntensity = 0.18;
      } else if (o.material?.name === "floor-0") {
        o.material.roughness = 0.82;
        o.material.metalness = 0.08;
        o.material.envMapIntensity = 0.4;
      } else if (o.material?.name === "玻璃") {
        // 原 GLB 玻璃 alpha=0 → 完全隐形，窗外只剩一块死板底色（“外面的光很奇怪”）。
        // 给一层极淡的冷色 tint，保留透明但能捕捉一点环境反光，像真实玻璃。
        o.material.transparent = true;
        o.material.opacity = 0.1;
        o.material.color?.setHex(0xcdd8de);
        o.material.roughness = 0.05;
        o.material.metalness = 0.0;
        o.material.envMapIntensity = 1.0;
        o.castShadow = false;
      } else if (o.material?.name === "Persiana") {
        // 百叶帘 / 窗帘：窗帘是厚重的墨绿深色布艺（Unity 客户端深橄榄色窗帘），
        // 百叶帘是浅米色亚光。两者原来共用偏白自发光材质，看起来像发光墙板。
        const isCurtain = /curtain/i.test(o.name || "");
        const base = new THREE.MeshStandardMaterial({
          color: isCurtain ? 0x4a4a38 : 0xd9d2c2,
          roughness: 0.98,
          metalness: 0.0,
          side: THREE.DoubleSide,
        });
        o.material.dispose?.();
        o.material = base;
      } else if (o.material?.name === "door-0") {
        // 门原为纯白 → 与墙同色像一块空白。换成木色门板 + 略降反光。
        o.material.roughness = 0.8;
        o.material.metalness = 0.0;
        o.material.color?.setHex(0x8a6a48);
      } else if (o.material?.name === "Windows") {
        // 窗框/窗棂保持浅色，提亮使其像被日光照射的窗框（非自发光面板）。
        o.material.emissive?.setHex(0x000000);
        o.material.roughness = 0.7;
        o.material.metalness = 0.0;
      } else if (o.material?.name === "Room-0") {
        // 墙面：Unity 客户端是偏橄榄/卡其绿的灰墙，GLB 贴图本身偏蓝灰，
        // 乘一个暖橄榄 tint 拉回到绿灰色调。
        o.material.color?.setHex(0x9c9a82);
        o.material.roughness = 0.94;
        o.material.metalness = 0.0;
        o.material.envMapIntensity = 0.3;
      }
    }
  });
  roomGroup.add(root);
  addOutdoorBackdrop(roomGroup);
  notifyPortalProgress("scene", "ready");
  return root;
}

// 窗外天空背景板：不能只靠 scene.background（相机朝向 -Z 时看不到窗墙）。
// 在 +Z 墙外侧放一块大的天空渐变面，正对室内；从任何角度看窗外都是明亮天光，
// 配合玻璃的淡冷色 tint 形成“窗里有光”的观感。
function addOutdoorBackdrop(roomGroup) {
  const c = document.createElement("canvas");
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext("2d");
  const g = ctx.createLinearGradient(0, 0, 0, 256);
  g.addColorStop(0.0, "#cdd4d9");
  g.addColorStop(0.55, "#d8dce0");
  g.addColorStop(0.72, "#e2e1db");
  g.addColorStop(0.85, "#c9c6b8");
  g.addColorStop(1.0, "#b3b1a2");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 256, 256);
  // 地平线附近一条极淡的失焦远景带，模拟窗外模糊的景物（不画生硬色块）
  ctx.globalAlpha = 0.22;
  ctx.fillStyle = "#a7ac9c";
  ctx.fillRect(0, 150, 256, 26);
  ctx.globalAlpha = 1;
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.MeshBasicMaterial({ map: tex, side: THREE.DoubleSide, toneMapped: false });
  // 放到 +Z 窗墙外侧（房间 z 上限约 2.93），略大以覆盖整个窗洞视野。
  const sky = new THREE.Mesh(new THREE.PlaneGeometry(12, 6), mat);
  sky.name = "outdoor-sky";
  sky.position.set(0, 1.6, 3.5);
  sky.rotation.y = Math.PI; // 面向室内（-Z）
  sky.renderOrder = -1;
  roomGroup.add(sky);
}

// Ray → table-top plane intersection (for drag placement).
export function tablePlane() {
  return new THREE.Plane(new THREE.Vector3(0, 1, 0), -TABLE_Y);
}
