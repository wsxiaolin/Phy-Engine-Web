// Real C API acceptance smoke, always pointed at the JUST-BUILT runtime in CI.
// No DOM, mocks, npm or dependency on the checked-in runtime.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";

const dir = resolve(process.env.WASM_DIR || "build/wasm");
const { default: createModule } = await import(pathToFileURL(join(dir, "phy_engine.js")));
const M = await createModule({ wasmBinary: readFileSync(join(dir, "phy_engine.wasm")) });
const encode = new TextEncoder();
const results = [];
function str(text) {
  const bytes = encode.encode(text);
  const ptr = M._malloc(bytes.length + 1);
  assert.ok(ptr, "malloc");
  M.HEAPU8.set(bytes, ptr);
  M.HEAPU8[ptr + bytes.length] = 0;
  return { ptr, len: bytes.length };
}
function ok(code, label) {
  assert.equal(code, 0, `${label}: ${M.UTF8ToString(M._phy_engine_last_error())}`);
}
function load(elements, wires) {
  const json = str(JSON.stringify({ Type: 0, StatusSave: JSON.stringify({ Elements: elements, Wires: wires }) }));
  const exp = M._pl_experiment_load_from_string(json.ptr, json.len);
  M._free(json.ptr);
  assert.ok(exp, `load: ${M.UTF8ToString(M._phy_engine_last_error())}`);
  return exp;
}
function dump(exp) {
  const ptr = M._pl_experiment_dump(exp, 0);
  assert.ok(ptr, "dump");
  const root = JSON.parse(M.UTF8ToString(ptr));
  M._phy_engine_string_free(ptr);
  const status = (root.Experiment || root).StatusSave;
  return typeof status === "string" ? JSON.parse(status) : status;
}
function set(exp, id, key, value) {
  const a = str(id), b = str(key);
  try { ok(M._pl_experiment_set_element_property_number(exp, a.ptr, a.len, b.ptr, b.len, value), `set ${id}.${key}`); }
  finally { M._free(a.ptr); M._free(b.ptr); }
}
function run(exp, circuit) {
  ok(M._pl_pe_circuit_set_analyze_type(circuit, 0), "OP");
  ok(M._pl_pe_circuit_sync_inputs_from_pl(circuit, exp), "sync inputs");
  ok(M._pl_pe_circuit_analyze(circuit), "analyze");
  for (let i = 0; i < 4; i++) ok(M._pl_pe_circuit_digital_clk(circuit), "digital clock");
  ok(M._pl_pe_circuit_write_back_to_pl(circuit, exp), "write back");
  return new Map(dump(exp).Elements.map((e) => [e.Identifier, e]));
}
function circuitTest(elements, wires, check) {
  const exp = load(elements, wires);
  let circuit = 0;
  try {
    circuit = M._pl_pe_circuit_build(exp);
    assert.ok(circuit, `build: ${M.UTF8ToString(M._phy_engine_last_error())}`);
    check(exp, circuit);
  } finally {
    if (circuit) M._pl_pe_circuit_destroy(circuit);
    M._pl_experiment_destroy(exp);
  }
}
const el = (ModelID, Identifier, Properties = {}) => ({ ModelID, Identifier, Properties });
const wire = (Source, SourcePin, Target, TargetPin) => ({ Source, SourcePin, Target, TargetPin, ColorName: "蓝色导线" });

// Check every b7..b0 lane, not only 255 (which cannot detect reversed ordering).
// Change the input in the SAME circuit to exercise sync_inputs_from_pl as well.
circuitTest([el("8bit Input", "input", { 十进制: 255 }), el("8bit Display", "display")],
  Array.from({ length: 8 }, (_, pin) => wire("input", pin, "display", pin)), (exp, circuit) => {
    for (const value of [255, 0xA5, 0x3C, 0]) {
      set(exp, "input", "十进制", value);
      const state = run(exp, circuit).get("display").Statistics;
      assert.equal(state.十进制, value, `8bit Display decimal ${value}`);
      for (let pin = 0; pin < 8; pin++) assert.equal(state[String(pin)], (value >> (7 - pin)) & 1, `b${7 - pin}`);
      results.push(`8bit:${value}`);
    }
  });

// Real analog loop with an explicitly grounded reference and open/closed state.
for (const closed of [1, 0]) {
  circuitTest([
    el("Battery Source", "battery", { 电压: 3 }), el("Resistor", "r", { 电阻: 100 }),
    el("Simple Switch", "switch", { 开关: closed }), el("Ground Component", "ground"),
  ], [wire("battery", 0, "r", 0), wire("r", 1, "switch", 0), wire("switch", 1, "battery", 1), wire("battery", 1, "ground", 0)],
  (exp, circuit) => {
    const byId = run(exp, circuit);
    const current = Math.abs(byId.get("switch").Statistics.电流);
    assert.ok(Number.isFinite(current), "finite switch current");
    assert.ok(Math.abs(current - (closed ? 0.03 : 0)) < 1e-6, `switch ${closed}: ${current}`);
    results.push(`switch:${closed}`);
  });
}

// Force Emscripten's allocator to grow memory, then verify ALL public heap views.
const oldBuffer = M.HEAPU8.buffer;
const big = M._malloc(oldBuffer.byteLength + 65536);
assert.ok(big, "growth malloc");
assert.notEqual(M.HEAPU8.buffer, oldBuffer, "memory actually grew");
for (const [name, Type] of Object.entries({ HEAP8: Int8Array, HEAPU8: Uint8Array, HEAP32: Int32Array, HEAPU32: Uint32Array, HEAPF32: Float32Array, HEAPF64: Float64Array })) {
  assert.ok(M[name] instanceof Type, name);
  assert.equal(M[name].buffer, M.wasmMemory.buffer, `${name} tracks growth`);
}
M.HEAPU8[big] = 0xa5;
assert.equal(M.HEAPU8[big], 0xa5);
M._free(big);
results.push("heap-growth");
const report = { schemaVersion: 1, passed: true, checks: results };
if (process.env.WASM_SMOKE_REPORT) writeFileSync(process.env.WASM_SMOKE_REPORT, JSON.stringify(report, null, 2) + "\n");
console.log("CIRCUIT WASM SMOKE OK", results.join(", "));
