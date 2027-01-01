import { placementRotation } from "./logic-chip-layout.js";
import { interactionProperties } from "./interactions.js";

// Experiment document: the same Elements/Wires structure stored in a .plsave
// (Unity-compatible JSON). The frontend owns this and hands it to the engine.

let _idCounter = 0;
function newId(modelId) {
  _idCounter += 1;
  const rnd = Math.random().toString(16).slice(2, 10);
  return `${modelId.replace(/\W/g, "")}-${Date.now().toString(36)}-${_idCounter}-${rnd}`;
}

export const DIGITAL_CIRCUIT_MODELS = new Set([
  "Logic Input", "Logic Output", "8bit Input", "8bit Display",
  "Or Gate", "And Gate", "Nand Gate", "Nor Gate", "Xor Gate", "Xnor Gate",
  "Imp Gate", "Nimp Gate", "Yes Gate", "No Gate", "Schmitt Trigger",
  "JK Flipflop", "T Flipflop", "Real-T Flipflop", "Multiplier", "D Flipflop",
  "Half Adder", "Full Adder", "Half Subtractor", "Full Subtractor", "Counter", "Random Generator",
]);

// These flat templates are for new placements only. Never merge them into imported properties.
const LED_DEFAULTS = { 反向耐压: 6, 击穿电压: 0, 前向压降: 2.1024259, 工作电流: 0.01, 工作电压: 3 };
const DIODE_DEFAULTS = { 前向压降: 0.6, 击穿电压: 0, 额定电流: 1 };
const SOUND_DEFAULTS = { 额定电压: 3, 额定功率: 0.3 };
const MOSFET_DEFAULTS = { Kp: 0.027, lambda: 0, Vth: 1.5 };
const DEFAULT_PROPS = {
  "Resistor": { 电阻: 10 },
  "Resistance Box": { 电阻: 10 },
  "Basic Capacitor": { 电容: 1e-6, 内阻: 5 },
  "Basic Inductor": { 电感: 0.05, 内阻: 1 },
  "Battery Source": { 电压: 1.5, 内阻: 0.5 },
  "Student Source": { 直流电压: 3, 交流电压: 3, 开关: 0, 频率: 50 },
  "Current Source": { 电流: 0.01 },
  "Spark Gap": { 开关: 0 },
  "Multimeter": { 状态: 0 },
  "Electricity Meter": { 额定电流: 6 },
  "Simple Switch": { 开关: 0 },
  "Push Switch": { 开关: 0, 默认开关: 0 },
  "Air Switch": { 开关: 0 },
  "SPDT Switch": { 开关: 0 },
  "DPDT Switch": { 开关: 0 },
  "Fuse Component": { 开关: 1 },
  "Transformer": { 输入电压: 3, 输出电压: 36 },
  "Mutual Inductor": { 电感1: 4, 电感2: 1, 耦合系数: 1 },
  "Slide Rheostat": { 额定电阻: 10, 滑块位置: 0 },
  "Analog Joystick": { 额定电阻: 10000 },
  "Logic Input": { 开关: 0 },
  "Logic Output": { 状态: 0 },
  "8bit Input": { 十进制: 0 },
  "8bit Display": { 状态: 0 },
  "Schmitt Trigger": { 负向阈值: 1.6666666667, 正向阈值: 3.3333333333, 工作模式: 0, 低电准位: 0, 高电准位: 5 },
  "Basic Diode": DIODE_DEFAULTS,
  "Photodiode": { ...DIODE_DEFAULTS, 响应系数: 0.1, 响应时间: 0.03 },
  "Light-Emitting Diode": LED_DEFAULTS,
  "Dual Light-Emitting Diode": LED_DEFAULTS,
  "Color Light-Emitting Diode": LED_DEFAULTS,
  "Incandescent Lamp": { 额定电压: 3, 额定功率: 0.85 },
  "Buzzer": SOUND_DEFAULTS,
  "Electric Bell": SOUND_DEFAULTS,
  "Musical Box": SOUND_DEFAULTS,
  "Simple Instrument": SOUND_DEFAULTS,
  "Electric Fan": { 额定电阻: 1 },
  "Photoresistor": { 暗电阻: 1e6, 亮电阻: 1e4, 响应系数: 0.6 },
  "Transistor": { Is: 1e-14, N: 1, BetaF: 100, Temp: 27, Area: 1 },
  "N-MOSFET": MOSFET_DEFAULTS,
  "P-MOSFET": MOSFET_DEFAULTS,
};

export function defaultProps(modelId) {
  const props = DEFAULT_PROPS[modelId];
  if (modelId === "Comparator" || (DIGITAL_CIRCUIT_MODELS.has(modelId) && modelId !== "Schmitt Trigger")) {
    return { 高电平: 3, 低电平: 0, ...props };
  }
  return { ...props };
}

export class Experiment {
  constructor() {
    this.elements = [];
    this.wires = [];
    this.webTableY = null;
  }

  // Native/old saves use other origins, even when Position.y is nonzero.
  // Only a marked Web save can restore an absolute world height.
  useWebTable(tableY) {
    for (const el of this.elements) {
      if (this.webTableY === null || !Number.isFinite(el.position.y)) el.position.y = tableY;
    }
    this.webTableY = tableY;
  }

  clear() {
    this.elements = [];
    this.wires = [];
  }

  addElement({ modelId, label, position, rotX = 0, rotY = placementRotation(modelId), rotZ = 0,
    properties = {}, statistics = {}, identifier = null, broken = false, locked = false }) {
    const el = {
      id: identifier || newId(modelId),
      modelId,
      label,
      position: { ...position },
      rotX,
      rotY,
      rotZ,
      properties,
      statistics: { ...statistics },
      broken,
      locked,
    };
    el.properties = interactionProperties(el);
    this.elements.push(el);
    return el;
  }

  removeElement(id) {
    this.elements = this.elements.filter((e) => e.id !== id);
    this.wires = this.wires.filter((w) => w.source !== id && w.target !== id);
  }

  getElement(id) {
    return this.elements.find((e) => e.id === id) || null;
  }

  addWire(source, sourcePin, target, targetPin, colorName) {
    if (source === target) return null;
    const dup = this.wires.find(
      (w) => w.source === source && w.sourcePin === sourcePin && w.target === target && w.targetPin === targetPin,
    );
    if (dup) return null;
    const w = { source, sourcePin, target, targetPin, colorName };
    this.wires.push(w);
    return w;
  }

  removeWire(w) {
    this.wires = this.wires.filter((x) => x !== w);
  }

  // Serialise to the native .plsave envelope. Field-for-field mirror of the
  // engine's own writer (repo physicslab.h: default_plsav_template[circuit] +
  // to_plsav_json_ec), so the exported file is byte-schema identical to what
  // Unity 2.0 / the engine produce: root { Type, ID, Experiment{...Version 2404,
  // Paused, ...}, Summary{...}, CreationDate, Speed*, CameraSnapshot, Plots... }.
  // 注意：.plsave 的 Rotation 是【角度】（Unity 约定，引擎默认值 "0,180,0"），
  // 前端内部三轴均为弧度；存档按世界 X,Y,Z 排列，不交换详情面板的轴。
  // 引擎 experiment::create(circuit) 相机默认（physicslab.h:778-782）：
  // Mode 0 / Distance 2.7 / VisionCenter {0,-0.45,1.08} / TargetRotation {50,0,0}。
  toPlsave(camera = { Mode: 0, Distance: 2.7, VisionCenter: "0,-0.45,1.08", TargetRotation: "50,0,0" }, { includeTransient = false } = {}) {
    const deg = (rad) => +((rad * 180) / Math.PI).toFixed(4);
    const savedProperties = (el) => {
      const props = interactionProperties(el, includeTransient);
      // Mirror an imported Unity lock only in the save, not in the live solver key.
      if (!includeTransient && Object.hasOwn(props, "锁定")) return { ...props, 锁定: el.locked ? 1 : 0 };
      return props;
    };
    const StatusSave = {
      SimulationSpeed: 1,
      Elements: this.elements.map((e) => ({
        ModelID: e.modelId,
        Identifier: e.id,
        Label: e.label,
        Position: `${e.position.x},${e.position.y},${e.position.z}`,
        Rotation: `${deg(e.rotX || 0)},${deg(e.rotY || 0)},${deg(e.rotZ || 0)}`,
        Properties: savedProperties(e),
        Statistics: e.statistics,
        IsBroken: e.broken,
        // 引擎 element 构造器同款字段（physicslab.h element::create 数据模板），
        // Unity 端缺省可读，写全保证与引擎 dump 形状一致。
        IsLocked: !!e.locked,
        DiagramCached: false,
        DiagramPosition: { X: 0, Y: 0, Magnitude: 0 },
        DiagramRotation: 0,
      })),
      // 引擎 wire::to_json 恒写 5 键（wire 内部 color 缺省 blue），undefined 归一默认色
      Wires: this.wires.map((w) => ({
        Source: w.source,
        SourcePin: w.sourcePin,
        Target: w.target,
        TargetPin: w.targetPin,
        ColorName: w.colorName ?? "蓝色导线",
      })),
    };
    // Keep desktop-only saves and transient engine payloads native. The marker
    // lives with Elements so it also survives a flat/community re-envelope.
    if (!includeTransient && Number.isFinite(this.webTableY) &&
        this.elements.some((el) => Number.isFinite(el.position.y) && el.position.y !== this.webTableY)) {
      StatusSave.WebWorldYV1 = this.webTableY;
    }
    // 引擎 to_plsav_json_ec 同款：Experiment.CreationDate 与 Summary.CreationDate 均写毫秒
    const creationDate = Date.now();
    return {
      Type: 0,
      Experiment: {
        ID: null,
        Type: 0,
        Components: this.elements.length,
        Subject: null,
        StatusSave: JSON.stringify(StatusSave),
        CameraSave: JSON.stringify(camera),
        Version: 2404,
        CreationDate: creationDate,
        Paused: false,
        Summary: null,
        Plots: null,
      },
      ID: null,
      // 社区元数据模板（引擎 default_plsav_template Summary 分支逐字段抄录）
      Summary: {
        Type: 0,
        ParentID: null,
        ParentName: null,
        ParentCategory: null,
        ContentID: null,
        Editor: null,
        Coauthors: [],
        Description: null,
        LocalizedDescription: null,
        Tags: ["Type-0"],
        ModelID: null,
        ModelName: null,
        ModelTags: [],
        Version: 0,
        Language: "Chinese",
        Visits: 0,
        Stars: 0,
        Supports: 0,
        Remixes: 0,
        Comments: 0,
        Price: 0,
        Popularity: 0,
        CreationDate: creationDate,
        UpdateDate: 0,
        SortingDate: 0,
        ID: null,
        Category: null,
        Subject: "",
        LocalizedSubject: null,
        Image: 0,
        ImageRegion: 0,
        User: {
          ID: null,
          Nickname: null,
          Signature: null,
          Avatar: 0,
          AvatarRegion: 0,
          Decoration: 0,
          Verification: null,
        },
        Visibility: 0,
        Settings: {},
        Anonymous: false,
        Multilingual: false,
      },
      CreationDate: 0,
      Speed: 1,
      SpeedMinimum: 0.0002,
      SpeedMaximum: 2,
      SpeedReal: 0,
      Paused: false,
      Version: 0,
      CameraSnapshot: null,
      Plots: [],
      Widgets: [],
      WidgetGroups: [],
      Bookmarks: {},
      Interfaces: { "Play-Expanded": false, "Chart-Expanded": false },
    };
  }

  static fromPlsave(root) {
    const exp = new Experiment();
    const experiment = root.Experiment || root;
    let status = experiment.StatusSave;
    if (typeof status === "string") status = JSON.parse(status || "{}");
    status = status || {};
    if (Number.isFinite(status.WebWorldYV1)) exp.webTableY = status.WebWorldYV1;
    const rawElements = Array.isArray(status.Elements)
      ? status.Elements
      : Object.values(status.Elements || {});
    for (const e of rawElements) {
      const [x, y, z] = (e.Position || "0,0,0").split(",").map(Number);
      const [rotX = 0, rotY = 0, rotZ = 0] = (e.Rotation || "").split(",").map((value) => {
        const radians = Number(value) * (Math.PI / 180);
        return Number.isFinite(radians) ? radians : 0;
      });
      exp.addElement({
        modelId: e.ModelID,
        label: e.Label || e.ModelID,
        position: { x, y, z },
        rotX, rotY, rotZ,
        properties: e.Properties || {},
        statistics: e.Statistics || {},
        identifier: e.Identifier,
        broken: !!e.IsBroken,
        locked: e.IsLocked === undefined ? Number(e.Properties?.锁定) === 1 : !!e.IsLocked,
      });
    }
    for (const w of status.Wires || []) {
      exp.wires.push({
        source: w.Source,
        sourcePin: w.SourcePin,
        target: w.Target,
        targetPin: w.TargetPin,
        // 引擎 parse_wire_color_name：缺省/无法识别 → 蓝色导线，保持同判
        colorName: w.ColorName || "蓝色导线",
      });
    }
    return exp;
  }
}
