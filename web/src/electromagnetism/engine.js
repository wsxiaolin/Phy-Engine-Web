// Independent wasm-bindgen ESM adapter. No dependency on the circuit loader.
let loading;

function browserModuleUrl() {
  const base = import.meta.env?.BASE_URL ?? "./";
  return new URL(`${base}wasm/electromagnetism/electromagnetism_engine.js`, document.baseURI);
}

/** Lazy load the pinned Rust package. Node smoke tests supply file URL + bytes. */
export async function loadElectromagnetismEngine({ moduleUrl = browserModuleUrl(), wasmInput } = {}) {
  const bindings = await import(/* @vite-ignore */ String(moduleUrl));
  if (typeof bindings.default !== "function" || typeof bindings.run_json !== "function") {
    throw new Error("电磁引擎不是有效的 wasm-bindgen ESM 包，请重新运行同步脚本。");
  }
  await bindings.default({
    module_or_path: wasmInput ?? new URL("electromagnetism_engine_bg.wasm", moduleUrl),
  });
  return Object.freeze({
    version: bindings.version(),
    calculate(request) {
      // Do not let JSON.stringify silently turn NaN/Infinity into null.
      const json = JSON.stringify(request, (_key, value) => {
        if (typeof value === "number" && !Number.isFinite(value)) {
          throw new TypeError("电磁请求中的数值必须有限。");
        }
        return value;
      });
      const response = JSON.parse(bindings.run_json(json));
      if (!Array.isArray(response.fieldQueries) || !Array.isArray(response.fieldLines)
          || !Array.isArray(response.forces)) {
        throw new Error("电磁引擎返回了无法识别的响应。");
      }
      return response;
    },
  });
}

export function initElectromagnetismEngine() {
  loading ??= loadElectromagnetismEngine().catch((error) => {
    loading = undefined;
    throw error;
  });
  return loading;
}
