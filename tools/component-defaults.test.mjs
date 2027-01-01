import test from "node:test";
import assert from "node:assert/strict";
import { defaultProps, Experiment } from "../web/src/state.js";
import { applyInteraction, interactionActions, switchState } from "../web/src/interactions.js";

const levels = { 高电平: 3, 低电平: 0 };
const gatesAndChips = [
  "Or Gate", "And Gate", "Nand Gate", "Nor Gate", "Xor Gate", "Xnor Gate",
  "Imp Gate", "Nimp Gate", "Yes Gate", "No Gate", "Comparator", "JK Flipflop",
  "T Flipflop", "Real-T Flipflop", "Multiplier", "D Flipflop", "Half Adder",
  "Full Adder", "Half Subtractor", "Full Subtractor", "Counter", "Random Generator",
];
const led = { 反向耐压: 6, 击穿电压: 0, 前向压降: 2.1024259, 工作电流: 0.01, 工作电压: 3 };
const sound = { 额定电压: 3, 额定功率: 0.3 };
const placementOnly = [
  "Accelerometer", "Attitude Sensor", "Gravity Sensor", "Gyroscope", "Linear Accelerometer",
  "Magnetic Field Sensor", "Proximity Sensor", "Sinewave Source", "Square Source",
  "Sawtooth Source", "Triangle Source", "Pulse Source", "Resistance Law", "Solenoid",
  "Tesla Coil", "Tapped Transformer", "Operational Amplifier", "Relay Component", "555 Timer",
];
const expected = {
  ...Object.fromEntries(placementOnly.map(modelId => [modelId, {}])),
  ...Object.fromEntries(gatesAndChips.map(modelId => [modelId, levels])),
  Rectifier: {},
  "Logic Input": { ...levels, 开关: 0 },
  "Logic Output": { ...levels, 状态: 0 },
  "8bit Input": { ...levels, 十进制: 0 },
  "8bit Display": { ...levels, 状态: 0 },
  "Schmitt Trigger": { 负向阈值: 1.6666666667, 正向阈值: 3.3333333333, 工作模式: 0, 低电准位: 0, 高电准位: 5 },
  "Battery Source": { 电压: 1.5, 内阻: 0.5 },
  "Student Source": { 直流电压: 3, 交流电压: 3, 开关: 0, 频率: 50 },
  "Current Source": { 电流: 0.01 },
  Resistor: { 电阻: 10 },
  "Resistance Box": { 电阻: 10 },
  "Slide Rheostat": { 额定电阻: 10, 滑块位置: 0 },
  "Analog Joystick": { 额定电阻: 10000 },
  "Basic Capacitor": { 电容: 1e-6, 内阻: 5 },
  "Basic Inductor": { 电感: 0.05, 内阻: 1 },
  "Mutual Inductor": { 电感1: 4, 电感2: 1, 耦合系数: 1 },
  Transformer: { 输入电压: 3, 输出电压: 36 },
  "Simple Switch": { 开关: 0 },
  "Push Switch": { 开关: 0, 默认开关: 0 },
  "Air Switch": { 开关: 0 },
  "SPDT Switch": { 开关: 0 },
  "DPDT Switch": { 开关: 0 },
  "Spark Gap": { 开关: 0 },
  "Fuse Component": { 开关: 1 },
  "Electricity Meter": { 额定电流: 6 },
  Multimeter: { 状态: 0 },
  "Simple Ammeter": {},
  "Simple Voltmeter": {},
  Galvanometer: {},
  Microammeter: {},
  Transistor: { Is: 1e-14, N: 1, BetaF: 100, Temp: 27, Area: 1 },
  "N-MOSFET": { Kp: 0.027, lambda: 0, Vth: 1.5 },
  "P-MOSFET": { Kp: 0.027, lambda: 0, Vth: 1.5 },
  "Basic Diode": { 前向压降: 0.6, 击穿电压: 0, 额定电流: 1 },
  Photodiode: { 前向压降: 0.6, 击穿电压: 0, 额定电流: 1, 响应系数: 0.1, 响应时间: 0.03 },
  "Light-Emitting Diode": led,
  "Dual Light-Emitting Diode": led,
  "Color Light-Emitting Diode": led,
  "Incandescent Lamp": { 额定电压: 3, 额定功率: 0.85 },
  Buzzer: sound,
  "Electric Bell": sound,
  "Musical Box": sound,
  "Simple Instrument": sound,
  "Electric Fan": { 额定电阻: 1 },
  Photoresistor: { 暗电阻: 1e6, 亮电阻: 1e4, 响应系数: 0.6 },
  "Ground Component": {},
  "Unknown Model": {},
};

function loadParts(parts) {
  const Elements = Object.entries(parts).map(([ModelID, Properties]) => ({ ModelID, Identifier: ModelID, Properties }));
  return Experiment.fromPlsave({ Experiment: { StatusSave: JSON.stringify({ Elements }) } });
}

function savedParts(exp) {
  const { Elements } = JSON.parse(exp.toPlsave().Experiment.StatusSave);
  return Object.fromEntries(Elements.map(e => [e.ModelID, e.Properties]));
}

test("new parts get independent dictionaries with exactly the expected properties", () => {
  assert.equal(Object.keys(expected).length, 88, "87 catalog models and one unknown model");
  for (const [modelId, properties] of Object.entries(expected)) {
    const first = defaultProps(modelId);
    const second = defaultProps(modelId);
    assert.deepEqual(first, properties, modelId);
    assert.notEqual(first, second, modelId);
    first[Object.keys(first)[0] ?? "custom"] = -1;
    assert.deepEqual(second, properties, modelId);
    assert.deepEqual(defaultProps(modelId), properties, modelId);
  }
});

test("new component properties survive a save, reload and second save", () => {
  const exp = new Experiment();
  for (const modelId of Object.keys(expected)) {
    exp.addElement({ modelId, identifier: modelId, label: modelId, position: { x: 0, y: 0, z: 0 }, properties: defaultProps(modelId) });
  }
  assert.deepEqual(savedParts(exp), expected);
  assert.deepEqual(savedParts(Experiment.fromPlsave(exp.toPlsave())), expected);
});

test("import does not fill in new defaults or replace legacy keys and explicit zeros", () => {
  const legacy = {
    "Battery Source": { 电压: 3 },
    "Student Source": { 电压: 6 },
    "Basic Capacitor": { 电容: 0.001, 内阻: 0 },
    "Basic Inductor": { 电感: 0.001 },
    Resistor: { 电阻: 100 },
    "Fuse Component": { 电阻: 100 },
    "Incandescent Lamp": { 电阻: 100 },
    Photoresistor: { 电阻: 100 },
    Buzzer: { 电感: 0.001 },
    "Electricity Meter": { 示数: 14.2 },
    "N-MOSFET": { Kp: 0.001, lambda: 0, Vth: 1 },
    "P-MOSFET": { 放大系数: 0.02, 阈值电压: 2 },
    Comparator: { Hl: 2, Ll: 1 },
    "And Gate": { 高电平电压: 5, 低电平电压: 0 },
    "Logic Input": { 开关: 1 },
    "Logic Output": {},
    "8bit Display": { 状态: 3 },
    "Unknown Model": { extra: 7 },
  };
  const exp = loadParts(legacy);
  for (const el of exp.elements) assert.deepEqual(el.properties, legacy[el.modelId], el.modelId);
  assert.deepEqual(savedParts(exp), legacy);
});

test("student power toggles only the switch, honors locks and saves its position", () => {
  const initial = { 直流电压: 9, 交流电压: 12, 开关: 0, 频率: 60 };
  const exp = loadParts({ "Student Source": initial });
  const [el] = exp.elements;
  assert.deepEqual(interactionActions(el).map(a => [a.action, a.active]), [["toggle", false]]);
  assert.equal(applyInteraction(el, "toggle"), true);
  assert.deepEqual(el.properties, { ...initial, 开关: 1 });
  assert.equal(interactionActions(el)[0].active, true);
  el.locked = true;
  const [restored] = Experiment.fromPlsave(exp.toPlsave()).elements;
  assert.equal(restored.locked, true);
  assert.equal(applyInteraction(restored, "tap"), false);
  assert.equal(applyInteraction(restored, "toggle"), false);
  assert.deepEqual(restored.properties, { ...initial, 开关: 1 });
  restored.locked = false;
  assert.equal(applyInteraction(restored, "tap"), true);
  assert.deepEqual(restored.properties, initial);
});

test("only a legacy voltage-only student source is implicitly on, without rewriting its save", () => {
  for (const properties of [{}, { 直流电压: 3 }, { 交流电压: 3 }, { 电压: 6, 直流电压: 3 }, { 电压: 6, 开关: 0 }]) {
    const parts = { "Student Source": properties };
    const exp = loadParts(parts);
    assert.equal(switchState(exp.elements[0]), 0);
    assert.deepEqual(savedParts(exp), parts);
  }
  const legacy = { "Student Source": { 电压: 6 } };
  const exp = loadParts(legacy);
  const [el] = exp.elements;
  assert.equal(switchState(el), 1);
  assert.equal(interactionActions(el)[0].active, true);
  assert.deepEqual(savedParts(exp), legacy);
  assert.equal(applyInteraction(el, "toggle"), true);
  assert.deepEqual(savedParts(exp), { "Student Source": { 电压: 6, 开关: 0 } });
  assert.equal(applyInteraction(el, "toggle"), true);
  assert.deepEqual(el.properties, { 电压: 6, 开关: 1 });
});
