// Emscripten --post-js runs inside the module factory. Accessors follow the
// current internal views after updateMemoryViews()/memory.grow, without matching
// minified compiler output. The CI smoke explicitly grows memory and checks them.
Object.defineProperties(Module, {
  HEAP8: { configurable: true, get: () => HEAP8 },
  HEAPU8: { configurable: true, get: () => HEAPU8 },
  HEAP32: { configurable: true, get: () => HEAP32 },
  HEAPU32: { configurable: true, get: () => HEAPU32 },
  HEAPF32: { configurable: true, get: () => HEAPF32 },
  HEAPF64: { configurable: true, get: () => HEAPF64 },
  wasmMemory: { configurable: true, get: () => wasmMemory },
});
