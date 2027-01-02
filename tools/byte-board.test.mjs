import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { Group, Matrix4, Vector3 } from "../web/node_modules/three/build/three.module.js";
import { adaptBytes, byteStatistics, formatDisplayByte } from "../web/src/byte-adapter.js";
import { syncByteBoard } from "../web/src/byte-board.js";

const input = "8bit Input";
const display = "8bit Display";
const indices = [0, 1, 2, 3, 4, 5, 6, 7];
const levels = value => Object.fromEntries(indices.map(i => [i, (value >> i) & 1]));
const asset = name => readFileSync(new URL(`../build/assets/${name}`, import.meta.url));

// Load the real catalog and inspector definitions without starting Vite or a renderer.
function source(file) {
  return readFileSync(new URL(`../web/src/${file}.js`, import.meta.url), "utf8")
    .replace(/^(?:import .*|export \{.*);\n/gm, "").replace(/^export /gm, "")
    .replaceAll("import.meta.env.BASE_URL", '""');
}
const catalog = vm.createContext({
  modelAssetURL: path => `assets/${path}`,
  fetch: async url => ({ ok: true, json: () => JSON.parse(asset(url.slice("assets/".length))) }),
});
vm.runInContext(source("catalog"), catalog);
await catalog.loadCatalog();

test("the solver receives a reversed byte, not reversed wires or a modified save", () => {
  const wires = indices.map(i => ({ source: "in", sourcePin: i, target: "out", targetPin: (i + 3) % 8 }));
  for (const [value, reversed] of [[1, 0x80], [0x80, 1], [0x53, 0xca], [0, 0], [255, 255]]) {
    const elements = [
      { id: "in", modelId: input, properties: { 十进制: value, 高电平: 3 }, statistics: { 0: 1 } },
      { id: "out", modelId: display, properties: { 状态: 2 }, statistics: { 7: 1, 十进制: 128 } },
      { id: "other", modelId: "Logic Input", properties: { 开关: 1 }, statistics: { 状态: 1 } },
    ];
    const before = structuredClone({ elements, wires });
    const graph = adaptBytes(elements, wires);
    assert.deepEqual({ elements, wires }, before);
    assert.deepEqual(graph.wires, before.wires);
    assert.deepEqual(graph.elements[0].properties, { 十进制: reversed, 高电平: 3 });
    assert.deepEqual(graph.elements[1].properties, { 状态: 2 });
    assert.deepEqual(graph.elements.slice(0, 2).map(el => el.statistics), [{}, {}]);
    assert.deepEqual(graph.elements[2], before.elements[2]);
    assert.deepEqual(byteStatistics(elements[0], { 电压: 0, 电流: 1 }), levels(value));
    const expected = { ...levels(value), 十进制: value };
    assert.deepEqual(byteStatistics(elements[1], { 十进制: reversed }), expected);
    assert.deepEqual(byteStatistics(elements[1], { ...levels(value), 十进制: reversed }), expected);
  }
});

test("display lanes override stale decimal data and clear when the signal is lost", () => {
  const el = { modelId: display, statistics: { 十进制: 255 } };
  assert.deepEqual(byteStatistics(el, { ...levels(0x53), 十进制: 255 }), { ...levels(0x53), 十进制: 0x53 });
  assert.deepEqual(byteStatistics(el, {}), { ...levels(0), 十进制: 0 });
  assert.deepEqual(byteStatistics({ modelId: input }, {}), levels(0));
  assert.equal(formatDisplayByte({ 0: "1", 1: 1, 4: 1, 6: 1 }).decimal, "83");
});

test("four byte strings use truncated, clamped values and visible ASCII labels", () => {
  const zero = { decimal: "0", binary: "00000000", hex: "00", ascii: "NUL" };
  assert.deepEqual(formatDisplayByte(), zero);
  for (const value of [-1, "-0.2", "", "invalid", NaN, Infinity]) {
    assert.deepEqual(formatDisplayByte({ 十进制: value }), zero);
  }
  assert.deepEqual(formatDisplayByte({ 十进制: " 83.99 " }), { decimal: "83", binary: "01010011", hex: "53", ascii: "S" });
  assert.deepEqual(formatDisplayByte({ 十进制: 10 }), { decimal: "10", binary: "00001010", hex: "0A", ascii: "LF" });
  assert.deepEqual(formatDisplayByte({ 十进制: 256 }), { decimal: "255", binary: "11111111", hex: "FF", ascii: "?" });
  for (const [value, ascii] of [[1, "SOH"], [13, "CR"], [31, "US"], [32, "SP"], [33, "!"], [126, "~"], [127, "DEL"], [128, "?"]]) {
    assert.equal(formatDisplayByte({ 十进制: value }).ascii, ascii);
  }
});

test("inspector refresh reads the input property or display statistics and detects a low pin 0", () => {
  const ui = vm.runInNewContext(`${source("ui")}\nObject.create(UI.prototype)`, { formatDisplayByte });
  const status = { lastChild: {} };
  const values = {};
  const fields = ["十进制显示值", "二进制显示值", "十六进制显示值", "ASCII显示值"];
  ui.inspector = { classList: { contains: () => false } };
  ui.inspRows = {
    querySelector: () => status,
    querySelectorAll: () => fields.map(property => ({
      dataset: { property },
      querySelector: () => ({ replaceChildren() {}, set textContent(value) { values[property] = value; } }),
    })),
  };
  for (const modelId of [input, display]) {
    const el = { modelId, properties: { 十进制: 83 }, statistics: { 0: 0, 十进制: 10 } };
    ui.updateInspectorStats(el);
    assert.deepEqual(fields.map(key => values[key]), modelId === input ? ["83", "01010011", "53", "S"] : ["10", "00001010", "0A", "LF"]);
    assert.equal(status.lastChild.textContent.trim(), "已通电");
    el.statistics = { 十进制: 10 };
    ui.updateInspectorStats(el);
    assert.equal(status.lastChild.textContent.trim(), "尚未通电");
    el.statistics = {};
    ui.updateInspectorStats(el);
    assert.equal(values["十进制显示值"], modelId === input ? "83" : "0");
  }
});

for (const modelId of [input, display]) {
  test(`${modelId}: PL pin i is bit i at the mirrored GLB socket named Pin i+1`, () => {
    const entry = catalog.byId(modelId);
    const spec = catalog.chipSpec(modelId);
    assert.deepEqual(spec.pins, indices.map(i => `b${i}`));
    assert.deepEqual(spec.outputs, modelId === input ? indices : []);
    assert.deepEqual(spec.inputs, modelId === input ? [] : indices);
    const glb = asset(`components/${entry.glb}`);
    const { nodes, scenes } = JSON.parse(glb.subarray(20, 20 + glb.readUInt32LE(12)));
    const root = nodes[scenes[0].nodes[0]];
    assert.equal(root.name, "X_MIRROR");
    const mirror = new Matrix4().fromArray(root.matrix);
    const pins = catalog.pinsOf(modelId);
    const sockets = root.children.map(id => nodes[id]);
    assert.equal(pins.length, 8);
    for (const i of indices) {
      const name = `Pin ${i + 1}`;
      const socket = sockets.find(node => node.name === name);
      assert.ok(Number.isInteger(socket?.mesh), `${modelId}: missing mesh for ${name}`);
      const position = new Vector3().setFromMatrixPosition(new Matrix4().fromArray(socket.matrix)).applyMatrix4(mirror);
      assert.deepEqual(position.toArray(), [i < 4 ? -0.06 : 0.06, 0.02, [-0.07, -0.023, 0.023, 0.07][i % 4]]);
      assert.equal(entry.pins[i].name, name);
      assert.equal(entry.pins[i].isPositive, modelId === input);
      assert.equal(pins[i].name, `b${i}`);
      assert.equal(pins[i].isPositive, modelId === input);
      assert.deepEqual(Array.from(pins[i].position), position.toArray());
    }
  });
}

class Canvas {
  constructor(width, height) {
    this.width = width;
    this.height = height;
    this.text = [];
    this.ctx = {
      createRadialGradient: () => ({ addColorStop() {} }),
      fillRect() {}, strokeRect() {},
      fillText: text => this.text.push(text),
    };
  }
  getContext() { return this.ctx; }
}

test("3D boards paint all modes, keep sockets pickable and release the readout on removal", t => {
  const previous = globalThis.OffscreenCanvas;
  globalThis.OffscreenCanvas = Canvas;
  t.after(() => {
    if (previous === undefined) delete globalThis.OffscreenCanvas;
    else globalThis.OffscreenCanvas = previous;
  });
  for (const modelId of [input, display]) {
    const group = new Group();
    const parent = new Group().add(group);
    group.userData.pinLocal = Array.from(catalog.pinsOf(modelId), pin => new Vector3().fromArray(pin.position).setY(0.044));
    const el = { modelId, properties: {}, statistics: {} };
    const state = syncByteBoard(el, group);
    const { readout, leds, labels, overlay } = state;
    assert.equal(group.userData.byteBoard, state);
    assert.deepEqual([readout.mode, readout.text], ["DEC", "0"]);
    assert.equal(leds.length, 8);
    assert.equal(labels.length, 8);
    assert.ok(readout.mesh.position.y < 0.022, "the silkscreen must stay near the board, not the post tips");
    const hits = [];
    overlay.traverse(object => { if (object.isMesh || object.isSprite) object.raycast({}, hits); });
    assert.deepEqual(hits, []);
    el.properties.十进制 = modelId === input ? "83.9" : 0;
    el.statistics = modelId === input ? { 十进制: 0 } : levels(0x53);
    const modes = [["DEC", "83"], ["BIN", "01010011"], ["HEX", "53"], ["ASCII", "S"]];
    for (const [mode, expected] of modes.entries()) {
      el.properties.状态 = mode;
      assert.equal(syncByteBoard(el, group), state);
      const pair = modelId === input ? modes[0] : expected;
      assert.deepEqual([readout.mode, readout.text], pair);
      assert.deepEqual(readout.texture.image.text.slice(-2), pair);
      const version = readout.texture.version;
      syncByteBoard(el, group);
      assert.equal(readout.texture.version, version);
    }
    for (const i of indices) {
      const pin = group.userData.pinLocal[i];
      const led = leds[i];
      const bit = (0x53 >> i) & 1;
      assert.deepEqual([led.bitIndex, led.value, led.on, led.glow.visible], [i, bit, !!bit, !!bit]);
      assert.equal(labels[i].text, String(i + 1));
      for (const { mesh } of [led, labels[i]]) {
        assert.equal(mesh.position.z, pin.z);
        assert.equal(Math.sign(mesh.position.x), Math.sign(pin.x));
        assert.ok(Math.abs(mesh.position.x) < Math.abs(pin.x));
      }
    }
    el.statistics = {};
    syncByteBoard(el, group);
    assert.equal(readout.value, modelId === input ? 83 : 0);
    if (modelId === display) {
      assert.equal(readout.text, "NUL");
      assert.ok(leds.every(led => !led.on && !led.glow.visible));
    }
    let disposed = false;
    readout.texture.addEventListener("dispose", () => { disposed = true; });
    parent.remove(group);
    assert.ok(disposed);
    assert.equal(group.userData.byteBoard, null);
    assert.equal(overlay.parent, null);
  }
});
