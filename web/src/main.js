import "./styles.css";
import { App } from "./app.js";
import { loadCatalog } from "./catalog.js";
import { setLoading, hideLoading, showLoadingError } from "./loading.js";
import { connectPortal, isPortalEmbedded, notifyPortal } from "./embed-bridge.js";

window.__plwebEmbedded = isPortalEmbedded();

async function boot() {
  const canvas = document.getElementById("viewport");
  setLoading(8, "正在读取元件目录…");
  await loadCatalog();
  setLoading(20, "正在初始化场景…");
  const app = new App(canvas);
  window.__app = app;
  // App.init 会在房间与引擎加载完成后调用 onReady()，用于收起加载占位。
  await app.init(() => {
    hideLoading();
    connectPortal(app);
    notifyPortal("editor:ready");
  });
}

boot().catch((err) => {
  console.error(err);
  showLoadingError(err.message || String(err));
  notifyPortal("editor:error", { error: err.message || String(err) });
  const t = document.getElementById("toast");
  if (t) {
    t.textContent = "初始化失败：" + err.message;
    t.classList.remove("hidden");
  }
});
