// Board layout is visual. Each tuple begins with the existing .plsave pin index.
// Columns are in screen order from the default camera; rows run top to bottom.
const layouts = {
  'Half Adder': [[[3, 'A'], [2, 'B']], [[0, 'S'], [1, 'C']]],
  'Full Adder': [[[4, 'A'], [2, 'B'], [3, 'Cin']], [[0, 'S', 0], [1, 'C', 2]]],
  'Half Subtractor': [[[3, 'X'], [2, 'Y']], [[0, 'D'], [1, 'B']]],
  'Full Subtractor': [[[4, 'Ai'], [2, 'Bi'], [3, 'Ci']], [[0, 'Di', 0], [1, 'Ci+1', 2]]],
  'D Flipflop': [[[2, 'D'], [3, 'CLK']], [[0, 'Q'], [1, '-Q']]],
  'JK Flipflop': [[[0, 'J'], [2, 'CLK'], [1, 'K']], [[3, 'Q', 0]]],
  'T Flipflop': [[[0, 'T'], [1, 'CLK']], [[2, 'Q', 0]]],
  'Real-T Flipflop': [[[0, 'T̅'], [1, 'CLK']], [[2, 'Q', 0]]],
  'Counter': [[[4, 'CLK', 0], [5, 'EN', 3]], [[0, 'O1'], [1, 'O2'], [2, 'O3'], [3, 'O4']]],
  'Random Generator': [[[4, 'CLK', 0], [5, 'R', 3]], [[0, 'O1'], [1, 'O2'], [2, 'O3'], [3, 'O4']]],
  'Multiplier': [[[0, 'A1'], [1, 'A2'], [2, 'B1'], [3, 'B2']], [[4, 'O1'], [5, 'O2'], [6, 'O3'], [7, 'O4']]],
  'Comparator': [[[0, 'I1'], [1, 'I2', 2]], [[2, 'Out', 1]]],
  // Standard DIP numbers minus one. The 555 is a visual-only model in this runtime.
  '555 Timer': [[[1, 'Trig'], [2, 'Out'], [3, 'Reset'], [0, 'Ground']], [[7, 'V+'], [6, 'Dis'], [5, 'Thr'], [4, 'Ctrl']]],
};

export const LOGIC_TRAY_ORDER = [
  'Square Source', 'Logic Input', 'Logic Output', 'No Gate', 'And Gate', 'Or Gate', 'Nor Gate', 'Nand Gate',
  'Xor Gate', 'Xnor Gate', 'Yes Gate', 'Imp Gate', 'Nimp Gate', 'Schmitt Trigger', 'Comparator',
  'Half Adder', 'Full Adder', 'Half Subtractor', 'Full Subtractor', 'Multiplier',
  'D Flipflop', 'JK Flipflop', 'Real-T Flipflop', 'T Flipflop', 'Counter', 'Random Generator', '555 Timer',
];

export function chipBoardPins(modelId, spec) {
  const layout = layouts[modelId];
  if (!layout || (!spec && modelId !== '555 Timer')) return null;
  const terminals = layout.flat();
  const expectedCount = spec?.pins.length ?? 8;
  const lastRow = Math.max(1, ...layout.map(side => side.length - 1), ...terminals.map(pin => pin[2] ?? 0));
  const pins = [];
  for (let side = 0; side < layout.length; side++) {
    layout[side].forEach(([index, name, row], i) => {
      pins[index] = { name, position: [side === 0 ? 0.065 : -0.065, 0.039, 0.062 - 0.124 * (row ?? i) / lastRow], isPositive: side === 1 };
    });
  }
  // Refuse a visual layout if it does not cover the engine contract exactly.
  if (pins.length !== expectedCount || terminals.length !== expectedCount || [...pins].some(pin => !pin)) return null;
  return pins;
}
