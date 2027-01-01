// Thin wrapper around the Phy-Engine WASM build (build/wasm/phy_engine.{js,wasm}).
// Handles string marshalling and the load -> build -> analyze -> write-back path.
import { notifyPortalError, notifyPortalProgress } from "./embed-bridge.js";

let Module = null;

export async function initEngine() {
  if (Module) return Module;
  const url = new URL(`${import.meta.env.BASE_URL}wasm/phy_engine.js`, document.baseURI).href;
  notifyPortalProgress("engine-js", "loading");
  let mod;
  try {
    mod = await import(/* @vite-ignore */ url);
    notifyPortalProgress("engine-js", "ready");
  } catch (error) {
    notifyPortalError("engine-js", error);
    throw error;
  }
  notifyPortalProgress("wasm", "loading");
  try {
    Module = await mod.default({ locateFile: (p) => `${import.meta.env.BASE_URL}wasm/${p}` });
    notifyPortalProgress("wasm", "ready");
    return Module;
  } catch (error) {
    notifyPortalError("wasm", error);
    throw error;
  }
}

function cstr(s) {
  const bytes = new TextEncoder().encode(s);
  const ptr = Module._malloc(bytes.length + 1);
  Module.HEAPU8.set(bytes, ptr);
  Module.HEAPU8[ptr + bytes.length] = 0;
  return { ptr, len: bytes.length };
}

function readCStr(ptr) {
  if (!ptr) return null;
  let end = ptr;
  while (Module.HEAPU8[end] !== 0) end++;
  return new TextDecoder().decode(Module.HEAPU8.subarray(ptr, end));
}

function lastError() {
  return readCStr(Module._phy_engine_last_error());
}

export class Engine {
  constructor() {
    this.exp = 0;
    this.circuit = 0;
  }

  load(savJson) {
    this.destroy();
    const { ptr, len } = cstr(savJson);
    const h = Module._pl_experiment_load_from_string(ptr, len);
    Module._free(ptr);
    if (!h) throw new Error("load failed: " + lastError());
    this.exp = h;
    return h;
  }

  build() {
    if (!this.exp) throw new Error("no experiment");
    const c = Module._pl_pe_circuit_build(this.exp);
    if (!c) throw new Error("build failed: " + lastError());
    this.circuit = c;
    return c;
  }

  analyze(type = 0) {
    if (!this.circuit) throw new Error("no circuit");
    if (Module._pl_pe_circuit_set_analyze_type(this.circuit, type) !== 0)
      throw new Error("set_analyze_type failed: " + lastError());
    if (type === 4 && Module._pl_pe_circuit_set_tr(this.circuit, 1e-4, 0.01) !== 0)
      throw new Error("set_tr failed: " + lastError());
    if (Module._pl_pe_circuit_analyze(this.circuit) !== 0)
      throw new Error("analyze failed: " + lastError());
  }

  // Rebuilding a circuit on every clock tick resets flip-flops and counters.
  // Only live input values may change in place. Wiring and other properties
  // are part of the key, unlike pose, selection, labels and output statistics.
  prepare(sub, digitalOnly, document) {
    let key;
    const inputs = [];
    if (digitalOnly) {
      const models = sub.elements.map(({ id, modelId, properties }) => {
        // Display format is UI state. Switching it must not reset registers.
        if (modelId === "8bit Display") return [id, modelId];
        const name = modelId === "Logic Input" ? "开关" : modelId === "8bit Input" ? "十进制" : null;
        if (!name) return [id, modelId, properties];
        const { [name]: value, ...rest } = properties;
        inputs.push([id, name, value]);
        return [id, modelId, rest];
      });
      key = JSON.stringify([models, sub.wires.map(w => [w.source, w.sourcePin, w.target, w.targetPin])]);
    }
    if (this.circuit && key && key === this.digitalKey && this.document === document) {
      for (const [id, name, value] of inputs) {
        const a = cstr(id), b = cstr(name);
        try {
          if (Module._pl_experiment_set_element_property_number(this.exp, a.ptr, a.len, b.ptr, b.len, value) !== 0)
            throw new Error("input update failed: " + lastError());
        } finally {
          Module._free(a.ptr);
          Module._free(b.ptr);
        }
      }
      this.syncInputs();
      return;
    }
    this.load(JSON.stringify(sub.toPlsave(undefined, { includeTransient: true })));
    this.build();
    this.analyze(0);
    this.digitalKey = key;
    this.document = document;
  }

  digitalClk() {
    if (this.circuit && Module._pl_pe_circuit_digital_clk(this.circuit) !== 0)
      throw new Error("digital clock failed: " + lastError());
  }

  syncInputs() {
    if (this.circuit && this.exp && Module._pl_pe_circuit_sync_inputs_from_pl(this.circuit, this.exp) !== 0)
      throw new Error("input sync failed: " + lastError());
  }

  writeBack() {
    if (!this.circuit || !this.exp) return;
    // The default PL bridge maps both X and Z to HIGH. Keep them distinct
    // from known levels so a disconnected output cannot light a probe.
    if (Module._pl_pe_circuit_write_back_to_pl_ex(this.circuit, this.exp, 0, 1, -1, -1) !== 0)
      throw new Error("write_back failed: " + lastError());
  }

  dump(indent = 0) {
    const p = Module._pl_experiment_dump(this.exp, indent);
    const s = readCStr(p);
    if (p) Module._free(p);
    return s;
  }

  destroy() {
    this.digitalKey = undefined;
    this.document = undefined;
    if (this.circuit) Module?._pl_pe_circuit_destroy(this.circuit);
    if (this.exp) Module?._pl_experiment_destroy(this.exp);
    this.circuit = 0;
    this.exp = 0;
  }
}
