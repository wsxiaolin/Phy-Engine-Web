const CHANNEL = "plweb2:phy-engine-web:v1";
const embedded = window.parent !== window && new URLSearchParams(location.search).get("portal") === "1";
const pending = new Map();
// file: embeds in packaged Electron have an opaque origin; source checks remain mandatory.
const postOrigin = location.protocol === 'file:' ? '*' : location.origin;
const STARTUP_STAGES = new Set([
  "bootstrap", "catalog", "scene", "engine-js", "wasm", "editor-ready",
]);
const RESOURCE_STAGES = new Set(["component"]);
const PROGRESS_STATES = new Set(["loading", "ready", "failed"]);
let nextId = 0;
let progressRevision = 0;
let startupGeneration = 0;
let portalActive = true;
let startupProgress = {
  scope: "startup", stage: "bootstrap", state: "loading", generation: startupGeneration, revision: progressRevision,
};
let resourceProgress = null;

function post(type, payload = {}) {
  if (embedded && portalActive) window.parent.postMessage({ channel: CHANNEL, type, ...payload }, postOrigin);
}

function trustedParentMessage(event) {
  return embedded && portalActive && event.origin === location.origin && event.source === window.parent;
}

function httpStatus(error, message) {
  // GLTFLoader's HttpError keeps the failing Response on `response` instead of a top-level status.
  const rawStatus = error?.status ?? error?.statusCode ?? error?.response?.status;
  const direct = typeof rawStatus === "number" || (typeof rawStatus === "string" && /^\d{3}$/.test(rawStatus))
    ? Number(rawStatus) : NaN;
  if (Number.isInteger(direct) && direct >= 100 && direct <= 599) return direct;
  const match = String(message || '').match(/\bHTTP(?:\/\d(?:\.\d)?)?(?:\s+status)?(?:\s+code)?\s+([45]\d{2})\b/i);
  return match ? Number(match[1]) : undefined;
}

function safeError(error) {
  const message = error instanceof Error ? error.message : String(error ?? '');
  const status = httpStatus(error, message);
  let category = 'unknown';
  if (status !== undefined) category = 'http';
  else if (/mime|content[- ]?type|module script|unsupported media/i.test(message)) category = 'mime';
  else if (/json|parse|syntax|unexpected token/i.test(message)) category = 'parse';
  else if (/network|fetch|load failed|failed to load|err_[a-z_]+/i.test(message)) category = 'network';
  else if (/wasm|webassembly|compile|instantiate|abort/i.test(message)) category = 'runtime';
  return status === undefined ? { category } : { category, status };
}

/**
 * editor:progress payloads are scoped independently:
 *   startup: { scope:'startup', stage, state, generation, revision, error? }
 *   resource: { scope:'resource', stage:'component', state, generation, revision, error? }
 * editor:error keeps the legacy string `error` plus stage/diagnostic/revision.
 * Raw error messages, URLs, query strings, documents and credentials are never sent.
 */
export function beginPortalStartup() {
  startupGeneration += 1;
  resourceProgress = null;
  startupProgress = {
    scope: "startup", stage: "bootstrap", state: "loading",
    generation: startupGeneration, revision: ++progressRevision,
  };
  post("editor:progress", startupProgress);
  return startupGeneration;
}

export function getPortalStartupGeneration() {
  return startupGeneration;
}

export function notifyPortalProgress(stage, state, error, generation = startupGeneration) {
  if (generation !== startupGeneration || startupProgress.state === "failed"
    || (startupProgress.stage === "editor-ready" && startupProgress.state === "ready")) return null;
  const safeStage = STARTUP_STAGES.has(stage) ? stage : "bootstrap";
  const safeState = PROGRESS_STATES.has(state) ? state : "failed";
  const event = {
    scope: "startup", stage: safeStage, state: safeState,
    generation: startupGeneration, revision: ++progressRevision,
  };
  if (safeState === "failed") {
    event.error = safeError(error);
    if (event.error.category === "unknown" && safeStage === "editor-ready") event.error.category = "runtime";
  }
  startupProgress = event;
  post("editor:progress", event);
  return event;
}

export function notifyPortalResourceProgress(stage, state, error, generation = startupGeneration) {
  if (!RESOURCE_STAGES.has(stage) || generation !== startupGeneration) return null;
  const safeState = PROGRESS_STATES.has(state) ? state : "failed";
  const event = {
    scope: "resource", stage, state: safeState,
    generation, revision: ++progressRevision,
  };
  if (safeState === "failed") event.error = safeError(error);
  resourceProgress = event;
  post("editor:progress", event);
  return event;
}

export function notifyPortalError(stage, error, generation = startupGeneration) {
  const event = notifyPortalProgress(stage, "failed", error, generation);
  if (!event) return null;
  const errorMessage = event.error.status === undefined
    ? `Editor startup failed (${event.error.category}).`
    : `Editor startup failed (HTTP ${event.error.status}).`;
  post("editor:error", {
    scope: "startup",
    generation: event.generation,
    stage: event.stage,
    error: errorMessage,
    diagnostic: event.error,
    revision: event.revision,
  });
  return event;
}

export function getPortalProgress() {
  return { ...startupProgress, error: startupProgress.error ? { ...startupProgress.error } : undefined };
}

function replayPortalState() {
  const progress = { ...startupProgress, replay: true };
  if (startupProgress.error) progress.error = { ...startupProgress.error };
  post("editor:progress", progress);
  if (startupProgress.state === "failed") {
    const diagnostic = startupProgress.error;
    const error = diagnostic.status === undefined
      ? `Editor startup failed (${diagnostic.category}).`
      : `Editor startup failed (HTTP ${diagnostic.status}).`;
    post("editor:error", {
      scope: "startup",
      generation: startupProgress.generation,
      stage: startupProgress.stage,
      error,
      diagnostic,
      revision: startupProgress.revision,
      replay: true,
    });
  } else if (startupProgress.state === "ready" && startupProgress.stage === "editor-ready") {
    post("editor:ready", { replay: true });
  }
  if (resourceProgress && resourceProgress.generation === startupGeneration) {
    const resource = { ...resourceProgress, replay: true };
    if (resourceProgress.error) resource.error = { ...resourceProgress.error };
    post("editor:progress", resource);
  }
}

// portal:init can arrive while catalog/scene/WASM is still loading. Keep the latest
// state in this module so a late init always receives the current status.
window.addEventListener("message", (event) => {
  if (!trustedParentMessage(event)) return;
  const message = event.data;
  if (message?.channel === CHANNEL && message.type === "portal:init") replayPortalState();
});
window.addEventListener("pagehide", (event) => {
  if (!event.persisted) portalActive = false;
});

export function isPortalEmbedded() { return embedded; }
export function notifyPortal(type, payload = {}) { post(type, payload); }

export function requestPortalAPI(path, body) {
  if (!embedded) throw new Error("The editor is not hosted by a portal");
  return new Promise((resolve, reject) => {
    const id = String(++nextId);
    const timer = setTimeout(() => { pending.delete(id); reject(new Error("Portal API request timed out")); }, 30000);
    pending.set(id, { resolve, reject, timer });
    post("api:request", { id, path, body });
  });
}

export function connectPortal(app) {
  if (!embedded) return;
  let editorQueue = Promise.resolve();
  window.addEventListener("message", (event) => {
    if (!trustedParentMessage(event)) return;
    const message = event.data;
    if (!message || message.channel !== CHANNEL) return;
    if (message.type === "api:response") {
      const request = pending.get(message.id);
      if (!request) return;
      pending.delete(message.id);
      clearTimeout(request.timer);
      if (message.error) request.reject(new Error(message.error)); else request.resolve(message.result);
      return;
    }
    if (!message.id || !["editor:load", "editor:snapshot"].includes(message.type)) return;
    // Loading instantiates models asynchronously; snapshots and later loads must wait.
    editorQueue = editorQueue.then(async () => {
      try {
        if (message.type === "editor:load") {
          const root = message.document;
          const exp = root?.Experiment || root;
          const status = typeof exp?.StatusSave === "string" ? JSON.parse(exp.StatusSave) : exp?.StatusSave;
          if (Number(exp?.Type) !== 0 || !Array.isArray(status?.Elements) || !Array.isArray(status?.Wires)) {
            throw new Error("The community item is not a circuit save file");
          }
          await app.loadJson(root, message.meta);
          post("editor:response", { id: message.id, result: { loaded: true } });
        } else {
          const snapshot = { document: app.experiment.toPlsave(), thumbnail: null };
          // A save-file download does not need a synchronous GPU readback.
          if (message.includeThumbnail !== false) {
            try {
              const thumb = document.createElement("canvas");
              thumb.width = 400; thumb.height = 250;
              const context = thumb.getContext("2d");
              if (context) {
                context.drawImage(app.canvas, 0, 0, thumb.width, thumb.height);
                snapshot.thumbnail = thumb.toDataURL("image/jpeg", 0.6);
              }
            } catch { /* The document remains exportable without a thumbnail. */ }
          }
          post("editor:response", { id: message.id, result: snapshot });
        }
      } catch (error) {
        post("editor:response", { id: message.id, error: error.message || String(error) });
      }
    });
  });
  window.addEventListener("pagehide", (event) => {
    if (!event.persisted) app.engine.destroy();
  });
}
