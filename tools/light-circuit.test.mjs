import assert from "node:assert/strict";
import test from "node:test";
import { expandLights, updateLightStatistics } from "../web/src/light-circuit.js";

const single = "Light-Emitting Diode";
const dual = "Dual Light-Emitting Diode";
const rgb = "Color Light-Emitting Diode";
const lamp = "Incandescent Lamp";
const element = (modelId, properties = {}) => ({ id: "device", modelId, properties, statistics: {} });
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-10, `${actual} != ${expected}`);
const calibration = (vf = 2.1024259, i = 0.01) => vf - 1.380650524e-23 * 300.15 / 1.6021765314e-19 * Math.log1p(i / 2e-14);

// The PL adapter returns signed voltage drops but zero passive branch currents.
function read(el, drops) {
  const parts = Object.fromEntries(Object.entries(drops).map(([key, 电压]) => [key, { 电压, 电流: 0 }]));
  updateLightStatistics(el, new Map([[el.id, parts]]));
  return el.statistics;
}

// Merge wire endpoints, not whole components: a reversed diode must fail the test.
function fixture(el, pins = [0, 1]) {
  const elements = [el, ...pins.map((pin) => ({ id: `p${pin}`, modelId: "Resistor" }))];
  const wires = pins.map((pin, i) => i % 2
    ? { source: el.id, sourcePin: pin, target: `p${pin}`, targetPin: 0 }
    : { source: `p${pin}`, sourcePin: 0, target: el.id, targetPin: pin });
  const before = structuredClone({ elements, wires });
  const expanded = expandLights(elements, wires);
  assert.deepEqual({ elements, wires }, before, "expansion must not change the save");
  const ids = new Set(expanded.elements.map((part) => part.id));
  assert.ok(!ids.has(el.id));
  const parts = new Map(expanded.elements.filter((part) => part.id.startsWith(`${el.id}::`))
    .map((part) => [part.id.slice(el.id.length + 2), part]));
  const parent = new Map();
  function root(pin) {
    while (parent.has(pin)) pin = parent.get(pin);
    return pin;
  }
  for (const w of expanded.wires) {
    assert.ok(ids.has(w.source) && ids.has(w.target));
    const a = root(`${w.source}:${w.sourcePin}`);
    const b = root(`${w.target}:${w.targetPin}`);
    if (a !== b) parent.set(a, b);
  }
  const net = (key, pin = 0) => root(`${parts.get(key)?.id ?? key}:${pin}`);
  assert.equal(new Set(pins.map((pin) => net(`p${pin}`))).size, pins.length);
  return { parts, net };
}

function assertLed({ parts, net }, n, anode, cathode, resistance = 300, offset = calibration()) {
  const [d, v, r] = [`D${n}`, `V${n}`, `R${n}`];
  assert.equal(parts.get(d).modelId, "Basic Diode");
  assert.equal(parts.get(v).modelId, "Battery Source");
  assert.equal(parts.get(r).modelId, "Resistor");
  near(parts.get(v).properties.电压, offset);
  near(parts.get(r).properties.电阻, resistance);
  assert.equal(net(d), net(`p${anode}`));
  assert.equal(net(d, 1), net(v));
  assert.equal(net(v, 1), net(r));
  assert.equal(net(r, 1), net(`p${cathode}`));
  assert.equal(new Set([net(d), net(v), net(r), net(r, 1)]).size, 4);
}

test("single LED uses the working point and signed series current, not the PN voltage alone", () => {
  assertLed(fixture(element(single)), 1, 0, 1);
  const el = element(single, { 工作电压: 5, 工作电流: 0.02, 前向压降: 2.4 });
  const offset = calibration(2.4, 0.02);
  assertLed(fixture(el), 1, 0, 1, 250, offset);
  const forward = read(el, { D1: 0.8, V1: offset, R1: 1.25 });
  near(forward.电流, 0.005);
  near(forward.电压, 0.8 + offset);
  near(forward.功率, (0.8 + offset) * 0.005);
  near(forward.亮度1, 0.25);
  const reverse = read(el, { D1: -3 - offset, V1: offset, R1: -5e-12 });
  near(reverse.电压, -3);
  assert.ok(reverse.电流 < 0);
  assert.equal(reverse.亮度1, 0);
  assert.equal(read(el, { D1: 0.7, V1: offset, R1: 0 }).亮度1, 0);
  assert.deepEqual(read(el, { D1: 0.7, R1: 1.25 }), {});
  assert.deepEqual(read(el, { D1: 0.7, V1: offset, R1: NaN }), {});
});

test("dual LEDs are anti-parallel, green from 0 to 1 and red from 1 to 0", () => {
  const el = element(dual);
  const expanded = fixture(el);
  assertLed(expanded, 1, 0, 1);
  assertLed(expanded, 2, 1, 0);
  const v = calibration();
  const green = read(el, { D1: 0.68, V1: v, R1: 1.5, D2: -4, V2: v, R2: -6e-12 });
  assert.deepEqual([green.亮度1, green.亮度2], [0.5, 0]);
  const red = read(el, { D1: -4, V1: v, R1: -6e-12, D2: 0.68, V2: v, R2: 1.5 });
  assert.deepEqual([red.亮度1, red.亮度2], [0, 0.5]);
  near(red.电流, -green.电流);
});

test("RGB shares pin 3, works with one anode, and does not retain other colors", () => {
  const el = element(rgb);
  const full = fixture(el, [0, 1, 2, 3]);
  for (let i = 0; i < 3; i++) assertLed(full, i + 1, i, 3);
  const v = calibration();
  const mixed = read(el, { D1: 0.7, V1: v, R1: 6, D2: -4, V2: v, R2: -6e-12, D3: 0.65, V3: v, R3: 0.75 });
  assert.deepEqual([mixed.亮度1, mixed.亮度2, mixed.亮度3], [1.5, 0, 0.25]);
  const blue = fixture(el, [2, 3]);
  assert.equal(blue.parts.size, 3);
  assertLed(blue, 3, 2, 3);
  const onlyBlue = read(el, { D3: 0.65, V3: v, R3: 0.75 });
  assert.deepEqual([onlyBlue.亮度1 ?? 0, onlyBlue.亮度2 ?? 0, onlyBlue.亮度3], [0, 0, 0.25]);
  assert.ok(!fixture(el, [0, 1]).parts.has("D1"));
});

test("lamp is a single bidirectional resistor, with no diode or calibration source", () => {
  const el = element(lamp, { 额定电压: 3, 额定功率: 0.85 });
  const { parts, net } = fixture(el);
  assert.deepEqual([...parts.keys()], ["R1"]);
  assert.equal(parts.get("R1").modelId, "Resistor");
  assert.equal(net("R1"), net("p0"));
  assert.equal(net("R1", 1), net("p1"));
  near(parts.get("R1").properties.电阻, 9 / 0.85);
  near(fixture(element(lamp)).parts.get("R1").properties.电阻, 9 / 0.85);
  near(fixture(element(lamp, { 电阻: 100 })).parts.get("R1").properties.电阻, 100);
  for (const u of [3, -3]) {
    const stats = read(el, { R1: u });
    near(stats.瞬间电流, 0.85 / u);
    near(stats.功率, 0.85);
  }
});

test("ordinary and light-sensitive diodes sense current without emitting light", () => {
  const basic = element("Basic Diode");
  const { parts, net } = fixture(basic);
  assert.equal(net("D1"), net("p0"));
  assert.equal(net("D1", 1), net("R1"));
  assert.equal(net("R1", 1), net("p1"));
  near(parts.get("R1").properties.电阻, 1e-6);
  const photo = element("Photodiode", { 响应系数: 0.1, 亮度: 40 });
  const p = fixture(photo);
  near(p.parts.get("RS1").properties.电阻, 1e8);
  near(p.parts.get("R1").properties.电阻, 100);
  near(p.parts.get("S1").properties.电流, 0.0004);
  assert.equal(p.net("D1"), p.net("S1", 1));
  assert.equal(p.net("D1", 1), p.net("S1"));
  assert.equal(p.net("RS1"), p.net("D1"));
  assert.equal(p.net("RS1", 1), p.net("R1"));
  for (const stats of [read(basic, { D1: 0.6, R1: 1e-9 }), read(photo, { D1: 0.6, R1: 0.1 })]) {
    near(stats.电流, 0.001);
    near(stats.功率, 0.0006);
    assert.ok(!Object.keys(stats).some((key) => key.startsWith("亮度")));
  }
});

test("unwired, single-ended and broken parts ignore stray pin voltages and clear stale light", () => {
  for (const model of [lamp, single, dual, rgb]) {
    const el = element(model);
    el.statistics = { 功率: 0.85, 亮度1: 1 };
    assert.deepEqual(read(el, {}), {});
    const open = fixture(el, [0]);
    assert.deepEqual([...open.parts.keys()], ["open_0"]);
    assert.deepEqual(read(el, { open_0: 3 }), {});
    el.broken = true;
    assert.ok(!fixture(el, model === rgb ? [0, 3] : [0, 1]).parts.has("R1"));
    assert.deepEqual(read(el, { D1: 0.8, V1: calibration(), R1: 3 }), {});
  }
});
