import test from "node:test";
import assert from "node:assert/strict";
import { expandDemos, updateDemoStatistics } from "../web/src/demo-circuit.js";

const sounds = ["Buzzer", "Electric Bell", "Musical Box", "Simple Instrument"];
const part = (modelId, properties = {}, extras = {}) => ({
  id: `pl::${modelId}`, modelId, properties, statistics: {}, broken: false, ...extras,
});
const resistance = (el) => expandDemos([el], []).elements[0].properties.电阻;
function readback(el, voltage) {
  updateDemoStatistics(el, new Map([[el.id, { demoR: { 电压: voltage, 电流: 0 } }]]));
  return el.statistics;
}

test("expansion preserves both pin indices, wire direction, and the original document", () => {
  const a = part("Electric Bell", { 电感: 0.001 }, { statistics: { 电压: 3 } });
  const b = part("Electric Fan", { 额定电阻: 2 });
  const r = part("Resistor", { 电阻: 47 });
  const elements = [a, b, r];
  const wires = [
    { source: a.id, sourcePin: 1, target: b.id, targetPin: 0, colorName: "红色导线" },
    { source: r.id, sourcePin: 1, target: a.id, targetPin: 0 },
    { source: b.id, sourcePin: 1, target: r.id, targetPin: 0 },
  ];
  const before = structuredClone({ elements, wires });
  const result = expandDemos(elements, wires);
  const aid = `${a.id}::demoR`, bid = `${b.id}::demoR`;
  assert.deepEqual(result.elements, [
    { ...a, id: aid, modelId: "Resistor", properties: { 电阻: 30 }, statistics: {} },
    { ...b, id: bid, modelId: "Resistor", properties: { 电阻: 2 } },
    r,
  ]);
  assert.deepEqual(result.wires, [
    { ...wires[0], source: aid, target: bid },
    { ...wires[1], target: aid },
    { ...wires[2], source: bid },
  ]);
  assert.deepEqual({ elements, wires }, before);
});

test("sound loads use ratings, not the old inductor or fixed resistance aliases", () => {
  for (const model of sounds) {
    assert.equal(resistance(part(model, { 电感: 0.001, 电阻: 100 })), 30);
    const el = part(model, { 额定电压: 6, 额定功率: 2 });
    assert.equal(resistance(el), 18);
    const st = readback(el, -6);
    assert.equal(st.电压, -6);
    assert.equal(st.电流, -1 / 3);
    assert.equal(st.功率, 2);
    assert.equal(st.瞬间电压, st.电压);
    assert.equal(st.瞬间电流, st.电流);
    assert.equal(st.瞬间功率, st.功率);
    assert.equal(st.激活, model === "Buzzer" ? 0 : 1);
    assert.equal(readback(el, 60).激活, 1);
    assert.equal(el.broken, false);
  }
});

test("activation distinguishes power, buzzer polarity, and signed ideal instrument voltage", () => {
  const buzzer = part("Buzzer");
  assert.equal(readback(buzzer, 1.2).激活, 0);
  assert.equal(readback(buzzer, 1.5).激活, 1);
  assert.equal(readback(buzzer, -3).激活, 0);
  for (const model of ["Electric Bell", "Musical Box", "Simple Instrument"]) {
    const el = part(model);
    assert.equal(readback(el, 2.4).激活, 0);
    assert.equal(readback(el, -2.7).激活, 1);
  }
  const ideal = part("Simple Instrument", { 理想模式: 1 });
  assert.equal(readback(ideal, 2.4).激活, 1);
  assert.equal(readback(ideal, 2.399).激活, 0);
  assert.equal(readback(ideal, -3).激活, 0);
});

test("a stationary fan uses the rated winding without inventing a speed", () => {
  assert.equal(resistance(part("Electric Fan", { 电感: 0.001 })), 1);
  const el = part("Electric Fan", { 额定电阻: 4, 角速度: 22 });
  assert.equal(readback(el, -3).瞬间电流, -0.75);
  assert.equal(el.properties.角速度, 22);
  assert.equal(el.statistics.角速度, undefined);
});

test("broken loads have finite DC equivalents and never activate", () => {
  for (const model of [...sounds, "Electric Fan"]) {
    const el = part(model, { 理想模式: 1 }, { broken: true });
    assert.equal(resistance(el), 1e9);
    assert.equal(expandDemos([el], []).elements[0].broken, false);
    const stats = readback(el, 3);
    assert.equal(stats.电流, 3e-9);
    if (sounds.includes(model)) assert.equal(stats.激活, 0);
    assert.equal(el.broken, true);
  }
  assert.equal(resistance(part("Photoresistor", { 环境亮度: 0 }, { broken: true })), 0.01);
});

test("photoresistor uses the steady-state curve at both seams and between them", () => {
  for (const [lux, expected] of [[0, 1e6], [1, 1e6], [Math.sqrt(10), 1e5], [10, 1e4], [100, 1e4 / 10 ** 0.6]]) {
    const el = part("Photoresistor", { 电阻: 100, 环境亮度: lux }, { statistics: { 环境亮度: 20 } });
    const r = resistance(el);
    assert.ok(Math.abs(r - expected) <= expected * 1e-12);
    const stats = readback(el, 0.01);
    assert.equal(stats.环境亮度, lux);
    assert.equal(stats.电阻, r);
    assert.equal(stats.电流, 0.01 / r);
    assert.equal(stats.功率, 0.01 ** 2 / r);
    assert.equal(el.properties.电阻, 100);
  }
  const saved = part("Photoresistor", { 亮电阻: 2000, 响应系数: 1 }, { statistics: { 环境亮度: 100 } });
  assert.equal(resistance(saved), 200);
  assert.equal(readback(saved, 2).环境亮度, 100);
});

test("missing or invalid light is not a zero-lux reading", () => {
  for (const lux of [undefined, null, "", "0", -1, Infinity, NaN]) {
    const el = part("Photoresistor", { 电阻: 123, 环境亮度: lux }, { statistics: { 环境亮度: lux } });
    assert.equal(resistance(el), 123);
    assert.equal("环境亮度" in readback(el, 3), false);
  }
  assert.equal(resistance(part("Photoresistor", { 暗电阻: 2e6 })), 2e6);
  assert.equal(resistance(part("Photoresistor")), 1e6);
});

test("only a missing spark gap switch is supplied, without simulating breakdown", () => {
  const gap = part("Spark Gap", { 击穿电压: 1000 });
  const closed = part("Spark Gap", { 开关: 1 }, { id: "closed" });
  const { elements } = expandDemos([gap, closed], []);
  assert.deepEqual(elements, [{ ...gap, properties: { 击穿电压: 1000, 开关: 0 } }, closed]);
  assert.deepEqual(gap.properties, { 击穿电压: 1000 });
});

test("unrelated models and missing measurements never acquire demo statistics", () => {
  const untouched = [
    "Sinewave Source", "Square Source", "Triangle Source", "Pulse Source", "Sawtooth Source",
    "Accelerometer", "Attitude Sensor", "Gyroscope", "Gravity Sensor", "Linear Accelerometer",
    "Magnetic Field Sensor", "Proximity Sensor", "Spark Gap", "Resistor",
  ].map((id) => part(id, { 开关: 0 }));
  const before = structuredClone(untouched);
  assert.deepEqual(expandDemos(untouched, []).elements, before);
  for (const el of untouched) readback(el, 4);
  assert.deepEqual(untouched, before);
  const el = part("Buzzer", {}, { statistics: { 电压: 8 } });
  updateDemoStatistics(el, new Map([["another", { demoR: { 电压: 1 } }], [el.id, { R1: { 电压: 2 } }]]));
  assert.deepEqual(el.statistics, { 电压: 8 });
  assert.deepEqual(readback(el, NaN), { 电压: 8 });
  assert.equal(readback(el, 0).激活, 0);
});
