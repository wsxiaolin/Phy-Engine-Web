const CHANNEL = "plweb2:phy-engine-web:v1";
const embedded = window.parent !== window && new URLSearchParams(location.search).get("portal") === "1";
const pending = new Map();
// file: embeds in packaged Electron have an opaque origin; source checks remain mandatory.
const postOrigin = location.protocol === 'file:' ? '*' : location.origin;
let nextId = 0;

function post(type, payload = {}) {
  if (embedded) window.parent.postMessage({ channel: CHANNEL, type, ...payload }, postOrigin);
}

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
    if (event.origin !== location.origin || event.source !== window.parent) return;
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
          app.world.renderer.render(app.world.scene, app.world.camera);
          const thumb = document.createElement("canvas");
          thumb.width = 400; thumb.height = 250;
          thumb.getContext("2d").drawImage(app.canvas, 0, 0, thumb.width, thumb.height);
          post("editor:response", { id: message.id, result: {
            document: app.experiment.toPlsave(), thumbnail: thumb.toDataURL("image/jpeg", 0.6),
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
