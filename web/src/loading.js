// 首屏加载占位控制：慢加载时给用户明确的进度反馈，避免白屏/空加载。
const el = () => document.getElementById("loading");
const fill = () => document.getElementById("loading-fill");
const status = () => document.getElementById("loading-status");

export function setLoading(percent, text) {
  const f = fill();
  if (f && percent != null) f.style.width = `${Math.max(0, Math.min(100, percent))}%`;
  const s = status();
  if (s && text) s.textContent = text;
}

export function hideLoading() {
  const l = el();
  if (!l) return;
  l.classList.add("hidden");
  // 淡出结束后彻底移除，避免无谓的层级开销
  setTimeout(() => l.remove(), 400);
}

export function showLoadingError(msg) {
  const l = el();
  if (!l) return;
  const s = status();
  if (s) {
    s.textContent = "加载失败：" + msg;
    s.classList.add("error");
  }
}
