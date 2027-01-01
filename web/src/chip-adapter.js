// Unity pin index to the PL wrapper's pin index, not the underlying PE model.
// pe_sim.h already translates the arithmetic chips and expands D Flipflop.
const pinOrders = new Map([
  ["Half Adder", [0, 1, 3, 2]],
  ["Half Subtractor", [0, 1, 3, 2]],
  ["Full Adder", [0, 1, 4, 2, 3]],
  ["Full Subtractor", [0, 1, 4, 2, 3]],
  ["Multiplier", [7, 6, 5, 4, 1, 0, 3, 2]],
  ["Comparator", [2, 0, 1]],
]);

// Only the solver copy uses these endpoints. Internal wires already use PL pins.
export function adaptChips(elements, wires) {
  const ids = new Set(elements.map((element) => element.id));
  const used = new Map();
  const mark = (id, pin) => {
    if (!used.has(id)) used.set(id, new Set());
    used.get(id).add(pin);
  };
  for (const wire of wires) {
    mark(wire.source, wire.sourcePin);
    mark(wire.target, wire.targetPin);
  }

  const parts = [];
  const internal = [];
  const endpoints = new Map();
  const connect = ([source, sourcePin], [target, targetPin]) => {
    internal.push({ source, sourcePin, target, targetPin });
  };
  let nextId = 0;
  for (const element of elements) {
    const { id, modelId, properties = {} } = element;
    const hasPin = (pin) => used.get(id)?.has(pin);
    const add = (type, props = {}) => {
      let key;
      do { key = `__chip_${nextId++}`; } while (ids.has(key));
      parts.push({ id: key, modelId: type, label: type, position: element.position, rotY: 0,
        properties: props, statistics: {}, broken: false });
      return key;
    };
    const input = (value) => [add("Logic Input", { 开关: value }), 0];

    if (modelId === "JK Flipflop" || modelId === "T Flipflop" || modelId === "Real-T Flipflop") {
      const jk = modelId === "JK Flipflop";
      // PE's T_BAR_FF toggles on low. Unity Real-T toggles on high.
      parts.push(jk ? element : { ...element, modelId: "T Flipflop" });
      const q = [id, jk ? 3 : 2];
      const pins = [q, null, [id, 0], [id, jk ? 2 : 1]];
      if (jk) pins.push([id, 1]);
      if (hasPin(1)) {
        const inverter = add("No Gate");
        connect(q, [inverter, 0]);
        pins[1] = [inverter, 1];
      }
      if (modelId === "T Flipflop") {
        // Unity ignores D. Keep wires meeting there on a passive node, separate from T.
        if (hasPin(2)) pins[2] = [add("Logic Output"), 0];
        connect(input(1), [id, 0]);
      }
      endpoints.set(id, pins);
      continue;
    }

    if (modelId === "Counter" && hasPin(5)) {
      // PE's pin 5 is enable, not reset. Let C count freely and sample R directly
      // on the rising edge, without feeding uninitialized gate outputs back to D.
      const count = add("Counter");
      const reset = add("D Flipflop");
      const pins = [];
      pins[4] = [count, 4];
      pins[5] = [reset, 2];
      connect(pins[4], [reset, 3]);

      // A sampled reset masks the outputs immediately. On the following falling
      // edge, R_sampled & !CLK clocks the now stable C into the four base bits B.
      const capture = add("Nimp Gate");
      connect([reset, 0], [capture, 0]);
      connect(pins[4], [capture, 1]);
      let borrow;
      for (let i = 3; i >= 0; i--) {
        const base = add("D Flipflop");
        connect([count, i], [base, 2]);
        connect([capture, 2], [base, 3]);

        // C - B modulo 16, starting at O4. Internal wires use PL wrapper pins.
        const sub = add(i === 3 ? "Half Subtractor" : "Full Subtractor");
        connect([count, i], [sub, i === 3 ? 3 : 4]);
        connect([base, 0], [sub, 2]);
        if (borrow) connect(borrow, [sub, 3]);
        borrow = [sub, 1];

        const mask = add("Nimp Gate");
        connect([sub, 0], [mask, 0]);
        connect([reset, 0], [mask, 1]);
        pins[i] = [mask, 2];
      }
      // PE requires a node on both subtractor outputs, even for discarded borrow.
      connect(borrow, [add("Logic Output"), 0]);
      endpoints.set(id, pins);
      continue;
    }

    if (modelId === "Random Generator") {
      // PE's LFSR has an asynchronous active-low reset. Unity samples an
      // active-high reset on the same rising edge as the data.
      const bits = Array.from({ length: 4 }, () => add("D Flipflop"));
      const pins = bits.map((bit) => [bit, 0]);
      const clock = [bits[0], 3];
      pins[4] = clock;
      for (const bit of bits.slice(1)) connect(clock, [bit, 3]);
      // Stable input IDs let syncInputs refresh the word without rebuilding the registers.
      const word = Math.floor(Math.random() * 16);
      const reset = hasPin(5) ? add("D Flipflop") : null;
      if (reset) {
        pins[5] = [reset, 2];
        connect(clock, [reset, 3]);
      }
      for (let i = 0; i < 4; i++) {
        connect(input((word >> (3 - i)) & 1), [bits[i], 2]);
        if (reset) {
          const mask = add("Nimp Gate");
          connect(pins[i], [mask, 0]);
          connect([reset, 0], [mask, 1]);
          pins[i] = [mask, 2];
        }
      }
      endpoints.set(id, pins);
      continue;
    }

    const order = pinOrders.get(modelId);
    if (order) endpoints.set(id, order.map((pin) => [id, pin]));
    if (modelId === "Comparator") {
      parts.push({ ...element, properties: { ...properties,
        Ll: properties.低电平 ?? properties.Ll ?? 0, Hl: properties.高电平 ?? properties.Hl ?? 3 } });
    } else {
      // D, Schmitt and Counter with no reset wire already match the wrapper.
      parts.push(element);
    }
  }

  const resolve = (id, pin) => endpoints.get(id)?.[pin] ?? [id, pin];
  const external = wires.map((wire) => {
    const [source, sourcePin] = resolve(wire.source, wire.sourcePin);
    const [target, targetPin] = resolve(wire.target, wire.targetPin);
    return { ...wire, source, sourcePin, target, targetPin };
  });
  return { elements: parts, wires: external.concat(internal) };
}
