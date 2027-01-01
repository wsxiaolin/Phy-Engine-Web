// Run with: node --test --test-concurrency=1 tools/simulation-wasm.test.mjs
// Real PL bridge and frontend adapters; no dev server or Vite build required.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { Experiment, defaultProps } from '../web/src/state.js';
import { clearSimulationStatistics, simulationInput, readSimulation } from '../web/src/simulation.js';

const file = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const chips = JSON.parse(file('../build/assets/chips.json'));
const wasm = process.env.WASM_DIR ? pathToFileURL(resolve(process.env.WASM_DIR) + '/') : new URL('../build/wasm/', import.meta.url);
const { default: create } = await import(new URL('phy_engine.js', wasm));
// Only replace the browser bootstrap: embed-bridge reads window at import time,
// and Vite's import.meta.env is unavailable under Node. Keep Engine intact.
const source = file('../web/src/engine.js').replace(/^import .*"\.\/embed-bridge\.js";$/m, '');
const { Engine, inject } = await import('data:text/javascript;base64,' + Buffer.from(
  source + '\nexport function inject(m) { Module = m; }\n//# sourceURL=engine-under-test.mjs\n').toString('base64'));
inject(await create({ wasmBinary: readFileSync(new URL('phy_engine.wasm', wasm)) }));

class TrackedEngine extends Engine {
  builds = 0;
  build() { this.builds++; return super.build(); }
}

const unpack = root => {
  const status = (root.Experiment || root).StatusSave;
  return typeof status === 'string' ? JSON.parse(status) : status;
};
function topology(experiment) {
  const { Elements, Wires } = unpack(experiment.toPlsave());
  return [Elements.map(({ Identifier, ModelID, Properties }) => [Identifier, ModelID, Properties]), Wires];
}

function circuit(t, document = new Experiment()) {
  const engine = new TrackedEngine();
  t.after(() => engine.destroy());
  function add(id, modelId, properties = {}) {
    return document.addElement({ identifier: id, modelId, label: id, position: { x: 0, y: 0, z: 0 },
      properties: { ...defaultProps(modelId), ...properties } });
  }
  const wire = (s, a, d, b) => document.addWire(s, a, d, b);
  function tick(digitalOnly, word) {
    const before = topology(document);
    clearSimulationStatistics(document.elements);
    // Only control the input word; let the actual WASM registers sample it.
    const random = Math.random;
    let input, results;
    try {
      if (word !== undefined) Math.random = () => (word + 0.25) / 16;
      input = simulationInput(document, id => chips[id]);
    } finally { Math.random = random; }
    if (!input) {
      assert.equal(document.wires.length, 0);
      engine.destroy();
    } else {
      assert.ifError(input.error);
      assert.equal(input.digitalOnly, digitalOnly);
      engine.prepare(input.sub, input.digitalOnly, document);
      engine.digitalClk(); // One call, just like App.simulate. Never clock to convergence here.
      engine.writeBack();
      results = unpack(JSON.parse(engine.dump())).Elements;
      readSimulation(input, results, el => assert.fail(`broke ${el.id}`));
    }
    assert.deepEqual(topology(document), before, 'solver-only nodes or remapped pins leaked into the save');
    return results;
  }
  return { document, engine, add, wire, tick };
}

function checkChip(t, model, rows) {
  const { add, wire, tick, engine } = circuit(t);
  const chip = add('u', model);
  const inputs = rows[0][0].map((_, i) => {
    const src = add(`i${i}`, 'Logic Input');
    wire(src.id, 0, chip.id, chips[model].inputs[i]);
    return src;
  });
  const outputs = chips[model].outputs.map(pin => {
    const dst = add(`o${pin}`, 'Logic Output');
    wire(chip.id, pin, dst.id, 0);
    return dst;
  });
  const actual = [], expected = [];
  for (const [values, bits, word] of rows) {
    inputs.forEach((src, i) => { src.properties.开关 = values[i]; });
    tick(true, word);
    const levels = outputs.map(dst => dst.statistics.状态);
    const probes = chips[model].outputs.map(pin => chip.statistics[pin]);
    actual.push([levels, probes, chip.statistics.状态]);
    expected.push([bits, bits, bits[0]]);
  }
  const fmt = bits => bits.map(value => value ?? '?').join('');
  console.log(t.name, 'builds:', engine.builds, 'input[:word]→output/expected', rows.map(([v, b, w], i) =>
    `${fmt(v)}${w === undefined ? '' : ':' + w}→${fmt(actual[i][0])}/${fmt(b)}`).join(' '));
  assert.equal(engine.builds, 1, 'changed live inputs reset sequential state');
  assert.deepEqual(actual, expected, 'WASM outputs, chip probes and primary level');
}

const bits = (n, width) => Array.from({ length: width }, (_, i) => (n >> (width - i - 1)) & 1);
const q = value => [value, 1 - value];
for (const model of ['Half Adder', 'Full Adder', 'Half Subtractor', 'Full Subtractor', 'Multiplier']) {
  test(`PL ${model} all input combinations`, t => {
    const width = chips[model].inputs.length;
    const rows = Array.from({ length: 1 << width }, (_, n) => {
      const v = bits(n, width);
      if (model === 'Multiplier') return [v, bits((n >> 2) * (n & 3), 4)];
      const [a, b, carry = 0] = v;
      const result = a + (model.endsWith('Adder') ? 1 : -1) * (b + carry);
      return [v, [result & 1, (result >> 1) & 1]];
    });
    checkChip(t, model, rows);
  });
}

// Each row changes all inputs together, not one simulation per property.
for (const [model, trace] of [
  ['D Flipflop', ['111', '011', '001', '010', '110', '100', '111']],
  ['JK Flipflop', ['1101', '0111', '0011', '0110', '1000', '1101', '1011', '1110', '0000', '0100']],
  ['T Flipflop', ['011', '111', '101', '110', '000', '011']],
  ['Real-T Flipflop', ['111', '111', '001', '011', '111', '101', '110']],
]) {
  test(`PL ${model} initial high, hold, falling and rising edges`, t => {
    checkChip(t, model, trace.map(row => [[...row.slice(0, -1)].map(Number), q(Number(row.at(-1)))]));
  });
}

for (const reset of [false, true]) {
  test(`PL Counter ${reset ? 'wired R' : 'floating R'} first high, hold, carry and wrap`, t => {
    const row = (clk, n, r = 0) => [reset ? [clk, r] : [clk], bits(n, 4)];
    const rows = [row(1, 1), row(1, 1, 1), row(0, 1)];
    for (let n = 2; n <= 17; n++) rows.push(row(1, n), row(0, n));
    if (reset) {
      rows.push(row(1, 0, 1), row(1, 0), row(0, 0), row(1, 1));
      // Reset next at 5 rather than at 1. A high reset on successive
      // rising edges must keep zero even if CLK falls between them.
      for (let n = 2; n <= 5; n++) rows.push(row(0, n - 1), row(1, n));
      rows.push(row(0, 5), row(1, 0, 1), row(0, 0, 1), row(1, 0, 1));
      for (let n = 1; n <= 17; n++) rows.push(row(0, n - 1), row(1, n));
    }
    checkChip(t, 'Counter', rows);
  });
  test(`PL Random Generator ${reset ? 'wired R' : 'floating R'} samples just on rising edges`, t => {
    const rows = [[1, 0, 9, 9], [1, 1, 3, 9], [0, 0, 2, 9], [1, 1, 7, reset ? 0 : 7],
      [1, 0, 8, reset ? 0 : 7], [0, 0, 4, reset ? 0 : 7], [1, 0, 6, 6]];
    checkChip(t, 'Random Generator', rows.map(([clk, r, word, value]) =>
      [reset ? [clk, r] : [clk], bits(value, 4), word]));
  });
}

test('PL Counter wired R, low start then simultaneous reset and CLK edges', t => {
  checkChip(t, 'Counter', [[0, 0, 0], [1, 0, 1], [0, 0, 1], [1, 1, 0], [1, 0, 0], [0, 0, 0], [1, 0, 1]]
    .map(([clk, r, n]) => [[clk, r], bits(n, 4)]));
});

function assertByte(el, n) {
  const stats = Object.fromEntries(bits(n, 8).reverse().map((value, pin) => [pin, value]));
  if (el.modelId === '8bit Display') stats.十进制 = n;
  assert.deepEqual(el.statistics, stats);
}

test('PL byte boards: live updates, crossed single wires and open leads', t => {
  const { document, engine, add, wire, tick } = circuit(t);
  const src = add('src', '8bit Input');
  const dst = add('dst', '8bit Display');
  for (let i = 0; i < 8; i++) wire(src.id, i, dst.id, i);
  const check = (value, output) => {
    src.properties.十进制 = value;
    tick(true);
    console.log(`byte ${value} → ${dst.statistics.十进制}`, JSON.stringify([src.statistics, dst.statistics]));
    assertByte(src, value);
    assertByte(dst, output);
  };
  for (const value of [1, 128, 0x53]) check(value, value);
  assert.equal(engine.builds, 1);
  document.wires = [];
  wire(src.id, 0, dst.id, 7);
  check(1, 128);
  check(128, 0);
  document.wires = [];
  wire(dst.id, 0, src.id, 7);
  check(128, 1);
  document.wires = [];
  tick(true);
  assert.deepEqual(dst.statistics, {});
  assert.deepEqual(src.statistics, {});
});

function close(actual, expected, tolerance = 1e-6) {
  assert.ok(Number.isFinite(actual) && Math.abs(actual - expected) < tolerance,
    `expected ${expected} ± ${tolerance}, got ${actual}`);
}

for (const legacy of [false, true]) {
  test(`PL DC ${legacy ? 'reloaded 3V, 0Ω, 100Ω' : 'new 1.5V, 0.5Ω, 10Ω'} and open circuit`, t => {
    const doc = legacy ? Experiment.fromPlsave({ StatusSave: JSON.stringify({
      Elements: [
        { Identifier: 'src', ModelID: 'Battery Source', Properties: { 电压: 3, 内阻: 0 } },
        { Identifier: 'load', ModelID: 'Resistor', Properties: { 电阻: 100 } },
      ], Wires: [0, 1].map(pin => ({ Source: 'src', SourcePin: pin, Target: 'load', TargetPin: pin })),
    }) }) : new Experiment();
    const { add, wire, tick } = circuit(t, doc);
    if (!legacy) {
      add('src', 'Battery Source');
      add('load', 'Resistor');
      for (const i of [0, 1]) wire('src', i, 'load', i);
    }
    const src = doc.getElement('src'), load = doc.getElement('load');
    tick(false);
    console.log(t.name, JSON.stringify([src.statistics, load.statistics]));
    const amps = legacy ? 0.03 : 1 / 7;
    close(load.statistics.电流, amps);
    close(load.statistics.电压, legacy ? 3 : 10 / 7);
    close(src.statistics.电流, amps);
    doc.removeWire(doc.wires[1]);
    tick(false);
    assert.deepEqual(load.statistics, {});
    assert.deepEqual(src.statistics, {});
  });
}

for (const props of [{}, { 内阻: 100 }]) {
  test(`PL IDC 10mA, ${props.内阻 ?? 'default'}Ω series, 100Ω load`, t => {
    const { add, wire, tick } = circuit(t);
    const src = add('src', 'Current Source', props);
    const load = add('load', 'Resistor', { 电阻: 100 });
    for (const i of [0, 1]) wire('src', i, 'load', i);
    const results = tick(false);
    const raw = Object.fromEntries(results.filter(el => el.Identifier.startsWith('src::'))
      .map(el => [el.Identifier, el.Statistics]));
    console.log(t.name, JSON.stringify({ raw, source: src.statistics, load: load.statistics }));
    close(load.statistics.电压, 1);
    close(load.statistics.电流, 0.01);
    close(src.statistics.电压, 1);
    close(src.statistics.电流, 0.01);
  });
}

for (const [model, anode, cathode, channel] of [
  ['Light-Emitting Diode', 0, 1, 1], ['Light-Emitting Diode', 1, 0, 0],
  ['Dual Light-Emitting Diode', 0, 1, 1], ['Dual Light-Emitting Diode', 1, 0, 2],
  ['Color Light-Emitting Diode', 0, 3, 1], ['Color Light-Emitting Diode', 1, 3, 2],
  ['Color Light-Emitting Diode', 2, 3, 3], ['Incandescent Lamp', 0, 1, null],
]) {
  test(`PL light ${model} +${anode} -${cathode} and disconnect`, t => {
    const { document, add, wire, tick } = circuit(t);
    const src = add('src', 'Battery Source', { 电压: 3, 内阻: 0 });
    const light = add('light', model);
    wire(src.id, 0, light.id, anode);
    const lead = wire(light.id, cathode, src.id, 1);
    tick(false);
    const s = light.statistics;
    console.log(t.name, JSON.stringify(s));
    if (channel === null) {
      close(s.电压, 3);
      close(s.电流, 0.85 / 3);
      close(s.功率, 0.85);
    } else if (!channel) {
      close(s.电流, 0);
      assert.equal(s.亮度, 0);
    } else {
      assert.ok(s[`电流${channel}`] > 0.002 && s[`电流${channel}`] < 0.004);
      close(s[`亮度${channel}`], s[`电流${channel}`] / 0.01);
      assert.equal(Math.sign(s.电流), model.startsWith('Dual') && channel === 2 ? -1 : 1);
      for (const other of [1, 2, 3]) if (other !== channel) assert.equal(s[`亮度${other}`] ?? 0, 0);
    }
    document.removeWire(lead);
    tick(false);
    assert.deepEqual(light.statistics, {});
  });
}
