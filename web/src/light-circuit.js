// PL pin pairs in Unity's statistics order. A branch runs from anode to cathode.
const routes = new Map([
  ["Light-Emitting Diode", [[0, 1]]],
  ["Dual Light-Emitting Diode", [[0, 1], [1, 0]]], // green, red
  ["Color Light-Emitting Diode", [[0, 3], [1, 3], [2, 3]]], // red, green, blue
  ["Basic Diode", [[0, 1]]],
  ["Photodiode", [[0, 1]]],
  ["Incandescent Lamp", [[0, 1]]],
]);

function positive(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

// Use identical resistances when building the netlist and reading back the voltage drops.
function parameters({ modelId, properties: p = {} }) {
  if (modelId === "Incandescent Lamp") {
    // Older Web saves stored only a resistance. Unity uses nominal hot resistance.
    if (p.额定电压 == null && p.额定功率 == null && positive(p.电阻, 0)) return { resistance: Number(p.电阻) };
    return { resistance: positive(p.额定电压, 3) ** 2 / positive(p.额定功率, 0.85) };
  }
  if (modelId === "Basic Diode") return { resistance: 1e-6 };
  if (modelId === "Photodiode") {
    const response = Number(p.响应系数 ?? 0.1);
    const photocurrent = positive(p.亮度, 0) * positive(response, 0) * 1e-4;
    return { resistance: 100, photocurrent };
  }

  // pe_sim.h fixes both PN saturation currents at 1e-14 A, N=Nr=1 and T=27 C.
  // Add a series drop to match Unity's forward voltage at the working current.
  const thermalVoltage = 1.380650524e-23 * 300.15 / 1.6021765314e-19;
  const workingCurrent = positive(p.工作电流, 0.01);
  const pnDrop = thermalVoltage * Math.log1p(workingCurrent / 2e-14);
  return {
    workingCurrent,
    offset: Math.max(0, positive(p.前向压降, 2.1024259) - pnDrop),
    resistance: positive(p.工作电压, 3) / workingCurrent,
  };
}

// Only the solver copy contains child elements. Pins shared by several branches
// become one node, even if the user drew the external wires in opposite directions.
export function expandLights(elements, wires) {
  const out = [];
  const internal = [];
  const terminals = new Map();
  for (const el of elements) {
    if (routes.has(el.modelId)) terminals.set(el.id, new Map());
  }
  if (!terminals.size) return { elements, wires };
  for (const w of wires) {
    terminals.get(w.source)?.set(String(w.sourcePin), null);
    terminals.get(w.target)?.set(String(w.targetPin), null);
  }

  function link(a, b) {
    internal.push({ source: a.id, sourcePin: a.pin, target: b.id, targetPin: b.pin, colorName: "黑色导线" });
  }
  for (const el of elements) {
    const pins = terminals.get(el.id);
    if (!pins) {
      out.push(el);
      continue;
    }
    function child(key, modelId, properties = {}) {
      const id = `${el.id}::${key}`;
      out.push({ id, modelId, properties, statistics: {}, broken: false, label: el.label,
        position: el.position ?? { x: 0, y: 0, z: 0 }, rotY: el.rotY ?? 0 });
      return [{ id, pin: 0 }, { id, pin: 1 }];
    }
    function attach(pin, endpoint) {
      const previous = pins.get(String(pin));
      if (previous) link(previous, endpoint);
      else pins.set(String(pin), endpoint);
    }
    const spec = parameters(el);
    for (const [index, [a, b]] of routes.get(el.modelId).entries()) {
      if (el.broken || !pins.has(String(a)) || !pins.has(String(b))) continue;
      const n = index + 1;
      if (el.modelId === "Incandescent Lamp") {
        const [first, last] = child("R1", "Resistor", { 电阻: spec.resistance });
        attach(a, first);
        attach(b, last);
        continue;
      }
      const [anode, cathode] = child(`D${n}`, "Basic Diode");
      attach(a, anode);
      let next = cathode;
      if (spec.workingCurrent) {
        const [plus, minus] = child(`V${n}`, "Battery Source", { 电压: spec.offset });
        link(cathode, plus);
        next = minus;
      } else if (el.modelId === "Photodiode") {
        // PE IDC draws current from pin 0 to pin 1. Photocurrent opposes forward current.
        const [from, to] = child("S1", "Current Source", { 电流: spec.photocurrent });
        const [left, right] = child("RS1", "Resistor", { 电阻: 1e8 });
        link(cathode, from);
        link(anode, to);
        link(anode, left);
        link(cathode, right);
      }
      const [first, last] = child(`R${n}`, "Resistor", { 电阻: spec.resistance });
      link(next, first);
      attach(b, last);
    }
    // PE samples unused pins as 0 V. Keep each open terminal as its own splice,
    // with no measured branch and no connection to any other terminal.
    for (const [pin, endpoint] of pins) {
      if (!endpoint) pins.set(pin, child(`open_${pin}`, "Resistor", { 电阻: 1e8 })[0]);
    }
  }
  const external = wires.map((wire) => {
    const w = { ...wire };
    for (const side of ["source", "target"]) {
      const key = `${side}Pin`;
      const endpoint = terminals.get(w[side])?.get(String(w[key]));
      if (!endpoint) continue;
      w[side] = endpoint.id;
      w[key] = endpoint.pin;
    }
    return w;
  });
  return { elements: out, wires: external.concat(internal) };
}

export function updateLightStatistics(el, subU) {
  const branches = routes.get(el.modelId);
  if (!branches) return;
  const stats = el.statistics = {};
  const parts = subU.get(el.id);
  if (el.broken || !parts) return;
  const { resistance, workingCurrent } = parameters(el);
  if (!Number.isFinite(resistance) || resistance <= 0) return;
  for (let n = 1; n <= branches.length; n++) {
    // PE reports MNA branch currents only. The series resistor is our ammeter.
    const drop = parts[`R${n}`]?.电压;
    if (!Number.isFinite(drop)) continue;
    const current = drop / resistance;
    if (el.modelId === "Incandescent Lamp") {
      const power = drop * current;
      Object.assign(stats, { 电压: drop, 电流: current, 功率: power, 电阻: resistance,
        瞬间电压: drop, 瞬间电流: current, 瞬间功率: power });
      return;
    }
    const pn = parts[`D${n}`]?.电压;
    const offset = workingCurrent ? parts[`V${n}`]?.电压 : 0;
    if (!Number.isFinite(pn) || !Number.isFinite(offset)) continue;
    const voltage = pn + offset;
    const power = voltage * current;
    if (branches.length === 1) Object.assign(stats, { 电压: voltage, 电流: current, 功率: power });
    if (!workingCurrent) return;
    stats[`电压${n}`] = voltage;
    stats[`电流${n}`] = current;
    stats[`功率${n}`] = power;
    const brightness = pn > 0 ? Math.max(0, current / workingCurrent) : 0;
    stats[`亮度${n}`] = branches.length === 3 ? Math.min(1.5, brightness) : brightness;
    if (branches.length === 1) stats.亮度 = brightness;
    else {
      // The red branch of the two-pin part runs from PL 1 to PL 0.
      const direction = branches.length === 2 && n === 2 ? -1 : 1;
      stats.电流 = (stats.电流 ?? 0) + direction * current;
      stats.功率 = (stats.功率 ?? 0) + power;
      if (branches.length === 2 && n === 1) stats.电压 = voltage + drop;
    }
  }
}
