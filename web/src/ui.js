import { categories, itemsIn, isSupported, WIRE_COLORS } from "./catalog.js";
import { thumbnail } from "./components.js";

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
    document.body.classList.add("palette-open"); // 初始展开，与 setPaletteOpen 同步
    this.bindDrawerGesture(); // 移动端：元件抽屉上下滑动开合（Unity 平板同款）
    this.bindValueDialog();
    this.bindKeyboardAware();
  }

  bindValueDialog() {
    const dlg = this.vdialog;
    if (!dlg) return;
    document.getElementById("vdlg-close")?.addEventListener("click", () => this.closeValueDialog());
    dlg.addEventListener("pointerdown", (e) => { if (e.target === dlg) this.closeValueDialog(); });
    dlg.querySelectorAll(".vdlg-tab").forEach((t) => {
      t.addEventListener("click", () => this.setValueDialogMode(t.dataset.mode));
    });
    this.vdlgRange?.addEventListener("input", () => {
      const v = Number(this.vdlgRange.value);
      if (this.vdlgCur) this.vdlgCur.textContent = this._fmtTick(v);
      this._vdialogCfg?.onChange?.(v);
    });
    this.vdlgInput?.addEventListener("input", () => {
      const v = Number(this.vdlgInput.value);
      if (Number.isFinite(v)) this._vdialogCfg?.onChange?.(v);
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
    const a = Math.abs(n);
    const s = a >= 100 ? n.toFixed(0) : a >= 10 ? n.toFixed(1) : n.toFixed(2);
    return u ? `${s} ${u}` : s;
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
    this._vdialogCfg = cfg;
    if (this.vdlgTitle) this.vdlgTitle.textContent = cfg.title;
    if (this.vdlgUnit) this.vdlgUnit.textContent = cfg.unit || "";
    const r = this.vdlgRange;
    if (r) {
      r.min = String(cfg.min);
      r.max = String(cfg.max);
      r.step = String(cfg.step);
      r.value = String(cfg.value);
    }
    if (this.vdlgMin) this.vdlgMin.textContent = this._fmtTick(cfg.min);
    if (this.vdlgMax) this.vdlgMax.textContent = this._fmtTick(cfg.max);
    if (this.vdlgCur) this.vdlgCur.textContent = this._fmtTick(cfg.value);
    if (this.vdlgInput) this.vdlgInput.value = String(cfg.value);
    this.setValueDialogMode("slider");
    this.vdialog?.classList.remove("hidden");
  }

  closeValueDialog() {
    this.vdialog?.classList.add("hidden");
    if (this.vdlgInput) this.vdlgInput.blur();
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

  buildPalette(onPick, onDragStart) {
    const cats = categories();
    this.tabsEl.innerHTML = "";
    let active = cats[0];
    const render = () => {
      const token = Symbol();
      this._renderToken = token;
      this.cardsEl.innerHTML = "";
      for (const item of itemsIn(active)) {
        const card = document.createElement("div");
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
        thumbnail(item.ModelID)
          .then((url) => {
            if (this._renderToken === token) img.src = url;
          })
          .catch(() => {});
      }
      this.cardsEl.scrollLeft = 0;
    };
    for (const c of cats) {
      const t = document.createElement("div");
      t.className = "tab" + (c === active ? " active" : "");
      t.textContent = c;
      t.addEventListener("click", () => {
        active = c;
        [...this.tabsEl.children].forEach((x) => x.classList.toggle("active", x.textContent === c));
        render();
      });
      this.tabsEl.appendChild(t);
    }
    render();
  }

  setPaletteOpen(open) {
    this._paletteOpen = open;
    this.palette.classList.toggle("collapsed", !open);
    // 抽屉展开时让开摇杆：窄屏下 joystick(z6) 压住抽屉首排卡片，无法点选
    document.body.classList.toggle("palette-open", open);
  }
  togglePalette() {
    this.setPaletteOpen(!this._paletteOpen);
  }

  buildWireBar(onColor, activeName) {
    this.swatches.innerHTML = "";
    for (const c of WIRE_COLORS) {
      const s = document.createElement("div");
      s.className = "swatch" + (c.name === activeName ? " active" : "");
      s.style.background = "#" + c.hex.toString(16).padStart(6, "0");
      s.title = c.name;
      s.addEventListener("click", () => {
        [...this.swatches.children].forEach((x) => x.classList.remove("active"));
        s.classList.add("active");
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

  showInspector(title, rows, onRotate, onDelete, onRepair) {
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
        h.textContent = row.label;
        this.inspRows.appendChild(h);
        continue;
      }
      if (row.type === "note") {
        const n = document.createElement("div");
        n.className = "row";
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
      const label = document.createElement("span");
      label.className = "row-label";
      if (row.type === "stat" || row.type === "note-stat") label.append(chartIcon());
      label.append(document.createTextNode(" " + row.label));
      if (row.type === "stat" || row.type === "note-stat") {
        const v = document.createElement("span");
        v.className = "stat";
        v.textContent = row.value;
        r.append(label, v);
      } else if (row.type === "value") {
        // 可点击编辑：显示当前值+单位，点击弹出数值选择对话框
        r.classList.add("editable");
        const v = document.createElement("span");
        v.className = "stat";
        v.textContent = row.value;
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
    if (trash) trash.onclick = onDelete || null;
    const actions = this.inspector.querySelector(".insp-actions");
    actions.innerHTML = "";
    if (onRepair) {
      const b = document.createElement("button");
      b.className = "btn";
      b.textContent = "维修";
      b.onclick = onRepair;
      actions.appendChild(b);
    }
    if (onRotate) {
      const b = document.createElement("button");
      b.className = "btn";
      b.textContent = "旋转";
      b.onclick = onRotate;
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
  }

  hideInspector() {
    this.inspector.classList.add("hidden");
  }

  toast(msg) {
    this.toastEl.textContent = msg;
    this.toastEl.classList.remove("hidden");
    clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => this.toastEl.classList.add("hidden"), 2600);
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
    for (const { id, world, text } of entries) {
      seen.add(id);
      let el = this.labels.get(id);
      if (!el) {
        el = document.createElement("div");
        el.className = "label";
        this.labelsEl.appendChild(el);
        this.labels.set(id, el);
      }
      el.textContent = text;
      v.copy(world).project(camera);
      const visible = v.z < 1;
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
