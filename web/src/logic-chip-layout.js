// These templates and their silkscreen face the default camera at -Z.
const chipBoards = new Set([
  'Half Adder', 'Full Adder', 'Half Subtractor', 'Full Subtractor', 'Multiplier',
  'D Flipflop', 'JK Flipflop', 'T Flipflop', 'Real-T Flipflop',
  'Counter', 'Random Generator', 'Comparator', 'Schmitt Trigger', '555 Timer',
]);

export function placementRotation(modelId) {
  return chipBoards.has(modelId) || modelId === 'Logic Input' || modelId === 'Logic Output' ? 0 : Math.PI;
}

export const LOGIC_TRAY_ORDER = [
  'Square Source', 'Logic Input', 'Logic Output', 'No Gate', 'And Gate', 'Or Gate', 'Nor Gate', 'Nand Gate',
  'Xor Gate', 'Xnor Gate', 'Yes Gate', 'Imp Gate', 'Nimp Gate', 'Schmitt Trigger', 'Comparator',
  'Half Adder', 'Full Adder', 'Half Subtractor', 'Full Subtractor', 'Multiplier',
  'D Flipflop', 'JK Flipflop', 'Real-T Flipflop', 'T Flipflop', 'Counter', 'Random Generator', '555 Timer',
];

export function chipBoardPins(modelId, spec) {
  if (!chipBoards.has(modelId) || !spec) return null;
  const { pins, inputs, outputs } = spec;
  if (pins.length !== inputs.length + outputs.length) return null;
  if (modelId === 'Schmitt Trigger') {
    // The prefab's positive socket is Pin 1 (input), not the output.
    return [
      { name: pins[0], position: [0.06, 0.02, 0], isPositive: true },
      { name: pins[1], position: [-0.06, 0.01999998, 0], isPositive: false },
    ];
  }
  // ChipComponent places each bank in saved pin order. The 555 has four
  // positive sockets even though its only signal output is pin index 5.
  const positiveCount = spec.positiveCount ?? outputs.length;
  return pins.map((name, index) => {
    const isPositive = index < positiveCount;
    const row = isPositive ? index : index - positiveCount;
    const count = isPositive ? positiveCount : pins.length - positiveCount;
    const z = count === 1 ? 0 : -0.07 + 0.14 * row / (count - 1);
    return { name, position: [isPositive ? -0.065 : 0.065, 0.02, z], isPositive };
  });
}
