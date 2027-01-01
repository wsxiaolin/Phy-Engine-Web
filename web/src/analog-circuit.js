import { switchState } from "./interactions.js";
import { defaultProps } from "./state.js";

function number(value, fallback) {
  const n = typeof value === "string" && value.trim() ? Number(value) : value;
  return Number.isFinite(n) ? n : fallback;
}

function positive(value, fallback) {
  const n = number(value, fallback);
  return n > 0 ? n : fallback;
}

const clamp = (x, low, high) => Math.min(high, Math.max(low, x));

// PE's PL wrapper reads the named properties directly. It already uses PL
// 0/1 for the primary and 2/3 for the secondary. MOS pins are mapped upstream.
function primitive(el) {
  const p = el.properties ?? {};
  const d = defaultProps(el.modelId);
  let props;
  switch (el.modelId) {
    case "Resistor":
      props = { 电阻: el.broken ? 1e9 : positive(p.电阻, d.电阻) };
      break;
    case "Mutual Inductor":
      props = {
        电感1: el.broken ? 1e-7 : positive(p.电感1, d.电感1),
        电感2: positive(p.电感2, d.电感2),
        耦合系数: el.broken ? 1e-7 : clamp(number(p.耦合系数, d.耦合系数), 0, 1),
      };
      break;
    case "Transformer":
      props = { 输入电压: positive(p.输入电压, d.输入电压), 输出电压: positive(p.输出电压, d.输出电压) };
      break;
    case "N-MOSFET":
    case "P-MOSFET":
      props = {
        Kp: el.broken ? 0 : number(p.Kp ?? p.放大系数, d.Kp),
        lambda: number(p.lambda, d.lambda), Vth: number(p.Vth ?? p.阈值电压, d.Vth),
      };
      break;
    case "Transistor":
      props = { BetaF: el.broken ? 0 : number(p.BetaF ?? p.放大系数, d.BetaF) };
      break;
    default: return el;
  }
  return { ...el, properties: { ...p, ...props } };
}

// Use exactly the same branch resistances when recovering current from PE's
// signed voltage samples. Passive elements have no MNA branch current.
function parameters(el) {
  const p = el.properties ?? {};
  const d = defaultProps(el.modelId);
  switch (el.modelId) {
    case "Battery Source": {
      const removed = el.broken || Number(p.拔出) === 1;
      return { dc: removed ? 0 : number(p.电压, d.电压), DCR: removed ? 1e8 : Math.max(1e-9, number(p.内阻, d.内阻)) };
    }
    case "Current Source":
      return { amps: el.broken ? 0 : number(p.电流, d.电流), IDCR: positive(p.内阻, 1e9) };
    case "Student Source": {
      // Evaluate the switch before supplying defaults, including for old DC-only saves.
      const on = !el.broken && switchState({ modelId: el.modelId, properties: p }) === 1;
      return {
        dc: on ? number(p.直流电压 ?? p.电压, d.直流电压) : 0, DCR: 1e-9,
        ac: on ? number(p.交流电压, d.交流电压) * Math.SQRT2 : 0, ACR: 1e-9,
        frequency: positive(p.频率, d.频率), phase: number(p.初始相位, 0),
      };
    }
    case "Basic Capacitor":
    case "Basic Inductor":
      return {
        ideal: Number(p.理想模式) === 1, RS: el.broken ? 1e8 : positive(p.内阻, d.内阻),
        RP: el.broken ? 0.001 : 1e8,
        value: el.modelId === "Basic Capacitor" ? { 电容: positive(p.电容, d.电容) } : { 电感: positive(p.电感, d.电感) },
      };
    case "Slide Rheostat": {
      const rated = positive(p.额定电阻, d.额定电阻);
      const pos = clamp(number(p.滑块位置, d.滑块位置), 0, 1);
      return { R1: el.broken ? 1e8 : Math.max(1e-5, rated * pos), R2: el.broken ? 1e8 : Math.max(1e-5, rated * (1 - pos)) };
    }
    case "Analog Joystick": {
      const rated = positive(p.额定电阻, d.额定电阻);
      const result = {};
      for (const axis of ["X", "Y"]) {
        const position = clamp(number(p[`位置${axis}`], 0), -1, 1);
        const ratio = clamp((position + 1) / 2, 0.0001, 0.9999);
        result[axis] = position;
        result[`${axis}1`] = Math.max(1e-5, rated * ratio);
        result[`${axis}2`] = Math.max(1e-5, rated * (1 - ratio));
      }
      return result;
    }
    case "Fuse Component": return { R: el.broken ? 1e9 : 0.5 };
    case "Resistance Box": return { R: el.broken ? 1e9 : positive(p.电阻, d.电阻) };
  }
}

// Only document parts reach this adapter. Meters and lamps add their own ideal
// voltage sources later, so those sources never acquire a battery resistance.
export function expandAnalog(elements, wires) {
  const out = [], internal = [];
  const terminals = new Map();
  for (const el of elements) {
    const spec = parameters(el);
    if (spec) terminals.set(el.id, { spec, pins: new Map() });
  }
  for (const w of wires) {
    terminals.get(w.source)?.pins.set(Number(w.sourcePin), null);
    terminals.get(w.target)?.pins.set(Number(w.targetPin), null);
  }
  function connect([source, sourcePin], [target, targetPin]) {
    internal.push({ source, sourcePin, target, targetPin, colorName: "黑色导线" });
  }
  for (const el of elements) {
    const network = terminals.get(el.id);
    if (!network) {
      out.push(primitive(el));
      continue;
    }
    const { pins, spec } = network;
    const unwired = !pins.size;
    function child(key, modelId, properties = {}) {
      const id = `${el.id}::${key}`;
      out.push({ ...el, id, modelId, properties, statistics: {}, broken: false });
      return [[id, 0], [id, 1]];
    }
    const resistor = (key) => child(key, "Resistor", { 电阻: spec[key] });
    // Unity places the series resistor on the output lead. PE stamps V(0)-V(1)
    // for VDC/VAC, but IDC draws from pin 0 and injects into pin 1.
    function supply(key, output, common, modelId, properties) {
      if (!unwired && !(pins.has(output) && pins.has(common))) return;
      const source = child(key, modelId, properties);
      const drive = modelId === "Current Source" ? 1 : 0;
      const [start, end] = resistor(`${key}R`);
      connect(source[drive], start);
      pins.set(output, end);
      pins.set(common, source[1 - drive]);
    }
    if (el.modelId === "Current Source") {
      supply("IDC", 0, 1, "Current Source", { 电流: spec.amps });
    } else if (el.modelId === "Student Source" || el.modelId === "Battery Source") {
      supply("DC", 0, 1, "Battery Source", { 电压: spec.dc });
      if (el.modelId === "Student Source") {
        // StudentSource.BuildElements connects the AC source to PL2 and its resistor to PL3.
        supply("AC", 3, 2, "Sinewave Source", { 电压峰值: spec.ac, 频率: spec.frequency, 相位: spec.phase });
      }
    } else if (el.modelId === "Slide Rheostat") {
      const left = resistor("R1"), right = resistor("R2");
      pins.set(0, left[0]); pins.set(3, left[1]);
      pins.set(1, right[0]); pins.set(2, right[1]);
      connect(left[1], right[1]);
    } else if (el.modelId === "Analog Joystick") {
      for (const [axis, first] of [["X", 0], ["Y", 3]]) {
        if (!unwired && [first, first + 1, first + 2].filter(pin => pins.has(pin)).length < 2) continue;
        const upper = resistor(`${axis}1`), lower = resistor(`${axis}2`);
        connect(upper[1], lower[0]);
        pins.set(first, upper[0]); pins.set(first + 1, upper[1]); pins.set(first + 2, lower[1]);
      }
    } else if (spec.value) {
      const capacitor = el.modelId === "Basic Capacitor";
      const [a, b] = child(capacitor ? "C" : "L", el.modelId, spec.value);
      pins.set(0, a);
      pins.set(1, b);
      if (!spec.ideal) {
        const series = resistor("RS");
        connect(b, series[0]);
        pins.set(1, series[1]);
        if (capacitor) {
          const parallel = resistor("RP");
          connect(a, parallel[0]);
          connect(series[1], parallel[1]);
        }
      }
    } else {
      const [a, b] = resistor("R");
      pins.set(0, a); pins.set(1, b);
    }
    // Keep wires sharing an open socket joined, without a floating voltage
    // source or a path to the other output of a partially wired supply.
    for (const [pin, endpoint] of pins) {
      if (!endpoint) pins.set(pin, child(`open${pin}`, "Resistor", { 电阻: 1e8 })[0]);
    }
  }
  if (!terminals.size) return { elements: out, wires };
  const external = wires.map(w => {
    const copy = { ...w };
    for (const side of ["source", "target"]) {
      const key = `${side}Pin`;
      const endpoint = terminals.get(w[side])?.pins.get(Number(w[key]));
      if (endpoint) [copy[side], copy[key]] = endpoint;
    }
    return copy;
  });
  return { elements: out, wires: external.concat(internal) };
}

// CircuitUtilities uses an empty suffix for the first branch, then 1. The
// current solver supplies one operating point, not an AC history or RMS window.
function sample(stats, suffix, voltage, current) {
  const power = voltage * current;
  if (![voltage, current, power].every(Number.isFinite)) return;
  stats[`瞬间电压${suffix}`] = voltage;
  stats[`瞬间电流${suffix}`] = current;
  stats[`瞬间功率${suffix}`] = power;
  stats[`电压${suffix}`] = Math.abs(voltage);
  stats[`电流${suffix}`] = Math.abs(current);
  stats[`功率${suffix}`] = power;
}

export function updateAnalogStatistics(el, subU) {
  if (el.modelId === "Resistor") {
    // This primitive keeps the owner ID. The generic reader used the document
    // resistance, which can differ from the solver value for a broken resistor.
    const voltage = el.statistics?.电压;
    if (Number.isFinite(voltage)) {
      const current = voltage / primitive(el).properties.电阻;
      Object.assign(el.statistics, { 电流: current, 功率: voltage * current,
        瞬间电压: voltage, 瞬间电流: current, 瞬间功率: voltage * current });
    }
    return;
  }
  const spec = parameters(el);
  if (!spec) return;
  const parts = subU.get(el.id);
  const stats = el.statistics = {};
  if (!parts) return;
  const current = key => Number.isFinite(parts[key]?.电压) ? parts[key].电压 / spec[key] : NaN;
  if (el.modelId === "Current Source") {
    // IDC has no MNA current sample. Remove the series drop from its voltage
    // rise to recover terminal voltage and power delivered to the load.
    const rise = parts.IDC?.电压, drop = parts.IDCR?.电压;
    if (!Number.isFinite(rise) || !Number.isFinite(drop)) return;
    const voltage = -rise - drop;
    Object.assign(stats, { 电压: voltage, 电流: spec.amps, 功率: voltage * spec.amps });
  } else if (el.modelId === "Battery Source" || el.modelId === "Student Source") {
    for (const [key, suffix] of [["DC", ""], ["AC", "1"]]) {
      if (key === "AC" && el.modelId !== "Student Source") continue;
      const source = parts[key];
      if (!Number.isFinite(source?.电压)) continue;
      // PE counts current entering the positive pin. Unity reports delivery.
      const amps = Number.isFinite(source.电流) ? -source.电流 : current(`${key}R`);
      sample(stats, suffix, source.电压, amps);
    }
  } else if (el.modelId === "Slide Rheostat") {
    sample(stats, "", parts.R1?.电压, current("R1"));
    sample(stats, "1", parts.R2?.电压, current("R2"));
  } else if (el.modelId === "Analog Joystick") {
    for (const axis of ["X", "Y"]) {
      const key = `${axis}1`;
      const voltage = parts[key]?.电压;
      if (!Number.isFinite(voltage)) continue;
      stats[`位置${axis}`] = spec[axis];
      stats[`电压${axis}`] = voltage;
      stats[`电流${axis}`] = current(key);
    }
  } else if (spec.value) {
    const capacitor = el.modelId === "Basic Capacitor";
    const core = capacitor ? parts.C : parts.L;
    if (!Number.isFinite(core?.电压)) return;
    const voltage = core.电压 + (spec.ideal || capacitor ? 0 : parts.RS?.电压);
    const amps = spec.ideal || !capacitor ? core.电流 : current("RS");
    if (Number.isFinite(voltage) && Number.isFinite(amps)) {
      Object.assign(stats, { 电压: voltage, 电流: amps, 功率: voltage * amps });
    }
  } else {
    sample(stats, "", parts.R?.电压, current("R"));
  }
}
