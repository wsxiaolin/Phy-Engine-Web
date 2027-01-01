// Unity PL lead orders are N=G/S/D and P=G/D/S, while PE expects D/G/S
// (nmosfet.h/pmosfet.h:16). This follows Mosfet.cs:24-27 and its D/S
// voltage convention at line 54.
const TERMINAL_MAPS = {
  "N-MOSFET": [1, 2, 0],
  "P-MOSFET": [1, 0, 2],
};

function solverPin(elementsById, id, pin) {
  const modelId = elementsById.get(id)?.modelId;
  const mapping = TERMINAL_MAPS[modelId];
  return mapping && Number.isInteger(pin) && mapping[pin] !== undefined ? mapping[pin] : pin;
}

// Remap only MOSFET wire endpoints and never mutate the saved document.
export function adaptTerminals(elements, wires) {
  const elementsById = new Map(elements.map((element) => [element.id, element]));
  let changed = false;
  const adaptedWires = wires.map((wire) => {
    const sourcePin = solverPin(elementsById, wire.source, wire.sourcePin);
    const targetPin = solverPin(elementsById, wire.target, wire.targetPin);
    if (sourcePin === wire.sourcePin && targetPin === wire.targetPin) return wire;
    changed = true;
    return { ...wire, sourcePin, targetPin };
  });
  return changed ? { elements, wires: adaptedWires } : { elements, wires };
}
