// Solver-only taps use the same, high impedance digital inputs as Logic Output.
// The bridge writes digital levels there, not to a gate's voltage/current fields.
// Add taps in document order, before mapping PL terminals to engine terminals.
export function attachLevelProbes(sub, chipSpec) {
  const wired = new Set();
  const ids = new Set(sub.elements.map(el => el.id));
  for (const w of sub.wires) {
    wired.add(`${w.source}:${w.sourcePin}`);
    wired.add(`${w.target}:${w.targetPin}`);
  }
  const probes = new Map();
  for (const el of sub.elements.slice()) {
    const gate = el.modelId.endsWith(' Gate');
    const spec = chipSpec(el.modelId);
    if (!gate && (!spec || el.modelId.startsWith('8bit '))) continue;
    const count = gate ? (['Yes Gate', 'No Gate'].includes(el.modelId) ? 2 : 3) : spec.pins.length;
    for (let pin = 0; pin < count; pin++) {
      const output = gate ? pin === count - 1 : spec.outputs.includes(pin);
      // Do not invent a connection to a floating input: this changes the
      // engine's default inputs. The comparator's A and B are analog nets.
      if (!output && (el.modelId === 'Comparator' || !wired.has(`${el.id}:${pin}`))) continue;
      let id = `${el.id}::level${pin}`;
      while (ids.has(id)) id += '_';
      ids.add(id);
      probes.set(id, { owner: el.id, pin, gate, output, primary: gate || pin === spec.outputs[0] });
      sub.elements.push({ ...el, id, modelId: 'Logic Output', properties: {}, statistics: {}, broken: false });
      sub.wires.push({ source: el.id, sourcePin: pin, target: id, targetPin: 0 });
    }
  }
  return probes;
}

// Logic Output stores the sampled state in Properties. Missing, X and Z
// samples have no reading, which is different from a driven low.
export function logicLevel(result) {
  const value = result.Properties?.状态;
  return value === 0 || value === 1 ? value : undefined;
}

export function readLevelProbes(probes, byId, results) {
  for (const result of results) {
    const probe = probes.get(result.Identifier);
    if (!probe) continue;
    const stats = byId.get(probe.owner)?.statistics;
    const high = logicLevel(result);
    if (!stats || high === undefined) continue;
    stats[probe.pin] = high;
    if (probe.output && probe.primary) stats.状态 = high;
    if (probe.gate && !probe.output) stats[`输入${probe.pin}`] = high;
  }
}
