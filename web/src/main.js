import "./styles.css";
import { App } from "./app.js";
import { loadCatalog } from "./catalog.js";
import { setLoading, hideLoading, showLoadingError } from "./loading.js";
import { beginPortalStartup, connectPortal, getPortalProgress, isPortalEmbedded, notifyPortal, notifyPortalError, notifyPortalProgress } from "./embed-bridge.js";

window.__plwebEmbedded = isPortalEmbedded();

async function boot() {
  beginPortalStartup();
  const canvas = document.getElementById("viewport");
  setLoading(8, "正在读取元件目录…");
  notifyPortalProgress("catalog", "loading");
  try {
    await loadCatalog();
    notifyPortalProgress("catalog", "ready");
  } catch (error) {
    notifyPortalError("catalog", error);
    throw error;
  }
  setLoading(20, "正在初始化场景…");
  notifyPortalProgress("scene", "loading");
  const app = new App(canvas);
  window.__app = app;
  // App.init 会在房间与引擎加载完成后调用 onReady()，用于收起加载占位。
  await app.init(() => {
    notifyPortalProgress("editor-ready", "ready");
    hideLoading();
    connectPortal(app);
    notifyPortal("editor:ready");
  });
}

boot().catch((err) => {
  console.error(err);
  if (getPortalProgress().state !== "failed") notifyPortalError(getPortalProgress().stage, err);
  showLoadingError(err.message || String(err));
  const t = document.getElementById("toast");
  if (t) {
    t.textContent = "初始化失败：" + err.message;
    t.classList.remove("hidden");
  }
});
