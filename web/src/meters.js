// The PE adapter maps each meter to one resistor. Expand Unity's BuildElements
// networks here so the solver sees each winding and the multimeter's DC source.
// Resistor side a is pin 0 (+), side b is pin 1 (-).

export const METER_MODELS = new Set([
  "Simple Ammeter",
  "Simple Voltmeter",
  "Galvanometer",
  "Microammeter",
  "Electricity Meter",
  "Multimeter",
]);

export function isMeter(modelId) {
  return METER_MODELS.has(modelId);
}

export function isIdeal(el) {
  return Number(el.properties?.["理想模式"]) === 1;
}

// Count external wires per pin for range selection, as in Pins[n].Connections.Count.
export function pinWiredOf(wires, elId) {
  const counts = {};
  for (const w of wires) {
    if (w.source === elId) counts[w.sourcePin] = (counts[w.sourcePin] || 0) + 1;
    if (w.target === elId) counts[w.targetPin] = (counts[w.targetPin] || 0) + 1;
  }
  return counts;
}

// pinMap routes external pins to winding terminals. Each internal pair joins
// two terminals on the same node, as in Unity's AbstractPin.Connect.
const NETWORKS = {
  "Simple Ammeter": {
    ideal: {
      // Both range terminals share the positive end of R1 in ideal mode.
      resistors: [{ key: "R1", r: 1e-6 }],
      pinMap: { 0: ["R1", "b"], 1: ["R1", "a"], 2: ["R1", "a"] },
      internal: [],
    },
    real: {
      // real: R1(P2→P1)=1/72, R2(P2→P3)=0.1, R3(P3→P1)=0.025
      resistors: [
        { key: "R1", r: 1 / 72 },
        { key: "R2", r: 0.1 },
        { key: "R3", r: 0.025 },
      ],
      pinMap: { 0: ["R1", "b"], 1: ["R1", "a"], 2: ["R2", "b"] },
      internal: [
        ["R1", "a", "R2", "a"], // P2 node
        ["R2", "b", "R3", "a"], // P3 node
        ["R3", "b", "R1", "b"], // P1 node
      ],
    },
  },
  "Simple Voltmeter": {
    ideal: {
      // Both range terminals share the positive end of R1 in ideal mode.
      resistors: [{ key: "R1", r: 1e6 }],
      pinMap: { 0: ["R1", "b"], 1: ["R1", "a"], 2: ["R1", "a"] },
      internal: [],
    },
    real: {
      // real: R1(P2→P1)=3000, R2(P3→P2)=12000
      resistors: [
        { key: "R1", r: 3000 },
        { key: "R2", r: 12000 },
      ],
      pinMap: { 0: ["R1", "b"], 1: ["R1", "a"], 2: ["R2", "a"] },
      internal: [["R1", "a", "R2", "b"]], // P2 node
    },
  },
  "Galvanometer": {
    // No ideal mode: R1(P2→P1)=100, R2(P3→P2)=2400
    real: {
      resistors: [
        { key: "R1", r: 100 },
        { key: "R2", r: 2400 },
      ],
      pinMap: { 0: ["R1", "b"], 1: ["R1", "a"], 2: ["R2", "a"] },
      internal: [["R1", "a", "R2", "b"]], // P2 node
    },
  },
  "Microammeter": {
    // No ideal mode: R1(P2→P1)=500, R2(P3→P2)=2000
    real: {
      resistors: [
        { key: "R1", r: 500 },
        { key: "R2", r: 2000 },
      ],
      pinMap: { 0: ["R1", "b"], 1: ["R1", "a"], 2: ["R2", "a"] },
      internal: [["R1", "a", "R2", "b"]], // P2 node
    },
  },
  "Electricity Meter": {
    // RV measures the supply voltage. RC and R2 connect the load terminals.
    real: {
      resistors: [
        { key: "RV", r: 1e9 },
        { key: "RC", r: 0.01 },
        { key: "R2", r: 0.01 },
      ],
      pinMap: { 0: ["RV", "a"], 1: ["RV", "b"], 2: ["RC", "b"], 3: ["R2", "b"] },
      internal: [
        ["RV", "a", "RC", "a"], // P1 node
        ["RV", "b", "R2", "a"], // P2 node
      ],
    },
  },
};

// Multimeter.cs casts the switch position to an integer for both the circuit and display.
export function multimeterMode(el) {
  const m = Math.trunc(Number(el.properties?.["状态"]) || 0);
  return Math.max(0, Math.min(17, m));
}

// The meter connects pin 0 to pin 1 through a resistor and a DC source in series.
// Only the resistance ranges turn on the source, with MaximumVoltage = -15 V.
function multimeterNet(el) {
  const mode = multimeterMode(el);
  const ohmMode = mode >= 8 && mode <= 12;
  const r = ohmMode ? 1 : mode >= 3 && mode <= 7 ? 1e-9 : 1e9;
  return {
    resistors: [{ key: "R1", r }],
    sources: [{ key: "SRC", v: ohmMode ? -15 : 0 }],
    pinMap: { 0: ["R1", "a"], 1: ["SRC", "b"] },
    internal: [["R1", "b", "SRC", "a"]],
  };
}

// Labels follow Multimeter.GetStatusData and knob angles follow Render.
// Mode 2 is labeled 200 V, but Render uses 250 V as the overload threshold.
export const MULTIMETER_MODES = [
  { label: "开关开路", angle: 0 },
  { label: "交流 750V", angle: 15.2 },
  { label: "交流 200V", angle: 35 },
  { label: "直流 0.0002A", angle: 52 },
  { label: "直流 0.002A", angle: 72.5 },
  { label: "直流 0.02A", angle: 91 },
  { label: "直流 0.2A", angle: 108 },
  { label: "直流 10A", angle: 125.3 },
  { label: "电阻 200Ω", angle: 180 },
  { label: "电阻 2000Ω", angle: 198 },
  { label: "电阻 20000Ω", angle: 216 },
  { label: "电阻 200000Ω", angle: 231 },
  { label: "电阻 2000000Ω", angle: 250 },
  { label: "直流 0.2V", angle: 265.5 },
  { label: "直流 2V", angle: 284 },
  { label: "直流 20V", angle: 302 },
  { label: "直流 200V", angle: 318 },
  { label: "直流 1000V", angle: 337 },
];

function digital(src, max, min) {
  const a = Math.abs(src);
  // GetDigitalText checks overload first: an open circuit gives 15 / 0 - 1 = Infinity.
  if (a >= max) return "OL";
  if (a <= min || !Number.isFinite(a)) return "0.00";
  const s = (src < 0 ? "-" : "") + String(a);
  return s.length >= 7 ? s.slice(0, 7) : s;
}

// System.Math.Round resolves exact midpoints to the even neighbor.
function roundN(value, digits = 0) {
  const factor = 10 ** digits;
  const scaled = value * factor;
  const lower = Math.floor(scaled);
  if (scaled - lower === 0.5 && lower % 2 === 0) return lower / factor;
  return Math.round(scaled) / factor;
}

export function multimeterDisplay(el, st) {
  const mode = multimeterMode(el);
  const V = Number(st?.电压) || 0;
  const I = Number(st?.瞬间电流 ?? 0);
  const Uv = Number(st?.瞬间电压) || 0;
  const R = 15 / I - 1;
  switch (mode) {
    case 0: return "";
    case 1: return digital(roundN(V, 2), 750, 1);
    case 2: return digital(roundN(V, 2), 250, 0.1);
    case 3: return digital(I, 0.0002, 1e-8);
    case 4: return digital(I, 0.002, 1e-7);
    case 5: return digital(I, 0.02, 1e-6);
    case 6: return digital(I, 0.2, 1e-4);
    case 7: return digital(roundN(I, 2), 10, 0.01);
    case 8: return digital(roundN(R, 1), 200, 1);
    case 9: return digital(roundN(R), 2000, 10);
    case 10: return digital(roundN(R), 20000, 100);
    case 11: return digital(roundN(R), 200000, 1000);
    case 12: return digital(roundN(R), 2000000, 10000);
    case 13: return digital(roundN(Uv, 4), 0.2, 0.001);
    case 14: return digital(roundN(Uv, 3), 2, 0.01);
    case 15: return digital(roundN(Uv, 3), 20, 0.1);
    case 16: return digital(roundN(Uv, 2), 200, 1);
    case 17: return digital(roundN(Uv, 2), 1000, 10);
  }
  return "";
}

// Keep all non-meter elements and their IDs intact for solver write-back.
export function expandMeters(elements, wires) {
  const out = [];
  const meters = [];
  const nets = [];
  for (const el of elements) {
    if (!isMeter(el.modelId)) {
      out.push(el);
      continue;
    }
    const isMM = el.modelId === "Multimeter";
    const networks = NETWORKS[el.modelId];
    const net = isMM ? multimeterNet(el) : (isIdeal(el) && networks.ideal) || networks.real;
    // Only pointer meters switch R1 to 100 MΩ when broken. ElectricityMeter
    // keeps its 1 GΩ voltage winding and zeros the readings in SyncStatistics.
    for (const r of net.resistors) {
      const resistance = el.broken && !isMM && r.key === "R1" ? 1e8 : r.r;
      out.push({
        id: `${el.id}::${r.key}`,
        modelId: "Resistor",
        label: el.label,
        position: { ...el.position },
        rotY: el.rotY || 0,
        properties: { 电阻: resistance },
        statistics: {},
        broken: false,
      });
    }
    // Battery Source maps to VDC and accepts the multimeter's signed voltage.
    for (const s of net.sources ?? []) {
      out.push({
        id: `${el.id}::${s.key}`,
        modelId: "Battery Source",
        label: el.label,
        position: { ...el.position },
        rotY: el.rotY || 0,
        properties: { 电压: s.v },
        statistics: {},
        broken: false,
      });
    }
    nets.push({ el, net });
    meters.push({ el });
  }
  // Remap only the ends of external wires that land on a meter.
  const netOf = new Map(nets.map((n) => [n.el.id, n.net]));
  const wires2 = wires.map((w) => {
    const w2 = { ...w };
    for (const side of ["source", "target"]) {
      const pinSide = side === "source" ? "sourcePin" : "targetPin";
      const net = netOf.get(w2[side]);
      if (!net) continue;
      const dest = net.pinMap[w2[pinSide]];
      if (!dest) continue; // Leave unmapped terminals alone.
      w2[side] = `${w2[side]}::${dest[0]}`;
      w2[pinSide] = dest[1] === "a" ? 0 : 1;
    }
    return w2;
  });
  // Internal wires join the winding terminals after external pins are mapped.
  for (const { el, net } of nets) {
    for (const [ka, sa, kb, sb] of net.internal) {
      wires2.push({
        source: `${el.id}::${ka}`,
        sourcePin: sa === "a" ? 0 : 1,
        target: `${el.id}::${kb}`,
        targetPin: sb === "a" ? 0 : 1,
        colorName: "黑色导线",
      });
    }
  }
  return { elements: out, wires: wires2, meters };
}

// U holds the solver readings for each child. pinWired counts only external
// connections, and dtSec is the integration step for the energy meter.

function ohm(u, r) {
  return r > 0 ? u / r : 0;
}

function fmtStats(st) {
  const out = {};
  for (const [k, v] of Object.entries(st)) {
    out[k] = Number.isFinite(v) ? +v.toFixed(6) : v;
  }
  return out;
}

export function meterStatistics(el, U, pinWired, dtSec = 0) {
  const broken0 = !!el.broken;
  let st, broken = false;
  switch (el.modelId) {
    case "Simple Ammeter": {
      // The real meter reaches full scale at 7.5 mV across R1.
      const r1 = broken0 ? 1e8 : isIdeal(el) ? 1e-6 : 1 / 72;
      const u1 = U.R1?.电压 || 0;
      const i = ohm(u1, r1);
      const p = u1 * i;
      const u = i === 0 ? 0 : p / i;
      const nominal = pinWired[1] ? 0.6 : 3;
      const scale = isIdeal(el) ? i / nominal : u / 0.0075;
      st = { 电流: i, 功率: p, 电压: u, 刻度: scale, 名义量程: nominal };
      // Unity checks the 3 A terminal last, so it wins when both are wired.
      st.名义电流 = pinWired[2] ? scale * 3 : scale * nominal;
      broken = broken0 || scale < -0.38 || scale > 1.05;
      break;
    }
    case "Simple Voltmeter": {
      // The real meter reaches full scale at 1 mA on either voltage range.
      const r1 = broken0 ? 1e8 : isIdeal(el) ? 1e6 : 3000;
      const u1 = U.R1?.电压 || 0;
      const i = ohm(u1, r1);
      const p = u1 * i;
      const u = i === 0 ? 0 : p / i;
      const nominal = pinWired[1] ? 3 : 15;
      const scale = isIdeal(el) ? u / nominal : i / 0.001;
      st = { 电流: i, 功率: p, 电压: u, 刻度: scale, 名义量程: nominal };
      st.名义电压 = pinWired[2] ? scale * 15 : scale * nominal;
      broken = broken0 || scale < -0.38 || scale > 1.05;
      break;
    }
    case "Galvanometer": {
      // The center-zero scale reverses the sign of the winding current.
      const r1 = broken0 ? 1e8 : 100;
      const u1 = U.R1?.电压 || 0;
      const i = ohm(u1, r1);
      const p = u1 * i;
      const u = i === 0 ? 0 : p / i;
      const scale = -i / 3e-6;
      st = { 电流: i, 功率: p, 电压: u, 刻度: scale, 量程: 3e-6 };
      broken = broken0 || scale < -1.05 || scale > 1.05;
      break;
    }
    case "Microammeter": {
      // Microammeter uses 0.1 V for deflection even though its card shows 0.2.
      const r1 = broken0 ? 1e8 : 500;
      const u1 = U.R1?.电压 || 0;
      const i = ohm(u1, r1);
      const p = u1 * i;
      const u = i === 0 ? 0 : p / i;
      const scale = u / 0.1;
      st = { 电流: i, 功率: p, 电压: u, 刻度: scale, 量程: 0.1 };
      broken = broken0 || scale < -0.38 || scale > 1.05;
      break;
    }
    case "Electricity Meter": {
      // Multiply the RC current by the RV voltage and accumulate watt-hours.
      const rated = Number(el.properties?.["额定电流"]) || 6;
      const uV = U.RV?.电压 || 0;
      const uC = U.RC?.电压 || 0;
      const i = broken0 ? 0 : ohm(uC, 0.01);
      const u = broken0 ? 0 : uV;
      const p = i * u;
      const prev = Number(el.properties?.["示数"]) || 0;
      const wh = prev + p * dtSec / 3600;
      el.properties = el.properties || {};
      el.properties["示数"] = +wh.toFixed(6);
      st = { 电流: i, 电压: u, 功率: p, 示数: +wh.toFixed(6), 额定电流: rated };
      broken = broken0 || i < -rated || i > rated;
      break;
    }
    case "Multimeter": {
      // SyncResistor uses the selected resistance for signed instantaneous
      // readings and derives the AC magnitudes from power. There is no trip limit.
      const mmNet = multimeterNet(el);
      const mmR = mmNet.resistors[0].r;
      const mmU = U.R1?.电压 || 0;
      let mmI = ohm(mmU, mmR);
      // The drop across the 1 nΩ shunt can round to zero. The series DC
      // source carries the same current and has a branch entry in PE write-back.
      const srcI = Number(U.SRC?.电流) || 0;
      if (mmI === 0 && srcI !== 0) mmI = srcI;
      const mmP = mmU * mmI;
      st = {
        瞬间电流: mmI,
        瞬间电压: mmI === 0 ? 0 : mmP / mmI,
        电压: Math.sqrt(Math.abs(mmP * mmR)),
        电流: Math.sqrt(Math.abs(mmP / mmR)),
        功率: mmP,
      };
      break;
    }
    default:
      return null;
  }
  if (broken) st.烧毁 = 1;
  return { statistics: fmtStats(st), broken };
}

// SimpleAmmeter.RenderPointer maps each scale from +46 to -46 degrees.
export const POINTER_SPEC = {
  "Simple Ammeter": { node: "指针", min: -1 / 3, max: 1, value: (st) => st.刻度 },
  "Simple Voltmeter": { node: "指针", min: -1 / 3, max: 1, value: (st) => st.刻度 },
  "Galvanometer": { node: "指针", min: -1, max: 1, value: (st) => st.刻度 },
  "Microammeter": { node: "指针", min: 0, max: 1, value: (st) => st.刻度 },
  // The energy meter displays digits rather than a pointer.
};

// Return radians for the current reading, or null to freeze a broken pointer.
export function pointerAngle(modelId, statistics, broken) {
  const spec = POINTER_SPEC[modelId];
  if (!spec) return null;
  if (broken) return null;
  const connected = statistics && Object.keys(statistics).length > 0;
  const v = connected ? Number(statistics["刻度"]) || 0 : 0;
  const t = Math.max(0, Math.min(1, (v - spec.min) / (spec.max - spec.min)));
  const deg = 46 + t * (-92); // lerp(46, -46, t)
  return (deg * Math.PI) / 180;
}
