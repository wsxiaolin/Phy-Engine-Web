const CHANNEL = "plweb2:phy-engine-web:v1";
const embedded = window.parent !== window && new URLSearchParams(location.search).get("portal") === "1";
const pending = new Map();
// file: embeds in packaged Electron have an opaque origin; source checks remain mandatory.
const postOrigin = location.protocol === 'file:' ? '*' : location.origin;
const PROGRESS_STAGES = new Set([
  "bootstrap", "catalog", "scene", "component", "engine-js", "wasm", "editor-ready",
]);
const PROGRESS_STATES = new Set(["loading", "ready", "failed"]);
let nextId = 0;
let progressRevision = 0;
let portalActive = true;
let lastProgress = { stage: "bootstrap", state: "loading", revision: progressRevision };

function post(type, payload = {}) {
  if (embedded && portalActive) window.parent.postMessage({ channel: CHANNEL, type, ...payload }, postOrigin);
}

function trustedParentMessage(event) {
  return embedded && portalActive && event.origin === location.origin && event.source === window.parent;
}

function httpStatus(error, message) {
  const direct = Number(error?.status ?? error?.statusCode);
  if (Number.isInteger(direct) && direct >= 100 && direct <= 599) return direct;
  const match = String(message || '').match(/\b(?:HTTP(?:\/\d(?:\.\d)?)?\s*)?([45]\d{2})\b/i);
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
 * Structured child-to-portal startup event.
 *
 * editor:progress payload:
 *   { stage: 'catalog'|'scene'|'component'|'engine-js'|'wasm'|'editor-ready',
 *     state: 'loading'|'ready'|'failed', revision: number,
 *     error?: { category: 'network'|'http'|'mime'|'parse'|'runtime'|'unknown', status?: number } }
 * editor:error keeps the existing failure signal and repeats { stage, error, revision }.
 * Raw error messages, URLs, query strings, documents and credentials are never sent.
 */
export function notifyPortalProgress(stage, state, error) {
  const safeStage = PROGRESS_STAGES.has(stage) ? stage : "bootstrap";
  const safeState = PROGRESS_STATES.has(state) ? state : "failed";
  const event = { stage: safeStage, state: safeState, revision: ++progressRevision };
  if (safeState === "failed") event.error = safeError(error);
  lastProgress = event;
  post("editor:progress", event);
  return event;
}

export function notifyPortalError(stage, error) {
  const event = notifyPortalProgress(stage, "failed", error);
  const errorMessage = event.error.status === undefined
    ? `Editor startup failed (${event.error.category}).`
    : `Editor startup failed (HTTP ${event.error.status}).`;
  post("editor:error", {
    stage: event.stage,
    error: errorMessage,
    diagnostic: event.error,
    revision: event.revision,
  });
  return event;
}

export function getPortalProgress() {
  return { ...lastProgress, error: lastProgress.error ? { ...lastProgress.error } : undefined };
}

function replayPortalState() {
  const progress = { ...lastProgress, replay: true };
  if (lastProgress.error) progress.error = { ...lastProgress.error };
  post("editor:progress", progress);
  if (lastProgress.state === "failed") {
    post("editor:error", {
      stage: lastProgress.stage,
      error: `Editor startup failed (${lastProgress.error.category}${lastProgress.error.status === undefined ? "" : ` HTTP ${lastProgress.error.status}`}).`,
      diagnostic: lastProgress.error,
      revision: lastProgress.revision,
      replay: true,
    });
  } else if (lastProgress.stage === "editor-ready" && lastProgress.state === "ready") {
    post("editor:ready", { replay: true });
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
          await app.loadJson(root);
          post("editor:response", { id: message.id, result: { loaded: true } });
        } else {
          const thumb = document.createElement("canvas");
          thumb.width = 400; thumb.height = 250;
          const context = thumb.getContext("2d");
          if (context) context.drawImage(app.canvas, 0, 0, thumb.width, thumb.height);
          post("editor:response", { id: message.id, result: {
            document: app.experiment.toPlsave(), thumbnail: context ? thumb.toDataURL("image/jpeg", 0.6) : null,
          } });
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
