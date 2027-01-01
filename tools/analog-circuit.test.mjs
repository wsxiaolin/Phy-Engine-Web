import assert from "node:assert/strict";
import test from "node:test";
import { expandAnalog, updateAnalogStatistics } from "../web/src/analog-circuit.js";
import { expandLights } from "../web/src/light-circuit.js";
import { expandMeters } from "../web/src/meters.js";

const part = (modelId, properties = {}, broken = false) => ({ id: "lab::part", modelId, properties, statistics: {}, broken });
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-10, `${actual} != ${expected}`);

function fixture(el, pins = [0, 1]) {
  const elements = [el, ...pins.map((_, i) => ({ id: `lead${i}`, modelId: "Simple Switch" }))];
  const wires = pins.map((pin, i) => i % 2
    ? { source: el.id, sourcePin: pin, target: `lead${i}`, targetPin: 0, colorName: "黑色导线" }
    : { source: `lead${i}`, sourcePin: 0, target: el.id, targetPin: pin, colorName: "红色导线" });
  const before = structuredClone({ elements, wires });
  const result = expandAnalog(elements, wires);
  assert.deepEqual({ elements, wires }, before, "solver expansion must not change the saved document");
  const parts = new Map(result.elements.map(e => [e.id, e]));
  assert.equal(parts.size, result.elements.length);
  for (const w of result.wires) assert.ok(parts.has(w.source) && parts.has(w.target));
  const id = key => `${el.id}::${key}`;
  const props = key => parts.get(id(key))?.properties;
  const external = result.wires.slice(0, wires.length);
  const check = (i, key, pin) => assert.deepEqual(external[i], {
    ...wires[i], ...(i % 2 ? { source: id(key), sourcePin: pin } : { target: id(key), targetPin: pin }),
  });
  const links = result.wires.slice(wires.length).map(w => [w.source.slice(el.id.length + 2), w.sourcePin,
    w.target.slice(el.id.length + 2), w.targetPin]);
  return { props, check, links, model: key => parts.get(id(key))?.modelId };
}

function read(el, samples) {
  updateAnalogStatistics(el, new Map([["lab", { R: { 电压: 100 } }], [el.id, samples]]));
  return el.statistics;
}

test("student supply has independent DC and AC outputs with Unity series leads, peak, Hz and degrees", () => {
  const el = part("Student Source", { 开关: 1, 直流电压: 5, 交流电压: 12, 频率: 60, 初始相位: 90 });
  const { props, model, check, links } = fixture(el, [0, 1, 2, 3]);
  assert.equal(model("DC"), "Battery Source");
  assert.equal(model("AC"), "Sinewave Source");
  assert.deepEqual(props("DC"), { 电压: 5 });
  assert.deepEqual(props("AC"), { 电压峰值: 12 * Math.SQRT2, 频率: 60, 相位: 90 });
  for (const key of ["DCR", "ACR"]) assert.equal(props(key).电阻, 1e-9);
  check(0, "DCR", 1); check(1, "DC", 1); check(2, "AC", 1); check(3, "ACR", 1);
  assert.deepEqual(links, [["DC", 0, "DCR", 0], ["AC", 0, "ACR", 0]]);
  const stats = read(el, { DC: { 电压: 5, 电流: -0.2 }, AC: { 电压: -4, 电流: 0.5 } });
  assert.equal(stats.瞬间电流, 0.2);
  assert.equal(stats.功率, 1);
  assert.equal(stats.瞬间电压1, -4);
  assert.equal(stats.瞬间电流1, -0.5);
  assert.equal(stats.功率1, 2);
  assert.deepEqual(read(el, { DC: { 电压: NaN, 电流: 1 } }), {});
});

test("only the legacy voltage-only student save defaults on; explicit switches and breakage win", () => {
  for (const [properties, broken, expected] of [
    [{}, false, 0], [{ 电压: 9 }, false, 9], [{ 电压: 9, 开关: 0 }, false, 0],
    [{ 电压: 9, 开关: 1 }, false, 9], [{ 电压: 9, 直流电压: 4 }, false, 0],
    [{ 电压: 9, 交流电压: 4 }, false, 0], [{ 开关: 1 }, false, 3],
    [{ 开关: 1, 直流电压: 4, 电压: 9 }, false, 4], [{ 开关: 1 }, true, 0],
  ]) {
    const { props } = fixture(part("Student Source", properties, broken), [0, 1, 2, 3]);
    assert.equal(props("DC").电压, expected);
    assert.deepEqual(props("AC"), { 电压峰值: expected ? 3 * Math.SQRT2 : 0, 频率: 50, 相位: 0 });
  }
});

test("unwired outputs do not introduce floating voltage sources or split shared sockets", () => {
  const el = part("Student Source", { 开关: 1 });
  const dc = fixture(el, [0, 1, 3, 3]);
  assert.equal(dc.model("AC"), undefined);
  assert.equal(dc.model("ACR"), undefined);
  dc.check(2, "open3", 0); dc.check(3, "open3", 0);
  assert.equal(dc.links.length, 1);
  const ac = fixture(el, [2, 3]);
  assert.equal(ac.model("DC"), undefined);
  assert.deepEqual(ac.links, [["AC", 0, "ACR", 0]]);
  assert.equal(read(el, { AC: { 电压: 0, 电流: 0 } }).电流, undefined);
});

test("battery preserves PL0 positive and PL1 negative with internal resistance or a removed cell", () => {
  for (const [properties, broken, voltage, ohms] of [
    [{}, false, 1.5, 0.5], [{ 电压: 3, 内阻: 2 }, false, 3, 2], [{ 内阻: 0 }, false, 1.5, 1e-9],
    [{ 拔出: 1 }, false, 0, 1e8], [{ 电压: 9 }, true, 0, 1e8],
  ]) {
    const { props, check, links } = fixture(part("Battery Source", properties, broken));
    assert.deepEqual(props("DC"), { 电压: voltage });
    assert.equal(props("DCR").电阻, ohms);
    check(0, "DCR", 1); check(1, "DC", 1);
    assert.deepEqual(links, [["DC", 0, "DCR", 0]]);
  }
  const cell = part("Battery Source");
  const stats = read(cell, { DC: { 电压: 1.5, 电流: -0.25 } });
  assert.equal(stats.电流, 0.25);
  assert.equal(stats.功率, 0.375);
  assert.equal(read(cell, { DC: { 电压: 1.5, 电流: 0.25 } }).功率, -0.375);
});

test("current source injects through its series resistor into PL0 and subtracts the internal loss", () => {
  const el = part("Current Source");
  const { props, check, links } = fixture(el);
  assert.deepEqual(props("IDC"), { 电流: 0.01 });
  assert.deepEqual(props("IDCR"), { 电阻: 1e9 });
  check(0, "IDCR", 1); check(1, "IDC", 0);
  assert.deepEqual(links, [["IDC", 1, "IDCR", 0]]);
  assert.deepEqual(read(el, { IDC: { 电压: -10000003, 电流: 0 }, IDCR: { 电压: 10000000 } }),
    { 电压: 3, 电流: 0.01, 功率: 0.03 });
  assert.deepEqual(read(el, { IDC: { 电压: -10000003 } }), {});
  el.properties = { 电流: 0.05, 内阻: 1e7 };
  assert.equal(fixture(el).props("IDCR").电阻, 1e7);
  assert.equal(fixture(el).props("IDC").电流, 0.05);
});

test("capacitor has a series loss and parallel leak, while inductor voltage includes copper loss", () => {
  const cap = part("Basic Capacitor");
  const c = fixture(cap);
  assert.equal(c.props("C").电容, 1e-6);
  assert.equal(c.props("RS").电阻, 5);
  assert.equal(c.props("RP").电阻, 1e8);
  assert.deepEqual(c.links, [["C", 1, "RS", 0], ["C", 0, "RP", 0], ["RS", 1, "RP", 1]]);
  assert.deepEqual(read(cap, { C: { 电压: 2, 电流: 0 }, RS: { 电压: 0.5 } }), { 电压: 2, 电流: 0.1, 功率: 0.2 });
  const coil = part("Basic Inductor");
  const l = fixture(coil);
  assert.equal(l.props("L").电感, 0.05);
  assert.equal(l.props("RS").电阻, 1);
  assert.deepEqual(l.links, [["L", 1, "RS", 0]]);
  assert.deepEqual(read(coil, { L: { 电压: 0.25, 电流: 0.5 }, RS: { 电压: 0.5 } }), { 电压: 0.75, 电流: 0.5, 功率: 0.375 });
  for (const el of [cap, coil]) {
    el.broken = true;
    const broken = fixture(el);
    assert.equal(broken.props("RS").电阻, 1e8);
    if (el === cap) assert.equal(broken.props("RP").电阻, 0.001);
    el.properties.理想模式 = 1;
    const ideal = fixture(el);
    assert.deepEqual(ideal.links, []);
    ideal.check(1, el === cap ? "C" : "L", 1);
  }
});

test("slide rheostat joins PL3 and PL2, retaining both signed drops and effective currents", () => {
  const el = part("Slide Rheostat");
  const { props, check, links } = fixture(el, [0, 1, 2, 3]);
  check(0, "R1", 0); check(1, "R2", 0); check(2, "R2", 1); check(3, "R1", 1);
  assert.deepEqual(links, [["R1", 1, "R2", 1]]);
  assert.equal(props("R1").电阻, 1e-5);
  assert.equal(props("R2").电阻, 10);
  el.properties = { 额定电阻: 20, 滑块位置: 0.25 };
  const stats = read(el, { R1: { 电压: 1, 电流: 0 }, R2: { 电压: -3, 电流: 0 } });
  assert.equal(stats.瞬间电流, 0.2);
  assert.equal(stats.瞬间电流1, -0.2);
  assert.equal(stats.电流1, 0.2);
  near(stats.功率1, 0.6);
  el.broken = true;
  for (const key of ["R1", "R2"]) assert.equal(fixture(el).props(key).电阻, 1e8);
});

test("joystick has separate X and Y wipers, with signed input positions and no stale axis", () => {
  const el = part("Analog Joystick", { 位置X: -0.5, 位置Y: 0.5 });
  const { props, check, links } = fixture(el, [0, 1, 2, 3, 4, 5]);
  check(0, "X1", 0); check(1, "X1", 1); check(2, "X2", 1);
  check(3, "Y1", 0); check(4, "Y1", 1); check(5, "Y2", 1);
  assert.deepEqual(links, [["X1", 1, "X2", 0], ["Y1", 1, "Y2", 0]]);
  assert.deepEqual(["X1", "X2", "Y1", "Y2"].map(key => props(key).电阻), [2500, 7500, 7500, 2500]);
  assert.equal(fixture(part("Analog Joystick")).props("X1").电阻, 5000);
  assert.equal(fixture(el, [0, 2]).model("Y1"), undefined);
  assert.deepEqual(read(el, { X1: { 电压: 2.5 }, Y1: { 电压: -7.5 } }), {
    位置X: -0.5, 电压X: 2.5, 电流X: 0.001, 位置Y: 0.5, 电压Y: -7.5, 电流Y: -0.001,
  });
  assert.equal(read(el, { X1: { 电压: 0 } }).电流Y, undefined);
});

test("fuse integrity overrides legacy resistance and switch fields; resistance box honors its setting", () => {
  for (const [el, ohms] of [
    [part("Fuse Component", { 开关: 0, 电阻: 100 }), 0.5], [part("Fuse Component", { 开关: 1 }, true), 1e9],
    [part("Resistance Box"), 10], [part("Resistance Box", { 电阻: 47 }), 47], [part("Resistance Box", {}, true), 1e9],
  ]) {
    assert.equal(fixture(el).props("R").电阻, ohms);
    assert.equal(read(el, { R: { 电压: -1, 电流: 0 } }).瞬间电流, -1 / ohms);
  }
});

test("primitive defaults and Unity MOS aliases go to PE without a second terminal permutation", () => {
  const adapt = (model, properties) => {
    const el = part(model, properties);
    const wires = [{ source: el.id, sourcePin: 1, target: "load", targetPin: 2 }];
    const result = expandAnalog([el], wires);
    assert.deepEqual(result.wires, wires);
    assert.equal(result.elements[0].id, el.id);
    return result.elements[0].properties;
  };
  assert.deepEqual(adapt("Mutual Inductor"), { 电感1: 4, 电感2: 1, 耦合系数: 1 });
  assert.equal(adapt("Mutual Inductor", { 耦合系数: 0 }).耦合系数, 0);
  assert.deepEqual(adapt("Transformer"), { 输入电压: 3, 输出电压: 36 });
  assert.equal(adapt("Transformer", { 输出电压: 0 }).输出电压, 36);
  assert.equal(adapt("Resistor").电阻, 10);
  assert.equal(adapt("Transistor", { 放大系数: 50 }).BetaF, 50);
  for (const model of ["N-MOSFET", "P-MOSFET"]) {
    assert.deepEqual(adapt(model), { Kp: 0.027, lambda: 0, Vth: 1.5 });
    const saved = adapt(model, { 放大系数: 0.03, 阈值电压: 2, lambda: 0.01 });
    assert.deepEqual([saved.Kp, saved.Vth, saved.lambda], [0.03, 2, 0.01]);
    assert.equal(adapt(model, { Kp: 0.001, 放大系数: 0.03 }).Kp, 0.001);
  }
});

test("meter and LED ideal sources are created after analog adaptation", () => {
  const meter = { ...part("Multimeter", { 状态: 8 }), id: "mm" };
  const led = { ...part("Light-Emitting Diode"), id: "led" };
  const wires = [0, 1].map(pin => ({ source: meter.id, sourcePin: pin, target: led.id, targetPin: pin }));
  const analog = expandAnalog([meter, led], wires);
  assert.deepEqual(analog, { elements: [meter, led], wires });
  const meters = expandMeters(analog.elements, analog.wires);
  const lights = expandLights(meters.elements, meters.wires);
  const sources = lights.elements.filter(el => el.modelId === "Battery Source");
  assert.deepEqual(sources.map(el => el.id), ["mm::SRC", "led::V1"]);
  assert.equal(sources[0].properties.电压, -15);
  assert.ok(sources.every(el => el.properties.内阻 === undefined));
  for (const el of [meter, led]) assert.deepEqual(read(el, { R: { 电压: 3 } }), {});
});
