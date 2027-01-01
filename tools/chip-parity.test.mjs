import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isSupported } from '../web/src/catalog.js';
import { adaptChips } from '../web/src/chip-adapter.js';
import { chipBoardPins, placementRotation } from '../web/src/logic-chip-layout.js';
import { Experiment } from '../web/src/state.js';

const asset = name => JSON.parse(readFileSync(new URL(`../build/assets/${name}.json`, import.meta.url), 'utf8'));
const chips = asset('chips');
const catalog = asset('catalog');

// SetupPins order is the saved wire index. ChipComponent.OnPoolCreating uses the
// first column count for placement, which is not an electrical role on the 555.
const boards = {
  'Half Adder': [2, 'S C A B'],
  'Full Adder': [2, 'S C A B Cin'],
  'Half Subtractor': [2, 'D B X Y'],
  'Full Subtractor': [2, 'Di Ci+1 Ai Bi Ci'],
  'D Flipflop': [2, 'Q -Q D CLK'],
  'JK Flipflop': [2, 'Q -Q J CLK K'],
  'T Flipflop': [2, 'Q -Q D CLK'],
  'Real-T Flipflop': [2, 'Q -Q D CLK'],
  Counter: [4, 'O1 O2 O3 O4 CLK R'],
  'Random Generator': [4, 'O1 O2 O3 O4 CLK R'],
  Multiplier: [4, 'O1 O2 O3 O4 A1 A2 B1 B2'],
  Comparator: [1, 'Out I1 I2'],
  '555 Timer': [4, 'V+ Dis Thr Ctrl Trig Out Reset Ground'],
};

for (const [modelId, [split, labels]] of Object.entries(boards)) {
  test(`${modelId}: saved pin order, electrical roles and local socket positions`, () => {
    const names = labels.split(' ');
    const indices = names.map((_, i) => i);
    const outputs = modelId === '555 Timer' ? [5] : indices.slice(0, split);
    assert.deepEqual(catalog.find(e => e.ModelID === modelId)?.pins, []);
    assert.deepEqual(chips[modelId]?.pins, names);
    assert.deepEqual(chips[modelId].outputs, outputs);
    assert.deepEqual(chips[modelId].inputs, indices.filter(i => !outputs.includes(i)));
    assert.equal(isSupported(modelId), modelId !== '555 Timer');
    assert.equal(placementRotation(modelId), 0);
    const pins = chipBoardPins(modelId, chips[modelId]);
    assert.deepEqual(pins.map(pin => pin.name), names);
    for (const i of indices) {
      const positive = i < split;
      const row = positive ? i : i - split;
      const count = positive ? split : names.length - split;
      const z = count === 1 ? 0 : -0.07 + 0.14 * row / (count - 1);
      const [x, y, actualZ] = pins[i].position;
      assert.equal(pins[i].isPositive, positive, names[i]);
      assert.equal(x, positive ? -0.065 : 0.065, names[i]);
      assert.equal(y, 0.02, names[i]);
      assert.ok(Math.abs(actualZ - z) < 1e-7, `${names[i]}: expected z=${z}, got ${actualZ}`);
    }
  });
}

test('Schmitt uses authored sockets: positive pin 0 is the input, pin 1 is the output', () => {
  const pins = catalog.find(e => e.ModelID === 'Schmitt Trigger').pins;
  assert.deepEqual(pins.map(p => [p.name, p.isPositive]), [['Pin 1', true], ['Pin 2', false]]);
  assert.deepEqual(chips['Schmitt Trigger'].inputs, [0]);
  assert.deepEqual(chips['Schmitt Trigger'].outputs, [1]);
  const sockets = chipBoardPins('Schmitt Trigger', chips['Schmitt Trigger']);
  assert.deepEqual(sockets.map(p => [p.name, p.isPositive, p.position[0], p.position[2]]), [
    ['i', true, 0.06, 0], ['o', false, -0.06, 0],
  ]);
});

function add(exp, modelId, identifier, properties = {}) {
  exp.addElement({ modelId, identifier, label: identifier, position: { x: 0, y: 0, z: 0 }, properties });
}

// Exercise the same shallow simulation copy as App, including shared property objects.
function adapt(exp) {
  const doc = exp.toPlsave();
  const loaded = Experiment.fromPlsave(doc);
  const copy = item => ({ ...item });
  const result = adaptChips(loaded.elements.map(copy), loaded.wires.map(copy));
  assert.deepEqual(JSON.parse(loaded.toPlsave().Experiment.StatusSave), JSON.parse(doc.Experiment.StatusSave));
  return result;
}

function probes(modelId, pins, properties = {}, reverse = false) {
  const exp = new Experiment();
  add(exp, modelId, 'chip', properties);
  for (const pin of pins) {
    const id = `probe${pin}`;
    const output = chips[modelId].outputs.includes(pin);
    add(exp, output ? 'Logic Output' : 'Logic Input', id, output ? {} : { 开关: 0 });
    if (output !== reverse) exp.addWire('chip', pin, id, 0, '红色导线');
    else exp.addWire(id, 0, 'chip', pin, '绿色导线');
  }
  return adapt(exp);
}

function peer(graph, id, pin = 0) {
  const ends = [];
  for (const w of graph.wires) {
    if (w.source === id && w.sourcePin === pin) ends.push([w.target, w.targetPin]);
    if (w.target === id && w.targetPin === pin) ends.push([w.source, w.sourcePin]);
  }
  assert.equal(ends.length, 1, `Expected one connection at ${id}:${pin}`);
  return ends[0];
}

// pe_sim.h accepts B,A or B,carry-in,A for arithmetic macros. MUL2 takes raw
// a0,a1,b0,b1,p0,p1,p2,p3. The PL operand and product labels start at the MSB.
for (const [modelId, mapping] of Object.entries({
  'Half Adder': [0, 1, 3, 2],
  'Full Adder': [0, 1, 4, 2, 3],
  'Half Subtractor': [0, 1, 3, 2],
  'Full Subtractor': [0, 1, 4, 2, 3],
  'D Flipflop': [0, 1, 2, 3],
  Multiplier: [7, 6, 5, 4, 1, 0, 3, 2],
  Comparator: [2, 0, 1],
  'Schmitt Trigger': [0, 1],
})) {
  test(`${modelId}: translate both wire directions to the engine wrapper`, () => {
    for (const reverse of [false, true]) {
      const graph = probes(modelId, mapping.keys(), {}, reverse);
      assert.equal(graph.elements.find(e => e.id === 'chip')?.modelId, modelId);
      mapping.forEach((enginePin, i) => assert.deepEqual(peer(graph, `probe${i}`), ['chip', enginePin]));
    }
  });
}

test('a subtractor feeding a multiplier translates both ends, including fan-out', () => {
  const exp = new Experiment();
  add(exp, 'Multiplier', 'mul');
  add(exp, 'Full Subtractor', 'sub');
  exp.addWire('sub', 1, 'mul', 4, '黄色导线');
  exp.addWire('mul', 7, 'sub', 1, '蓝色导线');
  exp.addWire('mul', 3, 'sub', 2, '红色导线');
  const graph = adapt(exp);
  assert.deepEqual(peer(graph, 'mul', 1), ['sub', 1]);
  assert.deepEqual(peer(graph, 'mul', 2), ['sub', 1]);
  assert.deepEqual(peer(graph, 'mul', 4), ['sub', 4]);
});

test('Comparator uses PL output levels, accepts old saves and keeps defaults out of the document', () => {
  for (const [props, levels] of [
    [{}, [0, 3]],
    [{ Ll: 0.25, Hl: 2.5 }, [0.25, 2.5]],
    [{ 低电平: 0, 高电平: 4.5, Ll: 1, Hl: 2 }, [0, 4.5]],
  ]) {
    const graph = probes('Comparator', [0, 1, 2], props);
    const { Ll, Hl } = graph.elements.find(e => e.id === 'chip').properties;
    assert.deepEqual([Ll, Hl], levels);
  }
});

test('Counter exposes the native outputs directly only when reset is open', () => {
  const direct = probes('Counter', [0, 1, 2, 3, 4]);
  for (let i = 0; i < 5; i++) assert.deepEqual(peer(direct, `probe${i}`), ['chip', i]);
});

test('Counter samples R on CLK, captures the reset base on the falling edge and masks C - B', () => {
  for (const reverse of [false, true]) {
    const graph = probes('Counter', [0, 1, 2, 3, 4, 5], {}, reverse);
    const type = id => graph.elements.find(e => e.id === id)?.modelId;
    const [count, clk] = peer(graph, 'probe4');
    assert.deepEqual([type(count), clk], ['Counter', 4]);
    assert.equal(graph.elements.filter(e => e.modelId === 'Counter').length, 1);
    assert.equal(graph.elements.filter(e => e.modelId === 'D Flipflop').length, 5);
    assert.ok(!graph.wires.some(w => (w.source === count && w.sourcePin === 5) ||
      (w.target === count && w.targetPin === 5)), 'R must not drive PE enable');
    const [reset, d] = peer(graph, 'probe5');
    assert.deepEqual([type(reset), d], ['D Flipflop', 2]);
    assert.deepEqual(peer(graph, reset, 2), ['probe5', 0]);
    assert.deepEqual(peer(graph, reset, 3), [count, 4]);

    const bases = new Set();
    let capture, borrow;
    for (let i = 3; i >= 0; i--) {
      const [mask, out] = peer(graph, `probe${i}`);
      assert.deepEqual([type(mask), out], ['Nimp Gate', 2]);
      assert.deepEqual(peer(graph, mask, 1), [reset, 0]);
      const [sub, diff] = peer(graph, mask, 0);
      assert.deepEqual([type(sub), diff], [i === 3 ? 'Half Subtractor' : 'Full Subtractor', 0]);
      assert.deepEqual(peer(graph, sub, i === 3 ? 3 : 4), [count, i]);
      if (borrow) assert.deepEqual(peer(graph, sub, 3), borrow);
      borrow = [sub, 1];

      const [base, q] = peer(graph, sub, 2);
      assert.deepEqual([type(base), q], ['D Flipflop', 0]);
      assert.deepEqual(peer(graph, base, 2), [count, i]);
      bases.add(base);
      const [gate, clockOut] = peer(graph, base, 3);
      capture ??= gate;
      assert.deepEqual([gate, clockOut], [capture, 2]);
    }
    assert.equal(bases.size, 4);
    assert.equal(type(capture), 'Nimp Gate');
    assert.deepEqual(peer(graph, capture, 0), [reset, 0]);
    assert.deepEqual(peer(graph, capture, 1), [count, 4]);
    const [sink, pin] = peer(graph, ...borrow);
    assert.deepEqual([type(sink), pin], ['Logic Output', 0]);
  }
});

test('Random Generator samples reset with the data and keeps a stable solver topology', () => {
  const build = () => probes('Random Generator', [0, 1, 2, 3, 4, 5], {}, true);
  const graph = build();
  const topology = g => [g.elements.map(e => [e.id, e.modelId]), g.wires];
  assert.deepEqual(topology(graph), topology(build()));
  const type = id => graph.elements.find(e => e.id === id)?.modelId;
  const [reset, d] = peer(graph, 'probe5');
  assert.deepEqual([type(reset), d], ['D Flipflop', 2]);
  const sources = new Set();
  for (let i = 0; i < 4; i++) {
    const [mask, output] = peer(graph, `probe${i}`);
    assert.deepEqual([type(mask), output], ['Nimp Gate', 2]);
    assert.deepEqual(peer(graph, mask, 1), [reset, 0]);
    const [bit, q] = peer(graph, mask, 0);
    assert.deepEqual([type(bit), q], ['D Flipflop', 0]);
    const [source] = peer(graph, bit, 2);
    assert.equal(type(source), 'Logic Input');
    sources.add(source);
  }
  assert.equal(sources.size, 4);
});

for (const modelId of ['JK Flipflop', 'T Flipflop', 'Real-T Flipflop']) {
  test(`${modelId}: the inverted output alone still drives a load`, () => {
    const jk = modelId === 'JK Flipflop';
    const graph = probes(modelId, jk ? [1, 2, 3, 4] : [1, 2, 3]);
    const chip = graph.elements.find(e => e.id === 'chip');
    assert.equal(chip.modelId, jk ? 'JK Flipflop' : 'T Flipflop');
    const [inv, out] = peer(graph, 'probe1');
    assert.equal(graph.elements.find(e => e.id === inv)?.modelId, 'No Gate');
    assert.equal(out, 1);
    assert.deepEqual(peer(graph, inv, 0), ['chip', jk ? 3 : 2]);
    assert.deepEqual(peer(graph, 'probe3'), ['chip', jk ? 2 : 1]);
    if (jk) assert.deepEqual(peer(graph, 'probe4'), ['chip', 1]);
    if (modelId === 'T Flipflop') {
      // T prime toggles even when the external D terminal is held low.
      const [id, pin] = peer(graph, 'chip', 0);
      const high = graph.elements.find(e => e.id === id);
      assert.notEqual(id, 'probe2');
      assert.deepEqual([high.modelId, high.properties.开关, pin], ['Logic Input', 1, 0]);
    } else {
      assert.deepEqual(peer(graph, 'probe2'), ['chip', 0]);
    }
  });
}
