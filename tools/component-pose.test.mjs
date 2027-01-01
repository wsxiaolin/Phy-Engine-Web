// node --test tools/component-pose.test.mjs  (with web dependencies installed)
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import * as THREE from "../web/node_modules/three/build/three.module.js";
import * as state from "../web/src/state.js";
import * as catalog from "../web/src/catalog.js";
import * as interactions from "../web/src/interactions.js";

// Use the real App, UI, wire curves and Three transforms. Replace GLB/network,
// WebGL and browser services, not the editor/serialization methods under test.
function definitions(file, names, imports) {
  const source = readFileSync(new URL(`../web/src/${file}.js`, import.meta.url), "utf8")
    .replace(/^(?:import .*|export \{.*);\n/gm, "").replace(/^export /gm, "")
    .replaceAll("import.meta.env.BASE_URL", '""');
  return vm.runInNewContext(`${source}\n({${names}})`, { THREE, ...imports }, { filename: `${file}.js` });
}
const { TABLE_Y, tablePlane } = definitions("scene", "TABLE_Y, tablePlane");
const pins = definitions("components", "pinWorld, setPinsVisible, highlightPin, syncComponentPose", {
  GLTFLoader: class {},
  document: { createElement: () => ({ getContext: () => ({
    createRadialGradient: () => ({ addColorStop() {} }), fillRect() {},
  }) }) },
});
const { WireSystem } = definitions("wires", "WireSystem", { ...pins, ...catalog });
const radians = degrees => degrees * Math.PI / 180;
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-8, `${a} != ${b}`);
const status = doc => JSON.parse(doc.Experiment.StatusSave);
const labels = ["位置 X", "位置 Y", "位置 Z", "角度 X", "角度 Y", "角度 Z"];

class Control {
  constructor(tagName = "div", className = "") {
    this.tagName = tagName;
    this.className = className;
  }
  children = [];
  attributes = {};
  dataset = {};
  offsetWidth = 80;
  offsetHeight = 30;
  style = { setProperty(name, value) { this[name] = value; } };
  classList = {
    contains: name => this.className.split(" ").includes(name),
    add: name => { this.className += ` ${name}`; },
    remove: name => { this.className = this.className.split(" ").filter(c => c !== name).join(" "); },
    toggle: (name, enabled) => enabled ? this.classList.add(name) : this.classList.remove(name),
  };
  set innerHTML(_) { this.replaceChildren(); }
  set textContent(value) { this.replaceChildren({ textContent: String(value) }); }
  get textContent() { return this.children.map(child => child.textContent).join(""); }
  appendChild(child) { this.children.push(child); }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; }
  querySelector(selector) { return this.children.find(child => child.classList?.contains(selector.slice(1))); }
  querySelectorAll() { return []; }
  setAttribute(key, value) { this.attributes[key] = value; }
  addEventListener(name, handler) { this[`on${name}`] = handler; }
  click() { this.onclick?.({ stopPropagation() {} }); }
  focus() {}
  blur() {}
}

function createComponent() {
  const group = new THREE.Group();
  group.add(new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.05, 0.08)));
  const pin = new THREE.Group();
  pin.position.set(0.06, 0.03, -0.04);
  group.add(pin);
  group.userData.pinMarkers = [pin];
  group.userData.pinLocal = [pin.position];
  return group;
}

function editor() {
  const nodes = new Map();
  const document = {
    body: new Control(), createTextNode: textContent => ({ textContent }),
    createElement: tag => new Control(tag), createElementNS: (_, tag) => new Control(tag),
    getElementById(id) {
      if (!nodes.has(id)) nodes.set(id, new Control());
      return nodes.get(id);
    },
  };
  document.getElementById("inspector").append(new Control("div", "insp-actions"));
  document.getElementById("value-dialog").append(new Control("div", "vdlg-ticks"));
  const deps = { document, ...state, ...catalog, ...interactions };
  const uiDefs = definitions("ui", "UI, formatMeasurement, hasReadings, measurementFields, summaryProperties, isReadOnlyProperty", {
    ...deps, window: {}, StatisticsChart: class { close() {} },
  });
  const camera = new THREE.PerspectiveCamera(60, 4 / 3, 0.01, 10);
  camera.position.set(0, TABLE_Y + 1, 1);
  camera.lookAt(0, TABLE_Y, 0);
  camera.updateMatrixWorld();
  const saves = [];
  const { App } = definitions("app", "App", {
    ...deps, ...uiDefs, ...pins, TABLE_Y, tablePlane, WireSystem, createComponent, clearTimeout,
    initScene: () => ({ camera, scene: new THREE.Scene() }), Engine: class { destroy() {} },
    isPortalEmbedded: () => false, notifyPortal() {}, saveAutosave: doc => saves.push(doc),
  });
  const app = new App({
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600 }),
    hasPointerCapture: () => false,
  });
  const { ui } = app;
  ui.toast = () => {};
  let solves = 0;
  app.simulate = app.scheduleSimulate = () => solves++;
  const row = label => ui.inspRows.children.find(child => child.dataset.property === label);
  const value = label => row(label).querySelector(".stat").textContent;
  const lock = () => ui.inspRows.querySelector(".insp-position-lock");
  const open = label => {
    row(label).click();
    assert.equal(ui._vdialogCfg?.title, label);
    ui.setValueDialogMode("keyboard");
    return ui._vdialogCfg;
  };
  const input = (text, valid = true) => {
    ui.vdlgInput.value = String(text);
    ui.vdlgInput.oninput();
    assert.equal(ui.vdlgInput.attributes["aria-invalid"], String(!valid), String(text));
  };
  const edit = (label, text) => { open(label); input(text); ui.closeValueDialog(); };
  return { app, ui, saves, solves: () => solves, row, value, lock, open, input, edit };
}

async function selected() {
  const h = editor();
  const el = await h.app.addPart("SPDT Switch", 0.11, -0.22, { 开关: 1 });
  el.statistics = { 电流: 0.42 };
  h.app.select(el.id);
  h.app.openComponentDetails(el.id);
  return { ...h, el, group: h.app.elementObjects.get(el.id) };
}

test("the inspector and toolbar share the position lock, not electrical properties", async () => {
  const { app, ui, el, row, lock, value, edit, saves, solves } = await selected();
  assert.deepEqual(labels.map(value), ["0.11", "-0.22", "0.00", "0.0 °", "0.0 °", "180.0 °"]);
  assert.equal(lock().tagName, "button");
  assert.equal(lock().textContent, "固定位置后编辑");
  for (const label of labels.slice(0, 5)) {
    row(label).click();
    assert.equal(ui._vdialogCfg, null);
  }
  edit("角度 Z", 359);
  near(el.rotY, radians(359));
  app.rotateBy(el.id, radians(1));
  assert.equal(value("角度 Z"), "0.0 °");
  lock().click();
  assert.equal(lock().textContent, "解锁位置");
  assert.equal(el.locked, true);
  assert.ok(labels.every(label => row(label).classList.contains("editable")));
  assert.equal(row("开关位置").children.at(-1).disabled, true);
  assert.equal(app.toggleInteractive(el.id, "left"), false);
  assert.equal(status(saves.at(-1)).Elements[0].IsLocked, true);
  assert.equal(status(saves.at(-1)).WebWorldYV1, undefined);
  ui.onInspectorClose();
  const toolbarLock = ui.componentActions.querySelector(".component-action-lock");
  assert.equal(toolbarLock.title, "解锁位置");
  toolbarLock.click();
  assert.equal(el.locked, false);
  assert.equal(status(saves.at(-1)).Elements[0].IsLocked, false);
  assert.deepEqual(el.properties, { 开关: 1 });
  assert.deepEqual(el.statistics, { 电流: 0.42 });
  assert.equal(solves(), 0);
});

test("signed coordinates, bounds, slider zero and stale dialog callbacks", async () => {
  const { app, ui, el, lock, open, input, saves } = await selected();
  lock().click();
  const x = open("位置 X");
  assert.deepEqual([x.min, x.max, x.step], [-0.74, 0.74, 0.01]);
  assert.equal(ui.vdlgInput.inputMode, "text");
  for (const bad of ["", " ", "-", "NaN", "Infinity", "-0.75", "0.75"]) input(bad, false);
  assert.equal(el.position.x, 0.11);
  input(-0.31);
  assert.equal(el.position.x, -0.31);
  ui.vdlgRange.value = "500";
  ui.vdlgRange.oninput();
  assert.equal(el.position.x, 0);
  ui.closeValueDialog();
  x.onChange(0.5);
  assert.equal(el.position.x, 0);
  const y = open("位置 Y");
  assert.deepEqual([y.min, y.max], [-0.7, 0.7]);
  lock().click();
  y.onChange(0.5);
  lock().click();
  y.onChange(0.5);
  assert.equal(el.position.z, -0.22);
  const angle = open("角度 X");
  assert.deepEqual([angle.min, angle.max, angle.step], [0, 359, 1]);
  for (const bad of [-1, 360, ""]) input(bad, false);
  const before = saves.length;
  app.rails.selection = null;
  angle.onChange(44);
  app.rails.selection = el.id;
  el.locked = false;
  angle.onChange(45);
  el.locked = true;
  app.experiment.removeElement(el.id);
  const replacement = app.experiment.addElement({ ...el, identifier: el.id });
  angle.onChange(46);
  assert.equal(el.rotX, 0);
  assert.equal(replacement.rotX, 0);
  assert.equal(saves.length, before);
  app.deleteElement(el.id);
  angle.onChange(47);
  assert.equal(el.rotX, 0);
  assert.equal(ui._vdialogCfg, null);
});

test("live transforms, pin projection, wire endpoints and marked save reload agree on all axes", async () => {
  const { app, el, group, lock, edit, saves, solves } = await selected();
  const other = await app.addPart("Resistor", 0.4, 0.1);
  const wire = app.experiment.addWire(el.id, 0, other.id, 0);
  app.syncWires();
  app.raycaster.set(new THREE.Vector3(0, 2, 0), new THREE.Vector3(0, -1, 0));
  app.beginWire(group, 0);
  app.showWireDisconnect([wire], { keepPending: true });
  const cross = app.ui.removePins.children[0];
  const before = cross.style.left;
  lock().click();
  const values = [-0.21, 0.25, 0.14, 25, 48, 72.5];
  labels.forEach((label, i) => edit(label, values[i]));
  const pos = new THREE.Vector3(-0.21, TABLE_Y + 0.14, 0.25);
  const pin = group.userData.pinLocal[0].clone()
    .applyAxisAngle(new THREE.Vector3(0, 0, 1), radians(48))
    .applyAxisAngle(new THREE.Vector3(1, 0, 0), radians(25))
    .applyAxisAngle(new THREE.Vector3(0, 1, 0), radians(72.5)).add(pos);
  near(group.position.distanceTo(pos), 0);
  assert.equal(group.rotation.order, "YXZ");
  near(app._selectBox3.getCenter(new THREE.Vector3()).distanceTo(pos), 0);
  near(app.wireSystem.views.get(wire).curve.getPoint(0).distanceTo(pin), 0);
  near(app._wirePreview.position.distanceTo(pin.clone().lerp(new THREE.Vector3(0, TABLE_Y, 0), 0.5)), 0);
  assert.notEqual(cross.style.left, before);
  near(parseFloat(cross.style.left), (1 + pin.clone().project(app.world.camera).x) * 400);
  assert.equal(solves(), 0);
  const doc = saves.at(-1);
  const saved = status(doc);
  assert.equal(saved.WebWorldYV1, TABLE_Y);
  assert.equal(saved.Elements[0].Rotation, "25,72.5,48");
  assert.deepEqual(saved.Elements[0].Position.split(",").map(Number), pos.toArray());
  assert.deepEqual(saved.Elements[0].Properties, { 开关: 1 });
  assert.equal(status(app.experiment.toPlsave(undefined, { includeTransient: true })).WebWorldYV1, undefined);
  const loaded = editor();
  await loaded.app.applyDoc(doc);
  const restored = loaded.app.experiment.getElement(el.id);
  assert.equal(restored.locked, true);
  near(restored.position.y, pos.y);
  near(pins.pinWorld(loaded.app.elementObjects.get(el.id), 0).distanceTo(pin), 0);
  assert.deepEqual(status(loaded.saves.at(-1)), saved);
});

test("unlock, toolbar flip and drag preserve height and pitch/roll while updating open details", async () => {
  const { app, ui, el, group, lock, edit, value } = await selected();
  lock().click();
  edit("位置 Z", 0.15);
  edit("角度 X", 31);
  edit("角度 Y", 15);
  lock().click();
  ui.onInspectorClose();
  const toolbar = ui.componentActions;
  toolbar.style.left = "stale";
  toolbar.children.find(button => button.title === "翻转方向").click();
  assert.ok(Number.isFinite(parseFloat(toolbar.style.left)));
  near(group.rotation.y, 2 * Math.PI);
  app.openComponentDetails(el.id);
  const event = { pointerId: 1, clientX: 465, clientY: 290 };
  app._dragStart = { px: 400, py: 300 };
  app.rails.dragging = { pointerId: 1, id: el.id, moved: true, offset: { x: 0, z: 0 } };
  app.onPointerMove(event);
  app.finishComponentPointer(event, true);
  const projected = group.position.clone().project(app.world.camera);
  near((projected.x + 1) * 400, event.clientX);
  near((1 - projected.y) * 300, event.clientY);
  near(group.position.y, TABLE_Y + 0.15);
  near(group.rotation.x, radians(31));
  near(group.rotation.z, radians(15));
  assert.equal(value("位置 X"), group.position.x.toFixed(2));
  assert.equal(value("位置 Y"), group.position.z.toFixed(2));
  assert.equal(value("位置 Z"), "0.15");
});

test("unmarked saves land on the table; legacy locks round-trip without changing runtime properties", async () => {
  const { app, ui, row, lock, edit, saves } = editor();
  const legacy = { ModelID: "Resistor", Properties: { 锁定: 1, 电阻: 5 }, Rotation: "1,2,3" };
  await app.applyDoc({ StatusSave: { Elements: [
    { ...legacy, Identifier: "a", Position: "0,0,0" },
    { ...legacy, Identifier: "b", Position: "0.1,1.23,0", IsLocked: false },
    { ...legacy, Identifier: "c", Position: "0,-0.3,0.2" },
  ] } });
  assert.deepEqual(app.experiment.elements.map(e => e.position.y), [TABLE_Y, TABLE_Y, TABLE_Y]);
  assert.deepEqual(app.experiment.elements.map(e => e.locked), [true, false, true]);
  assert.equal(status(saves.at(-1)).WebWorldYV1, undefined);
  assert.equal(status(saves.at(-1)).Elements[0].Rotation, "1,2,3");
  app.select("a");
  assert.ok(!ui.componentSummary.textContent.includes("锁定"));
  app.openComponentDetails("a");
  assert.equal(row("锁定"), undefined);
  edit("位置 Z", -0.12);
  near(app.experiment.getElement("a").position.y, TABLE_Y - 0.12);
  edit("位置 Z", 0);
  assert.equal(status(saves.at(-1)).WebWorldYV1, undefined);
  edit("位置 Z", -TABLE_Y);
  lock().click();
  const saved = status(saves.at(-1));
  assert.equal(saved.Elements[0].Properties.锁定, 0);
  assert.equal(app.experiment.getElement("a").properties.锁定, 1);
  await app.applyDoc({ StatusSave: saved });
  assert.equal(app.experiment.getElement("a").position.y, 0);
  assert.equal(app.experiment.getElement("a").locked, false);
});
