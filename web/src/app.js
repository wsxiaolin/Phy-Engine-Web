import * as THREE from "three";
import { initScene, loadRoom, TABLE_Y, tablePlane } from "./scene.js";
import { createComponent, pinWorld, setPinsVisible, highlightPin, thumbnail } from "./components.js";
import { WireSystem } from "./wires.js";
import { UI, formatDisplayByte } from "./ui.js";
import { DIGITAL_CIRCUIT_MODELS, Experiment, defaultProps } from "./state.js";
import { initEngine, Engine } from "./engine.js";
import { byId, isSupported, pinsOf } from "./catalog.js";
import { METER_MODELS, MULTIMETER_MODES, expandMeters, meterStatistics, multimeterDisplay, pinWiredOf, pointerAngle } from "./meters.js";
import { setLoading } from "./loading.js";
import { saveAutosave, loadAutosave, saveWork, listWorks, deleteWork } from "./storage.js";
import { queryExperiments, getExperiment, toLocalDoc } from "./community.js";
import { isPortalEmbedded, notifyPortal, notifyPortalProgress } from "./embed-bridge.js";
import { applyInteraction, interactionActions, isDoubleThrow, isMomentary, isPushButtonHit, movedPastTap, pointerReleaseAction, poleAngle, setPosePairVisibility, switchState } from "./interactions.js";

const SNAP = 0; // Unity has no grid snapping; free continuous placement.
const TABLE_HALF_X = 0.74;
const TABLE_HALF_Z = 0.7;

const snap = (v) => (SNAP > 0 ? Math.round(v / SNAP) * SNAP : v);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
// 接线时给手指留一点抖动余量，避免轻点变成拖线。
const movedPastWireTap = (press, e) => e.pointerType === "touch"
  ? Math.hypot(e.clientX - press.px, e.clientY - press.py) > 8
  : movedPastTap(press, e);

// 属性单位与数值选择范围（对应客户端属性面板与蓝色数值弹窗）
const PROP_UNIT = {
  电压: "V", 输出电压: "V", 输入电压: "V", 电流: "A", 电流1: "A", 电流2: "A",
  额定电压: "V", 额定功率: "W",
  电阻: "Ω", 内阻: "Ω", 电容: "F", 电感: "H", 电感1: "H", 电感2: "H",
  功率: "W", 最大功率: "W", 频率: "Hz", 额定电阻: "Ω", 耦合系数: "", 占空比: "", 开关: "", 状态: "",
};
const PROP_RANGE = {
  电压: { min: 0.5, max: 10, step: 0.1 },
  输出电压: { min: 0.5, max: 10, step: 0.1 },
  输入电压: { min: 0.5, max: 20, step: 0.1 },
  电流: { min: 0, max: 5, step: 0.01 },
  电阻: { min: 0, max: 1000, step: 1 },
  额定电阻: { min: 1, max: 100000, step: 1 },
  内阻: { min: 0, max: 10, step: 0.1 },
  电容: { min: 0, max: 1, step: 0.001 },
  电感: { min: 0, max: 1, step: 0.001 },
};
function propRange(key, cur, modelId) {
  const v = Number(cur) || 0;
  if (modelId === "Transistor" && key === "Is") {
    return {
      min: v > 0 ? Math.min(v / 100, 1e-20) : 1e-20,
      max: Math.max(v * 100, 1e-8),
      keyboardOnly: true,
    };
  }
  if (["N-MOSFET", "P-MOSFET"].includes(modelId) && key === "Kp") {
    return {
      min: v > 0 ? Math.min(v / 100, 1e-9) : 1e-9,
      max: Math.max(v * 100, 0.1),
      keyboardOnly: true,
    };
  }
  if (key === "开关" && ["SPDT Switch", "DPDT Switch"].includes(modelId)) {
    return { min: 0, max: 2, step: 1 };
  }
  if (key === "十进制" && modelId === "8bit Input") {
    return { min: 0, max: 255, step: 1 };
  }
  if (key === "滑块位置" && modelId === "Slide Rheostat") {
    return { min: 0, max: 1, step: 0.01 };
  }
  if (PROP_RANGE[key]) return PROP_RANGE[key];
  return { min: 0, max: Math.max(v * 4, 10), step: v < 1 ? 0.01 : 0.1 };
}
function fmtVal(v, unit, modelId, key) {
  const n = Number(v);
  if (!Number.isFinite(n)) return String(v);
  const precisionSensitive = (modelId === "Transistor" && key === "Is")
    || (["N-MOSFET", "P-MOSFET"].includes(modelId) && key === "Kp");
  if (precisionSensitive) return unit ? `${String(n)} ${unit}` : String(n);
  const a = Math.abs(n);
  const s = String(Number(n.toFixed(a >= 100 ? 0 : a >= 10 ? 1 : 2)));
  return unit ? `${s} ${unit}` : s;
}

export class App {
  constructor(canvas) {
    this.canvas = canvas;
    this.world = initScene(canvas);
    this.ui = new UI();
    this.ui.onExpandSummary = (id) => this.openComponentDetails(id);
    this.ui.onInspectorClose = () => {
      this.ui.hideInspector();
      const el = this.experiment.getElement(this.rails.selection);
      if (el) {
        this.showComponentSummary(el);
        this.ui.componentSummary.querySelector('[aria-label="详细"]')?.focus();
      }
    };
    this.experiment = new Experiment();
    this.engine = new Engine();
    this.rails = { mode: "idle", selection: null, placing: null, dragging: null, pendingWire: null };
    this.elementObjects = new Map();
    this.wireSystem = new WireSystem(this.world.scene);

    this.raycaster = new THREE.Raycaster();
    this.pointer = new THREE.Vector2();
    this.plane = tablePlane();
    this.hover = null;
    this.wireColor = "蓝色导线";
    this.running = true;

    this._selectBox3 = new THREE.Box3();
    this._overlayPoint = new THREE.Vector3();
    this._selectBox = new THREE.Box3Helper(this._selectBox3, 0x2f7de1);
    this._selectBox.visible = false;
    this.world.scene.add(this._selectBox);

    this._wirePreview = null;
    this._simTimer = null;
  }

  async init(onReady) {
    const t0 = performance.now();
    this._onReady = onReady;
    this.ui.buildPalette(
      (item) => {
        // 拖拽/惯性滚动结束后的 compat click 不当点选（防误开幽灵）
        if (performance.now() - (this._palSkipClick || 0) < 350) return;
        this.beginPlacing(item);
      },
      (item, e) => this.beginPaletteDrag(item, e),
    );
    this.ui.buildWireBar((name) => {
      this.wireColor = name;
      this.ui.toast(`已选中 ${name}。`); // Unity DialogWires 同款提示
    }, this.wireColor);
    this.bindUI();
    this.bindPointer();
    this.bindPaletteDrag();
    window.addEventListener("resize", () => this.onResize());
    setLoading(40, "正在加载房间…");
    await loadRoom(this.world.roomGroup);
    setLoading(70, "正在启动电路引擎…");
    await initEngine();
    // Frame preparation and the first synchronous render belong to the same phase.
    notifyPortalProgress("editor-ready", "loading");
    this.firstFrameMs = performance.now() - t0;
    this.ui.setPerf(`首屏 ${this.firstFrameMs.toFixed(0)} ms`);
    this.loop();
    // 等首帧真正渲染出画面后再收起加载占位，杜绝“空加载”。
    requestAnimationFrame(() =>
      requestAnimationFrame(async () => {
        try {
          if (!isPortalEmbedded()) await this.restoreAutosave();
        } catch {}
        this._onReady?.();
        this.ui.enablePaletteThumbnails?.();
      }),
    );
  }

  bindUI() {
    const file = document.createElement("input");
    file.type = "file";
    file.accept = ".plsave,.sav,.json";
    file.addEventListener("change", () => {
      const f = file.files[0];
      if (!f) return;
      f.text().then((txt) => this.loadJson(JSON.parse(txt)));
    });

    const add = document.getElementById("btn-add");
    add.onclick = () => {
      setDrawer(false);
      this.ui.hideInspector();
      document.getElementById("speed-bar").classList.add("hidden");
      this.ui.togglePalette();
      add.classList.toggle("active", this.ui._paletteOpen);
    };

    const pause = document.getElementById("btn-pause");
    pause.onclick = () => {
      if (!this.hasSimulated) {
        this.running = true;
        this.simulate(true);
        this.ui.toast("仿真已启动 · 再按暂停");
      } else {
        this.running = !this.running;
        this.ui.toast(this.running ? "已继续" : "已暂停");
      }
      this.syncSimulationButton();
    };
    this.syncSimulationButton();

    this.speedRate = 1;
    this._clockCostMs = 0.1;
    const speedLabel = document.getElementById("speed-label");
    const speedSlider = document.getElementById("speed-slider");
    this.syncSpeed = () => {
      if (speedLabel) speedLabel.textContent = `${this.speedRate}轮/s`;
      if (speedSlider) {
        speedSlider.value = String(this.speedRate);
        const max = Number(speedSlider.max);
        speedSlider.style.setProperty("--progress", `${(this.speedRate - 1) / Math.max(1, max - 1) * 100}%`);
      }
    };
    document.getElementById("btn-speed").onclick = () => {
      this.ui.setPaletteOpen(false);
      document.getElementById("speed-bar").classList.toggle("hidden");
    };
    speedSlider?.addEventListener("input", () => {
      this.speedRate = Number(speedSlider.value) || 1;
      this.syncSpeed();
    });
    this.syncSpeed();

    const more = document.getElementById("btn-more");
    const menu = document.getElementById("more-menu");
    const setDrawer = (open) => {
      menu.classList.toggle("hidden", !open);
      more.classList.toggle("active", open);
      more.setAttribute("aria-expanded", String(open));
      if (open) {
        this.ui.hideInspector();
        this.ui.componentSummary.classList.add("hidden");
        this.ui.componentActions.classList.add("hidden");
        this.ui.setPaletteOpen(false);
      }
      if (!open) document.getElementById("io-menu")?.classList.add("hidden");
      this.ui.syncSidePanel();
    };
    document.getElementById("menu-close").onclick = () => setDrawer(false);
    more.onclick = (e) => {
      e.stopPropagation();
      setDrawer(menu.classList.contains("hidden"));
    };
    const ioMenu = document.getElementById("io-menu");
    document.addEventListener("pointerdown", (e) => {
      if (menu.contains(e.target) || more.contains(e.target) || e.target.closest("#right-tools, #speed-bar")) return;
      if (ioMenu && !ioMenu.classList.contains("hidden") && ioMenu.contains(e.target)) return;
      if (!menu.classList.contains("hidden")) setDrawer(false);
      ioMenu?.classList.add("hidden");
    });
    menu.querySelectorAll("[data-act]").forEach((b) => {
      b.onclick = () => {
        const act = b.dataset.act;
        if (act === "io") {
          // 导入导出：就地弹出子选项，不关闭抽屉
          const r = b.getBoundingClientRect();
          if (ioMenu) {
            ioMenu.style.top = `${Math.min(r.top, window.innerHeight - 120)}px`;
            ioMenu.style.bottom = "auto";
            ioMenu.classList.toggle("hidden");
          }
          return;
        }
        setDrawer(false);
        if (act === "share") this.ui.toast("分享功能暂未开放");
        else if (act === "new") this.reset();
        else if (act === "community") this.openCommunityPanel();
        else if (act === "publish") this.ui.toast("发布功能暂未开放（可先保存到本地）");
        else if (act === "save-work") this.saveToLocal();
        else if (act === "works") this.openWorksPanel();
      };
    });
    ioMenu?.querySelectorAll("button").forEach((b) => {
      b.onclick = () => {
        ioMenu.classList.add("hidden");
        if (b.dataset.act === "export") {
          if (isPortalEmbedded()) notifyPortal("editor:export");
          else this.save();
        }
        else if (b.dataset.act === "import") file.click();
      };
    });
    document.getElementById("works-close")?.addEventListener("click", () => this.closeWorksPanel());
    document.getElementById("works-more")?.addEventListener("click", () => this.ui.toast("本地作品保存在此设备"));
    document.getElementById("community-close")?.addEventListener("click", () => this.closeCommunityPanel());
    document.getElementById("community-refresh")?.addEventListener("click", () => this.loadCommunityList());
    document.getElementById("community-sort")?.addEventListener("change", () => this.loadCommunityList());

    document.getElementById("btn-back").onclick = () => {
      if (isPortalEmbedded()) notifyPortal("editor:back");
      else this.ui.toast("返回");
    };
    document.getElementById("btn-wire").onclick = () => this.ui.toggleWireBar();
    document.getElementById("btn-info").onclick = () => this.ui.openExperimentInfo();
    document.getElementById("btn-ar").onclick = () => this.ui.openArInfo();

    this.bindJoystick();
  }

  syncSimulationButton() {
    const button = document.getElementById("btn-pause");
    if (!button) return;
    const running = this.hasSimulated && this.running;
    const label = running ? "暂停仿真" : this.hasSimulated ? "继续仿真" : "开始仿真";
    button.dataset.running = String(running);
    button.title = label;
    button.setAttribute("aria-label", label);
  }

  applyJoystick() {
    const joy = this._joy;
    if (!joy) return;
    const { camera, controls } = this.world;
    const offset = camera.position.clone().sub(controls.target);
    const sphere = new THREE.Spherical().setFromVector3(offset);
    sphere.theta += joy.x * 0.04;
    sphere.phi = clamp(sphere.phi + joy.y * 0.03, Math.PI * 0.14, Math.PI * 0.46);
    camera.position.copy(controls.target).add(offset.setFromSpherical(sphere));
    this.clampCamera();
    camera.lookAt(controls.target);
  }

  // 长按固定陀螺仪恢复默认视角。
  resetView() {
    const { camera, controls } = this.world;
    camera.position.copy(this.world.DEFAULT_CAM);
    controls.target.copy(this.world.DEFAULT_TARGET);
    controls.update();
  }

  bindJoystick() {
    const stick = document.getElementById("joystick");
    const R = 38;
    let pressTimer = null;
    let press = null;
    const end = () => {
      clearTimeout(pressTimer);
      pressTimer = null;
      press = null;
      this._joy = null;
    };
    const move = (e) => {
      if (!press || press.id !== e.pointerId) return;
      const moved = Math.hypot(e.clientX - press.x, e.clientY - press.y);
      if (moved > 12) {
        clearTimeout(pressTimer);
        pressTimer = null;
        const rect = stick.getBoundingClientRect();
        this._joy = {
          x: clamp((e.clientX - (rect.left + rect.width / 2)) / R, -1, 1),
          y: clamp((e.clientY - (rect.top + rect.height / 2)) / R, -1, 1),
        };
      }
    };
    stick.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || press) return;
      press = { id: e.pointerId, x: e.clientX, y: e.clientY };
      stick.setPointerCapture(e.pointerId);
      pressTimer = setTimeout(() => {
        pressTimer = null;
        this.resetView();
        this.ui.toast("已恢复默认视角");
      }, 600);
    });
    stick.addEventListener("pointermove", move);
    stick.addEventListener("pointerup", end);
    stick.addEventListener("pointercancel", end);
    stick.addEventListener("lostpointercapture", end);

    // Delete/Backspace：删选中导线或元件（Unity CircuitMode: KeyCode.Delete）
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        if (this.rails.pendingWire || this.rails.wireDeleteSelection) {
          this.cancelWire();
          this.ui.toast("已取消接线");
        } else if (this.rails.placing) {
          this.cancelPlacing();
        }
        return;
      }
      if (e.key !== "Delete" && e.key !== "Backspace") return;
      const tag = document.activeElement?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (this.deleteSelectedWire()) {
        e.preventDefault();
        return;
      }
      if (this.rails.selection) {
        this.deleteElement(this.rails.selection);
        e.preventDefault();
      }
    });
  }

  // 桌面平移：拖动把相机的 pivot（视点）在桌面 XZ 平面上移动，相机随之平移，
  // 始终保持当前俯仰/距离。限制在桌面范围附近，避免“一动就飞出房间”。
  panCamera(dxPx, dyPx) {
    const { camera, controls } = this.world;
    const target = controls.target;
    camera.updateMatrixWorld(true);
    // 屏幕位移 → 世界位移：按当前距离与 fov 估算每像素对应的世界长度
    const dist = camera.position.distanceTo(target);
    const fovY = (camera.fov * Math.PI) / 180;
    const worldPerPxY = (2 * Math.tan(fovY / 2) * dist) / this.canvas.clientHeight;
    // 相机朝向在地面的投影方向
    const right = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0);
    right.y = 0;
    right.normalize();
    const screenUp = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 1);
    screenUp.y = 0;
    screenUp.normalize();
    const move = new THREE.Vector3()
      .addScaledVector(right, -dxPx * worldPerPxY)
      .addScaledVector(screenUp, dyPx * worldPerPxY);
    // 夹在桌面附近，防止越界飞出房间
    const next = target.clone().add(move);
    next.x = clamp(next.x, -TABLE_HALF_X - 0.2, TABLE_HALF_X + 0.2);
    next.z = clamp(next.z, -TABLE_HALF_Z - 0.2, TABLE_HALF_Z + 0.2);
    next.y = TABLE_Y;
    const delta = next.clone().sub(target);
    target.copy(next);
    camera.position.add(delta);
    this.clampCamera();
    camera.lookAt(target);
  }

  // 缩放：沿「相机→视点」方向推拉，改变距离（Unity：缩放调远近）。
  dollyCamera(factor) {
    const { camera, controls } = this.world;
    const target = controls.target;
    const offset = camera.position.clone().sub(target);
    let dist = offset.length() * factor;
    dist = clamp(dist, 0.55, 2.6);
    offset.setLength(dist);
    camera.position.copy(target).add(offset);
    this.clampCamera();
    camera.lookAt(target);
  }

  // 相机限位：保证相机始终留在房间内（不穿墙、不越天花板），避免“一动就飞到房间外”。
  clampCamera() {
    const { camera, controls } = this.world;
    const p = camera.position;
    // 房间内边界（floor/Room 包围盒约 x∈[-2.9,2.9], z∈[-2.7,2.9], 层高~3.3）
    p.x = clamp(p.x, -2.5, 2.5);
    p.z = clamp(p.z, -2.5, 2.6);
    p.y = clamp(p.y, 0.95, 2.55);
    // 相机不能落到视点以下（否则翻转）
    if (p.y < controls.target.y + 0.05) p.y = controls.target.y + 0.05;
  }

  // 元件抽屉拖拽上桌：按住卡片拖入画布即出现放置幽灵，松手落桌。
  // 触摸端浏览器隐式指针捕获把 target 锁在卡片上，e.target 判不了落点，
  // 必须用 elementFromPoint 按坐标查真实顶层元素（鼠标/触摸统一走这条）。
  // 卡片 touch-action: none（浏览器手势不抢占，指针流全程归页面），
  // 横向意图的手势改由页面自己驱动列表滚动（带惯性），纵向拖出即取件。
  beginPaletteDrag(item, e) {
    this._palDrag = {
      item, x: e.clientX, y: e.clientY, started: false, scrollMode: false,
      scroll0: this.ui.cardsEl.scrollLeft, lastX: e.clientX, lastT: performance.now(), vx: 0,
    };
  }

  overCanvas(x, y) {
    return document.elementFromPoint(x, y) === this.canvas;
  }

  pointerInsideCanvas(x, y) {
    const rect = this.canvas.getBoundingClientRect();
    return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
  }

  bindPaletteDrag() {
    window.addEventListener("pointermove", (e) => {
      const d = this._palDrag;
      if (!d) return;
      const dx = e.clientX - d.x;
      const dy = e.clientY - d.y;
      if (!d.started) {
        // 抽屉顶沿以上 = 手指已把卡片拖出列表 → 取件上桌；
        // 抽屉内横滑 = 滚动列表（页面自驱，避免浏览器手势抢占指针流）。
        const drawerTop = this.ui.palette.getBoundingClientRect().top;
        const outside = e.clientY < drawerTop - 10;
        if (!d.scrollMode) {
          if (outside && Math.hypot(dx, dy) > 6) {
            if (this.rails.pendingWire) this.cancelWire(); // 起拖即收线（Unity: 新手势打断接线）
            d.started = true;
            this.beginPlacing(d.item, { toast: false });
          } else if (Math.abs(dx) > 6 && Math.abs(dx) > Math.abs(dy)) {
            d.scrollMode = true; // 横向意图 → 滚列表
            d.scroll0 = this.ui.cardsEl.scrollLeft;
            d.lastX = e.clientX;
            d.lastT = performance.now();
            d.vx = 0;
          } else {
            return;
          }
        } else if (outside) {
          // 先判成横滑、随后拖出抽屉：升级为拖拽取件
          d.scrollMode = false;
          if (this.rails.pendingWire) this.cancelWire();
          d.started = true;
          this.beginPlacing(d.item, { toast: false });
        }
      }
      if (d.scrollMode) {
        this.ui.cardsEl.scrollLeft = d.scroll0 - dx;
        const now = performance.now();
        const dt = now - d.lastT;
        if (dt > 12) {
          d.vx = (e.clientX - d.lastX) / dt; // px/ms，惯性初速
          d.lastX = e.clientX;
          d.lastT = now;
        }
        return;
      }
      this.setPointer(e);
      const pt = this.planePoint();
      if (pt && this.rails.placing) {
        this.rails.placing.ghost.position.set(
          clamp(snap(pt.x), -TABLE_HALF_X, TABLE_HALF_X),
          TABLE_Y,
          clamp(snap(pt.z), -TABLE_HALF_Z, TABLE_HALF_Z),
        );
      }
    });
    const drop = (e) => {
      const d = this._palDrag;
      if (!d) return;
      this._palDrag = null;
      if (d.scrollMode) {
        this._palSkipClick = performance.now();
        this.applyStripInertia(d.vx);
        return;
      }
      if (!d.started) {
        if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > 6) this._palSkipClick = performance.now();
        return; // 原地点击 → click 回调走两步式放置
      }
      if (this.overCanvas(e.clientX, e.clientY) && this.rails.placing) {
        this.setPointer(e);
        const pt = this.planePoint();
        if (pt) {
          this.commitPlacing(pt);
          return;
        }
      }
      // 未落到桌面：保持放置模式，可再点击确认或 Esc 取消
      this.ui.toast("放置：松手位置不在桌面上，点击桌面确认或按 Esc 取消");
    };
    window.addEventListener("pointerup", drop);
    window.addEventListener("pointercancel", drop);
  }

  // 抽屉列表惯性滚动（touch-action:none 后由页面自驱补齐原生气泡感）
  applyStripInertia(vx) {
    const el = this.ui.cardsEl;
    let v = vx * 16; // px/ms → px/帧
    const step = () => {
      el.scrollLeft -= v;
      v *= 0.9;
      if (Math.abs(v) > 0.4 && el.scrollLeft > 0 && el.scrollLeft < el.scrollWidth - el.clientWidth) {
        requestAnimationFrame(step);
      }
    };
    requestAnimationFrame(step);
  }

  bindPointer() {
    const el = this.canvas;
    this._activePtrs = new Set(); // 触摸活动指针（双指缩放手势判定）
    el.addEventListener("pointerdown", (e) => {
      if (e.pointerType === "mouse") {
        // 命中交互（拖元件/接线柱/接线）时暂禁相机平移：否则鼠标拖动会
        // 同时平移相机，拖动连线时视角漂移、松手永远落不到 pin。
        if (this.onPointerDown(e)) {
          this._cameraDrag = null;
        } else {
          // 空白处按下：进入桌面平移模式（Unity：拖动=平移位置）
          this._cameraDrag = { x: e.clientX, y: e.clientY };
        }
        return;
      }
      this._activePtrs.add(e.pointerId);
      // 双指 = 捏合缩放（OrbitControls dolly）
      if (this._activePtrs.size >= 2) {
        this.finishComponentPointer(null, true);
        this.cancelWire();
        this.releaseMomentary();
        this._cameraDrag = null;
        this.world.controls.enabled = true;
        return;
      }
      const handled = this.onPointerDown(e);
      if (handled) this._cameraDrag = null;
      else this._cameraDrag = { x: e.clientX, y: e.clientY };
    });
    const release = (e) => {
      this._activePtrs.delete(e.pointerId);
      this._cameraDrag = null;
      if (this._activePtrs.size === 0) this.world.controls.enabled = true;
      this.finishComponentPointer(e);
      this.finishWirePointer(e);
    };
    el.addEventListener("pointermove", (e) => this.onPointerMove(e));
    el.addEventListener("pointerup", release);
    el.addEventListener("pointercancel", (e) => {
      this._activePtrs.delete(e.pointerId);
      this._cameraDrag = null;
      this.finishComponentPointer(e, true);
      this.world.controls.enabled = true;
      this.cancelWire();
    });
    el.addEventListener("lostpointercapture", (e) => {
      this.finishComponentPointer(e, true);
      // 正常松手也会失去捕获，但此时按压记录已被消费，不能取消待接的起点。
      if (this._wirePress?.pointerId === e.pointerId) {
        this._activePtrs.delete(e.pointerId);
        this.cancelWire();
      }
    });
    // Mouse release can occur outside the canvas; capture also covers touch.
    window.addEventListener("pointerup", (e) => this.finishComponentPointer(e, !this.pointerInsideCanvas(e.clientX, e.clientY)));
    window.addEventListener("pointercancel", (e) => this.finishComponentPointer(e, true));
    const cancelPointers = () => {
      this.finishComponentPointer(null, true);
      this.releaseMomentary();
      this.cancelWire();
      this._activePtrs.clear();
      this._cameraDrag = null;
      this.world.controls.enabled = true;
    };
    window.addEventListener("blur", cancelPointers);
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) cancelPointers();
    });
    el.addEventListener("contextmenu", (e) => e.preventDefault());
    // Unity: scroll wheel rotates the hovered/selected component in 30° steps.
    // capture 阶段拦截，独占旋转语义（空白处滚轮仍走 OrbitControls 缩放）
    document.addEventListener(
      "wheel",
      (e) => {
        if (!this.canvas.contains(e.target)) return;
        e.preventDefault();
        if (this.hover || this.rails.selection) {
          // 悬停/选中元件：滚轮旋转元件 30°（Unity 语义）
          e.stopImmediatePropagation();
          const id = this.hover?.userData.elementId || this.rails.selection;
          const step = Math.sign(e.deltaY) * (Math.PI / 6); // 30°
          this.rotateBy(id, step);
        } else {
          // 空白处：滚轮缩放远近（Unity：缩放调远近）
          this.dollyCamera(e.deltaY > 0 ? 1.08 : 0.92);
        }
      },
      { passive: false, capture: true },
    );

    // 双指捏合缩放：记录两指间距，按比例推拉相机。
    this._pinchDist = null;
    el.addEventListener(
      "touchmove",
      (e) => {
        if (e.touches.length !== 2) return;
        const [a, b] = e.touches;
        const d = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
        if (this._pinchDist) {
          const factor = this._pinchDist / d; // 两指张开(d 增大) → factor<1 → 拉近
          this.dollyCamera(factor);
        }
        this._pinchDist = d;
      },
      { passive: true },
    );
    el.addEventListener("touchend", () => { this._pinchDist = null; }, { passive: true });
  }

  // ---- pointer helpers -------------------------------------------------

  setPointer(e) {
    const r = this.canvas.getBoundingClientRect();
    this.pointer.x = ((e.clientX - r.left) / r.width) * 2 - 1;
    this.pointer.y = -((e.clientY - r.top) / r.height) * 2 + 1;
    this.raycaster.setFromCamera(this.pointer, this.world.camera);
  }

  planePoint() {
    const p = new THREE.Vector3();
    return this.raycaster.ray.intersectPlane(this.plane, p) ? p : null;
  }

  pick() {
    const objects = [...this.elementObjects.values()];
    const hits = this.raycaster.intersectObjects(objects, true);
    for (const h of hits) {
      let o = h.object;
      while (o && !objects.includes(o)) o = o.parent;
      if (o) return { group: o, hit: h, pin: h.object.userData.isPin ? h.object : null };
    }
    return null;
  }

  // Screen-space nearest-pin test, mirroring Unity WireManager.TryLocatePin:
  // project every pin to screen pixels, take the closest within threshold.
  pickPin(clientX, clientY) {
    const r = this.canvas.getBoundingClientRect();
    const w = this.world.renderer.domElement.clientWidth;
    const h = this.world.renderer.domElement.clientHeight;
    const fovCoef = 0.15 + 0.85 * (1 / this.world.camera.projectionMatrix.elements[5]);
    const threshold = 34 * fovCoef; // generous touch target（Unity: DPI/13 ≈ 12px）
    let best = null;
    let bestD = threshold;
    const v = new THREE.Vector3();
    for (const g of this.elementObjects.values()) {
      for (const m of g.userData.pinMarkers || []) {
        v.copy(m.position);
        g.localToWorld(v);
        v.project(this.world.camera);
        if (v.z < -1 || v.z >= 1) continue; // outside the camera depth range
        const sx = r.left + ((v.x + 1) / 2) * w;
        const sy = r.top + ((-v.y + 1) / 2) * h;
        const d = Math.hypot(sx - clientX, sy - clientY);
        if (d < bestD) {
          bestD = d;
          best = { group: g, pin: m, screenDist: d };
        }
      }
    }
    return best;
  }

  // Screen-space nearest-wire test (Unity 扩大导线点选热区): the tube is
  // only 5mm thick — a straight raycast misses on touch. Sample each wire
  // curve to screen pixels, accept the nearest within threshold.
  pickWire(clientX, clientY) {
    const r = this.canvas.getBoundingClientRect();
    const threshold = 26; // px, generous touch target
    let best = null;
    let bestD = threshold;
    const v = new THREE.Vector3();
    const pts = new THREE.Vector3();
    for (const view of this.wireSystem.views.values()) {
      for (const p of view.curve.getPoints(24)) {
        pts.copy(p).project(this.world.camera);
        if (pts.z >= 1) continue; // behind camera
        const sx = r.left + ((pts.x + 1) / 2) * r.width;
        const sy = r.top + ((-pts.y + 1) / 2) * r.height;
        const d = Math.hypot(sx - clientX, sy - clientY);
        if (d < bestD) {
          bestD = d;
          best = view;
        }
      }
    }
    return best;
  }

  // ---- interaction -----------------------------------------------------

  // 返回 true = 本次按下命中交互（拖元件/pin/接线/放置），触摸端据此暂禁相机旋转
  onPointerDown(e) {
    if (e.button === 2) {
      if (this.rails.pendingWire || this.rails.wireDeleteSelection) {
        this.cancelWire();
        return true;
      }
      // right-click: rotate hovered/selected
      this.setPointer(e);
      const p = this.pick();
      const g = p?.group || this.rails.selection;
      if (g) this.rotate(typeof g === "object" ? g.userData.elementId : g);
      return false;
    }
    if (e.button !== 0) return false;
    if (this.rails.dragging || this._momentary || this._wirePress) return true;
    this.setPointer(e);

    if (this.rails.placing) {
      const pt = this.planePoint();
      if (pt) this.commitPlacing(pt);
      return true;
    }
    // Terminals take priority over body selection, including the first click.
    const pinHit = this.pickPin(e.clientX, e.clientY);
    if (pinHit) {
      const pinIndex = pinHit.pin.userData.pinIndex;
      const pending = this.rails.pendingWire;
      if (!pending) this.beginWire(pinHit.group, pinIndex);
      // 按下只锁定候选端子；松手前仍可取消或切换为双指缩放。
      this._wirePress = {
        pointerId: e.pointerId, px: e.clientX, py: e.clientY, pin: pinHit.pin, moved: false,
        first: !pending,
        fromSource: !pending || (pending.id === pinHit.group.userData.elementId && pending.pinIndex === pinIndex),
      };
      this.canvas.setPointerCapture(e.pointerId);
      return true;
    }
    // 点偏到元件本体或空白处只取消，不顺带拨开关、拖元件或选导线。
    if (this.rails.pendingWire) {
      this.cancelWire();
      this.ui.toast("已取消接线");
      return true;
    }

    const p = this.pick();
    if (p) {
      const id = p.group.userData.elementId;
      if (this.rails.selection !== id) this.select(p.group);
      const element = this.experiment.getElement(id);
      if (element && !element.locked) {
        // The button surface is momentary; its base remains draggable.
        if (isMomentary(element.modelId) && isPushButtonHit(p.hit.object, p.group)) {
          this.startMomentary(id, e.pointerId, this.canvas);
        } else {
          this.rails.dragging = { id, pointerId: e.pointerId, moved: false };
          this._dragStart = { px: e.clientX, py: e.clientY };
          this.canvas.setPointerCapture(e.pointerId);
        }
      }
      return true;
    }

    if (this.rails.wireDeleteSelection) {
      this.cancelWire();
      return false;
    }

    // 导线点选（Unity: 点导线选中，Delete 删除；触屏无 Delete → 选中后出属性卡删除钮）
    const wHits = this.raycaster.intersectObjects(this.wireSystem.group.children, false);
    const view = wHits.length
      ? this.wireSystem.views.get(wHits[0].object.userData.wire)
      : this.pickWire(e.clientX, e.clientY);
    if (view) {
      this.selectWire(view);
      return true;
    }
    this.selectWire(null);
    this.select(null);
    return false;
  }

  onPointerMove(e) {
    this.setPointer(e);
    // 空白处拖动 = 平移桌面视点（Unity：拖动改平移位置）
    if (this._cameraDrag) {
      const dx = e.clientX - this._cameraDrag.x;
      const dy = e.clientY - this._cameraDrag.y;
      if (dx || dy) {
        this._cameraDrag = { x: e.clientX, y: e.clientY };
        this.panCamera(dx, dy);
      }
      return;
    }
    const press = this._wirePress;
    if (press) {
      if (press.pointerId !== e.pointerId) return;
      if (!press.moved && !movedPastWireTap(press, e)) return;
      press.moved = true;
    }
    if (this._momentary) return;
    if (this.rails.dragging) {
      const d = this.rails.dragging;
      if (e.pointerId !== d.pointerId) return;
      const el = this.experiment.getElement(d.id);
      if (el?.locked) { this.finishComponentPointer(e, true); return; }
      const pt = this.planePoint();
      if (el && pt) {
        if (!d.moved) {
          // 拖拽启动阈值：按下后位移 >3px 才算拖，轻微手抖不挪元件
          if (!movedPastTap(this._dragStart, e)) return;
          d.moved = true;
          // 记录抓取偏移：元件跟随指针位移量，而非瞬移到指针落点
          d.offset = { x: el.position.x - pt.x, z: el.position.z - pt.z };
        }
        const x = clamp(snap(pt.x + d.offset.x), -TABLE_HALF_X, TABLE_HALF_X);
        const z = clamp(snap(pt.z + d.offset.z), -TABLE_HALF_Z, TABLE_HALF_Z);
        el.position.x = x;
        el.position.z = z;
        const g = this.elementObjects.get(el.id);
        g.position.set(x, TABLE_Y, z);
        this.syncWires();
      }
      return;
    }
    if (this.rails.placing) {
      const pt = this.planePoint();
      if (pt) {
        this.rails.placing.ghost.position.set(
          clamp(snap(pt.x), -TABLE_HALF_X, TABLE_HALF_X),
          TABLE_Y,
          clamp(snap(pt.z), -TABLE_HALF_Z, TABLE_HALF_Z),
        );
      }
      return;
    }

    const p = this.pick();
    const ng = p ? p.group : null;
    if (ng !== this.hover) {
      if (this.hover) setPinsVisible(this.hover, !!this.rails.pendingWire || this.hover.userData.elementId === this.rails.selection);
      this.hover = ng;
      if (this.hover) setPinsVisible(this.hover, true);
    }
    if (this.rails.pendingWire) this.updateWirePreview();
  }

  finishWirePointer(e) {
    const press = this._wirePress;
    if (!press || press.pointerId !== e.pointerId) return;
    this._wirePress = null;
    const pending = this.rails.pendingWire;
    if (!pending) return;

    // 捕获期间即使滑出画布或落到工具栏上也会收到 pointerup。
    const dragged = press.moved || movedPastWireTap(press, e);
    // The wire palette slides in after pointerdown. It must not swallow a
    // captured drag to a terminal that was visible when the gesture began.
    const onTarget = dragged ? this.pointerInsideCanvas(e.clientX, e.clientY) : this.overCanvas(e.clientX, e.clientY);
    const hit = e.button === 0 && !this._activePtrs.size && onTarget && this.pickPin(e.clientX, e.clientY);
    // 只能从起点拖出；轻点则必须在按下的同一端子上松手。
    if (!hit || (dragged ? !press.fromSource : hit.pin !== press.pin)) {
      this.cancelWire();
      return;
    }
    if (press.first && !dragged) {
      // 已接线的端子也能作为分支起点，同时保留显式断线入口。
      const wires = this.wiresAtPin(pending.id, pending.pinIndex);
      this.showWireDisconnect(wires, { keepPending: true });
      return;
    }
    this.handlePin(hit.group, hit.pin.userData.pinIndex);
  }

  finishComponentPointer(event, cancelled = false) {
    if (this._momentary && (!event || this._momentary.pointerId === event.pointerId)) this.releaseMomentary();
    const gesture = this.rails.dragging;
    if (!gesture || (event && gesture.pointerId !== event.pointerId)) return;
    this.rails.dragging = null;
    if (this.canvas.hasPointerCapture(gesture.pointerId)) this.canvas.releasePointerCapture(gesture.pointerId);
    const element = this.experiment.getElement(gesture.id);
    if (!element || element.locked) return;
    if (event && movedPastTap(this._dragStart, event)) gesture.moved = true;
    if (gesture.moved) this.scheduleSimulate();
    if (cancelled || !event || !this.pointerInsideCanvas(event.clientX, event.clientY)) return;
    if (pointerReleaseAction(gesture) === "tap") this.toggleInteractive(gesture.id, "tap");
  }

  startMomentary(id, pointerId, target) {
    if (this._momentary || !this.toggleInteractive(id, "press")) return false;
    this._momentary = { id, pointerId, target };
    if (pointerId != null) target.setPointerCapture(pointerId);
    return true;
  }

  releaseMomentary() {
    const hold = this._momentary;
    if (!hold) return;
    this._momentary = null;
    this.toggleInteractive(hold.id, "release");
    if (hold.pointerId != null && hold.target.hasPointerCapture(hold.pointerId)) hold.target.releasePointerCapture(hold.pointerId);
  }

  bindMomentaryButton(button, id) {
    button.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      button.focus();
      this.startMomentary(id, event.pointerId, button);
    });
    const release = (event) => {
      if (this._momentary?.target === button && this._momentary.pointerId === event.pointerId) this.releaseMomentary();
    };
    button.addEventListener("pointerup", release);
    button.addEventListener("pointercancel", release);
    button.addEventListener("lostpointercapture", release);
    button.addEventListener("blur", () => { if (this._momentary?.target === button) this.releaseMomentary(); });
    button.addEventListener("keydown", (event) => {
      if (![" ", "Enter"].includes(event.key)) return;
      event.preventDefault();
      if (!event.repeat) this.startMomentary(id, null, button);
    });
    button.addEventListener("keyup", (event) => {
      if (![" ", "Enter"].includes(event.key)) return;
      event.preventDefault();
      if (this._momentary?.target === button) this.releaseMomentary();
    });
  }

  // ---- placement -------------------------------------------------------

  beginPlacing(item, { toast = true } = {}) {
    if (this.rails.pendingWire) this.cancelWire(); // 放置打断接线（Unity: 新手势互斥）
    this.select(null);
    if (this.rails.placing) this.cancelPlacing(true); // 连点卡片不残留旧幽灵
    const ghost = new THREE.Group();
    const box = new THREE.Mesh(
      new THREE.BoxGeometry(0.13, 0.05, 0.13),
      new THREE.MeshBasicMaterial({ color: 0x2f7de1, transparent: true, opacity: 0.35 }),
    );
    box.position.y = 0.025;
    ghost.add(box);
    ghost.position.set(0, TABLE_Y, 0);
    this.world.scene.add(ghost);
    this.rails.placing = { item, ghost };
    if (toast) this.ui.toast(`放置：${item.FriendlyName || item.ModelID}（点击桌面确认，Esc 取消）`);
  }

  cancelPlacing(silent = false) {
    if (!this.rails.placing) return;
    this.world.scene.remove(this.rails.placing.ghost);
    this.rails.placing = null;
    if (!silent) this.ui.toast("已取消放置");
  }

  async commitPlacing(pt) {
    const { item, ghost } = this.rails.placing;
    this.world.scene.remove(ghost);
    this.rails.placing = null;
    const pos = {
      x: clamp(snap(pt.x), -TABLE_HALF_X, TABLE_HALF_X),
      y: TABLE_Y,
      z: clamp(snap(pt.z), -TABLE_HALF_Z, TABLE_HALF_Z),
    };
    const el = this.experiment.addElement({
      modelId: item.ModelID,
      label: item.FriendlyName || item.ModelID,
      position: pos,
      properties: defaultProps(item.ModelID),
    });
    await this.instantiate(el);
    this.select(el.id);
    this.scheduleSimulate();
  }

  async instantiate(el, preparedGroup) {
    const group = preparedGroup || await createComponent(el.modelId);
    group.userData.elementId = el.id;
    if (["Logic Input", "Logic Output"].includes(el.modelId)) {
      const object = group.getObjectByName("LED屏幕");
      if (object?.isMesh) {
        object.geometry.computeBoundingBox();
        group.userData.logicScreen = { object, center: object.geometry.boundingBox.getCenter(new THREE.Vector3()) };
      }
    }
    group.position.set(el.position.x, el.position.y, el.position.z);
    group.rotation.y = el.rotY || 0;
    this.world.scene.add(group);
    this.elementObjects.set(el.id, group);
    this.syncBattery(el, group);
    this.syncPole(el, group);
    this.syncLED(el, group);
    return group;
  }

  syncBattery(el, group = this.elementObjects.get(el.id)) {
    if (el.modelId !== "Battery Source") return;
    const cell = group?.getObjectByName("Battery");
    if (cell) cell.visible = Number(el.properties.拔出) !== 1;
  }

  // Unity Render() writes the inner pole's local Euler angles. The outer
  // same-named transform contains the imported model orientation and scale.
  syncPole(el, group) {
    const g = group || this.elementObjects.get(el.id);
    if (!g) return;
    const angle = poleAngle(el);
    if (angle !== null) {
      let pole = g.userData.pole;
      if (!pole) g.traverse((node) => {
        if (node.isMesh && /^(Pole|Switch[ _]Pole)(?:_\d+)?$/.test(node.name)) pole = node;
      });
      if (pole) { pole.rotation.set(angle, 0, 0); g.userData.pole = pole; }
    }
    const on = switchState(el) === 1;
    const names = el.modelId === "Air Switch" ? ["On", "Off"]
      : el.modelId === "Push Switch" ? ["按钮-闭", "按钮-开"] : null;
    if (names) setPosePairVisibility(g, names[0], names[1], on);
  }

  // M8 电表渲染循环（Unity Render/RenderPointer 一比一）：
  // 指针节点 = prefab MeterPointer 序列化目标 = 内层「指针」（挂 mesh、无 children；
  // 外层同名节点是建模姿态父层，动它会连 21.72 缩放一起歪）。Unity RenderPointer
  // 用 localEulerAngles=(0,Ratio,0) 整覆盖本地旋转——GLB 提取语义 q 原样不共轭
  // （镜像统一交给顶层 X_MIRROR），故 three 侧同分量直设 rotation=(0,Ratio,0)。
  // 语义三分支照抄 Unity Render()：未连接→0 值归零；已连接未烧毁→刻度；
  // 烧毁→不调用（指针冻结在末位，pointerAngle 返回 null 表达）。
  // 电能表无指针：Unity SyncStatistics 每帧 Properties["示数"] += 功率×DeltaTime/3600，
  // 此处以渲染步长 dt 等价累积（Unity sim tick 与帧同步）。
  updateMeters(dt) {
    for (const el of this.experiment.elements) {
      if (!METER_MODELS.has(el.modelId)) continue;
      const g = this.elementObjects.get(el.id);
      if (!g) continue;
      if (el.modelId === "Electricity Meter") {
        const p = Number((el.statistics || {})["功率"]) || 0;
        if (this.running && !el.broken && p !== 0) {
          const prev = Number(el.properties?.["示数"]) || 0;
          el.properties["示数"] = +(prev + (p * dt) / 3600).toFixed(6);
          el.statistics = { ...(el.statistics || {}), 示数: el.properties["示数"] };
        }
        continue;
      }
      let needle = g.userData.meterNeedle;
      if (needle === undefined) {
        needle = null;
        // 节点名「指针」：GLB 内外层同名（外层姿态组 + 内层 mesh），GLTFLoader
        // 加载去重会把内层改名「指针_1」（空格/重名 sanitize），正则兼容两种。
        g.traverse((o) => {
          if (needle || !/^指针(_\d+)?$/.test(o.name || "")) return;
          if (o.isMesh && (o.children || []).length === 0) needle = o;
        });
        g.userData.meterNeedle = needle;
      }
      if (needle) {
        const a = pointerAngle(el.modelId, el.statistics, el.broken);
        if (a !== null) needle.rotation.set(0, a, 0);
      }
    }
  }

  // 发光/运动元件的视觉呈现（每帧；statistics 由 simulate 写回缓存）。
  // 亮度归一：灯泡 3V×100Ω 满功率 0.09W 为 100%（官方 app 3V 即点亮）；
  // LED 类 20mA 满亮。Unity 灯泡 prefab 自带 Point Light×2，位置取自 GLB 同名节点。
  updateEffects(dt, now) {
    for (const el of this.experiment.elements) {
      const g = this.elementObjects.get(el.id);
      if (!g) continue;
      const power = Number((el.statistics || {})["功率"]) || 0;
      const current = Number((el.statistics || {})["电流"]) || 0;
      const smooth = g.userData.fxSmooth || (g.userData.fxSmooth = {});
      const ease = (key, target) => {
        smooth[key] = smooth[key] === undefined ? target : smooth[key] + (target - smooth[key]) * Math.min(1, dt * 12);
        return smooth[key];
      };
      if (el.modelId === "Incandescent Lamp") {
        const bright = ease("bright", Math.min(1, Math.max(0, power / 0.09)));
        this.lampGlow(g, bright);
      } else if (el.modelId === "Light-Emitting Diode") {
        // PN_JUNCTION 别名：write_back 只回 电压。导通压降 ~0.3-1V 之间为亮，
        // 反偏时承受几乎全部源压（≈电池电压）→ 熄灭
        const u = Math.abs(Number((el.statistics || {})["电压"]) || 0);
        const bright = ease("bright", u > 0.3 && u < 2.0 ? Math.min(1, (u - 0.3) / 0.5) : 0);
        this.ledGlow(g, "绿光", [0.12156863, 0.49019608, 0], bright);
      } else if (el.modelId === "Color Light-Emitting Diode") {
        // 彩光：点亮时色相缓转（Unity 彩色 LED 视效）。引擎暂未启用彩光别名，
        // 仅摆件时不亮；启用后自动生效
        const u = Math.abs(Number((el.statistics || {})["电压"]) || 0);
        const bright = ease("bright", u > 0.3 && u < 2.0 ? Math.min(1, (u - 0.3) / 0.5) : 0);
        const hue = (now / 4000) % 1;
        const c = new THREE.Color().setHSL(hue, 0.75, 0.5);
        this.ledGlow(g, "彩光", [c.r, c.g, c.b], bright);
      } else if (el.modelId === "Dual Light-Emitting Diode") {
        // 双色 LED 反向分流：电压符号各自点亮红/绿
        const u = Number((el.statistics || {})["电压"]) || 0;
        const r = ease("r", u > 0.3 && u < 2.0 ? Math.min(1, (u - 0.3) / 0.5) : 0);
        const gr = ease("g", u < -0.3 && u > -2.0 ? Math.min(1, (-u - 0.3) / 0.5) : 0);
        this.ledGlow(g, "红光", [0.8, 0.13333334, 0], r);
        this.ledGlow(g, "绿光", [0.12156863, 0.49019608, 0], gr);
      } else if (el.modelId === "Electric Fan") {
        const blade = g.getObjectByName("Fan_Blade");
        if (blade) {
          // 风扇是电感别名（无 电阻 属性），用支路电流定转速
          smooth.spin = (smooth.spin || 0) + dt * ease("fan", Math.min(1, Math.max(0, Math.abs(current) / 0.3))) * 26;
          blade.rotation.y = smooth.spin;
        }
      } else if (el.modelId === "Electric Bell") {
        const hammer = g.getObjectByName("Cylinder001");
        if (hammer) {
          if (!hammer.userData.baseX) hammer.userData.baseX = hammer.position.x;
          hammer.position.x = hammer.userData.baseX + (Math.abs(current) > 1e-4 ? Math.sin(now / 1000 * 44) * 0.005 : 0);
        }
      } else if (el.modelId === "Buzzer") {
        const body = g.getObjectByName("蜂鸣器");
        if (body) {
          const s = Math.abs(current) > 1e-4 ? 1 + Math.sin(now / 1000 * 70) * 0.02 : 1;
          body.scale.setScalar(s);
        }
      }    }
  }

  // 白炽灯：玻璃壳（对象034，材质 _Light_Bulbwire，alpha 0.15）+ 灯丝线
  // （对象038 Black）双自发光，另加 Unity prefab 内置双点光。
  // 壳体透明材质不自发光会几乎看不见 → 点亮时提高不透明度 + 自发光。
  lampGlow(g, bright) {
    let parts = g.userData.lampParts;
    if (parts === undefined) {
      parts = [];
      g.traverse((o) => {
        if (o.isMesh && (/^对象034/.test(o.name || "") || /^对象038/.test(o.name || ""))) parts.push(o);
      });
      for (const mesh of parts) {
        mesh.material = Array.isArray(mesh.material) ? mesh.material.map((m) => m.clone()) : mesh.material.clone();
        for (const m of [].concat(mesh.material)) {
          m.emissive = new THREE.Color(0xffb75c);
          m.userData = { baseOpacity: m.opacity, baseTransparent: m.transparent };
        }
      }
      // Unity prefab 内置 Point Light×2 位置照搬（GLB 同名空节点；
      // GLTFLoader 将空格清洗为下划线）
      g.userData.lampLights = ["Point_Light", "Point_Light_2"].map((name) => {
        const anchor = g.getObjectByName(name);
        const light = new THREE.PointLight(0xffd9a0, 0, 0.9, 2);
        if (anchor) {
          anchor.updateWorldMatrix(true, false);
          light.position.copy(anchor.getWorldPosition(new THREE.Vector3()));
          g.worldToLocal(light.position);
        }
        g.add(light);
        return light;
      });
      g.userData.lampParts = parts;
    }
    for (const mesh of g.userData.lampParts || []) {
      for (const m of [].concat(mesh.material)) {
        m.emissiveIntensity = bright * 1.6;
        const base = m.userData || {};
        if (base.baseTransparent) {
          m.opacity = Math.min(1, (base.baseOpacity ?? 0.15) + bright * 0.5);
          m.transparent = true;
        }
      }
    }
    for (const l of g.userData.lampLights || []) l.intensity = bright * 0.45;
  }

  // LED 类发光：主光节点（绿光/红光/彩光）emissive + 点光，OFF 无自发光。
  // 材质一次性克隆防跨实例串色（MaterialPropertyBlock 语义，同 syncLED）。
  ledGlow(g, lightNodeName, rgb, bright) {
    let main = g.userData.ledGlowNodes?.[lightNodeName];
    if (!main) {
      g.userData.ledGlowNodes ??= {};
      const node = g.getObjectByName(lightNodeName);
      main = node;
      if (node) {
        const meshes = [];
        node.traverse((o) => o.isMesh && meshes.push(o));
        if (node.isMesh) meshes.push(node);
        for (const mesh of meshes) {
          mesh.material = Array.isArray(mesh.material) ? mesh.material.map((m) => m.clone()) : mesh.material.clone();
        }
        const anchor = g.getObjectByName("Point Light");
        const light = new THREE.PointLight(0xffffff, 0, 0.5, 2);
        if (anchor) {
          light.position.copy(anchor.getWorldPosition(new THREE.Vector3()));
          g.worldToLocal(light.position);
        }
        g.add(light);
        g.userData.ledGlowNodes[lightNodeName] = { node, light };
      } else {
        g.userData.ledGlowNodes[lightNodeName] = null;
      }
    }
    const entry = g.userData.ledGlowNodes[lightNodeName];
    if (!entry) return;
    const color = new THREE.Color(...rgb);
    entry.node.traverse((o) => {
      if (!o.isMesh) return;
      for (const m of [].concat(o.material)) {
        m.color?.copy(color);
        if (m.emissive) {
          m.emissive.copy(color);
          m.emissiveIntensity = bright * 0.75; // Unity _Illumin≤0.75
        }
      }
    });
    entry.light.color.copy(color);
    entry.light.intensity = bright * 0.25;
  }

  // LED 指示灯运行时着色（Unity LEDRenderer.Render 复刻）：
  // Logic Input: LEDGreen.Render(开关)——开关=1 绿光亮；Logic Output:
  // LEDRed.Render(状态)——状态 H 红光亮。LightColor 取自 prefab 序列化值
  // （绿 0.122/0.490/0，红 0.8/0.133/0）。OFF: 主体贴 LightColor 无自发光；
  // ON: _Illumin≤0.75 自发光 + 光晕点光（intensity=Luminosity*2）。
  syncLED(el, group) {
    const g = group || this.elementObjects.get(el.id);
    if (!g) return;
    const modelId = el.modelId;
    const isGate = /Gate|Schmitt|Comparator/.test(modelId);
    if (!/Logic (Input|Output)/.test(modelId) && !isGate) return;
    const stats = el.statistics || {};
    const green = new THREE.Color(0.12156863, 0.49019608, 0);
    const red = new THREE.Color(0.8, 0.13333334, 0);
    const meshes = (node) => {
      if (!node) return [];
      const out = node.isMesh ? [node] : [];
      node.traverse((o) => o.isMesh && out.push(o));
      return out;
    };
    const own = (node) => {
      for (const mesh of meshes(node)) {
        if (mesh.userData.ledOwned) continue;
        mesh.material = Array.isArray(mesh.material)
          ? mesh.material.map((m) => m.clone())
          : mesh.material.clone();
        mesh.userData.ledOwned = true;
      }
    };
    const paint = (node, color, on) => {
      for (const mesh of meshes(node)) {
        for (const m of [].concat(mesh.material)) {
          m.color?.copy(color);
          if (m.emissive) {
            m.emissive.copy(color);
            m.emissiveIntensity = on ? 0.75 : 0;
          }
        }
      }
    };
    // 门电路的输入/输出指示灯：GLB 的 Input*/Output 节点与统计里的
    // 输入0/输入1/状态 对应；输入绿、输出红，低电平只保留底色不发光。
    if (isGate) {
      const inputs = [
        ["Input_1", "输入0"], ["Input_2", "输入1"],
        ["Input_3", "输入2"], ["Input_4", "输入3"],
        ["Input", "输入0"],
      ];
      const seen = new Set();
      for (const [name, key] of inputs) {
        const node = g.getObjectByName(name);
        if (!node || seen.has(node)) continue;
        seen.add(node);
        own(node);
        paint(node, green, Number(stats[key]) === 1);
      }
      const output = g.getObjectByName("Output");
      if (output) {
        own(output);
        paint(output, red, Number(stats["状态"]) === 1);
      }
      return;
    }
    const input = modelId === "Logic Input";
    const color = input ? green : red;
    const on = input
      ? Number(el.properties["开关"] ?? 0) !== 0
      : Number(stats["状态"] ?? el.properties["状态"]) === 1;
    const mainNode = g.getObjectByName(input ? "绿光" : "红光");
    const baseNode = g.getObjectByName("Helix001");
    // 材质一次性克隆，避免跨元件实例共享（MaterialPropertyBlock 语义）
    for (const mesh of meshes(mainNode).concat(meshes(baseNode))) {
      if (mesh.userData.ledOwned) continue;
      mesh.material = Array.isArray(mesh.material)
        ? mesh.material.map((m) => m.clone())
        : mesh.material.clone();
      mesh.userData.ledOwned = true;
    }
    for (const mesh of meshes(baseNode)) {
      // BaseRenderer._Color = LightColor（底座常亮着色）
      for (const m of [].concat(mesh.material)) m.color?.copy(color);
    }
    paint(mainNode, color, on);
    // Logic Input's checked-in GLB currently has only the OFF button mesh.
    // Do not hide it when switching high; only toggle when both poses exist.
    if (input) setPosePairVisibility(g, "按钮-开", "按钮-关", on);
    // LightHalo 光晕（Luminosity=1 → intensity 2；m_Range=0.05，
    // 位置=GLB「Point Light」节点世界位，即 Unity LightHalo 局部 (5,0,0)）
    let halo = g.userData.ledHalo;
    if (on) {
      if (!halo) {
        halo = new THREE.PointLight(color.clone(), 2, 0.05, 2);
        g.userData.ledHalo = halo;
        g.add(halo);
      }
      const src = g.getObjectByName("Point Light") || mainNode;
      if (src) {
        const v = new THREE.Vector3();
        src.getWorldPosition(v);
        g.worldToLocal(v);
        halo.position.copy(v);
      }
      halo.color.copy(color);
      halo.intensity = 2;
    } else if (halo) {
      halo.intensity = 0;
    }
  }

  // Programmatic placement (also used by tests).
  async addPart(modelId, x, z, properties) {
    const item = byId(modelId);
    const el = this.experiment.addElement({
      modelId,
      label: item?.FriendlyName || modelId,
      position: { x, y: TABLE_Y, z },
      properties: properties || defaultProps(modelId),
    });
    await this.instantiate(el);
    return el;
  }

  // ---- selection / edit -----------------------------------------------

  // 选中高亮框：只框选可见实体网格，排除隐藏的烧毁警示箭头（其几何高达 0.7m，
  // 若被计入会把选中框撑得过大）。
  _fitSelectBox(g) {
    const box = this._selectBox3;
    box.makeEmpty();
    g.updateWorldMatrix(true, true);
    g.traverse((o) => {
      if (!o.isMesh || !o.visible || o === g.userData?.arrow) return;
      box.expandByObject(o);
    });
    this._selectBox.visible = !box.isEmpty();
  }

  select(target) {
    const id = target && typeof target === "object" ? target.userData.elementId : target;
    this.rails.selection = id;
    this.cancelWire();
    if (id) this.selectWire(null); // 选中元件时清除导线高亮
    for (const [eid, g] of this.elementObjects) setPinsVisible(g, eid === id || g === this.hover);
    if (!id) {
      this._selectBox.visible = false;
      this.ui.hideInspector();
      this.ui.componentSummary.classList.add("hidden");
      this.ui.componentActions.classList.add("hidden");
      return;
    }
    const g = this.elementObjects.get(id);
    const el = this.experiment.getElement(id);
    if (!g || !el) return;
    this.ui.hideInspector();
    this._fitSelectBox(g);
    this.showComponentSummary(el);
  }

  // ---- wire selection (Unity: 点导线选中，Delete 删除) --------------------

  selectWire(view) {
    if (this.rails.selWire === view) return;
    if (this.rails.selWire?.mesh) {
      this.rails.selWire.mesh.material.emissive?.setHex(0x000000);
    }
    this.rails.selWire = view;
    if (view?.mesh) {
      view.mesh.material.emissive?.setHex(0x303030);
      this.select(null); // 会 hideInspector，随后再挂导线属性卡
      this.ui.showInspector(`导线 · ${view.mesh.userData.wire?.colorName ?? ""}`, [], null, () => this.deleteSelectedWire(), null);
    } else {
      this.ui.hideInspector();
    }
  }

  deleteSelectedWire() {
    const view = this.rails.selWire;
    if (!view) return false;
    const wire = view.wire ?? view.mesh?.userData.wire;
    if (this.rails.wireDeleteSelection?.includes(wire)) this.cancelWire();
    this.experiment.removeWire(wire);
    this.selectWire(null);
    this.syncWires();
    this.scheduleSimulate();
    this.ui.toast("已删除导线");
    return true;
  }

  // Update in place: rebuilding the toolbar can release a captured push button,
  // and rebuilding the directory can steal focus or reset an open select menu.
  refreshInteractionView(el) {
    if (this.rails.selection !== el.id) return;
    for (const operation of interactionActions(el)) {
      const button = Array.from(this.ui.componentActions.children).find((item) => item.dataset.interaction === operation.action);
      if (!button) continue;
      button.setAttribute("aria-pressed", String(operation.active));
      button.disabled = !!el.locked;
    }
    this.ui.updateSwitchState(el);
  }

  // Model allowlist and transitions are shared with dependency-free tests.
  toggleInteractive(id, action = "toggle") {
    const el = this.experiment.getElement(id);
    if (!applyInteraction(el, action)) return false;
    this.syncPole(el);
    this.syncLED(el);
    if (isMomentary(el.modelId)) {
      // Press/release must reach the solver even for holds shorter than the
      // normal 120 ms edit debounce. No transient press is autosaved.
      this.simulate(false);
    } else {
      this.scheduleSimulate();
    }
    this.refreshInteractionView(el);
    return true;
  }

  showComponentSummary(el) {
    const group = this.elementObjects.get(el.id);
    if (!group) return;
    this.ui.showComponentSummary(el, PROP_UNIT, () => this.deleteElement(el.id));
    if (this.ui.inspector && !this.ui.inspector.classList.contains("hidden")) this.ui.componentSummary.classList.add("hidden");

    // 即时操作与右侧摘要的删除、详细入口分开。
    const actions = this.ui.componentActions;
    actions.innerHTML = "";
    const action = (label, icon, run, className = "") => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = className;
      button.title = label;
      button.setAttribute("aria-label", label);
      button.innerHTML = icon;
      button.addEventListener("click", (event) => { event.stopPropagation(); run(); });
      actions.appendChild(button);
      return button;
    };
    const locked = !!el.locked;
    const lockIcon = locked
      ? `<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2" fill="none" stroke="currentColor" stroke-width="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="12" cy="16" r="1.2" fill="currentColor"/></svg>`
      : `<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2" fill="none" stroke="currentColor" stroke-width="2"/><path d="M8 11V8a4 4 0 0 1 7-2.2" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="12" cy="16" r="1.2" fill="currentColor"/></svg>`;
    const lock = action(locked ? "解锁位置" : "固定位置", lockIcon, () => {
      el.locked = !el.locked;
      if (!this.ui.inspector.classList.contains("hidden")) this.showInspector(el);
      this.showComponentSummary(el);
      this.ui.toast(el.locked ? "元件位置已固定" : "元件位置已解锁");
      this.ui.componentActions.querySelector(".component-action-lock")?.focus();
      this.autosave();
    }, "component-action-lock");
    lock.dataset.locked = String(locked);
    action("翻转方向", `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 19V5h9v14ZM12 5v14h9V5Z" fill="currentColor" fill-rule="evenodd"/></svg>`, () => this.rotateBy(el.id, Math.PI));
    const interactionIcon = (kind) => {
      if (kind === "hold") return `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="7" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="12" cy="12" r="2.5" fill="currentColor"/></svg>`;
      return `<svg viewBox="0 0 24 24" aria-hidden="true"><g ${kind === "left" ? 'transform="translate(24 0) scale(-1 1)"' : ""} fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M2 17h20M6 14v3m12-3v3"/><path class="lever-open" d="m6 14 13-7"/><path class="lever-closed" d="M6 14h12"/></g></svg>`;
    };
    for (const operation of interactionActions(el)) {
      const button = action(operation.label, interactionIcon(operation.action), () => {
        if (operation.action !== "hold") this.toggleInteractive(el.id, operation.action);
      }, "component-action-interact");
      button.dataset.interaction = operation.action;
      button.setAttribute("aria-pressed", String(operation.active));
      button.disabled = locked;
      if (operation.action === "hold") this.bindMomentaryButton(button, el.id);
    }
    if (el.modelId === "Battery Source" || ["Simple Ammeter", "Simple Voltmeter"].includes(el.modelId)) {
      const battery = el.modelId === "Battery Source";
      const key = battery ? "拔出" : "理想模式";
      const label = battery ? "拔出电池" : "启用理想电表";
      const icon = battery ? interactionIcon("toggle") : `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 5h18v14H3zM6 15a6 6 0 0 1 12 0M12 15l3-5" fill="none" stroke="currentColor" stroke-width="2"/></svg>`;
      const sync = (button) => {
        const active = Number(el.properties[key]) === 1;
        button.setAttribute("aria-pressed", String(active));
        button.title = battery ? (active ? "装回电池" : label) : (active ? "切换至现实电表" : label);
        button.setAttribute("aria-label", button.title);
      };
      const button = action(label, icon, () => {
        el.properties[key] = Number(el.properties[key]) === 1 ? 0 : 1;
        this.syncBattery(el);
        this.ui.updateSummaryValues(el);
        sync(button);
        this.scheduleSimulate();
      }, `component-action-interact${battery ? " component-action-battery" : ""}`);
      sync(button);
    }
    actions.classList.toggle("hidden", !this.ui.inspector.classList.contains("hidden"));
    this.updateComponentOverlays();
  }

  updateComponentOverlays() {
    const id = this.rails.selection;
    if (!id || this.ui.componentActions.classList.contains("hidden")) return;
    const group = this.elementObjects.get(id);
    if (!group) return;
    const box = this._selectBox3;
    if (box.isEmpty()) return;
    const point = this._overlayPoint;
    const rect = this.canvas.getBoundingClientRect();
    const range = (axis) => [box.min[axis], box.max[axis]];
    let minX = Infinity, maxX = -Infinity, bottom = -Infinity;
    const [xs, ys, zs] = [range("x"), range("y"), range("z")];
    for (const x of xs) for (const y of ys) for (const z of zs) {
      point.set(x, y, z).project(this.world.camera);
      minX = Math.min(minX, point.x);
      maxX = Math.max(maxX, point.x);
      bottom = Math.max(bottom, 1 - point.y);
    }
    const actions = this.ui.componentActions;
    const actionWidth = actions.offsetWidth;
    const x = rect.left + (2 + minX + maxX) * rect.width / 4;
    const y = rect.top + bottom * rect.height / 2;
    actions.style.left = `${Math.max(8, Math.min(x - actionWidth / 2, rect.right - actionWidth - 8))}px`;
    actions.style.top = `${Math.max(8, Math.min(y + 8, rect.bottom - actions.offsetHeight - 8))}px`;
  }

  openComponentDetails(id) {
    const el = this.experiment.getElement(id);
    if (!el || this.rails.selection !== id) return;
    this.showInspector(el);
    document.getElementById("inspector-close").focus();
  }

  showInspector(el) {
    if (!el) return;
    const rows = [];
    document.getElementById("more-menu").classList.add("hidden");
    this.ui.componentSummary.classList.add("hidden");
    this.ui.componentActions.classList.add("hidden");
    document.getElementById("speed-bar").classList.add("hidden");
    if (this.ui.chart.element?.id !== el.id) this.ui.chart.close();
    const supported = isSupported(el.modelId);
    const st = el.statistics || {};
    const powered = "电压" in st || "电流" in st || "状态" in st;

    // 顶部状态行（对应客户端「尚未通电 / 已通电」）
    rows.push({ type: "note", label: powered ? "已通电" : "尚未通电", value: "" });

    // 输出读数（对应客户端 输出电压 / 输出电流 / 输出功率）
    const fmt = (v, u) => {
      const n = Number(v);
      if (!Number.isFinite(n)) return "";
      const a = Math.abs(n);
      const s = String(Number(n.toFixed(a >= 100 ? 0 : a >= 10 ? 1 : 2)));
      return `${s} ${u}`;
    };
    for (const [key, unit] of [["电压", "V"], ["电流", "A"], ["功率", "W"]]) {
      rows.push({ type: "stat", label: `输出${key}`, value: fmt(st[key] ?? 0, unit),
        onChart: () => this.ui.chart.open(el, key, unit) });
    }
    if (DIGITAL_CIRCUIT_MODELS.has(el.modelId) && ("状态" in st || el.modelId === "Logic Output" || el.modelId.endsWith("Flipflop"))) {
      rows.push({ type: "stat", label: "输出状态", value: Number(st.状态) ? "H" : "L" });
    }
    if (el.modelId === "Multimeter") {
      rows.push({ type: "stat", label: "屏显读数", value: multimeterDisplay(el, st) || "—" });
    }
    if (el.modelId === "8bit Display") {
      const display = formatDisplayByte(st);
      rows.push({ type: "stat", label: "十进制显示值", value: display.decimal });
      rows.push({ type: "stat", label: "二进制显示值", value: display.binary });
    }

    // 电学性质：可点击编辑的参数（点击弹出数值选择对话框，对照客户端）
    const propRows = [];
    for (const [k, v] of Object.entries(el.properties)) {
      if (isDoubleThrow(el.modelId) && k === "开关") {
        propRows.push({ type: "select", label: "开关位置", value: switchState(el), disabled: !!el.locked,
          options: [[0, "断开"], [1, "左侧接通"], [2, "右侧接通"]],
          onChange: (value) => this.setSwitchProperty(el, k, Number(value)) });
        continue;
      }
      if (isMomentary(el.modelId) && k === "默认开关") {
        propRows.push({ type: "select", label: k, value: v, disabled: !!el.locked,
          options: [[0, "断开"], [1, "闭合"]],
          onChange: (value) => this.setSwitchProperty(el, k, Number(value)) });
        continue;
      }
      // 普通开关和逻辑输入的即时操作留在元件下方。
      if (k === "开关" && interactionActions(el).length) {
        propRows.push({ type: "stat", label: "当前状态", value: this.ui.switchStateText(el) });
        continue;
      }
      if (el.modelId === "Multimeter" && k === "状态") {
        propRows.push({
          label: "档位",
          value: Math.max(0, Math.min(17, Math.round(Number(v) || 0))),
          type: "select",
          options: MULTIMETER_MODES.map((m, i) => [i, m.label]),
          onChange: (val) => {
            el.properties[k] = Number(val);
            this.ui.updateInspectorStats(el);
            this.scheduleSimulate();
          },
        });
        continue;
      }
      const unit = PROP_UNIT[k] || "";
      propRows.push({
        label: el.modelId === "Battery Source" && k === "电压" ? "输出电压" : k,
        value: fmtVal(v, unit, el.modelId, k),
        type: "value",
        editable: true,
        onClick: () => this.openValueDialog(el, k),
      });
    }
    if (!supported) propRows.push({ label: "提示", value: "引擎暂不支持，仅摆放", type: "stat" });
    if (propRows.length) {
      rows.push({ type: "section", label: "电学性质" });
      rows.push(...propRows);
    }

    // 空间位置（只读）
    const deg = ((el.rotY || 0) * 180) / Math.PI;
    rows.push({ type: "section", label: "空间位置" });
    rows.push({ type: "stat", label: "位置 X", value: el.position.x.toFixed(2) });
    rows.push({ type: "stat", label: "位置 Y", value: (el.position.y - TABLE_Y).toFixed(2) });
    rows.push({ type: "stat", label: "位置 Z", value: el.position.z.toFixed(2) });
    rows.push({ type: "stat", label: "角度 X", value: "0.0 °" });
    rows.push({ type: "stat", label: "角度 Y", value: `${deg.toFixed(1)} °` });

    this.ui.showInspector(
      el.label,
      rows,
      () => {
        this.rotate(el.id);
        this.showInspector(el);
      },
      () => this.deleteElement(el.id),
      el.broken ? () => this.repair(el.id) : null, // Unity Button-Repair：仅烧毁时出现
    );
  }

  setSwitchProperty(el, key, value) {
    if (el.locked) return;
    el.properties[key] = value;
    if (key === "默认开关") el.properties["开关"] = value;
    this.syncPole(el);
    this.syncLED(el);
    this.refreshInteractionView(el);
    this.scheduleSimulate();
  }

  // 数值选择对话框（对照客户端蓝色弹窗）：数值选择滑杆 / 键盘输入两种模式。
  openValueDialog(el, key) {
    const unit = PROP_UNIT[key] || "";
    const cur = Number(el.properties[key]) || 0;
    const range = propRange(key, cur, el.modelId);
    const min = range.min;
    const max = Math.max(range.max, cur);
    const step = range.step;
    const apply = (val) => {
      const num = Number(val);
      if (!Number.isFinite(num)) return;
      el.properties[key] = num;
      if (key === "开关") { this.syncPole(el); this.syncLED(el); }
      if (el.modelId === "Battery Source" && key === "拔出") this.syncBattery(el);
      this.scheduleSimulate();
      this.showInspector(el);
    };
    this._vdialog = { el, key, unit, min, max, step, apply };
    this.ui.openValueDialog({
      title: el.modelId === "Battery Source" && key === "电压" ? "输出电压" : key,
      unit,
      value: cur,
      min,
      max,
      step,
      keyboardOnly: !!range.keyboardOnly,
      onChange: apply,
    });
  }

  closeValueDialog() {
    this._vdialog = null;
    this.ui.closeValueDialog();
  }

  // Unity RepairComponent 一比一：ResetHistory（IsBroken=false + Statistics 重置）
  // + RenderArrow（updateArrows 循环自动隐藏箭头）+ 面板刷新 + 重仿真。
  repair(id) {
    const el = this.experiment.getElement(id);
    if (!el || !el.broken) return;
    el.broken = false;
    el.statistics = {};
    if (this.rails.selection === id && !this.ui.inspector.classList.contains("hidden")) this.showInspector(el);
    this.scheduleSimulate();
    this.ui.toast(`${el.label} 已维修`);
  }

  rotateBy(id, delta) {
    const el = this.experiment.getElement(id);
    if (!el) return;
    el.rotY = (el.rotY || 0) + delta;
    const g = this.elementObjects.get(id);
    if (g) g.rotation.y = el.rotY;
    if (this.rails.selection === id) this._fitSelectBox(g);
    this.syncWires();

    this.scheduleSimulate();
  }

  rotate(id) {
    this.rotateBy(id, Math.PI / 2);
  }

  deleteElement(id) {
    if (this.rails.pendingWire?.id === id || this.rails.wireDeleteSelection?.some((w) => w.source === id || w.target === id)) {
      this.cancelWire();
    }
    if (this._vdialog?.el.id === id) this.closeValueDialog();
    if (this._momentary?.id === id) this.releaseMomentary();
    const g = this.elementObjects.get(id);
    if (g) {
      this.world.scene.remove(g);
      g.traverse((o) => {
        if (o.isMesh && o.geometry && o.geometry.__component) o.geometry.dispose();
      });
    }
    this.elementObjects.delete(id);
    this.experiment.removeElement(id);
    if (this.rails.selection === id) this.select(null);
    this.syncWires();
    this.scheduleSimulate();
  }

  reset() {
    for (const id of [...this.elementObjects.keys()]) this.deleteElement(id);
    this.experiment.clear();
    this.select(null);
    this.hasSimulated = false;
    this.syncSimulationButton();
    this.ui.toast("已清空");
  }

  // ---- wiring ----------------------------------------------------------

  wiresAtPin(id, pinIndex) {
    return this.experiment.wires.filter((wire) =>
      (wire.source === id && wire.sourcePin === pinIndex) || (wire.target === id && wire.targetPin === pinIndex));
  }

  beginWire(group, pinIndex) {
    this.cancelWire();
    this.rails.pendingWire = { id: group.userData.elementId, pinIndex };
    const mesh = group.userData.pinMarkers[pinIndex];
    for (const g of this.elementObjects.values()) setPinsVisible(g, true);
    highlightPin(mesh, true);
    this.ui.showWireBar();
  }

  handlePin(group, pinIndex) {
    const id = group.userData.elementId;
    const pending = this.rails.pendingWire;
    if (!pending) {
      this.beginWire(group, pinIndex);
      return;
    }
    if (pending.id === id && pending.pinIndex === pinIndex) {
      this.cancelWire();
      this.ui.toast("已取消接线");
      return;
    }
    // Existing connections are removed only through their explicit red controls.
    const existing = this.experiment.wires.find(
      (w) =>
        (w.source === pending.id && w.sourcePin === pending.pinIndex && w.target === id && w.targetPin === pinIndex) ||
        (w.source === id && w.sourcePin === pinIndex && w.target === pending.id && w.targetPin === pending.pinIndex),
    );
    if (existing) {
      this.showWireDisconnect([existing]);
      return;
    }
    const w = this.experiment.addWire(pending.id, pending.pinIndex, id, pinIndex, this.wireColor);
    this.cancelWire();
    if (w) {
      this.syncWires();
      this.scheduleSimulate();
    }
  }

  showWireDisconnect(wires, { keepPending = false } = {}) {
    if (!keepPending) this.cancelWire();
    this.rails.wireDeleteSelection = wires;
    const keys = new Set();
    const cancelOnly = keepPending && !wires.length;
    if (cancelOnly) {
      const { id, pinIndex } = this.rails.pendingWire;
      keys.add(`${id}:${pinIndex}`);
    }
    for (const wire of wires) {
      keys.add(`${wire.source}:${wire.sourcePin}`);
      keys.add(`${wire.target}:${wire.targetPin}`);
    }
    this.ui.removePins.innerHTML = "";
    for (const key of keys) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "wire-remove-pin";
      button.innerHTML = `<svg aria-hidden="true" viewBox="0 0 32 32" fill="none" stroke-width="5">
        <path d="M4 8L28 28M4 28L28 5" stroke="#810e0a"/>
        <path d="M4 5L28 25M4 25L28 2" stroke="#d51c12"/>
      </svg>`;
      button.setAttribute("aria-label", cancelOnly ? "取消接线" : "断开此导线");
      button.dataset.pin = key;
      let armed = false;
      button.addEventListener("pointerdown", (event) => {
        event.stopPropagation();
        armed = event.button === 0;
      });
      button.addEventListener("pointercancel", () => { armed = false; });
      button.addEventListener("click", (event) => {
        event.stopPropagation();
        // Some touch browsers synthesize a click on the cross just revealed by
        // the canvas tap. Only a new press on the cross may remove the wire.
        if (event.detail > 0 && !armed) return;
        armed = false;
        if (cancelOnly) return this.cancelWire();
        const selected = this.rails.wireDeleteSelection || [];
        const wire = selected.find((candidate) =>
          `${candidate.source}:${candidate.sourcePin}` === key || `${candidate.target}:${candidate.targetPin}` === key);
        if (!wire) return;
        this.experiment.removeWire(wire);
        this.syncWires();
        this.scheduleSimulate();
        this.cancelWire();
      });
      this.ui.removePins.appendChild(button);
    }
    this.ui.removePins.classList.remove("hidden");
    this.updateWireDeletePins();
  }

  updateWireDeletePins() {
    if (!this.rails.wireDeleteSelection) return;
    const rect = this.canvas.getBoundingClientRect();
    for (const button of this.ui.removePins.children) {
      const [id, pinText] = button.dataset.pin.split(":");
      const group = this.elementObjects.get(id);
      const world = group && pinWorld(group, Number(pinText));
      if (!world) { button.hidden = true; continue; }
      const camera = this.world.camera;
      const distance = -world.clone().applyMatrix4(camera.matrixWorldInverse).z;
      const size = clamp(0.025 * rect.height * camera.projectionMatrix.elements[5] / (2 * distance), 18, 54);
      button.style.setProperty("--cross-size", `${size}px`);
      world.project(camera);
      button.hidden = world.z < -1 || world.z > 1;
      button.style.left = `${rect.left + (world.x + 1) * rect.width / 2}px`;
      const y = rect.top + (1 - world.y) * rect.height / 2;
      const offset = Math.max(23, size * 1.1);
      button.style.top = `${y < offset + 20 ? y + offset : y - offset}px`;
    }
  }

  // 清除接线起点的 pin 高亮（待定状态收尾共用；漏清会让 pin 永远
  // 保持放大高亮，看起来"取消了但显示还连着"）
  unmarkPendingPin() {
    const pending = this.rails.pendingWire;
    if (!pending) return;
    const pgrp = this.elementObjects.get(pending.id);
    const m = pgrp?.userData.pinMarkers[pending.pinIndex];
    if (m) highlightPin(m, false);
    for (const [id, g] of this.elementObjects) setPinsVisible(g, id === this.rails.selection || g === this.hover);
  }

  cancelWire() {
    this._wirePress = null;
    this.rails.wireDeleteSelection = null;
    this.ui.removePins.classList.add("hidden");
    this.unmarkPendingPin();
    this.rails.pendingWire = null;
    this.clearWirePreview();
  }

  updateWirePreview() {
    const pending = this.rails.pendingWire;
    if (!pending) return;
    const g = this.elementObjects.get(pending.id);
    if (!g) return;
    const a = pinWorld(g, pending.pinIndex);
    const pt = this.planePoint() || a;
    if (!this._wirePreview) {
      const mat = new THREE.MeshBasicMaterial({ color: 0x2f7de1 });
      this._wirePreview = new THREE.Mesh(this.wireSystem.previewGeometry, mat);
      this.world.scene.add(this._wirePreview);
    }
    const preview = this._wirePreview;
    // 只沿圆柱轴向拉伸，横截面与接好后的导线保持一致。
    preview.scale.y = a.distanceTo(pt);
    preview.visible = preview.scale.y > 0;
    if (!preview.visible) return;
    preview.position.lerpVectors(a, pt, 0.5);
    preview.quaternion.setFromUnitVectors(preview.up, pt.sub(a).normalize());
  }

  clearWirePreview() {
    if (this._wirePreview) {
      this.world.scene.remove(this._wirePreview);
      this._wirePreview.material.dispose();
      this._wirePreview = null;
    }
    this.ui.hideWireBar();
  }

  syncWires() {
    this.wireSystem.sync(this.experiment.wires, this.elementObjects);
  }

  // ---- simulation ------------------------------------------------------

  scheduleSimulate() {
    clearTimeout(this._simTimer);
    this._simTimer = setTimeout(() => {
      this.simulate(false);
      this.autosave();
    }, 120);
  }

  simulate(verbose) {
    if (!this.hasSimulated) {
      this.hasSimulated = true;
      this.syncSimulationButton();
    }
    const supportedEls = this.experiment.elements.filter((e) => isSupported(e.modelId));
    const ids = new Set(supportedEls.map((e) => e.id));
    let subWires = this.experiment.wires.filter((w) => ids.has(w.source) && ids.has(w.target));
    // 只送进「有连线」的元件：悬空元件不参与求解（Unity 同语义；孤立模型
    // 会让引擎 analyze 失败）
    const connected = new Set();
    for (const w of subWires) {
      connected.add(w.source);
      connected.add(w.target);
    }
    const connectedEls = supportedEls.filter((e) => connected.has(e.id));
    const sub = new Experiment();
    sub.elements = connectedEls.map((e) => ({ ...e }));
    sub.wires = subWires.map((w) => ({ ...w })); // 展开会改写端点，必须副本
    if (!sub.elements.length) {
      this.engine.destroy();
      if (verbose) this.ui.toast("没有可仿真的元件");
      return;
    }
    // M8 电表展开：引擎无电表原生模型，照 Unity BuildElements 换成 Resistor
    // 子网络（外部导线端点同步改写到子电阻 pin）。电表本体不进引擎 payload。
    const meterInfo = expandMeters(sub.elements, sub.wires);
    sub.elements = meterInfo.elements;
    sub.wires = meterInfo.wires;
    // 引擎 build_netlist_from_wires 不做自动接地：无参考地的环路 MNA 奇异，
    // analyze 必失败（Unity 自己的求解器无此限制）。在发给引擎的 payload 里
    // 注入一个幽灵 Ground Component（只影响仿真，不进用户文档/存档）。
    // 用户自己放了接地的则不注入。
    const hasUserGround = sub.elements.some((e) => e.modelId === "Ground Component");
    // Byte/digital-only circuits are purely digital and do not need an MNA
    // analog reference. A synthetic ground must never be wired to a digital
    // pin (for 8bit Input this is the b7 lane).
    const noAnalogModels = sub.elements.every((e) => DIGITAL_CIRCUIT_MODELS.has(e.modelId));
    if (!hasUserGround && !noAnalogModels) {
      // Select a pin from a true analog host, never the hybrid Comparator.
      // Also avoid any analog pin whose wired net includes a digital pin.
      const parents = new Map();
      const rootOf = (node) => {
        if (!parents.has(node)) parents.set(node, node);
        let root = node;
        while (parents.get(root) !== root) root = parents.get(root);
        let current = node;
        while (parents.get(current) !== root) {
          const next = parents.get(current);
          parents.set(current, root);
          current = next;
        }
        return root;
      };
      for (const w of sub.wires) {
        const a = `${w.source}:${w.sourcePin}`;
        const b = `${w.target}:${w.targetPin}`;
        parents.set(rootOf(a), rootOf(b));
      }
      const digitalNets = new Set();
      for (const el of sub.elements) {
        if (!DIGITAL_CIRCUIT_MODELS.has(el.modelId)) continue;
        for (let pin = 0; pin < pinsOf(el.modelId).length; pin++) digitalNets.add(rootOf(`${el.id}:${pin}`));
      }
      const safeAnalogPin = (element, pins) => {
        for (let pin = 0; pin < pins.length; pin++) {
          if (!digitalNets.has(rootOf(`${element.id}:${pin}`))) return pin;
        }
        return -1;
      };
      const battery = sub.elements.find((e) => ["Battery Source", "Student Source"].includes(e.modelId));
      const batteryPin = battery && !digitalNets.has(rootOf(`${battery.id}:1`)) ? 1 : -1;
      let host = batteryPin >= 0 ? battery : null;
      let hostPin = batteryPin;
      if (!host) {
        for (const candidate of sub.elements) {
          if (DIGITAL_CIRCUIT_MODELS.has(candidate.modelId) || candidate.modelId === "Comparator") continue;
          const pin = safeAnalogPin(candidate, pinsOf(candidate.modelId));
          if (pin >= 0) { host = candidate; hostPin = pin; break; }
        }
      }
      if (!host) {
        this.lastSimError = "无法安全选择模拟接地点：请给模拟支路添加独立接地，避免短接数字总线";
        if (verbose) this.ui.toast(this.lastSimError);
        return;
      }
      const g = {
        id: "__ground__",
        modelId: "Ground Component",
        label: "Ground",
        position: { x: 0, y: -10, z: 0 },
        rotY: 0,
        properties: {},
        statistics: {},
        broken: false,
      };
      sub.elements.push(g);
      sub.wires.push({ source: "__ground__", sourcePin: 0, target: host.id, targetPin: hostPin, colorName: "黑色导线" });
    }
    // The WASM adapter only reads voltage for Battery Source. A pulled cell
    // acts as the original client's 100 MΩ branch without modifying the save.
    sub.elements = sub.elements.map((el) => el.modelId === "Battery Source" && Number(el.properties.拔出) === 1
      ? { ...el, modelId: "Resistor", properties: { 电阻: 1e8 } }
      : el);
    const t0 = performance.now();
    try {
      this.engine.load(JSON.stringify(sub.toPlsave(undefined, { includeTransient: true })));
      this.engine.build();
      this.engine.analyze(0);
      this.engine.digitalClk();
      this.engine.writeBack();
      const dt = performance.now() - t0;
      const root = JSON.parse(this.engine.dump(0));
      const status = JSON.parse((root.Experiment || root).StatusSave);
      const byIdMap = new Map(this.experiment.elements.map((e) => [e.id, e]));
      for (const e of this.experiment.elements) e.statistics = {};
      // 电表子元件统计收集（id 形如 owner::R1）：电压=压降、电流=支路电流
      // （电流档子电阻压降 ~1e-11V，引擎序列化截断时用 V 源支路电流兜底）
      const subU = new Map();
      for (const e of status.Elements) {
        const id = e.Identifier;
        if (typeof id === "string" && id.includes("::")) {
          const idx = id.lastIndexOf("::");
          const owner = id.slice(0, idx);
          if (!subU.has(owner)) subU.set(owner, {});
          const stat = e.Statistics || {};
          subU.get(owner)[id.slice(idx + 2)] = {
            电压: Number(stat.电压) || 0,
            电流: Number(stat.电流) || 0,
          };
        }
      }
      for (const e of status.Elements) {
        const el = byIdMap.get(e.Identifier);
        if (el) {
          el.statistics = e.Statistics || {};
          // The engine writes Logic Output's digital result into Properties,
          // unlike the analog readings. Do not copy solver properties wholesale.
          if (el.modelId === "Logic Output" && Number.isFinite(e.Properties?.状态)) {
            el.statistics.状态 = e.Properties.状态;
          }
          // 引擎 write_back 只回填 MNA 支路电流（V源/电感），无源元件电流恒 0。
          // 电阻类按欧姆定律本地补算（Unity 端显示语义一致：I=U/R, P=U²/R）。
          // 不限 Resistor 本尊——灯泡/风扇/LED 等电阻别名元件同样回填，
          // 否则 updateEffects 拿不到功率，灯泡永远不亮。
          if (Number.isFinite(el.statistics.电压)) {
            const u = el.statistics.电压;
            const r = Number(el.properties?.电阻) || 0;
            if (r > 0) {
              el.statistics.电流 = +(u / r).toFixed(6);
              el.statistics.功率 = +((u * u) / r).toFixed(6);
            }
          }
        }
      }
      // 电表读数：Unity SyncStatistics 一比一（刻度/名义量程/烧毁）
      for (const el of this.experiment.elements) {
        if (!METER_MODELS.has(el.modelId)) continue;
        const U = subU.get(el.id) || {};
        const pinWired = pinWiredOf(this.experiment.wires, el.id);
        const r = meterStatistics(el, U, pinWired, 0);
        if (!r) continue;
        el.statistics = r.statistics;
        if (r.broken && !el.broken) {
          el.broken = true;
          this.ui.toast(`${el.label} 超量程烧毁（Unity 同判定）`);
        }
      }
      this.ui.setPerf(`首屏 ${this.firstFrameMs?.toFixed(0) || "-"} ms · analyze ${dt.toFixed(1)} ms`);
      if (this.rails.selection && !this.ui.inspector.classList.contains("hidden")) {
        this.ui.updateInspectorStats(this.experiment.getElement(this.rails.selection));
      }
      if (verbose) this.ui.toast(`仿真完成（${dt.toFixed(1)} ms）`);
    } catch (err) {
      this.ui.toast("仿真失败：" + (err.message || err) + "（检查电路是否闭合、是否接地）");
      this.lastSimError = err.message || String(err);
    }
  }

  // ---- persistence -----------------------------------------------------

  // 导出为 .plsave 文件
  save() {
    const blob = new Blob([JSON.stringify(this.experiment.toPlsave(), null, 1)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "circuit.plsave";
    a.click();
    URL.revokeObjectURL(a.href);
    this.ui.toast("已导出 circuit.plsave");
  }

  // 临时自动存档：任何改动后写入 localStorage，刷新可恢复
  autosave() {
    if (!isPortalEmbedded()) saveAutosave(this.experiment.toPlsave());
    notifyPortal("editor:changed");
  }

  // 恢复上次自动存档（若存在）
  async restoreAutosave() {
    const a = loadAutosave();
    if (!a?.doc) return false;
    try {
      await this.applyDoc(a.doc, { toast: false });
      this.ui.toast("已恢复上次编辑的电路");
      return true;
    } catch (e) {
      console.warn("restore autosave failed", e);
      return false;
    }
  }

  // 保存为一个具名本地作品
  saveToLocal() {
    const def = "电路 " + new Date().toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
    this.ui.openSaveDialog(def, (name) => {
      if (!name) return;
      let image = null;
      try {
        const preview = document.createElement("canvas");
        preview.width = 400;
        preview.height = 250;
        this.world.renderer.render(this.world.scene, this.world.camera);
        preview.getContext("2d").drawImage(this.canvas, 0, 0, preview.width, preview.height);
        image = preview.toDataURL("image/jpeg", 0.52);
      } catch {}
      const entry = saveWork(name, this.experiment.toPlsave(), image);
      if (entry) this.ui.toast(`已保存「${name}」`);
      else this.ui.toast("保存失败：本地存储空间不足");
    });
  }

  openWorksPanel() {
    this.renderWorks();
    document.getElementById("works-panel")?.classList.remove("hidden");
    this.ui.setPaletteOpen(true);
  }

  closeWorksPanel() {
    document.getElementById("works-panel")?.classList.add("hidden");
  }

  renderWorks() {
    const list = document.getElementById("works-list");
    if (!list) return;
    list.innerHTML = "";
    const works = listWorks();
    if (!works.length) {
      const empty = document.createElement("div");
      empty.className = "works-empty";
      empty.textContent = "还没有本地作品，点右侧「+ → 保存到本地」即可";
      list.appendChild(empty);
      return;
    }
    for (const w of works) {
      const row = document.createElement("div");
      row.className = "work-row";
      const preview = document.createElement("div");
      preview.className = "work-thumb";
      if (w.thumbnail) {
        const image = document.createElement("img");
        image.src = w.thumbnail;
        image.alt = `${w.name}电路预览`;
        preview.appendChild(image);
      }
      const docStatus = typeof w.doc?.Experiment?.StatusSave === "string" ? JSON.parse(w.doc.Experiment.StatusSave) : w.doc?.Experiment?.StatusSave;
      const previewModel = docStatus?.Elements?.[0]?.ModelID;
      if (!w.thumbnail && previewModel) thumbnail(previewModel).then((src) => {
        const img = document.createElement("img"); img.src = src; img.alt = "电路预览元件"; preview.appendChild(img);
      }).catch(() => {});
      const info = document.createElement("div");
      info.className = "work-info";
      const nm = document.createElement("div");
      nm.className = "work-name";
      nm.textContent = w.name;
      const meta = document.createElement("div");
      meta.className = "work-meta";
      const count = (() => {
        try {
          const s = typeof w.doc?.Experiment?.StatusSave === "string" ? JSON.parse(w.doc.Experiment.StatusSave) : w.doc?.Experiment?.StatusSave;
          return (s?.Elements || []).length || 0;
        } catch {
          return 0;
        }
      })();
      meta.textContent = `${count} 个元件 · ${new Date(w.savedAt).toLocaleDateString("zh-CN", { month: "2-digit", day: "2-digit" })}`;
      info.append(nm, meta);
      const load = document.createElement("button");
      load.className = "btn work-load";
      load.textContent = "加载";
      load.onclick = async () => {
        await this.applyDoc(w.doc, { toast: true });
        this.closeWorksPanel();
      };
      const del = document.createElement("button");
      del.className = "btn danger work-del";
      del.textContent = "删除";
      del.onclick = () => {
        deleteWork(w.id);
        this.renderWorks();
      };
      row.append(preview, info, load, del);
      row.addEventListener("click", async (event) => {
        if (event.target.closest("button")) return;
        await this.applyDoc(w.doc, { toast: true });
        this.closeWorksPanel();
      });
      list.appendChild(row);
    }
  }

  // 载入一份 .plsave 文档（外部导入 / 本地作品 / 自动存档共用）
  async applyDoc(root, { toast = true } = {}) {
    this.ui?.hideExperimentInfo?.();
    const exp = Experiment.fromPlsave(root);
    // Parse and fetch every model before replacing the user's current document.
    const groups = [];
    for (const el of exp.elements) groups.push(await createComponent(el.modelId));
    for (const id of [...this.elementObjects.keys()]) this.deleteElement(id);
    this.experiment.clear();
    this.select(null);
    // 社区/引擎存档的元件 y 常为 0（Unity 元件局部坐标），本项目把元件摆在桌面
    // TABLE_Y 上；统一归一到桌面高度，避免元件陷进桌子里。
    for (const el of exp.elements) el.position.y = TABLE_Y;
    this.experiment = exp;
    for (const [index, el] of exp.elements.entries()) await this.instantiate(el, groups[index]);
    this.syncWires();
    this.simulate(false);
    this.autosave();
    if (toast) this.ui.toast(`已加载 ${exp.elements.length} 个元件`);
  }

  async loadJson(root, meta) {
    await this.applyDoc(root, { toast: true });
    this.ui?.setExperimentInfo?.(meta);
  }

  // ---- community (plweb-skill) ----------------------------------------

  openCommunityPanel() {
    document.getElementById("community-panel")?.classList.remove("hidden");
    this.loadCommunityList();
  }

  closeCommunityPanel() {
    document.getElementById("community-panel")?.classList.add("hidden");
  }

  setCommunityStatus(text, isError = false) {
    const list = document.getElementById("community-list");
    if (!list) return;
    list.innerHTML = "";
    const d = document.createElement("div");
    d.className = "works-empty" + (isError ? " error" : "");
    d.textContent = text;
    list.appendChild(d);
  }

  async loadCommunityList() {
    const sort = Number(document.getElementById("community-sort")?.value || 0);
    this.setCommunityStatus("正在获取社区作品…");
    try {
      const items = await queryExperiments({ category: "Experiment", take: 18, sort });
      const list = document.getElementById("community-list");
      list.innerHTML = "";
      const circuits = items.filter((it) => Number(it.Type) === 0 && it.ContentID);
      if (!circuits.length) {
        this.setCommunityStatus("暂时没有可加载的电路作品");
        return;
      }
      for (const it of circuits) this.renderCommunityRow(list, it);
    } catch (e) {
      this.setCommunityStatus("社区加载失败：" + (e.message || e) + "（需经开发/预览代理访问）", true);
    }
  }

  renderCommunityRow(list, it) {
    const row = document.createElement("div");
    row.className = "work-row";
    const info = document.createElement("div");
    info.className = "work-info";
    const nm = document.createElement("div");
    nm.className = "work-name";
    nm.textContent = it.Subject || "（无标题）";
    const meta = document.createElement("div");
    meta.className = "work-meta";
    const author = it.User?.Nickname || "匿名";
    meta.textContent = `${author} · ★${it.Stars || 0} · ${it.Comments || 0}评`;
    info.append(nm, meta);
    const load = document.createElement("button");
    load.className = "btn work-load";
    load.textContent = "加载";
    load.onclick = () => this.loadCommunityExperiment(it.ContentID, load, it);
    row.append(info, load);
    list.appendChild(row);
  }

  async loadCommunityExperiment(contentId, btn, meta) {
    if (btn) {
      btn.disabled = true;
      btn.textContent = "加载中…";
    }
    try {
      const data = await getExperiment(contentId);
      const doc = toLocalDoc(data);
      await this.applyDoc(doc, { toast: false });
      this.ui?.setExperimentInfo?.(meta);
      this.closeCommunityPanel();
      this.ui.toast(`已载入社区作品 · ${data.status.Elements.length} 个元件`);
    } catch (e) {
      this.ui.toast("载入失败：" + (e.message || e));
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = "加载";
      }
    }
  }

  // ---- loop ------------------------------------------------------------

  onResize() {
    const { camera, renderer } = this.world;
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
  }

  updateLabels() {
    const entries = [];
    for (const el of this.experiment.elements) {
      const group = this.elementObjects.get(el.id);
      if (!group) continue;
      this.syncLED(el, group);
      const stats = el.statistics || {};
      const screen = group.userData.logicScreen;
      let text, world, kind;
      if (screen) {
        const high = el.modelId === "Logic Input" ? switchState(el) : Number(stats.状态 ?? el.properties.状态);
        text = high ? "HIGH" : "LOW";
        world = screen.object.localToWorld(screen.center.clone());
        kind = "logic-screen";
      } else if (el.modelId === "Multimeter") {
        // Its GLB has no separate display mesh; keep the digital readout available.
        text = multimeterDisplay(el, stats);
        kind = "meter-screen";
      }
      if (!text) continue;
      world ??= group.localToWorld(new THREE.Vector3(0, (group.userData.size?.y || 0.05) + 0.025, 0));
      entries.push({ id: el.id, world, text, kind });
    }
    this.ui.updateLabels(entries, this.world.camera, this.world.renderer);
  }

  // 烧毁警示箭头（Unity RenderArrow + Arrow Animation 一比一）：
  // el.broken → 显示红色箭头并 2s 周期浮动（y 0→0.03→0 线性往返）。
  updateArrows(now) {
    const t = now / 1000;
    for (const el of this.experiment.elements) {
      const arrow = this.elementObjects.get(el.id)?.userData?.arrow;
      if (!arrow) continue;
      if (el.broken) {
        const ph = t % 2;
        arrow.position.y = 0.07 + (ph < 1 ? 0.03 * ph : 0.03 * (2 - ph));
        arrow.visible = true;
      } else if (arrow.visible) {
        arrow.visible = false;
      }
    }
  }

  advanceSimulation(dt) {
    if (!this.running || !this.hasSimulated || !this.engine.circuit) return;
    this._clkAcc = Math.min(this.speedRate * 2, this._clkAcc + dt * this.speedRate);
    this._clockWindowMs += dt * 1000;
    const started = performance.now();
    let steps = 0;
    while (this._clkAcc >= 1 && steps < 8 && performance.now() - started < 8) {
      this.simulate(false);
      this._clkAcc -= 1;
      steps++;
    }
    this._clockWindowSteps += steps;
    if (this._clockWindowMs < 2000) return;
    const achieved = Math.max(1, Math.floor(this._clockWindowSteps * 1000 / this._clockWindowMs));
    if (this.speedRate > achieved * 1.2) {
      this.speedRate = achieved;
      const slider = document.getElementById("speed-slider");
      slider.max = String(achieved);
      document.querySelector(".speed-ticks span:last-child").textContent = `${achieved}轮/s`;
      this.syncSpeed();
      this._clkAcc = 0;
      this.ui.toast(`当前电路无法达到所设模拟速度，已自动降低上限至 ${achieved} 轮/s`);
    }
    this._clockWindowMs = 0;
    this._clockWindowSteps = 0;
  }

  loop() {
    this._lastT = performance.now();
    this._roundTime = this._lastT;
    this._clkAcc = 0;
    this._clockWindowMs = 0;
    this._clockWindowSteps = 0;
    const render = () => {
      const now = performance.now();
      const dt = Math.min(0.1, (now - this._lastT) / 1000);
      this._lastT = now;
      this.advanceSimulation((now - this._roundTime) / 1000);
      this._roundTime = now;
      this.world.controls.update();
      this.applyJoystick();
      this.updateWireDeletePins();
      this.updateArrows(now);
      if (this.rails.selection) {
        const g = this.elementObjects.get(this.rails.selection);
        if (g) this._fitSelectBox(g);
      }
      this.updateComponentOverlays();
      this.world.renderer.render(this.world.scene, this.world.camera);
      this.updateMeters(dt);
      this.updateEffects(dt, now);
      this.updateLabels();
      this.ui.chart.update(now, dt, this.running);

      this.frames = (this.frames || 0) + 1;
      // 复用本帧开头取的 now（841 行曾重复声明 const now，导致构建失败）
      if (!this.fpsStart) this.fpsStart = now;
      if (now - this.fpsStart >= 1000) {
        this.ui.setFps((this.frames * 1000) / (now - this.fpsStart));
        this.frames = 0;
        this.fpsStart = now;
      }
      requestAnimationFrame(render);
    };
    render();
  }

  frameTick() {}
}
