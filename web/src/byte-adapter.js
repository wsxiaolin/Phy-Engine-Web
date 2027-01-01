// Unity's BitArray maps PL pin i to bit i. The pinned engine maps the same
// socket to bit 7-i. Translate the value, never the document or wire indices.
function byteValue(value) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.max(0, Math.min(255, Math.trunc(n))) : 0;
}

// The board needs visible ASCII text even for a space or a control code.
const asciiNames = [
  "NUL", "SOH", "STX", "ETX", "EOT", "ENQ", "ACK", "BEL",
  "BS", "HT", "LF", "VT", "FF", "CR", "SO", "SI",
  "DLE", "DC1", "DC2", "DC3", "DC4", "NAK", "SYN", "ETB",
  "CAN", "EM", "SUB", "ESC", "FS", "GS", "RS", "US", "SP",
];

// Some imported displays carry only the per-pin Unity statistics.
export function displayByteValue(source) {
  if (source?.十进制 != null) return byteValue(source.十进制);
  let value = 0;
  for (let i = 0; i < 8; i++) if (Number(source?.[i]) === 1) value |= 1 << i;
  return value;
}

export function formatDisplayByte(source = {}) {
  const value = displayByteValue(source);
  return {
    decimal: String(value),
    binary: value.toString(2).padStart(8, "0"),
    hex: value.toString(16).toUpperCase().padStart(2, "0"),
    ascii: asciiNames[value] ?? (value === 127 ? "DEL" : value > 127 ? "?" : String.fromCharCode(value)),
  };
}

function reverseByte(value) {
  let result = 0;
  for (let i = 0; i < 8; i++) result = (result << 1) | ((value >> i) & 1);
  return result;
}

// The solver merges its write-back into existing Statistics. Do not feed it
// cached bits from a saved experiment or a previous wiring configuration.
export function adaptBytes(elements, wires) {
  const adapted = elements.map((el) => {
    if (el.modelId === "8bit Display") return { ...el, statistics: {} };
    if (el.modelId !== "8bit Input") return el;
    const value = byteValue(el.properties?.十进制);
    return { ...el, properties: { ...el.properties, 十进制: reverseByte(value) }, statistics: {} };
  });
  return { elements: adapted, wires };
}

// el is the original document element, not the bit-reversed solver copy.
export function byteStatistics(el, statistics) {
  const input = el.modelId === "8bit Input";
  if (!input && el.modelId !== "8bit Display") return statistics || {};

  // The engine writes generic voltage and current fields for an input.
  // Unity reports its eight commanded levels instead, even on unused pins.
  const value = input ? byteValue(el.properties?.十进制) : reverseByte(byteValue(statistics?.十进制));
  const result = {};
  let decimal = 0;
  for (let i = 0; i < 8; i++) {
    const bit = !input && statistics?.[i] != null ? Number(statistics[i]) === 1 : (value >> i) & 1;
    result[i] = Number(bit);
    decimal |= result[i] << i;
  }
  if (!input) result.十进制 = decimal;
  return result;
}
