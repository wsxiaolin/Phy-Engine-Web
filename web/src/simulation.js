import { DIGITAL_CIRCUIT_MODELS, Experiment } from "./state.js";
import { isSupported } from "./catalog.js";
import { attachLevelProbes, logicLevel, readLevelProbes } from "./level-probes.js";
import { adaptBytes, byteStatistics } from "./byte-adapter.js";
import { adaptTerminals } from "./terminal-adapter.js";
import { adaptChips } from "./chip-adapter.js";
import { expandAnalog, updateAnalogStatistics } from "./analog-circuit.js";
import { expandMeters, METER_MODELS, meterStatistics } from "./meters.js";
import { expandLights, updateLightStatistics } from "./light-circuit.js";
import { expandDemos, updateDemoStatistics } from "./demo-circuit.js";

export function clearSimulationStatistics(elements) {
  for (const el of elements) {
    // The saved ambient light snapshot is an input to the photoresistor.
    const lux = el.statistics?.环境亮度;
    el.statistics = el.modelId === "Photoresistor" && Number.isFinite(lux) ? { 环境亮度: lux } : {};
  }
}

// Count distinct external terminals separately from the solver's internal
// connections. A probe, a range resistor or a reference cannot close a lead.
function wiredPins(wires) {
  const pins = new Map();
  function add(id, pin) {
    if (!pins.has(id)) pins.set(id, Object.create(null));
    const counts = pins.get(id);
    counts[pin] = (counts[pin] || 0) + 1;
  }
  for (const w of wires) {
    add(w.source, w.sourcePin);
    add(w.target, w.targetPin);
  }
  return pins;
}

// After remapping, comparator pins 0 and 1 are analog inputs and 2 is its
// digital output. A wire chain containing any digital terminal is off limits.
function addReference(sub, solverPins, originals) {
  const parents = new Map();
  function root(pin) {
    while (parents.has(pin)) {
      const next = parents.get(pin);
      if (parents.has(next)) parents.set(pin, parents.get(next));
      pin = next;
    }
    return pin;
  }
  for (const w of sub.wires) {
    const a = root(`${w.source}:${w.sourcePin}`);
    const b = root(`${w.target}:${w.targetPin}`);
    if (a !== b) parents.set(a, b);
  }
  const digital = new Set();
  for (const el of sub.elements) {
    if (el.modelId === "Comparator") digital.add(root(`${el.id}:2`));
    if (!DIGITAL_CIRCUIT_MODELS.has(el.modelId)) continue;
    for (const pin of Object.keys(solverPins.get(el.id) || {})) digital.add(root(`${el.id}:${pin}`));
  }

  // Prefer the negative terminal of a real supply. The series voltage sources
  // inside lights and meters are last resorts. Never ground an unused pin.
  let host;
  const ids = new Set();
  for (const el of sub.elements) {
    ids.add(el.id);
    if (DIGITAL_CIRCUIT_MODELS.has(el.modelId) || el.modelId === "Comparator") continue;
    const owner = originals.get(el.id) ?? originals.get(el.id.slice(0, el.id.lastIndexOf("::")));
    const supply = owner?.modelId === "Battery Source" || owner?.modelId === "Student Source";
    const voltageSource = el.modelId === "Battery Source" || el.modelId === "Student Source";
    for (const key of Object.keys(solverPins.get(el.id) || {})) {
      if (digital.has(root(`${el.id}:${key}`))) continue;
      const pin = Number(key);
      const rank = supply && voltageSource && pin === 1 ? 0 : originals.has(el.id) ? 1 : voltageSource ? 3 : 2;
      if (!host || rank < host.rank) host = { id: el.id, pin, rank };
    }
  }
  if (!host) return false;
  let id = "__ground__";
  while (ids.has(id) || originals.has(id)) id += "_";
  sub.elements.push({ id, modelId: "Ground Component", label: "Ground", position: { x: 0, y: -10, z: 0 },
    rotY: 0, properties: {}, statistics: {}, broken: false });
  sub.wires.push({ source: id, sourcePin: 0, target: host.id, targetPin: host.pin, colorName: "黑色导线" });
  return true;
}

export function simulationInput(experiment, chipSpec) {
  const supported = experiment.elements.filter(el => isSupported(el.modelId));
  const ids = new Set(supported.map(el => el.id));
  const wires = experiment.wires.filter(w => ids.has(w.source) && ids.has(w.target));
  if (!wires.length) return null;
  const external = wiredPins(wires);
  const elements = supported.filter(el => external.has(el.id));
  const originals = new Map(elements.map(el => [el.id, el]));
  const sub = Object.assign(new Experiment(), structuredClone({ elements, wires }));
  for (const el of sub.elements) {
    // PL merges write-back into the input document. Do not seed output fields.
    el.properties ??= {};
    if (el.modelId === "Logic Output") delete el.properties.状态;
    if (el.modelId === "Logic Input") el.properties.开关 ??= 0;
  }
  const probes = attachLevelProbes(sub, chipSpec);
  for (const adapt of [adaptBytes, adaptTerminals, adaptChips, expandAnalog, expandMeters, expandLights, expandDemos]) {
    const { elements, wires } = adapt(sub.elements, sub.wires);
    sub.elements = elements;
    sub.wires = wires;
  }
  if (!sub.elements.length || !sub.wires.length) return null;
  const solverPins = wiredPins(sub.wires);
  const digitalOnly = sub.elements.every(el => DIGITAL_CIRCUIT_MODELS.has(el.modelId));
  if (!digitalOnly && !sub.elements.some(el => el.modelId === "Ground Component") && !addReference(sub, solverPins, originals)) {
    return { error: "无法安全选择模拟接地点：请给模拟支路添加独立接地，避免短接数字总线" };
  }
  // Preserve the open-cell equivalent for saves with a removable battery.
  for (const el of sub.elements) {
    if (el.modelId !== "Battery Source" || Number(el.properties.拔出) !== 1) continue;
    el.modelId = "Resistor";
    el.properties = { 电阻: 1e8 };
  }
  return { sub, digitalOnly, originals, external, solverPins, probes };
}

function readMeter(el, readings, pins, onBreak) {
  if (!readings) return;
  if (el.modelId === "Multimeter" && (!pins[0] || !pins[1])) return;
  const energy = el.modelId === "Electricity Meter";
  if (energy) {
    // The voltage winding spans the two rails (0/2 and 1/3). An open
    // current winding must not suppress a valid voltage, or vice versa.
    if (!(pins[0] || pins[2]) || !(pins[1] || pins[3]) || !Number.isFinite(readings.RV?.电压)) delete readings.RV;
    if (!Number.isFinite(readings.RC?.电压)) delete readings.RC;
    if (!readings.RV && !readings.RC) return;
  } else if (!Number.isFinite(readings.R1?.电压)) {
    // A current range can still supply a series branch current when the
    // shunt drop is unavailable. Do not turn it into a zero-volt sample.
    const current = readings.SRC?.电流;
    if (el.modelId === "Multimeter" && Number.isFinite(current)) {
      el.statistics = { 瞬间电流: current, 电流: Math.abs(current) };
    }
    return;
  }
  // Check the actual winding, not a common external pin number. For example,
  // a real ammeter also has a path through R1 between the two range sockets.
  const result = meterStatistics(energy ? { ...el, properties: { ...el.properties } } : el, readings, pins, 0);
  if (!result) return;
  if (energy) {
    if (!readings.RV) delete result.statistics.电压;
    if (!readings.RC) delete result.statistics.电流;
    if (!readings.RV || !readings.RC) delete result.statistics.功率;
  }
  el.statistics = result.statistics;
  if (result.broken && !el.broken) {
    el.broken = true;
    onBreak(el);
  }
}

export function readSimulation({ originals, external, solverPins, probes }, results, onBreak) {
  const subU = new Map();
  for (const result of results) {
    const id = result.Identifier;
    if (probes.has(id)) continue;
    const el = originals.get(id);
    const stats = result.Statistics || {};
    if (el?.modelId === "Logic Output") {
      const level = logicLevel(result);
      if (level !== undefined) el.statistics.状态 = level;
      continue;
    }
    if (el?.modelId === "8bit Input" || el?.modelId === "8bit Display") {
      // An absent display sample must not look like eight driven low pins.
      if (el.modelId === "8bit Display" && !Number.isFinite(stats.十进制)
          && !Object.keys(stats).some(key => /^[0-7]$/.test(key) && Number.isFinite(stats[key]))) continue;
      el.statistics = byteStatistics(el, stats);
      continue;
    }
    // The PL bridge reports the first two pin voltages even on a digital
    // part, and substitutes zero for missing pins. Neither is a measurement.
    if (el && (DIGITAL_CIRCUIT_MODELS.has(el.modelId) || el.modelId === "Comparator")) continue;
    const pins = solverPins.get(id);
    if (!pins?.[0] || !pins[1]) continue;
    if (el) {
      if (!Number.isFinite(stats.电压)) continue;
      el.statistics = stats;
      const r = Number(el.properties?.电阻);
      if (r > 0) {
        // The engine only supplies branch currents for sources and inductors.
        el.statistics.电流 = +(stats.电压 / r).toFixed(6);
        el.statistics.功率 = +(stats.电压 ** 2 / r).toFixed(6);
      }
      continue;
    }
    const index = id.lastIndexOf("::");
    if (index < 0) continue;
    const owner = id.slice(0, index);
    if (!originals.has(owner)) continue;
    const reading = {};
    if (Number.isFinite(stats.电压)) reading.电压 = stats.电压;
    if (Number.isFinite(stats.电流)) reading.电流 = stats.电流;
    if (reading.电压 === undefined && reading.电流 === undefined) continue;
    if (!subU.has(owner)) subU.set(owner, Object.create(null));
    subU.get(owner)[id.slice(index + 2)] = reading;
  }
  // Some adapters replace the owner entirely. Probe IDs are deliberately
  // resolved against the original elements, not the solver's result IDs.
  readLevelProbes(probes, originals, results);
  for (const el of originals.values()) {
    const pins = external.get(el.id);
    if (Object.keys(pins).length < 2) continue;
    updateAnalogStatistics(el, subU);
    updateLightStatistics(el, subU);
    updateDemoStatistics(el, subU);
    if (METER_MODELS.has(el.modelId)) readMeter(el, subU.get(el.id), pins, onBreak);
  }
}
