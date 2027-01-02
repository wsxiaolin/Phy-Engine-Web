import { chipBoardPins, LOGIC_TRAY_ORDER } from "./logic-chip-layout.js";
import { modelAssetURL } from "./model-assets.js";

// Component catalogue + chip pin conventions extracted from the Unity project.

let _catalog = null;
let _chips = null;

// Pin data is generated into build/assets/catalog.json from Unity prefabs by tools/extract_components.py.
// This module loads that catalogue and owns the frontend model support list.

async function fetchJson(path) {
  const response = await fetch(path);
  if (!response.ok) {
    // Keep the real response status; a failed fetch must not be mistaken for valid JSON.
    throw Object.assign(new Error(`HTTP ${response.status} while loading ${path}`), { status: response.status });
  }
  return response.json();
}

export async function loadCatalog() {
  if (_catalog) return _catalog;
  const [cat, chips] = await Promise.all([
    fetchJson(modelAssetURL("catalog.json")),
    fetchJson(modelAssetURL("chips.json")),
  ]);
  _catalog = cat;
  _chips = chips;
  return _catalog;
}

export function catalog() {
  return _catalog || [];
}

export function chipSpec(modelId) {
  return _chips ? _chips[modelId] : null;
}

export function byId(modelId) {
  return catalog().find((e) => e.ModelID === modelId) || null;
}

// Tab order matches the Unity Physics-Lab bottom sheet.
export const CATEGORY_ORDER = ["基础电路", "仪器仪表", "模拟电路", "家庭电路", "逻辑电路", "传感器", "演示元件"];

export function categories() {
  return CATEGORY_ORDER.filter((c) => catalog().some((e) => (e.Categories || []).includes(c)));
}

export function itemsIn(category) {
  const items = catalog().filter((e) => (e.Categories || []).includes(category));
  if (category !== "基础电路" && category !== "逻辑电路") return items;
  const order = category === "逻辑电路" ? LOGIC_TRAY_ORDER : ["Battery Source", "Student Source", "Incandescent Lamp", "Simple Switch", "SPDT Switch", "DPDT Switch", "Slide Rheostat", "Resistor"];
  const rank = (item) => { const i = order.indexOf(item.ModelID); return i < 0 ? order.length : i; };
  return items.sort((a, b) => rank(a) - rank(b));
}

// ModelIDs the engine backend can currently simulate (docs/ENGINE_API.md §4).
// 电表类例外：pe_model_id.h 无原生模型，仿真走 meters.js 的 Resistor 子网络
// 展开（Unity Meters/BuildElements 同构），故同样视为可仿真。
const SUPPORTED = new Set([
  "Ground Component", "Resistor", "Basic Capacitor", "Basic Inductor",
  "Battery Source", "Simple Switch", "Push Switch", "Air Switch",
  "Transformer", "Mutual Inductor", "Rectifier",
  "Logic Input", "Logic Output", "8bit Input", "8bit Display",
  "Or Gate", "And Gate", "Nand Gate", "Nor Gate", "Xor Gate", "Xnor Gate",
  "Imp Gate", "Nimp Gate", "Yes Gate", "No Gate", "Schmitt Trigger",
  "Comparator", "JK Flipflop", "T Flipflop", "Real-T Flipflop", "Multiplier",
  "D Flipflop", "Half Adder", "Full Adder", "Half Subtractor", "Full Subtractor",
  "Counter", "Random Generator", "Student Source", "Spark Gap",
  "Transistor", "N-MOSFET", "P-MOSFET",
  "Simple Ammeter", "Simple Voltmeter", "Galvanometer", "Microammeter",
  "Electricity Meter", "Multimeter",
  "SPDT Switch", "DPDT Switch", "Slide Rheostat", "Analog Joystick",

  // 2026-11-29: Engine eaeb072 的 49 条别名中，经 PhysicsLab build/analyze/write_back
  // 验证的二引脚元件。其余需引擎侧增加多引脚映射或显式电阻网络展开。
  "Basic Diode", "Light-Emitting Diode", "Dual Light-Emitting Diode", "Color Light-Emitting Diode", "Photodiode",
  "Buzzer", "Electric Bell", "Electric Fan", "Musical Box", "Incandescent Lamp",
  "Fuse Component", "Photoresistor", "Resistance Box", "Simple Instrument", "Current Source",
]);

export function isSupported(modelId) {
  return SUPPORTED.has(modelId);
}

export function isByteBoard(modelId) {
  return modelId === "8bit Input" || modelId === "8bit Display";
}

// Local pin anchors (metres, component space).
export function pinsOf(modelId) {
  const entry = byId(modelId);
  if (!entry) return [];
  const spec = chipSpec(modelId);
  if (isByteBoard(modelId)) {
    // Unity Pin 1..8 maps to saved index 0..7 and bit 0..7 on both boards.
    // The catalog already mirrors X. Each bank has the same electrical role.
    const sockets = entry.pins?.length === 8 ? entry.pins : [];
    const rows = [-0.07, -0.023, 0.023, 0.07];
    return Array.from({ length: 8 }, (_, i) => ({
      name: spec?.pins?.[i] ?? `b${i}`,
      position: sockets[i]?.position ?? [i < 4 ? -0.06 : 0.06, 0.02, rows[i % 4]],
      isPositive: modelId === "8bit Input",
    }));
  }
  const detailed = chipBoardPins(modelId, spec);
  if (detailed) return detailed;
  if (entry.pins && entry.pins.length) {
    return entry.pins.map((p, i) => ({ name: p.name || `Pin ${i + 1}`, position: p.position, isPositive: !!p.isPositive }));
  }
  if (!spec) return [];
  const outN = spec.outputs.length;
  const inN = spec.inputs.length;
  const pins = [];
  const zLerp = (i, n) => (n <= 1 ? 0 : -0.07 + (0.14 * i) / (n - 1));
  // Unity ChipComponent.OnPoolCreating: outputs x=-0.065 / inputs x=+0.065（Unity 空间）。
  // GLB 为镜像空间（x 取反），故此处 outputs=+0.065 / inputs=-0.065，与门电路 prefab 的
  // 实测 GLB pin 方向（inputs -0.06 / outputs +0.06）一致。
  for (let i = 0; i < outN; i++) pins[spec.outputs[i]] = { name: spec.pins[spec.outputs[i]], position: [0.065, 0.02, zLerp(i, outN)], isPositive: true };
  for (let i = 0; i < inN; i++) pins[spec.inputs[i]] = { name: spec.pins[spec.inputs[i]], position: [-0.065, 0.02, zLerp(i, inN)], isPositive: false };
  return pins;
}

// Wire colours mirror Unity DialogWires.WireColors.
export const WIRE_COLORS = [
  { name: "黑色导线", hex: 0x202020 },
  { name: "蓝色导线", hex: 0x007da2 },
  { name: "黄色导线", hex: 0xb49b00 },
  { name: "红色导线", hex: 0xc91f1b },
  { name: "绿色导线", hex: 0x008879 },
];
