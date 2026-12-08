import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";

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
  renderer.toneMappingExposure = 0.88;

  const scene = new THREE.Scene();
  // 天空渐变：窗外应看到明亮的天光，而非一块死板的纯色。
  scene.background = makeSkyTexture(renderer);

  // Image-based lighting for realistic wood / metal / plastic.
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.6;

  // Default circuit camera. Keep the Unity oblique45 spirit (looking down onto the
  // table toward the -Z back wall, window daylight behind the viewer) but pull back
  // a little and raise the aim so the table no longer dominates the lower frame and
  // the desk + wall composition reads naturally instead of cropped.
  const DEFAULT_CAM = new THREE.Vector3(0, 2.35, 1.9);
  const DEFAULT_TARGET = new THREE.Vector3(0, TABLE_Y + 0.18, -0.55);
  const camera = new THREE.PerspectiveCamera(32, window.innerWidth / window.innerHeight, 0.02, 100);
  camera.position.copy(DEFAULT_CAM);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.copy(DEFAULT_TARGET);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.maxPolarAngle = Math.PI * 0.49;
  controls.minDistance = 0.25;
  controls.maxDistance = 3.5;
  controls.enablePan = false;
  controls.update();

  // 灯光参数照抄 Unity Scene Circuits.unity（一比一对照）：
  // 环境光 gradient：sky(0.478,0.475,0.5) ground(0.384,0.769,1)，AmbientMode 3
  const hemi = new THREE.HemisphereLight(0x7a7980, 0x62c4ff, 1.0);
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

// Vertical-gradient sky texture used as the scene background so windows reveal a
// bright, believable outdoor sky instead of a flat fill colour.
function makeSkyTexture(renderer) {
  const c = document.createElement("canvas");
  c.width = 4;
  c.height = 256;
  const ctx = c.getContext("2d");
  const g = ctx.createLinearGradient(0, 0, 0, 256);
  g.addColorStop(0.0, "#8fbfe8"); // zenith
  g.addColorStop(0.45, "#c3ddf2");
  g.addColorStop(0.8, "#e6eef5");
  g.addColorStop(1.0, "#f3efe6"); // warm horizon
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 4, 256);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}


export async function loadRoom(roomGroup) {
  const loader = new GLTFLoader();
  const gltf = await loader.loadAsync(`${import.meta.env.BASE_URL}assets/room.glb`);
  const root = gltf.scene;
  root.traverse((o) => {
    if (o.isMesh) {
      o.castShadow = true;
      o.receiveShadow = true;
      if (o.material) {
        o.material.side = THREE.FrontSide;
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
        // 给一层极淡的冷色 tints，保留透明但能捕捉一点环境反光，像真实玻璃。
        o.material.transparent = true;
        o.material.opacity = 0.14;
        o.material.color?.setHex(0xbcd3e6);
        o.material.roughness = 0.05;
        o.material.metalness = 0.0;
        o.material.envMapIntensity = 1.0;
        o.castShadow = false;
      } else if (o.material?.name === "Persiana") {
        // 百叶帘/窗帘原用同一套偏白自发光材质，看起来像发光墙板。
        // 按节点名区分：Curtain 用布艺暖灰、Persiana 用浅米色亚光布，均去自发光。
        const isCurtain = /curtain/i.test(o.name || "");
        const base = new THREE.MeshStandardMaterial({
          color: isCurtain ? 0xc9d2dd : 0xe4ddce,
          roughness: 0.96,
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
      }
    }
  });
  roomGroup.add(root);
  addOutdoorBackdrop(roomGroup);
  addRoomDecor(roomGroup, root);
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
  g.addColorStop(0.0, "#9cc6ea");
  g.addColorStop(0.5, "#d3e6f4");
  g.addColorStop(0.78, "#eef3f2");
  g.addColorStop(0.9, "#dfe6d8"); // 远处地面/树影的暖绿
  g.addColorStop(1.0, "#c8d3bf");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 256, 256);
  // 几团柔和的远树/云点缀，避免纯渐变太假
  ctx.globalAlpha = 0.5;
  ctx.fillStyle = "#bfd6c2";
  for (const [x, y, w, h] of [[30, 168, 70, 26], [150, 158, 90, 30], [95, 175, 60, 22]]) {
    ctx.beginPath();
    ctx.ellipse(x, y, w / 2, h / 2, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.MeshBasicMaterial({ map: tex, side: THREE.DoubleSide, toneMapped: false });
  // 放到 +Z 窗墙外侧（房间 z 上限约 2.93），略大以覆盖整个窗洞视野。
  const sky = new THREE.Mesh(new THREE.PlaneGeometry(8, 5), mat);
  sky.name = "outdoor-sky";
  sky.position.set(0.35, 1.7, 3.35);
  sky.rotation.y = Math.PI; // 面向室内（-Z）
  sky.renderOrder = -1;
  roomGroup.add(sky);
}

// 房间软装（程序化建模，纯色无贴图）：地毯、挂画、矮柜书堆、壁灯、绿植。
// 定位以 floor/Table001 包围盒为锚，避免写死墙体坐标（GLB 无 min/max 元数据）。
export function addRoomDecor(roomGroup, root) {
  const find = (name) => {
    let hit = null;
    root.traverse((o) => {
      if (!hit && o.name === name) hit = o;
    });
    return hit;
  };
  const floorBox = new THREE.Box3().setFromObject(find("floor") || root);
  const tableBox = new THREE.Box3().setFromObject(find("Table001") || root);
  const backZ = floorBox.min.z; // Room-back 所在一侧（相机从 +Z 望向 -Z）
  const std = (color, roughness = 0.85, metalness = 0.0) =>
    new THREE.MeshStandardMaterial({ color, roughness, metalness });

  // 地毯：双层圆毯（底深面浅），压住地板反光也丰富中景
  const rugR = Math.min(1.15, (tableBox.max.x - tableBox.min.x) / 2 + 0.42);
  const rug = new THREE.Mesh(new THREE.CylinderGeometry(rugR, rugR, 0.012, 40), std(0x8fa3bd, 0.95));
  rug.position.set((tableBox.min.x + tableBox.max.x) / 2, floorBox.max.y + 0.004, (tableBox.min.z + tableBox.max.z) / 2);
  rug.receiveShadow = true;
  const rugInner = new THREE.Mesh(new THREE.CylinderGeometry(rugR * 0.62, rugR * 0.62, 0.014, 40), std(0xd9cfc0, 0.95));
  rugInner.position.copy(rug.position);
  rugInner.position.y += 0.001;
  rugInner.receiveShadow = true;
  roomGroup.add(rug, rugInner);

  // 挂画×2（背墙）：深木框 + 柔和色块画面
  const frameMat = std(0x4a3a2c, 0.7);
  const artCols = [0xcfd9e6, 0xe8d9c4, 0xb9c8b2];
  [-1.05, 1.05].forEach((x, i) => {
    const w = 0.56, h = 0.42;
    const frame = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.035), frameMat);
    const canvasMesh = new THREE.Mesh(new THREE.BoxGeometry(w - 0.08, h - 0.08, 0.012), std(artCols[i % artCols.length], 0.9));
    canvasMesh.position.z = 0.014;
    frame.add(canvasMesh);
    frame.position.set(x, 1.42, backZ + 0.05);
    frame.castShadow = true;
    roomGroup.add(frame);
  });

  // 背墙矮柜 + 书堆 + 小盆栽：填补空墙面
  const sideboard = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.68, 0.34), std(0x6b5138, 0.75));
  sideboard.position.set(-0.62, floorBox.max.y + 0.34, backZ + 0.22);
  sideboard.castShadow = true;
  sideboard.receiveShadow = true;
  roomGroup.add(sideboard);
  const bookCols = [0xa3552f, 0x2f6ba3, 0x3f7d4f, 0xc2a23a, 0x7d4a74];
  bookCols.forEach((c, i) => {
    const bk = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.26 - (i % 3) * 0.03, 0.2), std(c, 0.8));
    bk.position.set(-0.62 - 0.32 + i * 0.052, floorBox.max.y + 0.68 + 0.135, backZ + 0.2);
    bk.castShadow = true;
    roomGroup.add(bk);
  });
  const pot = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.05, 0.1, 12), std(0xb5654a, 0.85));
  pot.position.set(-0.57, floorBox.max.y + 0.68 + 0.05, backZ + 0.24);
  pot.castShadow = true;
  const leaf = new THREE.Mesh(new THREE.SphereGeometry(0.09, 10, 8), std(0x4f7d43, 0.9));
  leaf.position.copy(pot.position).y += 0.13;
  leaf.scale.y = 1.3;
  roomGroup.add(pot, leaf);

  // 柜面斜倚相框（默认视角可见的小装饰）
  const leanPhoto = new THREE.Group();
  const leanFrame = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.28, 0.02), std(0x4a3a2c, 0.7));
  const leanPic = new THREE.Mesh(new THREE.BoxGeometry(0.17, 0.22, 0.01), std(0xd9c9a8, 0.9));
  leanPic.position.z = 0.012;
  leanPhoto.add(leanFrame, leanPic);
  leanPhoto.position.set(-0.05, floorBox.max.y + 0.68 + 0.14, backZ + 0.32);
  leanPhoto.rotation.x = -0.16;
  leanPhoto.rotation.y = 0.2;
  roomGroup.add(leanPhoto);

  // 柜面小台灯：暖光罩 + 点光（默认视角的近景光源）
  const lampBase = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.045, 0.03, 12), std(0x4a3a2c, 0.6));
  lampBase.position.set(-1.0, floorBox.max.y + 0.68 + 0.015, backZ + 0.26);
  const lampStem = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.16, 8), std(0x6b5138, 0.5));
  lampStem.position.copy(lampBase.position).y += 0.09;
  const lampShade = new THREE.Mesh(
    new THREE.CylinderGeometry(0.045, 0.075, 0.09, 14, 1, true),
    new THREE.MeshStandardMaterial({ color: 0xfff2dd, roughness: 0.6, side: THREE.DoubleSide, emissive: 0xffd79a, emissiveIntensity: 0.9 }),
  );
  lampShade.position.copy(lampBase.position).y += 0.19;
  const lampLight = new THREE.PointLight(0xffd79a, 0.5, 2.4, 2);
  lampLight.position.copy(lampShade.position);
  roomGroup.add(lampBase, lampStem, lampShade, lampLight);

  // 壁灯×2（背墙高位）：暖光小灯罩 + 低强度点光，暖化 room 整体氛围
  [-1.75, 1.75].forEach((x) => {
    const shade = new THREE.Mesh(
      new THREE.CylinderGeometry(0.05, 0.09, 0.12, 12, 1, true),
      new THREE.MeshStandardMaterial({ color: 0xfff2dd, roughness: 0.6, side: THREE.DoubleSide, emissive: 0xffd79a, emissiveIntensity: 1.1 }),
    );
    shade.position.set(x, 2.18, backZ + 0.09);
    const light = new THREE.PointLight(0xffd79a, 0.7, 4.2, 2);
    light.position.copy(shade.position).z += 0.12;
    roomGroup.add(shade, light);
  });

  // 挂钟（背墙正中，y≈2.2）：表盘 + 刻度 + 双指针，填补墙面空白
  const clockFace = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.16, 0.03, 28), std(0xf3ecdd, 0.6));
  clockFace.rotation.x = Math.PI / 2;
  clockFace.position.set(0, 2.22, backZ + 0.07);
  const clockRim = new THREE.Mesh(new THREE.TorusGeometry(0.16, 0.014, 8, 28), std(0x4a3a2c, 0.7));
  clockRim.position.copy(clockFace.position);
  const hourHand = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.085, 0.008), std(0x2b3440, 0.6));
  hourHand.position.copy(clockFace.position).z += 0.02;
  hourHand.position.y += 0.03;
  hourHand.rotation.z = -0.6;
  const minHand = new THREE.Mesh(new THREE.BoxGeometry(0.009, 0.12, 0.008), std(0x2b3440, 0.6));
  minHand.position.copy(clockFace.position).z += 0.024;
  minHand.position.y += 0.045;
  minHand.rotation.z = 1.1;
  roomGroup.add(clockFace, clockRim, hourHand, minHand);

  // 角落绿植（右侧墙角）：花盆 + 双球树冠
  const corner = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.1, 0.24, 14), std(0xa0522d, 0.9));
  corner.position.set(floorBox.max.x - 0.42, floorBox.max.y + 0.12, backZ + 0.42);
  corner.castShadow = true;
  const crown1 = new THREE.Mesh(new THREE.SphereGeometry(0.2, 12, 10), std(0x44693a, 0.95));
  crown1.position.copy(corner.position).y += 0.34;
  crown1.castShadow = true;
  const crown2 = new THREE.Mesh(new THREE.SphereGeometry(0.14, 10, 8), std(0x557a45, 0.95));
  crown2.position.copy(corner.position).y += 0.52;
  crown2.position.x += 0.07;
  crown2.castShadow = true;
  roomGroup.add(corner, crown1, crown2);
}

// Ray → table-top plane intersection (for drag placement).
export function tablePlane() {
  return new THREE.Plane(new THREE.Vector3(0, 1, 0), -TABLE_Y);
}
