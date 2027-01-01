import { categories, itemsIn, isSupported, WIRE_COLORS } from "./catalog.js";
import { thumbnail } from "./components.js";
import { StatisticsChart } from "./chart.js";
import { isDoubleThrow, switchState } from "./interactions.js";
import { multimeterDisplay } from "./meters.js";
import { DIGITAL_CIRCUIT_MODELS, defaultProps } from "./state.js";
import { formatDisplayByte } from "./byte-adapter.js";

export function summaryProperties({ modelId, properties, broken }) {
  if (modelId === "Fuse Component") return { 当前状态: broken ? "已熔断" : "完好" };
  const low = properties.低电平 ?? properties.低电平电压 ?? properties.低电准位 ?? properties.Ll;
  const high = properties.高电平 ?? properties.高电平电压 ?? properties.高电准位 ?? properties.Hl;
  if (!DIGITAL_CIRCUIT_MODELS.has(modelId) && modelId !== "Comparator" && (low == null || high == null)) return properties;

  // Use the solver's level keys without adding defaults to imported files.
  if (modelId === "Schmitt Trigger") {
    const defaults = defaultProps(modelId);
    return { 低电平: properties.低电准位 ?? low ?? defaults.低电准位, 高电平: properties.高电准位 ?? high ?? defaults.高电准位 };
  }
  return { 低电平: low ?? 0, 高电平: high ?? 3 };
}

const outputFields = [["电压", "V"], ["电流", "A"], ["功率", "W"]];
const defaultReadings = outputFields.map(([key, unit]) => [`输出${key}`, key, unit]);
const ledReadings = (colors) => colors.flatMap((color, index) =>
  outputFields.map(([key, unit]) => [`${key} (${color})`, `${key}${index + 1}`, unit]));
const dualReadings = ledReadings(["绿色", "红色"]);
const rgbReadings = ledReadings(["红色", "绿色", "蓝色"]);

export function measurementFields(modelId) {
  if (modelId === "8bit Input" || modelId === "8bit Display") return [];
  if (modelId === "Dual Light-Emitting Diode") return dualReadings;
  if (modelId === "Color Light-Emitting Diode") return rgbReadings;
  return defaultReadings;
}

export function isReadOnlyProperty(modelId, key) {
  if (modelId === "Electricity Meter") return key === "示数";
  if (modelId === "Fuse Component") return key === "开关";
  // The LED adapter uses the forward drop, but the fixed PN model does not.
  if (modelId === "Basic Diode" || modelId === "Photodiode") {
    return ["前向压降", "击穿电压", "额定电流", "响应时间"].includes(key);
  }
  if (["Light-Emitting Diode", "Dual Light-Emitting Diode", "Color Light-Emitting Diode"].includes(modelId)) {
    return key === "反向耐压" || key === "击穿电压";
  }
  return false;
}

export function formatMeasurement(value, unit) {
  const n = Number(value);
  return value != null && value !== "" && Number.isFinite(n) ? `${Number(n.toPrecision(5))} ${unit}` : "--";
}

export function hasReadings(stats) {
  return "电压" in stats || "电流" in stats || "电流1" in stats || "电流2" in stats || "电流3" in stats
    || "状态" in stats || "0" in stats;
}

const summaryNumber = new Intl.NumberFormat("en-US", { useGrouping: false, maximumFractionDigits: 2 });
const summaryScientific = new Intl.NumberFormat("en-US", { notation: "scientific", maximumSignificantDigits: 3 });

function formatSummaryValue(value) {
  const n = typeof value === "string" && value.trim() ? Number(value) : value;
  if (!Number.isFinite(n)) return String(value ?? "");
  if (n === 0) return "0";
  const magnitude = Math.abs(n);
  // Keep small capacitances and transistor parameters visible without rounding them to zero.
  if (magnitude < 0.001 || magnitude >= 1e7) return summaryScientific.format(n).toLowerCase();
  return magnitude < 1 ? String(Number(n.toPrecision(3))) : summaryNumber.format(n);
}

export { formatDisplayByte };

export class UI {
  constructor() {
    this.palette = document.getElementById("palette");
    this.tabsEl = document.getElementById("palette-tabs");
    this.cardsEl = document.getElementById("palette-cards");
    this.inspector = document.getElementById("inspector");
    this.inspTitle = document.getElementById("insp-title");
    this.inspRows = document.getElementById("insp-rows");
    this.wirebar = document.getElementById("wirebar");
    this.swatches = document.getElementById("wire-swatches");
    this.toastEl = document.getElementById("toast");
    this.labelsEl = document.getElementById("labels");
    this.fpsEl = document.getElementById("fps");
    this.perfEl = document.getElementById("perf");
    this.chart = new StatisticsChart();
    this.componentSummary = document.getElementById("component-summary");
    this.componentActions = document.getElementById("component-actions");
    this.removePins = document.getElementById("wire-remove-pins");
    document.getElementById("save-cancel").addEventListener("click", () => this.closeSaveDialog());
    document.getElementById("save-dialog").addEventListener("pointerdown", (event) => {
      if (event.target.id === "save-dialog") this.closeSaveDialog();
    });
    document.getElementById("save-form").addEventListener("submit", (event) => {
      event.preventDefault();
      this.onSave?.(document.getElementById("save-name").value.trim());
      this.closeSaveDialog();
    });
    document.getElementById("inspector-close").addEventListener("click", () => {
      if (this.onInspectorClose) this.onInspectorClose(); else this.hideInspector();
    });
    document.getElementById("save-dialog").addEventListener("keydown", (event) => {
      if (event.key === "Escape") { event.preventDefault(); this.closeSaveDialog(); }
    });
    this.componentSummary.addEventListener("pointerdown", (event) => event.stopPropagation());
    this._toastTimer = null;
    this.labels = new Map();
    this._paletteOpen = true;
    // 数值选择对话框
    this.vdialog = document.getElementById("value-dialog");
    this.vdlgTitle = document.getElementById("vdlg-title");
    this.vdlgRange = document.getElementById("vdlg-range");
    this.vdlgInput = document.getElementById("vdlg-input");
    this.vdlgUnit = document.getElementById("vdlg-unit");
    this.vdlgMin = document.getElementById("vdlg-min");
    this.vdlgCur = document.getElementById("vdlg-cur");
    this.vdlgMax = document.getElementById("vdlg-max");
    this.vdlgSliderWrap = document.getElementById("vdlg-slider-wrap");
    this.vdlgKbWrap = document.getElementById("vdlg-kb-wrap");
    this._vdialogCfg = null;
    this.experimentInfo = document.getElementById("experiment-info");
    this.experimentInfoTitle = document.getElementById("experiment-info-title");
    this.experimentInfoAuthor = document.getElementById("experiment-info-author");
    this.experimentInfoStar = document.getElementById("experiment-info-star");
    this.experimentInfoStars = document.getElementById("experiment-info-stars");
    this.experimentDialog = document.getElementById("experiment-dialog");
    this.experimentDialogTitle = document.getElementById("experiment-dialog-title");
    this.experimentDialogMeta = document.getElementById("experiment-dialog-meta");
    this.experimentDialogBody = document.getElementById("experiment-dialog-body");
    this.arDialog = document.getElementById("ar-dialog");
    this.experimentMeta = null;
    this.setPaletteOpen(true);
    this.bindDrawerGesture(); // 移动端：元件抽屉上下滑动开合（Unity 平板同款）
    this.bindValueDialog();
    this.bindKeyboardAware();
    document.getElementById("experiment-info-close")?.addEventListener("click", () => this.hideExperimentInfo());
    document.getElementById("experiment-dialog-close")?.addEventListener("click", () => this.closeExperimentDialog());
    document.getElementById("ar-dialog-close")?.addEventListener("click", () => this.closeArDialog());
  }

  bindValueDialog() {
    const dlg = this.vdialog;
    if (!dlg) return;
    document.getElementById("vdlg-close")?.addEventListener("click", () => this.closeValueDialog());
    dlg.addEventListener("pointerdown", (e) => { if (e.target === dlg) this.closeValueDialog(); });
    dlg.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        this.closeValueDialog();
      } else if (e.key === "Tab") {
        const controls = [...dlg.querySelectorAll("button, input")].filter((el) => el.getClientRects().length && !el.disabled);
        const first = controls[0], last = controls.at(-1);
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    });
    dlg.querySelectorAll(".vdlg-tab").forEach((t) => {
      t.addEventListener("click", () => this.setValueDialogMode(t.dataset.mode));
    });
    const validInput = (value, cfg) => this.vdlgInput.value.trim() !== "" && Number.isFinite(value)
      && value >= cfg.min && value <= cfg.max && (!cfg.integer || Number.isInteger(value));
    const commitKeyboardValue = () => {
      const cfg = this._vdialogCfg;
      if (!cfg?.keyboardOnly) return;
      const value = Number(this.vdlgInput.value);
      const valid = validInput(value, cfg);
      this.vdlgInput.setAttribute("aria-invalid", String(!valid));
      if (!valid) return;
      cfg.value = value;
      this.updateValueSlider(value);
      if (!Object.is(value, cfg.lastAppliedValue)) {
        cfg.lastAppliedValue = value;
        cfg.onChange?.(value);
      }
    };
    this.vdlgRange?.addEventListener("input", () => {
      const cfg = this._vdialogCfg;
      if (!cfg) return;
      const ratio = Number(this.vdlgRange.value) / 1000;
      const raw = cfg.min > 0 ? cfg.min * (cfg.max / cfg.min) ** ratio : cfg.min + (cfg.max - cfg.min) * ratio;
      const snapped = cfg.step ? Math.round(raw / cfg.step) * cfg.step : raw;
      const v = Math.min(cfg.max, Math.max(cfg.min, Number(snapped.toPrecision(cfg.step ? 12 : 5))));
      cfg.value = v;
      cfg.lastAppliedValue = v;
      this.vdlgInput.value = String(v);
      this.updateValueSlider(v);
      cfg.onChange?.(v);
    });
    this.vdlgInput?.addEventListener("input", () => {
      const cfg = this._vdialogCfg;
      const v = Number(this.vdlgInput.value);
      const valid = validInput(v, cfg);
      this.vdlgInput.setAttribute("aria-invalid", String(!valid));
      if (valid) {
        cfg.value = v;
        this.updateValueSlider(v);
        if (!cfg.keyboardOnly) {
          cfg.lastAppliedValue = v;
          cfg.onChange?.(v);
        }
      }
    });
    this.vdlgInput?.addEventListener("change", commitKeyboardValue);
    this.vdlgInput?.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && this._vdialogCfg?.keyboardOnly) {
        event.preventDefault();
        commitKeyboardValue();
      }
    });
  }

  // 键盘弹出时把对话框上移，避免被软键盘遮挡（visualViewport 高度变化）。
  bindKeyboardAware() {
    const vv = window.visualViewport;
    if (!vv) return;
    const adjust = () => {
      if (!this.vdialog || this.vdialog.classList.contains("hidden")) return;
      const kb = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
      this.vdialog.style.paddingBottom = `${kb + 16}px`;
      this.vdialog.style.alignItems = kb > 40 ? "flex-end" : "center";
    };
    vv.addEventListener("resize", adjust);
    vv.addEventListener("scroll", adjust);
    this.vdlgInput?.addEventListener("focus", () => setTimeout(adjust, 50));
    this.vdlgInput?.addEventListener("blur", () => setTimeout(adjust, 50));
  }

  _fmtTick(v) {
    const u = this._vdialogCfg?.unit || "";
    const n = Number(v);
    const s = String(Number(n.toPrecision(5)));
    return u ? `${s}${u}` : s;
  }

  setValueDialogMode(mode) {
    this.vdialog?.querySelectorAll(".vdlg-tab").forEach((t) => t.classList.toggle("active", t.dataset.mode === mode));
    const kb = mode === "keyboard";
    this.vdlgSliderWrap?.classList.toggle("hidden", kb);
    this.vdlgKbWrap?.classList.toggle("hidden", !kb);
    if (kb) {
      if (this.vdlgInput && this._vdialogCfg) this.vdlgInput.value = this._vdialogCfg.value;
      this.vdlgInput?.focus();
    }
  }

  openValueDialog(cfg) {
    this._dialogPreviousFocus = document.activeElement;
    this._vdialogCfg = cfg;
    cfg.lastAppliedValue = cfg.value;
    this.vdlgInput.setAttribute("aria-invalid", "false");
    // Mobile decimal keyboards can omit the minus sign.
    this.vdlgInput.inputMode = cfg.min < 0 || cfg.keyboardOnly || cfg.step === 0 ? "text" : cfg.integer ? "numeric" : "decimal";
    this.vdialog.querySelector('.vdlg-tab[data-mode="slider"]')?.classList.toggle("hidden", !!cfg.keyboardOnly);
    if (this.vdlgTitle) this.vdlgTitle.textContent = cfg.title;
    if (this.vdlgUnit) this.vdlgUnit.textContent = cfg.unit || "";
    const r = this.vdlgRange;
    if (r) {
      r.min = "0";
      r.max = "1000";
      r.step = "1";
    }
    if (this.vdlgMin) this.vdlgMin.textContent = this._fmtTick(cfg.min);
    if (this.vdlgMax) this.vdlgMax.textContent = this._fmtTick(cfg.max);
    this.updateValueSlider(cfg.value);
    if (this.vdlgInput) this.vdlgInput.value = String(cfg.value);
    this.vdialog?.classList.remove("hidden");
    this.setValueDialogMode(cfg.keyboardOnly ? "keyboard" : "slider");
    if (!cfg.keyboardOnly) document.getElementById("vdlg-close").focus();
  }

  updateValueSlider(value) {
    if (this.vdlgCur) this.vdlgCur.textContent = this._fmtTick(value);
    const { min, max } = this._vdialogCfg;
    const ratio = min > 0 ? Math.log(value / min) / Math.log(max / min) : (value - min) / (max - min || 1);
    const progress = `${Math.min(1, Math.max(0, ratio)) * 100}%`;
    this.vdlgRange.value = String(Math.round(ratio * 1000));
    this.vdlgRange.style.setProperty("--progress", progress);
    this.vdialog.querySelector(".vdlg-ticks").style.setProperty("--progress", progress);
  }

  closeValueDialog() {
    this._vdialogCfg?.onClose?.();
    this._vdialogCfg = null;
    this.vdialog?.classList.add("hidden");
    if (this.vdlgInput) this.vdlgInput.blur();
    this.vdialog.style.paddingBottom = "";
    this.vdialog.style.alignItems = "";
    this._dialogPreviousFocus?.focus();
    this._dialogPreviousFocus = null;
  }

  // 抽屉滑动手势：在 tab 栏（把手区）上下滑动 >30px 切换开合；
  // 绑在 tabs 而非整个 sheet，避免与卡片列表纵向滚动冲突。
  bindDrawerGesture() {
    const bar = this.tabsEl;
    let startY = null, fired = false;
    bar.addEventListener(
      "touchstart",
      (e) => {
        if (e.touches.length === 1) {
          startY = e.touches[0].clientY;
          fired = false;
        } else startY = null;
      },
      { passive: true },
    );
    bar.addEventListener(
      "touchmove",
      (e) => {
        if (startY === null || fired || e.touches.length !== 1) return;
        const dy = e.touches[0].clientY - startY;
        if (Math.abs(dy) > 30) {
          this.setPaletteOpen(dy < 0); // 上滑展开 / 下滑收起
          fired = true;
        }
      },
      { passive: true },
    );
    const end = () => (startY = null);
    bar.addEventListener("touchend", end, { passive: true });
    bar.addEventListener("touchcancel", end, { passive: true });
  }

  enablePaletteThumbnails() {
    this._paletteThumbnailsReady = true;
    this._loadVisibleThumbnails?.();
  }

  buildPalette(onPick, onDragStart) {
    const cats = categories();
    this.tabsEl.innerHTML = "";
    let active = cats[0];
    const render = () => {
      const token = Symbol();
      this._renderToken = token;
      this.cardsEl.innerHTML = "";
      const jobs = [];
      for (const item of itemsIn(active)) {
        const card = document.createElement("button");
        card.type = "button";
        card.className = "pcard" + (isSupported(item.ModelID) ? "" : " unsupported");
        card.title = item.ModelID + (isSupported(item.ModelID) ? "" : "（引擎暂不支持，仅摆放）");
        const img = document.createElement("img");
        img.className = "thumb";
        img.alt = item.FriendlyName || item.ModelID;
        const name = document.createElement("div");
        name.className = "pname";
        name.textContent = item.FriendlyName || item.ModelID;
        card.append(img, name);
        // 卡内 <img> 默认可拖 → 按住卡片拖动会触发原生图片拖放并发出
        // pointercancel，掐断拖拽上桌的指针流（桌面端必现）。禁掉原生拖放
        // 与文字选中，指针事件流才完整。
        img.draggable = false;
        card.addEventListener("dragstart", (e) => e.preventDefault());
        card.addEventListener("click", () => onPick(item));
        // 拖拽上桌：pointerdown 记录起点，由 App 在 window 级判定拖拽意图
        if (onDragStart) card.addEventListener("pointerdown", (e) => onDragStart(item, e));
        this.cardsEl.appendChild(card);
        jobs.push(async () => {
          if (this._renderToken !== token) return;
          try {
            const url = await thumbnail(item.ModelID);
            if (this._renderToken === token) img.src = url;
          } catch { /* Component names remain available without thumbnails. */ }
        });
      }
      this._loadVisibleThumbnails = () => {
        // Yield between GPU readbacks to keep menu input responsive in software rendering.
        const next = async () => {
          if (this._renderToken !== token || !jobs.length) return;
          await jobs.shift()();
          setTimeout(next, 0);
        };
        if (jobs.length) setTimeout(next, 0);
      };
      if (this._paletteThumbnailsReady) this._loadVisibleThumbnails();
      this.cardsEl.scrollLeft = 0;
    };
    this.tabsEl.setAttribute("role", "tablist");
    for (const c of cats) {
      const t = document.createElement("button");
      t.type = "button";
      t.setAttribute("role", "tab");
      t.setAttribute("aria-selected", String(c === active));
      t.className = "tab" + (c === active ? " active" : "");
      t.textContent = c;
      t.addEventListener("click", () => {
        active = c;
        [...this.tabsEl.children].forEach((x) => {
          x.classList.toggle("active", x.textContent === c);
          x.setAttribute("aria-selected", String(x.textContent === c));
        });
        render();
      });
      this.tabsEl.appendChild(t);
    }
    render();
  }

  setPaletteOpen(open) {
    this._paletteOpen = open;
    this.palette.classList.toggle("collapsed", !open);
    this.palette.inert = !open;
    document.getElementById("btn-add").setAttribute("aria-expanded", String(open));
    // 抽屉展开时让开摇杆：窄屏下 joystick(z6) 压住抽屉首排卡片，无法点选
    document.body.classList.toggle("palette-open", open);
  }
  togglePalette() {
    this.setPaletteOpen(!this._paletteOpen);
  }

  buildWireBar(onColor, activeName) {
    this.swatches.innerHTML = "";
    for (const c of WIRE_COLORS) {
      const s = document.createElement("button");
      s.type = "button";
      s.className = "swatch";
      s.setAttribute("aria-pressed", String(c.name === activeName));
      s.textContent = c.name;
      s.style.background = "#" + c.hex.toString(16).padStart(6, "0");
      s.title = c.name;
      s.addEventListener("click", () => {
        for (const swatch of this.swatches.children) swatch.setAttribute("aria-pressed", String(swatch === s));
        onColor(c.name);
      });
      this.swatches.appendChild(s);
    }
  }

  toggleWireBar() {
    this.wirebar.classList.toggle("hidden");
  }
  showWireBar() {
    this.wirebar.classList.remove("hidden");
  }
  hideWireBar() {
    this.wirebar.classList.add("hidden");
  }

  showComponentSummary(element, units, onDelete) {
    this.componentSummary.dataset.id = element.id;
    this.componentSummary.innerHTML = "";
    const title = document.createElement("div");
    title.className = "summary-title";
    title.textContent = element.label;
    title.title = element.label;
    const head = document.createElement("div");
    head.className = "summary-head";
    head.append(title);
    for (const [label, icon, run] of [
      ["详细", '<path d="M11 22H3V2h20v11M6 6h14M6 10h7M6 14h5" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="m13 16 5 6 5-6z" fill="currentColor"/>', () => this.onExpandSummary?.(element.id)],
      ["删除", '<path d="M4 4h16v3H4ZM8 2h8v2H8ZM5 8h14v12a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2Z" fill="currentColor"/>', onDelete],
    ]) {
      const button = document.createElement("button");
      button.type = "button";
      button.setAttribute("aria-label", label);
      button.title = label;
      button.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${icon}</svg>`;
      button.onclick = run;
      head.appendChild(button);
    }
    this.componentSummary.appendChild(head);
    const stats = Object.entries(summaryProperties(element)).filter(([key]) =>
      key !== "锁定" && key !== "拔出" && !(key === "开关" && isDoubleThrow(element.modelId))).slice(0, 2);
    for (const [key, value] of stats) {
      const row = document.createElement("div");
      row.className = "summary-row";
      const unit = key === "低电平" || key === "高电平" ? "V" : units[key] || "";
      const label = document.createElement("span");
      label.textContent = key;
      label.title = key;
      const number = document.createElement("strong");
      number.dataset.summaryProperty = key;
      number.textContent = formatSummaryValue(key === "开关" ? switchState(element) : value);
      const suffix = document.createElement("i");
      suffix.textContent = unit;
      row.append(label, number, suffix);
      this.componentSummary.appendChild(row);
    }
    this.componentSummary.classList.remove("hidden");
    this.componentActions.classList.remove("hidden");
  }

  openSaveDialog(defaultName, onSave) {
    this.onSave = onSave;
    const dialog = document.getElementById("save-dialog");
    const input = document.getElementById("save-name");
    input.value = defaultName;
    dialog.classList.remove("hidden");
    input.focus();
    input.select();
  }

  closeSaveDialog() {
    document.getElementById("save-dialog").classList.add("hidden");
    this.onSave = null;
  }

  syncSidePanel() {
    const open = !this.inspector.classList.contains("hidden") || !document.getElementById("more-menu").classList.contains("hidden");
    document.body.classList.toggle("side-open", open);
  }

  showInspector(title, rows, onDelete, onRepair) {
    const scrollTop = this.inspector.scrollTop;
    this.inspTitle.textContent = title;
    this.inspRows.innerHTML = "";
    const chartIcon = () => {
      const s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      s.setAttribute("viewBox", "0 0 24 24");
      s.setAttribute("width", "18");
      s.setAttribute("height", "18");
      s.innerHTML = '<path d="M4 18h16M6 16l4-5 3 3 5-7" fill="none" stroke="#2f7de1" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>';
      return s;
    };
    for (const row of rows) {
      if (row.type === "section") {
        const h = document.createElement("div");
        h.className = "insp-section";
        const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
        icon.setAttribute("viewBox", "0 0 24 24");
        icon.innerHTML = row.label === "空间位置"
          ? '<path d="M12 22S4 13 4 8a8 8 0 1 1 16 0c0 5-8 14-8 14Z" fill="currentColor"/><circle cx="12" cy="8" r="2.5" fill="white"/>'
          : '<path d="M8 18v3h8v-3M9 16c0-4-4-4-4-9a7 7 0 0 1 14 0c0 5-4 5-4 9Z" fill="none" stroke="currentColor" stroke-width="1.5"/>';
        h.append(icon, document.createTextNode(row.label));
        this.inspRows.appendChild(h);
        continue;
      }
      if (row.type === "position-lock") {
        const lock = document.createElement("button");
        lock.type = "button";
        lock.className = "btn insp-position-lock";
        lock.textContent = row.label;
        lock.onclick = row.onClick;
        this.inspRows.appendChild(lock);
        continue;
      }
      if (row.type === "note") {
        const n = document.createElement("div");
        n.className = "row insp-note";
        const lb = document.createElement("span");
        lb.className = "row-label";
        lb.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18"><path d="M13 4L6 14h5l-1 6 7-10h-5z" fill="none" stroke="#e0574a" stroke-width="1.6" stroke-linejoin="round"/></svg>';
        lb.append(document.createTextNode(" " + row.label));
        const v = document.createElement("span");
        v.className = "stat";
        v.style.color = "var(--danger)";
        v.textContent = row.value || "";
        n.append(lb, v);
        this.inspRows.appendChild(n);
        continue;
      }
      const r = document.createElement("div");
      r.className = "row";
      r.dataset.property = row.label;
      const label = document.createElement("span");
      label.className = "row-label";
      label.append(document.createTextNode(row.label));
      if (row.onChart) {
        const chart = document.createElement("button");
        chart.className = "stat-chart";
        chart.setAttribute("aria-label", `${row.label}时间图表`);
        chart.append(chartIcon());
        chart.onclick = row.onChart;
        label.append(chart);
      }
      if (/^(位置|角度)/.test(row.label)) r.classList.add("coordinate");
      if (row.type === "stat" || row.type === "note-stat") {
        const v = document.createElement("span");
        v.className = "stat";
        this.setStatistic(v, row.value);
        r.append(label, v);
      } else if (row.type === "value") {
        // 可点击编辑：显示当前值+单位，点击弹出数值选择对话框
        r.classList.add("editable");
        const v = document.createElement("span");
        v.className = "stat";
        this.setStatistic(v, row.value);
        r.append(label, v);
        r.addEventListener("click", () => row.onClick?.());
      } else if (row.type === "select") {
        const sel = document.createElement("select");
        for (const [val, text] of row.options) {
          const o = document.createElement("option");
          o.value = String(val);
          o.textContent = text;
          sel.appendChild(o);
        }
        sel.value = String(row.value);
        sel.disabled = !!row.disabled;
        sel.setAttribute("aria-label", row.label);
        sel.addEventListener("change", () => row.onChange(sel.value));
        r.append(label, sel);
      } else {
        const input = document.createElement("input");
        input.value = row.value;
        input.addEventListener("change", () => row.onChange(input.value));
        r.append(label, input);
      }
      this.inspRows.appendChild(r);
    }
    const trash = document.getElementById("btn-insp-del");
    if (trash) {
      trash.hidden = !onDelete;
      trash.onclick = onDelete || null;
    }
    const actions = this.inspector.querySelector(".insp-actions");
    actions.innerHTML = "";
    if (onRepair) {
      const b = document.createElement("button");
      b.className = "btn";
      b.textContent = "维修";
      b.onclick = onRepair;
      actions.appendChild(b);
    }
    if (onDelete) {
      const b = document.createElement("button");
      b.className = "btn danger";
      b.textContent = "删除";
      b.onclick = onDelete;
      actions.appendChild(b);
    }
    this.inspector.classList.remove("hidden");
    this.inspector.scrollTop = scrollTop;
    this.syncSidePanel();
  }

  switchStateText(element) {
    const on = switchState(element) === 1;
    return element.modelId === "Logic Input" ? (on ? "高电平" : "低电平") : (on ? "闭合" : "断开");
  }

  updateSummaryValues(element) {
    if (this.componentSummary.dataset.id !== element.id) return;
    const properties = summaryProperties(element);
    for (const node of this.componentSummary.querySelectorAll("[data-summary-property]")) {
      const key = node.dataset.summaryProperty;
      const value = formatSummaryValue(key === "开关" ? switchState(element) : properties[key]);
      if (node.textContent !== value) node.textContent = value;
    }
  }

  updateSwitchState(element) {
    this.updateSummaryValues(element);
    if (this.inspector.classList.contains("hidden")) return;
    const position = this.inspRows.querySelector('[data-property="开关位置"] select');
    if (position) position.value = String(switchState(element));
    const state = this.inspRows.querySelector('[data-property="当前状态"] .stat');
    if (state) state.textContent = this.switchStateText(element);
  }

  updateInspectorStats(element) {
    if (!element || this.inspector.classList.contains("hidden")) return;
    const stats = element.statistics || {};
    const values = { 输出状态: Number(stats.状态) === 1 ? "H" : "L" };
    for (const [label, key, unit] of measurementFields(element.modelId)) values[label] = formatMeasurement(stats[key], unit);
    if (element.modelId === "Multimeter") values["屏显读数"] = multimeterDisplay(element, stats) || "—";
    if (element.modelId === "Electricity Meter") values.示数 = formatMeasurement(element.properties?.示数 ?? stats.示数 ?? 0, "Wh");
    if (element.modelId === "Fuse Component") values.当前状态 = summaryProperties(element).当前状态;
    const byteInput = element.modelId === "8bit Input";
    const byteBoard = byteInput || element.modelId === "8bit Display";
    if (byteBoard) {
      const display = formatDisplayByte(byteInput ? element.properties : stats);
      values["十进制显示值"] = display.decimal;
      values["二进制显示值"] = display.binary;
      values["十六进制显示值"] = display.hex;
      values["ASCII显示值"] = display.ascii;
    }
    // A setting and a measurement can share a label, e.g. battery voltage.
    for (const row of this.inspRows.querySelectorAll(".row[data-property]:not(.editable)")) {
      const value = values[row.dataset.property];
      const stat = row.querySelector(".stat");
      if (value !== undefined && stat && stat.textContent !== value) {
        stat.replaceChildren();
        this.setStatistic(stat, value);
      }
    }
    const status = this.inspRows.querySelector(".insp-note .row-label");
    const powered = byteBoard ? "0" in stats : hasReadings(stats);
    if (status) status.lastChild.textContent = " " + (powered ? "已通电" : "尚未通电");
  }

  setStatistic(element, value) {
    const match = String(value ?? "").match(/^(.*?)\s+(V|A|W|Wh|Ω|F|H|Hz|s|lx|°|°C|A\/V²|V⁻¹)$/);
    if (!match) { element.textContent = value; return; }
    const unit = document.createElement("span");
    unit.className = "stat-unit";
    unit.textContent = ` ${match[2]}`;
    element.append(document.createTextNode(match[1]), unit);
  }

  hideInspector() {
    if (this._vdialogCfg) this.closeValueDialog();
    this.inspector.classList.add("hidden");
    this.inspRows.replaceChildren();
    this.chart.close();
    this.syncSidePanel();
  }

  toast(msg) {
    this.toastEl.textContent = msg;
    this.toastEl.classList.remove("hidden");
    clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => this.toastEl.classList.add("hidden"), 2600);
  }

  // 社区实验信息条：对应客户端 Region Information（标题 / by 作者 / 收藏数 / 关闭）。
  setExperimentInfo(meta) {
    this.experimentMeta = meta || null;
    if (!this.experimentInfo) return;
    const title = meta?.Subject?.trim?.() || "";
    const author = meta?.User?.Nickname?.trim?.() || "";
    const stars = Number(meta?.Stars) || 0;
    if (!title && !author) {
      this.hideExperimentInfo();
      return;
    }
    this.experimentInfoTitle.textContent = title || "未命名实验";
    this.experimentInfoAuthor.textContent = author ? `by ${author}` : "";
    this.experimentInfoStars.textContent = stars > 0 ? String(stars) : "";
    this.experimentInfoStar?.setAttribute("aria-label", stars > 0 ? `${stars} 人收藏` : "收藏");
    this.experimentInfo.classList.remove("hidden");
  }

  hideExperimentInfo() {
    this.experimentInfo?.classList.add("hidden");
  }

  openExperimentInfo() {
    if (!this.experimentDialog) return;
    const meta = this.experimentMeta || {};
    const title = meta.Subject?.trim?.() || "实验简介";
    const author = meta.User?.Nickname?.trim?.() || "";
    const stars = Number(meta.Stars) || 0;
    this.experimentDialogTitle.textContent = title;
    this.experimentDialogMeta.textContent = [
      author ? `by ${author}` : "",
      stars > 0 ? `★ ${stars}` : "",
      Number(meta.Comments) > 0 ? `${Number(meta.Comments)} 条讨论` : "",
    ].filter(Boolean).join(" · ") || "社区实验";
    this.experimentDialogBody.replaceChildren();
    const description = meta.Description;
    const paragraphs = Array.isArray(description) ? description : description ? [description] : [];
    if (!paragraphs.length) {
      const empty = document.createElement("p");
      empty.textContent = "这个实验还没有简介。";
      this.experimentDialogBody.appendChild(empty);
    } else {
      for (const text of paragraphs) {
        const p = document.createElement("p");
        p.textContent = String(text);
        this.experimentDialogBody.appendChild(p);
      }
    }
    if (!this.experimentDialog.open) this.experimentDialog.showModal();
  }

  closeExperimentDialog() {
    if (this.experimentDialog?.open) this.experimentDialog.close();
  }

  openArInfo() {
    if (!this.arDialog) return;
    if (!this.arDialog.open) this.arDialog.showModal();
  }

  closeArDialog() {
    if (this.arDialog?.open) this.arDialog.close();
  }

  setFps(fps) {
    // <10 fps 保留 1 位小数：headless/低端机 0.3fps 不会误显为 0
    this.fpsEl.textContent = `${fps >= 10 ? Math.round(fps) : fps.toFixed(1)} fps`;
  }

  setPerf(text) {
    this.perfEl.textContent = text;
  }

  updateLabels(entries, camera, renderer) {
    const seen = new Set();
    const w = renderer.domElement.clientWidth;
    const h = renderer.domElement.clientHeight;
    const v = new (camera.position.constructor)();
    for (const { id, world, text, kind } of entries) {
      seen.add(id);
      let el = this.labels.get(id);
      if (!el) {
        el = document.createElement("div");
        el.className = `label ${kind}`;
        el.dataset.componentId = id;
        this.labelsEl.appendChild(el);
        this.labels.set(id, el);
      }
      if (el.textContent !== text) el.textContent = text;
      v.copy(world).project(camera);
      const visible = v.z >= -1 && v.z <= 1;
      el.style.display = visible ? "" : "none";
      el.style.left = `${((v.x + 1) / 2) * w}px`;
      el.style.top = `${((-v.y + 1) / 2) * h}px`;
    }
    for (const [id, el] of this.labels) {
      if (!seen.has(id)) {
        el.remove();
        this.labels.delete(id);
      }
    }
  }
}
