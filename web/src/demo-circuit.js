// DC equivalents for the simulation payload only. The saved parts keep their PL IDs and properties.
const SOUND_LOADS = new Set(["Buzzer", "Electric Bell", "Musical Box", "Simple Instrument"]);

function positive(value, fallback) {
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

function photoLux(el) {
  // A saved Unity measurement is a snapshot. Missing light data does not mean 0 lux.
  for (const lux of [el.properties?.环境亮度, el.statistics?.环境亮度]) {
    if (Number.isFinite(lux) && lux >= 0) return lux;
  }
}

function photoResistance(p, lux) {
  const dark = positive(p.暗电阻, 1e6);
  if (lux === undefined) return positive(p.电阻, dark);
  if (lux <= 1) return dark;
  // PhotoResistor.GetTarget, at steady state (no time integration in one DC solve).
  const bright = positive(p.亮电阻, 1e4);
  const target = lux <= 10
    ? dark * (bright / dark) ** Math.log10(lux)
    : bright / 10 ** (positive(p.响应系数, 0.6) * (Math.log10(lux) - 1));
  return positive(target, dark);
}

// Use the same equivalent for the solver and the signed current readback.
function demoLoad(el) {
  const p = el.properties || {};
  if (SOUND_LOADS.has(el.modelId)) {
    const ratedVoltage = positive(p.额定电压, 3);
    const ratedPower = positive(p.额定功率, 0.3);
    const resistance = el.broken ? 1e9 : positive(ratedVoltage ** 2 / ratedPower, 30);
    return { resistance, ratedVoltage, ratedPower };
  }
  if (el.modelId === "Electric Fan") {
    // Stationary winding only. ElectricFan's inductance and back EMF need a time step.
    return { resistance: el.broken ? 1e9 : positive(p.额定电阻, 1) };
  }
  if (el.modelId === "Photoresistor") {
    const lux = photoLux(el);
    return { resistance: el.broken ? 0.01 : photoResistance(p, lux), lux };
  }
  return null;
}

export function expandDemos(elements, wires) {
  const replacements = new Map();
  const expanded = elements.map((el) => {
    // The adapter has only an SPST switch, not a voltage-triggered spark gap.
    if (el.modelId === "Spark Gap" && el.properties?.开关 == null) {
      return { ...el, properties: { ...el.properties, 开关: 0 } };
    }
    const load = demoLoad(el);
    if (!load) return el;
    const id = `${el.id}::demoR`;
    replacements.set(el.id, id);
    return {
      ...el, id, modelId: "Resistor", broken: false,
      properties: { 电阻: load.resistance }, statistics: {},
    };
  });
  // Each replacement keeps pin 0 and pin 1 in their original order.
  const rewired = wires.map((wire) => ({
    ...wire,
    source: replacements.get(wire.source) ?? wire.source,
    target: replacements.get(wire.target) ?? wire.target,
  }));
  return { elements: expanded, wires: rewired };
}

function soundActive(el, load, voltage, power) {
  if (el.broken) return false;
  const ideal = el.modelId === "Simple Instrument" && Number(el.properties?.理想模式) === 1;
  const ratio = ideal ? voltage / load.ratedVoltage : power / load.ratedPower;
  // Keep threshold equality inclusive even for decimal ratios such as 2.4 / 3.
  if (el.modelId === "Buzzer") return voltage > 0 && ratio + Number.EPSILON >= 0.2;
  return ratio + Number.EPSILON >= 0.8;
}

export function updateDemoStatistics(el, subU) {
  const voltage = subU.get(el.id)?.demoR?.电压;
  if (!Number.isFinite(voltage)) return;
  const load = demoLoad(el);
  if (!load) return;
  // pe_sim writes V(pin 0) - V(pin 1), but a passive resistor has no MNA branch current.
  const current = voltage / load.resistance;
  const power = voltage ** 2 / load.resistance;
  const stats = {
    ...el.statistics,
    电压: voltage, 电流: current, 功率: power,
    瞬间电压: voltage, 瞬间电流: current, 瞬间功率: power,
  };
  if (SOUND_LOADS.has(el.modelId)) stats.激活 = Number(soundActive(el, load, voltage, power));
  if (el.modelId === "Photoresistor") {
    stats.电阻 = load.resistance;
    if (load.lux !== undefined) stats.环境亮度 = load.lux;
    else delete stats.环境亮度;
  }
  el.statistics = stats;
}
