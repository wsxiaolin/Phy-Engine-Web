import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

// Evaluate just the UI/App definitions with their renderer imports stubbed.
// This suite needs neither npm dependencies, a WASM build, nor a browser.
const source = (file) => readFileSync(new URL(`../web/src/${file}`, import.meta.url), "utf8");
const strip = (text) => text.replace(/^import .*;\n/gm, "").replace(/^export /gm, "");
class Element {
  constructor(document) {
    this.document = document;
    this.children = [];
    this.listeners = {};
    this.attributes = {};
    this.dataset = {};
    this.style = { setProperty() {} };
    this.classes = new Set();
    this.classList = {
      contains: (name) => this.classes.has(name),
      add: (name) => this.classes.add(name),
      remove: (name) => this.classes.delete(name),
      toggle: (name, force) => force ? this.classes.add(name) : this.classes.delete(name),
    };
  }
  set innerHTML(value) { this.children = []; this.html = value; }
  appendChild(child) { this.children.push(child); }
  addEventListener(name, callback) { (this.listeners[name] ??= []).push(callback); }
  setAttribute(name, value) { this.attributes[name] = value; }
  focus() { this.document.activeElement = this; }
  emit(name, event = {}) { for (const callback of this.listeners[name] ?? []) callback(event); }
}
const document = {
  elements: new Map(),
  getElementById(id) {
    if (!this.elements.has(id)) this.elements.set(id, new Element(this));
    return this.elements.get(id);
  },
  createElement() { return new Element(this); },
};
const context = vm.createContext({
  document, console,
  THREE: { Vector3: class {} },
  isSupported: () => true,
  performance: { now: () => 0 },
  expandMeters: (elements, wires) => ({ elements, wires }),
  METER_MODELS: new Set(),
  pinsOf: (modelId) => Array.from({ length: ({ "8bit Input": 8, "8bit Display": 8, Resistor: 2, Comparator: 3, "Logic Input": 1, "Logic Output": 1, "Schmitt Trigger": 2 })[modelId] || 0 }),
});
vm.runInContext(strip(source("state.js")) + "\nglobalThis.Experiment = Experiment;", context);
vm.runInContext(strip(source("ui.js")) + "\nglobalThis.UI = UI; globalThis.formatDisplayByte = formatDisplayByte;", context);
vm.runInContext(strip(source("app.js")) + "\nglobalThis.App = App; globalThis.fmtVal = fmtVal; globalThis.propRange = propRange;", context);
const { UI, App, propRange, fmtVal, formatDisplayByte } = context;
const plain = (value) => JSON.parse(JSON.stringify(value));

function dialog() {
  const ui = Object.create(UI.prototype);
  for (const name of ["vdialog", "vdlgInput", "vdlgRange", "vdlgSliderWrap", "vdlgKbWrap"]) ui[name] = new Element(document);
  const tabs = [new Element(document), new Element(document)];
  tabs[0].dataset.mode = "slider";
  tabs[1].dataset.mode = "keyboard";
  const ticks = new Element(document);
  ui.vdialog.querySelectorAll = () => tabs;
  ui.vdialog.querySelector = (selector) => selector === ".vdlg-ticks" ? ticks : tabs[0];
  ui.bindValueDialog();
  return { ui, tabs };
}

test("byte readouts refresh in place using the initial inspector format", () => {
  const values = {};
  const ui = Object.create(UI.prototype);
  ui.inspector = new Element(document);
  ui.inspRows = {
    querySelectorAll: () => ["十进制显示值", "二进制显示值"].map((property) => ({
      dataset: { property },
      querySelector: () => ({ replaceChildren() {}, set textContent(value) { values[property] = value; } }),
    })),
    querySelector: () => null,
  };
  for (const value of [0, 1, 0xA5, 0x3C, 255]) {
    ui.updateInspectorStats({ modelId: "8bit Display", statistics: { 十进制: value } });
    const display = formatDisplayByte({ 十进制: value });
    assert.equal(values["十进制显示值"], display.decimal);
    assert.equal(values["二进制显示值"], display.binary);
    assert.equal(display.binary.length, 8);
  }
  assert.ok(source("app.js").includes("const display = formatDisplayByte(st);"));
});

test("Is/Kp keep precision and allow values around both defaults", () => {
  for (const [model, key, value] of [["Transistor", "Is", 1e-14], ["N-MOSFET", "Kp", 0.001], ["P-MOSFET", "Kp", 0.001]]) {
    assert.equal(fmtVal(value, "", model, key), String(value));
    const range = propRange(key, value, model);
    assert.equal(range.keyboardOnly, true);
    for (const near of [value / 10, value * 0.95, value, value * 1.05, value * 10]) {
      assert.ok(near >= range.min && near <= range.max);
      assert.equal(Number(fmtVal(near, "", model, key)), near);
    }
  }
  assert.deepEqual(plain(propRange("电阻", 100, "Resistor")), { min: 0, max: 1000, step: 1 });
  assert.deepEqual(plain(propRange("滑块位置", 0.5, "Slide Rheostat")), { min: 0, max: 1, step: 0.01 });
  assert.equal(fmtVal(12.345, "V", "Battery Source", "电压"), "12.3 V");
});

test("keyboard-only input waits for commit, accepts exponent notation and rejects invalid values", () => {
  for (const [model, key, initial, text] of [["Transistor", "Is", 1e-14, "1.05e-14"], ["N-MOSFET", "Kp", 0.001, "0.00105"]]) {
    const { ui, tabs } = dialog();
    const applied = [];
    const cfg = { ...propRange(key, initial, model), title: key, value: initial, onChange: (value) => applied.push(value) };
    ui.openValueDialog(cfg);
    assert.equal(document.activeElement, ui.vdlgInput);
    assert.equal(tabs[0].classList.contains("hidden"), true);
    assert.equal(ui.vdlgSliderWrap.classList.contains("hidden"), true);
    assert.equal(ui.vdlgInput.inputMode, "text");
    ui.vdlgInput.value = text;
    ui.vdlgInput.emit("input");
    assert.equal(applied.length, 0);
    ui.vdlgInput.emit("keydown", { key: "Enter", preventDefault() {} });
    ui.vdlgInput.emit("change");
    assert.deepEqual(applied, [Number(text)]);
    for (const bad of ["", "1e-", "Infinity", "-1", String(cfg.max * 2)]) {
      ui.vdlgInput.value = bad;
      ui.vdlgInput.emit("input");
      ui.vdlgInput.emit("change");
      assert.equal(ui.vdlgInput.attributes["aria-invalid"], "true");
      assert.equal(applied.length, 1);
    }
    ui.openValueDialog({ min: 0, max: 1000, step: 1, value: 100, onChange: (value) => applied.push(value) });
    assert.equal(tabs[0].classList.contains("hidden"), false);
    assert.equal(ui.vdlgInput.inputMode, "decimal");
    ui.vdlgRange.value = "500";
    ui.vdlgRange.emit("input");
    assert.equal(applied.at(-1), 500);
  }
});

test("App passes parameter-specific keyboard configuration and applies full precision", () => {
  const el = { id: "t", modelId: "Transistor", properties: { Is: 1e-14 } };
  let cfg;
  let simulated = 0;
  const app = Object.create(App.prototype);
  app.ui = { openValueDialog(value) { cfg = value; } };
  app.scheduleSimulate = () => simulated++;
  app.showInspector = () => {};
  app.openValueDialog(el, "Is");
  assert.equal(cfg.value, 1e-14);
  assert.equal(cfg.keyboardOnly, true);
  cfg.onChange(1.05e-14);
  assert.equal(el.properties.Is, 1.05e-14);
  assert.equal(simulated, 1);
});

test("merged summary toolbar keeps only delete/details for every component type", () => {
  for (const modelId of ["SPDT Switch", "Battery Source", "Simple Ammeter", "Transistor"]) {
    const el = { id: "component", modelId, locked: false };
    const app = Object.create(App.prototype);
    const point = { x: 0, y: 0, project() { return this; } };
    app.elementObjects = new Map([[el.id, { getWorldPosition: () => point }]]);
    app.canvas = { getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 }) };
    app.world = { camera: {} };
    app.ui = { componentSummary: new Element(document), componentActions: new Element(document), showComponentSummary() {} };
    app.updateComponentOverlays = () => {};
    app.showComponentSummary(el);
    assert.deepEqual(app.ui.componentActions.children.map((button) => button.attributes["aria-label"]), ["删除元件", "展开详细菜单"]);
  }
  assert.ok(source("app.js").includes("async init(onReady)"));
  assert.ok(source("app.js").includes("this._onReady?.()"));
});

test("8bit editor payload preserves all lanes in digital-only and mixed circuits", () => {
  const app = Object.create(App.prototype);
  const makeElement = (modelId, identifier, properties = {}) => ({
    modelId, label: identifier, id: identifier, identifier, properties,
    position: { x: 0, y: 0, z: 0 }, statistics: {},
  });
  const run = (elements, wires) => {
    const exp = new context.Experiment();
    exp.elements = elements;
    exp.wires = wires;
    app.experiment = exp;
    app.rails = { selection: null };
    app.ui = { setPerf() {}, toast(message) { throw new Error(message); } };
    app.engine = {
      load(json) { this.payload = JSON.parse(JSON.parse(json).Experiment.StatusSave); },
      build() {}, analyze() {}, digitalClk() {}, writeBack() {},
      dump() { return JSON.stringify({ StatusSave: JSON.stringify({ Elements: [] }) }); },
    };
    app.simulate(false);
    assert.equal(app.lastSimError, undefined);
    return app.engine.payload;
  };
  const input = makeElement("8bit Input", "input", { 十进制: 255 });
  const display = makeElement("8bit Display", "display");
  const byteWires = Array.from({ length: 8 }, (_, pin) => ({ source: "input", sourcePin: pin, target: "display", targetPin: pin, colorName: "蓝色导线" }));

  const digital = run([input, display], byteWires);
  assert.deepEqual(plain(digital.Elements.map((e) => e.ModelID)), ["8bit Input", "8bit Display"]);
  assert.deepEqual(plain(digital.Wires.map((w) => [w.SourcePin, w.TargetPin])), Array.from({ length: 8 }, (_, pin) => [pin, pin]));
  assert.ok(!digital.Wires.some((w) => w.Source === "__ground__" || w.Target === "__ground__"));

  const logicOnly = run([
    makeElement("Logic Input", "logic-in"),
    makeElement("Schmitt Trigger", "schmitt"),
    makeElement("Logic Output", "logic-out"),
  ], [
    { source: "logic-in", sourcePin: 0, target: "schmitt", targetPin: 0, colorName: "蓝色导线" },
    { source: "schmitt", sourcePin: 1, target: "logic-out", targetPin: 0, colorName: "蓝色导线" },
  ]);
  assert.ok(!logicOnly.Wires.some((w) => w.Source === "__ground__" || w.Target === "__ground__"));

  const mixed = run([
    input, display,
    makeElement("Comparator", "cmp"),
    makeElement("Resistor", "r1", { 电阻: 100 }),
    makeElement("Resistor", "r2", { 电阻: 100 }),
  ], [
    ...byteWires,
    { source: "input", sourcePin: 0, target: "cmp", targetPin: 0, colorName: "蓝色导线" },
    { source: "cmp", sourcePin: 1, target: "r1", targetPin: 0, colorName: "蓝色导线" },
    { source: "r1", sourcePin: 1, target: "r2", targetPin: 0, colorName: "蓝色导线" },
  ]);
  const groundWire = mixed.Wires.find((w) => w.Source === "__ground__");
  assert.deepEqual([groundWire?.Target, groundWire?.TargetPin], ["r1", 0]);
  assert.ok(!mixed.Wires.some((w) => w.Source === "__ground__" && w.Target === "input"));
  assert.deepEqual(plain(mixed.Wires.filter((w) => w.Source === "input" && w.Target === "display").map((w) => [w.SourcePin, w.TargetPin])), Array.from({ length: 8 }, (_, pin) => [pin, pin]));
});

test("unsafe synthetic ground is reported without loading or throwing from simulation", () => {
  const app = Object.create(App.prototype);
  const exp = new context.Experiment();
  exp.elements = [
    { id: "input", modelId: "8bit Input", position: { x: 0, y: 0, z: 0 }, properties: { 十进制: 255 } },
    { id: "cmp", modelId: "Comparator", position: { x: 1, y: 0, z: 0 }, properties: {} },
  ];
  exp.wires = [{ source: "input", sourcePin: 0, target: "cmp", targetPin: 0, colorName: "蓝色导线" }];
  app.experiment = exp;
  const messages = [];
  app.ui = { toast: (message) => messages.push(message) };
  let loaded = false;
  app.engine = { load() { loaded = true; } };
  assert.doesNotThrow(() => app.simulate(false));
  assert.match(app.lastSimError, /接地/);
  assert.equal(loaded, false);
  assert.deepEqual(messages, []);
  assert.doesNotThrow(() => app.simulate(true));
  assert.deepEqual(messages, [app.lastSimError]);
});

test("8bit models are enabled only with the checked-in adapter-verified runtime", async () => {
  const catalog = await import(`data:text/javascript;base64,${Buffer.from(source("catalog.js")).toString("base64")}`);
  assert.equal(catalog.isSupported("8bit Input"), true);
  assert.equal(catalog.isSupported("8bit Display"), true);
  assert.equal(catalog.isSupported("Slide Rheostat"), true);
  assert.equal(catalog.isSupported("Student Source"), true);
});
