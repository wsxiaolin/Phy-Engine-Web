import assert from "node:assert/strict";
import test from "node:test";
import { adaptTerminals } from "../web/src/terminal-adapter.js";
import { terminalSocket } from "../web/src/terminal-sockets.js";

function fakeRoot(named = {}) {
  const calls = [];
  return {
    calls,
    getObjectByName(name) {
      calls.push(name);
      return named[name] ?? null;
    },
  };
}

function mesh(name) {
  return { name, isMesh: true };
}

function fixture(modelId) {
  const elements = [
    { id: "mos", modelId, label: "keep", properties: { 阈值电压: 1.5 } },
    { id: "other", modelId: "Resistor", metadata: { source: "saved" } },
  ];
  const wires = [
    { source: "mos", sourcePin: 0, target: "other", targetPin: 0, colorName: "红色导线", metadata: { keep: true } },
    { source: "other", sourcePin: 1, target: "mos", targetPin: 1, colorName: "黑色导线" },
    { source: "mos", sourcePin: 2, target: "other", targetPin: 1, colorName: "蓝色导线" },
  ];
  return { elements, wires };
}

test("N-MOSFET maps PL pins to PE [1, 2, 0] at both wire ends", () => {
  const { elements, wires } = fixture("N-MOSFET");
  const before = structuredClone({ elements, wires });
  const result = adaptTerminals(elements, wires);

  assert.deepEqual(result.wires.map(({ sourcePin, targetPin }) => [sourcePin, targetPin]), [[1, 0], [1, 2], [0, 1]]);
  assert.strictEqual(result.elements, elements);
  assert.deepEqual({ elements, wires }, before);
  assert.deepEqual(result.wires[0].metadata, { keep: true });
});

test("P-MOSFET maps PL pins to PE [1, 0, 2] at both wire ends", () => {
  const { elements, wires } = fixture("P-MOSFET");
  const before = structuredClone({ elements, wires });
  const result = adaptTerminals(elements, wires);

  assert.deepEqual(result.wires.map(({ sourcePin, targetPin }) => [sourcePin, targetPin]), [[1, 0], [1, 0], [2, 1]]);
  assert.strictEqual(result.elements, elements);
  assert.deepEqual({ elements, wires }, before);
});

test("unrelated models and already untouched wires retain their saved objects", () => {
  const { elements, wires } = fixture("Resistor");
  const result = adaptTerminals(elements, wires);

  assert.strictEqual(result.elements, elements);
  assert.strictEqual(result.wires, wires);
  assert.deepEqual(result, { elements, wires });
});

test("terminalSocket resolves authored names for Pin 1,3,2 and special terminal names", () => {
  const named = {
    Pin_1: mesh("Pin_1"),
    Pin_3: mesh("Pin_3"),
    Pin_2: mesh("Pin_2"),
    对象040: mesh("对象040"),
    "Positive Pin": mesh("Positive Pin"),
    Pin_X1: mesh("Pin_X1"),
  };
  const root = fakeRoot(named);

  assert.strictEqual(terminalSocket(root, { name: "Pin 1" }), named.Pin_1);
  assert.strictEqual(terminalSocket(root, { name: "Pin 3" }), named.Pin_3);
  assert.strictEqual(terminalSocket(root, { name: "Pin 2" }), named.Pin_2);
  assert.strictEqual(terminalSocket(root, { name: "对象040" }), named["对象040"]);
  assert.strictEqual(terminalSocket(root, { name: "Positive Pin" }), named["Positive Pin"]);
  assert.strictEqual(terminalSocket(root, { name: "Pin X1" }), named.Pin_X1);
});

test("terminalSocket rejects empty names, missing names, and non-mesh objects", () => {
  const root = fakeRoot({ Pin_1: { name: "Pin_1", isMesh: false } });
  assert.equal(terminalSocket(root, { name: "" }), null);
  assert.equal(terminalSocket(root, {}), null);
  assert.equal(terminalSocket(root, null), null);
  assert.equal(terminalSocket(root, { name: "Pin 1" }), null);
  assert.equal(terminalSocket(null, { name: "Pin 1" }), null);
  assert.deepEqual(root.calls, ["Pin_1", "Pin 1"]);
});
