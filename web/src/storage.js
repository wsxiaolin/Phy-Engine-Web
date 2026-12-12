// 本地存档：临时自动存档 + 具名作品列表，全部落在 localStorage。
// 文档格式与 .plsave 完全一致（引擎原生信封），导出/导入互通。

const AUTOSAVE_KEY = "phyweb.autosave.v1";
const WORKS_KEY = "phyweb.works.v1";

function readJSON(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function writeJSON(key, val) {
  try {
    localStorage.setItem(key, JSON.stringify(val));
    return true;
  } catch (e) {
    // 超配额等异常时返回失败，由调用方提示
    console.warn("localStorage write failed", e);
    return false;
  }
}

// ---- 自动存档（单个临时档，随时恢复） ----
export function saveAutosave(plsave) {
  return writeJSON(AUTOSAVE_KEY, { savedAt: Date.now(), doc: plsave });
}

export function loadAutosave() {
  const a = readJSON(AUTOSAVE_KEY, null);
  if (!a || !a.doc) return null;
  return a;
}

export function clearAutosave() {
  try {
    localStorage.removeItem(AUTOSAVE_KEY);
  } catch {}
}

// ---- 具名作品列表 ----
// 每项 { id, name, savedAt, doc }
export function listWorks() {
  const arr = readJSON(WORKS_KEY, []);
  return Array.isArray(arr) ? arr : [];
}

export function saveWork(name, doc, thumbnail = null) {
  const works = listWorks();
  const id = `${Date.now().toString(36)}-${Math.random().toString(16).slice(2, 6)}`;
  const entry = { id, name: name || "未命名作品", savedAt: Date.now(), doc, thumbnail };
  works.unshift(entry);
  // 最多保留 30 个，超出丢最旧
  const trimmed = works.slice(0, 30);
  const ok = writeJSON(WORKS_KEY, trimmed);
  return ok ? entry : null;
}

export function deleteWork(id) {
  const works = listWorks().filter((w) => w.id !== id);
  writeJSON(WORKS_KEY, works);
}

export function getWork(id) {
  return listWorks().find((w) => w.id === id) || null;
}
