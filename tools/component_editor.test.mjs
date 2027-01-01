import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import vm from "node:vm";
import * as byteAdapter from "../web/src/byte-adapter.js";
import * as meters from "../web/src/meters.js";
import * as simulation from "../web/src/simulation.js";

// Evaluate just the UI/App definitions with their renderer imports stubbed.
// This suite needs neither npm dependencies, a WASM build, nor a browser.
const source = (file) => readFileSync(new URL(`../web/src/${file}`, import.meta.url), "utf8");
const strip = (text) => text.replace(/^(?:import .*|export \{.*);\n/gm, "").replace(/^export /gm, "");
const chips = JSON.parse(readFileSync(new URL("../build/assets/chips.json", import.meta.url), "utf8"));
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
  TABLE_Y: 0,
  THREE: { Vector3: class {} },
  isSupported: () => true,
  performance: { now: () => 0 },
  ...byteAdapter,
  ...meters,
  ...simulation,
  chipSpec: (modelId) => chips[modelId],
  syncByteBoard() {},
  syncComponentPose() {},
  setPinsVisible() {},
  highlightPin() {},
});
vm.runInContext(strip(source("logic-chip-layout.js")), context);
vm.runInContext(strip(source("interactions.js")), context);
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
    querySelectorAll: () => ["十进制显示值", "二进制显示值", "十六进制显示值", "ASCII显示值"].map((property) => ({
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
    assert.equal(values["十六进制显示值"], display.hex);
    assert.equal(values["ASCII显示值"], display.ascii);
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
  assert.deepEqual(plain(propRange("电阻", 100, "Resistor")), { min: 0.1, max: 1e6, step: 0 });
  assert.deepEqual(plain(propRange("电阻", 100, "Resistance Box")), { min: 0.1, max: 1e4, step: 0 });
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

test("summary toolbar is reserved for immediate component operations", () => {
  for (const modelId of ["SPDT Switch", "Battery Source", "Simple Ammeter", "Transistor"]) {
    const el = { id: "component", modelId, locked: false, properties: { 开关: 0 } };
    const app = Object.create(App.prototype);
    const point = { x: 0, y: 0, project() { return this; } };
    app.elementObjects = new Map([[el.id, { getWorldPosition: () => point }]]);
    app.canvas = { getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 }) };
    app.world = { camera: {} };
    app.ui = { componentSummary: new Element(document), componentActions: new Element(document), inspector: new Element(document), showComponentSummary() {} };
    app.updateComponentOverlays = () => {};
    app.showComponentSummary(el);
    const expected = {
      "SPDT Switch": ["固定位置", "翻转方向", "左侧开关", "右侧开关"],
      "Battery Source": ["固定位置", "翻转方向", "拔出电池"],
      "Simple Ammeter": ["固定位置", "翻转方向", "启用理想电表"],
      "Transistor": ["固定位置", "翻转方向"],
    }[modelId];
    assert.deepEqual(app.ui.componentActions.children.map((button) => button.attributes["aria-label"]), expected);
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
      prepare(sub) { this.payload = JSON.parse(sub.toPlsave(undefined, { includeTransient: true }).Experiment.StatusSave); },
      destroy() {}, digitalClk() {}, writeBack() {},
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
    { source: "input", sourcePin: 0, target: "cmp", targetPin: 1, colorName: "蓝色导线" },
    { source: "cmp", sourcePin: 2, target: "r1", targetPin: 0, colorName: "蓝色导线" },
    { source: "r1", sourcePin: 1, target: "r2", targetPin: 0, colorName: "蓝色导线" },
    { source: "cmp", sourcePin: 0, target: "r2", targetPin: 1, colorName: "蓝色导线" },
  ]);
  assert.ok(mixed.Wires.some(w => w.Source === "input" && w.Target === "cmp" && w.TargetPin === 0));
  assert.ok(mixed.Wires.some(w => w.Source === "cmp" && w.SourcePin === 1 && w.Target === "r1"));
  assert.ok(mixed.Wires.some(w => w.Source === "cmp" && w.SourcePin === 2 && w.Target === "r2"));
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
  exp.wires = [{ source: "input", sourcePin: 0, target: "cmp", targetPin: 1, colorName: "蓝色导线" }];
  app.experiment = exp;
  const messages = [];
  const refreshed = [];
  app.rails = { selection: "cmp" };
  app.elementObjects = new Map(exp.elements.map(el => [el.id, {}]));
  app.syncLED = el => refreshed.push([el.id, plain(el.statistics)]);
  app.ui = {
    inspector: new Element(document),
    updateInspectorStats(el) { refreshed.push(["inspector", plain(el.statistics)]); },
    toast: (message) => messages.push(message),
  };
  let loaded = false;
  app.engine = { prepare() { loaded = true; }, destroy() {} };
  exp.getElement("cmp").statistics = { 状态: 1 };
  assert.doesNotThrow(() => app.simulate(false));
  assert.deepEqual(refreshed, [["input", {}], ["cmp", {}], ["inspector", {}]]);
  assert.match(app.lastSimError, /接地/);
  assert.equal(loaded, false);
  assert.deepEqual(messages, []);
  assert.doesNotThrow(() => app.simulate(true));
  assert.deepEqual(messages, [app.lastSimError]);
  exp.wires = [];
  exp.getElement("input").statistics = { 0: 1 };
  app.simulate(false);
  assert.equal(app.lastSimError, undefined);
  assert.deepEqual(refreshed.slice(-3), [["input", {}], ["cmp", {}], ["inspector", {}]]);
});

test("8bit models are enabled only with the checked-in adapter-verified runtime", async () => {
  const catalog = await import("../web/src/catalog.js");
  assert.equal(catalog.isSupported("8bit Input"), true);
  assert.equal(catalog.isSupported("8bit Display"), true);
  assert.equal(catalog.isSupported("Slide Rheostat"), true);
  assert.equal(catalog.isSupported("Student Source"), true);
});

// Interaction tests use the real App input router with only rendering stubbed.
function interactionApp(modelId, properties = { 开关: 0 }, { inspectorOpen = false } = {}) {
  const app = Object.create(App.prototype);
  const experiment = new context.Experiment();
  const el = experiment.addElement({ modelId, identifier: "switch", label: modelId, position: { x: 0, y: 0, z: 0 }, properties });
  const canvas = new Element(document);
  const captured = new Set();
  canvas.setPointerCapture = (id) => captured.add(id);
  canvas.hasPointerCapture = (id) => captured.has(id);
  canvas.releasePointerCapture = (id) => captured.delete(id);
  const group = { userData: { elementId: el.id, pinMarkers: [{ userData: { pinIndex: 0 } }] }, position: { set(x, y, z) { this.x = x; this.z = z; } } };
  const body = { name: "base", parent: group };
  const states = [];
  let scheduled = 0;
  app.canvas = canvas;
  app.world = { controls: { enabled: true } };
  app.experiment = experiment;
  app.elementObjects = new Map([[el.id, group]]);
  app.rails = { selection: el.id, dragging: null, placing: null, pendingWire: null };
  const inspector = new Element(document);
  inspector.classList.add("hidden");
  if (inspectorOpen) inspector.classList.remove("hidden");
  let summaryRefreshes = 0;
  let inspectorRefreshes = 0;
  app.ui = {
    componentActions: new Element(document),
    componentSummary: new Element(document),
    removePins: new Element(document),
    inspector,
    hideInspector() { inspector.classList.add("hidden"); },
    showWireBar() {}, hideWireBar() {}, toast() {},
    updateSwitchState() { if (inspectorOpen) inspectorRefreshes++; },
  };
  app._selectBox = { visible: true };
  app.wireSystem = { group: { children: [] } };
  app.raycaster = { intersectObjects: () => [] };
  app.showInspector = () => { inspectorRefreshes++; };
  app.showComponentSummary = () => { summaryRefreshes++; };
  app.setPointer = () => {};
  app.pickPin = () => null;
  app.pick = () => ({ group, hit: { object: body, distance: 2 } });
  app.planePoint = () => ({ x: 0.2, z: 0.3 });
  canvas.getBoundingClientRect = () => ({ left: 0, top: 0, right: 100, bottom: 100 });
  app.overCanvas = () => false; // A newly opened overlay may cover the release.
  app.syncPole = () => {};
  app.syncLED = () => {};
  app.syncWires = () => {};
  app.updateWireDeletePins = () => {};
  app.scheduleSimulate = () => scheduled++;
  app.simulate = () => states.push(context.switchState(el));
  const listeners = {};
  context.window = { addEventListener(name, callback) { (listeners[name] ??= []).push(callback); } };
  document.addEventListener = context.window.addEventListener;
  app.bindPointer();
  const emit = (name, event = {}) => { for (const callback of listeners[name] ?? []) callback(event); };
  const pointer = (more = {}) => ({ pointerId: 1, pointerType: "mouse", button: 0, clientX: 20, clientY: 20, preventDefault() {}, stopPropagation() {}, ...more });
  return {
    app, el, canvas, group, body, states, captured, emit, pointer,
    scheduled: () => scheduled,
    summaryRefreshes: () => summaryRefreshes,
    inspectorRefreshes: () => inspectorRefreshes,
  };
}

test("confirmed binary models toggle exact properties and unrelated models have no action", () => {
  for (const modelId of ["Simple Switch", "Air Switch", "Logic Input"]) {
    const { app, el } = interactionApp(modelId, { 开关: 0, 高电平: 3, 低电平: 0 });
    assert.equal(app.toggleInteractive(el.id), true);
    assert.equal(el.properties.开关, 1);
    assert.equal(app.toggleInteractive(el.id), true);
    assert.equal(el.properties.开关, 0);
    assert.equal(el.properties.高电平, 3);
    assert.equal(el.properties.低电平, 0);
    el.locked = true;
    assert.equal(app.toggleInteractive(el.id), false);
    assert.equal(el.properties.开关, 0);
  }
  for (const modelId of ["Spark Gap", "Relay Component", "Unknown Switch", "Push Switch"]) {
    const { app, el } = interactionApp(modelId);
    assert.equal(app.toggleInteractive(el.id), false);
    assert.equal(el.properties.开关, 0);
  }
});

test("SPDT/DPDT left and right operations preserve the neutral position", () => {
  for (const modelId of ["SPDT Switch", "DPDT Switch"]) {
    const { app, el } = interactionApp(modelId);
    for (const [action, expected] of [["left", 1], ["left", 0], ["right", 2], ["right", 0], ["left", 1], ["right", 2], ["left", 1]]) {
      assert.equal(app.toggleInteractive(el.id, action), true);
      assert.equal(el.properties.开关, expected);
    }
    assert.equal(app.toggleInteractive(el.id, "tap"), false);
    assert.equal(el.properties.开关, 1);
    el.locked = true;
    assert.equal(app.toggleInteractive(el.id, "right"), false);
    assert.equal(el.properties.开关, 1);
    const states = [0, 1, 2].map((state) => { el.properties.开关 = state; return context.poleAngle(el); });
    assert.deepEqual(states, modelId === "SPDT Switch" ? [Math.PI / 4, 0, -Math.PI] : [Math.PI / 4, -Math.PI, 0]);
  }
});

test("plain taps dispatch once while drag, cancellation, foreign pointers and locks do not toggle", () => {
  for (const distance of [0, 3, 3.01, 10]) {
    const h = interactionApp("Simple Switch");
    h.canvas.emit("pointerdown", h.pointer());
    assert.ok(h.captured.has(1));
    h.canvas.emit("pointermove", h.pointer({ clientX: 20 + distance }));
    assert.equal(h.app.rails.dragging.moved, distance > 3);
    h.canvas.emit("pointerup", h.pointer({ clientX: 20 + distance }));
    h.emit("pointerup", h.pointer({ clientX: 20 + distance }));
    assert.equal(h.el.properties.开关, distance <= 3 ? 1 : 0);
    assert.equal(h.scheduled(), 1);
    assert.equal(h.app.rails.dragging, null);
    assert.equal(h.captured.size, 0);
    assert.deepEqual(plain(h.el.position), { x: 0, y: 0, z: 0 });
  }
  for (const end of ["pointercancel", "lostpointercapture"]) {
    const h = interactionApp("Simple Switch");
    h.canvas.emit("pointerdown", h.pointer());
    h.canvas.emit(end, h.pointer());
    assert.equal(h.el.properties.开关, 0);
  }
  const h = interactionApp("Simple Switch");
  h.canvas.emit("pointerdown", h.pointer());
  h.canvas.emit("pointerup", h.pointer({ pointerId: 2 }));
  assert.ok(h.app.rails.dragging);
  h.el.locked = true;
  h.canvas.emit("pointerup", h.pointer());
  assert.equal(h.el.properties.开关, 0);
  h.canvas.emit("pointerdown", h.pointer());
  assert.equal(h.app.rails.dragging, null);
});

test("wire taps clear stale selection without activating a switch behind the wire or allowing keyboard deletion", () => {
  for (const pointerType of ["mouse", "touch"]) {
    for (const mode of ["idle", "pending", "disconnect"]) {
      const h = interactionApp("Simple Switch", { 开关: 0 }, { inspectorOpen: true });
      const { app, el } = h;
      app.bindJoystick();
      const wire = app.experiment.addWire(el.id, 0, "other", 1, "红色导线");
      app.raycaster.intersectObjects = () => [{ distance: 1 }];
      const deleted = [], notices = [];
      app.ui.toast = (message) => notices.push(message);
      app.deleteElement = (id) => deleted.push(id);
      const pressDelete = () => {
        for (const key of ["Delete", "Backspace"]) h.emit("keydown", { key, preventDefault() {} });
      };
      if (mode === "pending") app.beginWire(h.group, 0);
      if (mode !== "idle") {
        app.showWireDisconnect([wire], { keepPending: true });
        pressDelete();
      }
      h.canvas.emit("pointerdown", h.pointer({ pointerType }));
      h.canvas.emit("pointerup", h.pointer({ pointerType }));
      pressDelete();
      assert.deepEqual(deleted, []);
      assert.deepEqual(notices, [], "Tapping a wire must cancel silently");
      assert.equal(app.experiment.wires[0], wire);
      assert.equal(app.rails.selection, null);
      assert.equal(app.rails.pendingWire, null);
      assert.equal(app.rails.wireDeleteSelection, null);
      assert.equal(app._selectBox.visible, false);
      for (const panel of [app.ui.inspector, app.ui.componentSummary, app.ui.componentActions, app.ui.removePins]) {
        assert.ok(panel.classList.contains("hidden"));
      }
      assert.equal(el.properties.开关, 0);
      assert.equal(h.scheduled(), 0);
      // Confirm that the keyboard listener still deletes an explicitly selected component.
      app.rails.selection = el.id;
      h.emit("keydown", { key: "Delete", preventDefault() {} });
      assert.deepEqual(deleted, [el.id]);
    }
  }
});

test("a wire behind a component does not block taps, and right-click rotates only off the wire", () => {
  const h = interactionApp("Simple Switch");
  h.app.raycaster.intersectObjects = () => [{ distance: 3 }];
  h.canvas.emit("pointerdown", h.pointer());
  h.canvas.emit("pointerup", h.pointer());
  assert.equal(h.el.properties.开关, 1);
  const rotations = [];
  h.app.rotate = (id) => rotations.push(id);
  h.app.pick = () => null;
  h.app.onPointerDown(h.pointer({ button: 2 }));
  assert.deepEqual(rotations, []);
  h.app.rails.selection = h.el.id;
  h.app.raycaster.intersectObjects = () => [];
  h.app.onPointerDown(h.pointer({ button: 2 }));
  assert.deepEqual(rotations, [h.el.id]);
});

test("terminals take priority over wire surfaces and only their red cross disconnects", () => {
  const h = interactionApp("Logic Input");
  const pin = h.group.userData.pinMarkers[0];
  h.app.experiment.addWire(h.el.id, 0, "other", 1, "蓝色导线");
  h.app.raycaster.intersectObjects = () => [{ distance: 1 }];
  h.app.pickPin = () => ({ group: h.group, pin });
  h.app.overCanvas = () => true;
  h.canvas.emit("pointerdown", h.pointer());
  h.canvas.emit("pointerup", h.pointer());
  assert.deepEqual(plain(h.app.rails.pendingWire), { id: h.el.id, pinIndex: 0 });
  assert.equal(h.el.properties.开关, 0);
  assert.equal(h.app.experiment.wires.length, 1);
  assert.equal(h.app.ui.removePins.children.length, 2);
  const cross = h.app.ui.removePins.children[0];
  cross.emit("click", h.pointer({ detail: 1 }));
  assert.equal(h.app.experiment.wires.length, 1, "A synthetic click after revealing the cross cannot disconnect");
  cross.emit("pointerdown", h.pointer());
  cross.emit("click", h.pointer({ detail: 1 }));
  assert.equal(h.app.experiment.wires.length, 0);
  assert.equal(h.app.rails.pendingWire, null);
  const original = h.app.experiment.addWire(h.el.id, 0, "other", 1, "蓝色导线");
  h.app.experiment.addWire("branch", 1, h.el.id, 0, "红色导线");
  h.app.beginWire(h.group, 0);
  h.app.showWireDisconnect(h.app.wiresAtPin(h.el.id, 0), { keepPending: true });
  const keys = () => h.app.ui.removePins.children.map((button) => button.dataset.pin);
  assert.deepEqual(keys(), ["other:1", "branch:1"]);
  const stale = h.app.ui.removePins.children[0];
  h.app.handlePin({ userData: { elementId: "branch" } }, 1);
  assert.deepEqual(keys(), ["branch:1", `${h.el.id}:0`], "Choosing a specific wire restores both endpoint controls");
  stale.emit("click", h.pointer({ detail: 0 }));
  assert.equal(h.app.experiment.wires.length, 2);
  h.app.ui.removePins.children[1].emit("click", h.pointer({ detail: 0 }));
  assert.equal(h.app.experiment.wires.length, 1, "Keyboard activation disconnects only the chosen branch");
  assert.equal(h.app.experiment.wires[0], original);
  h.app.raycaster.intersectObjects = () => [];
  h.app.pickPin = () => null;
  const notices = [];
  h.app.ui.toast = (message) => notices.push(message);
  h.app.rails.pendingWire = { id: "other", pinIndex: 0 };
  h.canvas.emit("pointerdown", h.pointer());
  h.canvas.emit("pointerup", h.pointer());
  assert.equal(h.app.rails.pendingWire, null);
  assert.equal(h.el.properties.开关, 0);
  h.app.beginWire(h.group, 0);
  h.app.handlePin(h.group, 0);
  assert.equal(h.app.rails.pendingWire, null);
  h.app.bindJoystick();
  h.app.beginWire(h.group, 0);
  h.emit("keydown", { key: "Escape" });
  assert.equal(h.app.rails.pendingWire, null);
  assert.deepEqual(notices, [], "Blank, same-terminal and Escape cancellations must be silent");
  h.app.rails.placing = { ghost: {} };
  h.app.world.scene = { remove() {} };
  h.emit("keydown", { key: "Escape" });
  assert.deepEqual(notices, ["已取消放置"]);
});

test("Push Switch only holds its button surface and releases on every interruption", () => {
  for (const resting of [0, 1]) {
    for (const end of ["pointerup", "pointercancel", "lostpointercapture", "blur", "outside-up", "hidden"]) {
      const h = interactionApp("Push Switch", { 开关: resting, 默认开关: resting });
      h.body.name = "Trigger";
      h.canvas.emit("pointerdown", h.pointer());
      assert.equal(h.app.rails.dragging, null);
      assert.equal(h.el.switchPushed, true);
      assert.equal(context.switchState(h.el), 1 - resting);
      assert.equal(h.el.properties.开关, resting);
      h.canvas.emit("pointermove", h.pointer({ clientX: 200 }));
      assert.equal(h.app.rails.dragging, null);
      assert.deepEqual(plain(h.el.position), { x: 0, y: 0, z: 0 });
      if (end === "blur") h.emit("blur");
      else if (end === "outside-up") h.emit("pointerup", h.pointer({ clientX: 200 }));
      else if (end === "hidden") { document.hidden = true; h.emit("visibilitychange"); document.hidden = false; }
      else h.canvas.emit(end, h.pointer({ clientX: 200 }));
      assert.equal(h.el.switchPushed, false, `${resting}: ${end}`);
      assert.equal(context.switchState(h.el), resting);
      assert.deepEqual(h.states, [1 - resting, resting]);
      assert.equal(h.app._momentary, null);
      assert.equal(h.captured.size, 0);
      assert.equal(h.scheduled(), 0);
    }
  }
  const h = interactionApp("Push Switch");
  h.canvas.emit("pointerdown", h.pointer());
  assert.ok(h.app.rails.dragging);
  assert.equal(!!h.el.switchPushed, false);
});

test("Push Switch supports Space/Enter and safely releases a locked or blurred hold", () => {
  for (const key of [" ", "Enter"]) {
    const h = interactionApp("Push Switch");
    const button = new Element(document);
    h.app.bindMomentaryButton(button, h.el.id);
    const event = { key, preventDefault() {}, repeat: false };
    button.emit("keydown", event);
    button.emit("keydown", { ...event, repeat: true });
    assert.equal(h.el.switchPushed, true);
    h.el.locked = true;
    button.emit("keyup", event);
    assert.equal(h.el.switchPushed, false);
    h.el.locked = false;
    button.emit("keydown", event);
    button.emit("blur");
    assert.equal(h.el.switchPushed, false);
    assert.deepEqual(h.states, [1, 0, 1, 0]);
  }
});

test("momentary saves always contain default state while simulation sees the held state", () => {
  for (const resting of [0, 1]) {
    const h = interactionApp("Push Switch", { 开关: 1 - resting, 默认开关: resting });
    const props = (doc) => JSON.parse(doc.Experiment.StatusSave).Elements[0].Properties;
    assert.equal(h.el.properties.开关, resting);
    h.app.startMomentary(h.el.id, 1, h.canvas);
    assert.equal(props(h.app.experiment.toPlsave()).开关, resting);
    assert.equal(props(h.app.experiment.toPlsave(undefined, { includeTransient: true })).开关, 1 - resting);
    const restored = context.Experiment.fromPlsave(h.app.experiment.toPlsave());
    assert.equal(context.switchState(restored.elements[0]), resting);
    assert.equal(!!restored.elements[0].switchPushed, false);
    h.app.releaseMomentary();
    assert.equal(props(h.app.experiment.toPlsave()).开关, resting);
  }
});

test("pole rendering changes the inner mesh and leaves imported parent transforms intact", () => {
  for (const modelId of ["Simple Switch", "SPDT Switch", "DPDT Switch"]) {
    const h = interactionApp(modelId);
    const parent = { name: "Switch_Pole", rotation: { x: 9 } };
    const pole = { name: modelId === "Simple Switch" ? "Pole" : "Switch Pole_1", isMesh: true, rotation: { set(x, y, z) { this.x = x; this.y = y; this.z = z; } } };
    h.group.traverse = (visit) => [parent, pole].forEach(visit);
    for (const state of modelId === "Simple Switch" ? [0, 1] : [0, 1, 2]) {
      h.el.properties.开关 = state;
      App.prototype.syncPole.call(h.app, h.el);
      assert.equal(pole.rotation.x, context.poleAngle(h.el));
      assert.equal(pole.rotation.y, 0);
      assert.equal(pole.rotation.z, 0);
      assert.equal(parent.rotation.x, 9);
    }
  }
});


test("a completed component drag moves position and never toggles the switch", () => {
  const h = interactionApp("Simple Switch");
  let point = { x: 0.2, z: 0.3 };
  h.app.planePoint = () => point;
  h.canvas.emit("pointerdown", h.pointer());
  h.canvas.emit("pointermove", h.pointer({ clientX: 24 }));
  point = { x: 0.5, z: 0.6 };
  h.canvas.emit("pointermove", h.pointer({ clientX: 30 }));
  h.canvas.emit("pointerup", h.pointer({ clientX: 30 }));
  assert.equal(h.el.properties.开关, 0);
  assert.equal(h.el.position.x, 0.3);
  assert.equal(h.el.position.z, 0.3);
  assert.equal(h.scheduled(), 1);
});

test("touch taps work and a second touch cancels activation and momentary holds", () => {
  const h = interactionApp("Logic Input");
  h.canvas.emit("pointerdown", h.pointer({ pointerType: "touch" }));
  h.canvas.emit("pointerup", h.pointer({ pointerType: "touch" }));
  assert.equal(h.el.properties.开关, 1);
  for (const modelId of ["Logic Input", "Push Switch"]) {
    const h = interactionApp(modelId);
    if (modelId === "Push Switch") h.body.name = "Trigger";
    h.canvas.emit("pointerdown", h.pointer({ pointerType: "touch" }));
    h.canvas.emit("pointerdown", h.pointer({ pointerType: "touch", pointerId: 2 }));
    h.canvas.emit("pointerup", h.pointer({ pointerType: "touch" }));
    assert.equal(h.el.properties.开关, 0);
    assert.equal(!!h.el.switchPushed, false);
    assert.equal(h.app.rails.dragging, null);
  }
});

test("Logic Input keeps its only available OFF mesh visible when the ON mesh is absent", () => {
  const expectedPointer = {
    version: "https://git-lfs.github.com/spec/v1",
    oid: "bd45dc20e1288df112bdf0dba5dc200426736557dfdb53e221d61d50a3312db1",
    size: 1948056,
  };
  const expectedPose = {
    on: { name: "按钮-开", isMesh: false },
    off: { name: "按钮-关", isMesh: true },
  };
  const bytes = readFileSync(new URL("../build/assets/components/Logic_Input.glb", import.meta.url));
  let pose;
  const isGlb = bytes.length >= 4 && bytes.subarray(0, 4).toString("ascii") === "glTF";
  if (isGlb) {
    assert.equal(bytes.length, expectedPointer.size, "Logic Input GLB size changed");
    assert.equal(createHash("sha256").update(bytes).digest("hex"), expectedPointer.oid, "Logic Input GLB OID changed");
    assert.ok(bytes.length >= 20, "Logic Input GLB header is truncated");
    assert.equal(bytes.readUInt32LE(4), 2, "Logic Input GLB version is invalid");
    assert.equal(bytes.readUInt32LE(8), bytes.length, "Logic Input GLB length is invalid");

    const chunks = [];
    for (let offset = 12; offset < bytes.length;) {
      assert.ok(offset + 8 <= bytes.length, "Logic Input GLB chunk header is truncated");
      const length = bytes.readUInt32LE(offset);
      const type = bytes.toString("ascii", offset + 4, offset + 8);
      const end = offset + 8 + length;
      assert.equal(length % 4, 0, "Logic Input GLB chunk is not aligned");
      assert.ok(end <= bytes.length, "Logic Input GLB chunk exceeds the file");
      chunks.push({ length, type, offset: offset + 8 });
      offset = end;
    }
    assert.equal(chunks.at(-1)?.offset + chunks.at(-1)?.length, bytes.length, "Logic Input GLB chunks do not cover the file");
    assert.equal(chunks[0]?.type, "JSON", "Logic Input GLB must start with JSON");
    assert.equal(chunks.filter(({ type }) => type === "JSON").length, 1, "Logic Input GLB must contain one JSON chunk");
    const jsonChunk = chunks[0];
    const asset = JSON.parse(bytes.subarray(jsonChunk.offset, jsonChunk.offset + jsonChunk.length).toString("utf8"));
    assert.equal(asset.asset?.version, "2.0", "Logic Input GLB asset version is invalid");
    assert.ok(Array.isArray(asset.nodes), "Logic Input GLB nodes are missing");
    const buttonNodes = asset.nodes.filter((node) => ["按钮-开", "按钮-关"].includes(node?.name));
    assert.deepEqual(buttonNodes.map(({ name }) => name).sort(), ["按钮-关", "按钮-开"]);
    const nodeByName = new Map(buttonNodes.map((node) => [node.name, node]));
    const offNode = nodeByName.get("按钮-关");
    assert.ok(Number.isInteger(offNode.mesh), "Logic Input OFF button mesh is missing");
    assert.ok(Array.isArray(asset.meshes) && offNode.mesh < asset.meshes.length, "Logic Input OFF button mesh index is invalid");
    pose = {
      on: { name: "按钮-开", isMesh: nodeByName.get("按钮-开").mesh !== undefined },
      off: { name: "按钮-关", isMesh: offNode.mesh !== undefined },
    };
  } else {
    // The pinned WASM workflow deliberately checks out with lfs: false. Accept
    // only this exact, tracked Git LFS pointer and use the checked-in pose
    // contract below. Arbitrary non-GLB bytes must fail this validation.
    const pointer = bytes.toString("utf8");
    const match = /^version ([^\n]+)\noid sha256:([0-9a-f]{64})\nsize ([0-9]+)\n$/.exec(pointer);
    assert.ok(match, "Logic Input asset must be a GLB or an exact Git LFS pointer");
    assert.equal(pointer, `version ${expectedPointer.version}\noid sha256:${expectedPointer.oid}\nsize ${expectedPointer.size}\n`);
    assert.equal(match[1], expectedPointer.version);
    assert.equal(match[2], expectedPointer.oid);
    assert.equal(Number(match[3]), expectedPointer.size);
    pose = expectedPose;
  }
  assert.deepEqual(pose, expectedPose);

  const makeNode = ({ name, isMesh }) => ({
    name,
    isMesh,
    visible: true,
    children: [],
    traverse(visit) { visit(this); },
  });
  const onButton = makeNode(pose.on);
  const offButton = makeNode(pose.off);
  const group = {
    getObjectByName(name) {
      return { "按钮-开": onButton, "按钮-关": offButton }[name];
    },
  };
  assert.equal(onButton.isMesh, false);
  assert.equal(offButton.isMesh, true);
  for (const active of [true, false]) {
    assert.equal(context.setPosePairVisibility(group, "按钮-开", "按钮-关", active), false);
    assert.equal(offButton.visible, true);
  }
  assert.match(source("app.js"), /if \(input\) setPosePairVisibility\(g, "按钮-开", "按钮-关", on\)/);
  const onMesh = makeNode({ name: "按钮-开", isMesh: true });
  group.getObjectByName = (name) => ({ "按钮-开": onMesh, "按钮-关": offButton })[name];
  assert.equal(context.setPosePairVisibility(group, "按钮-开", "按钮-关", true), true);
  assert.equal(onMesh.visible, true);
  assert.equal(offButton.visible, false);
  assert.equal(context.setPosePairVisibility(group, "按钮-开", "按钮-关", false), true);
  assert.equal(onMesh.visible, false);
  assert.equal(offButton.visible, true);
});

test("interactions refresh details and preserve the summary hold control during a press", () => {
  for (const modelId of ["Simple Switch", "Air Switch", "Logic Input"]) {
    const detail = interactionApp(modelId, { 开关: 0 }, { inspectorOpen: true });
    assert.equal(detail.app.toggleInteractive(detail.el.id), true);
    assert.equal(detail.inspectorRefreshes(), 1);
    assert.equal(detail.summaryRefreshes(), 0);

    const summary = interactionApp(modelId, { 开关: 0 });
    assert.equal(summary.app.toggleInteractive(summary.el.id), true);
    assert.equal(summary.inspectorRefreshes(), 0);
    assert.equal(summary.summaryRefreshes(), 0);
  }

  const detail = interactionApp("Push Switch", { 开关: 0, 默认开关: 0 }, { inspectorOpen: true });
  detail.app.toggleInteractive(detail.el.id, "press");
  detail.app.toggleInteractive(detail.el.id, "release");
  assert.equal(detail.inspectorRefreshes(), 2);
  assert.equal(detail.summaryRefreshes(), 0);

  const summary = interactionApp("Push Switch", { 开关: 0, 默认开关: 0 });
  summary.app.toggleInteractive(summary.el.id, "press");
  assert.equal(summary.summaryRefreshes(), 0);
  summary.app.toggleInteractive(summary.el.id, "release");
  assert.equal(summary.summaryRefreshes(), 0);
  assert.equal(summary.inspectorRefreshes(), 0);
  assert.equal(summary.el.switchPushed, false);
});
