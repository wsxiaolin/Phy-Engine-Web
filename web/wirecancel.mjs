// 回归：抽屉拖拽上桌 + 导线取消连接/选中删除（wirebug 系列探针）
import { chromium } from "playwright";
import { createServer } from "node:http";
import { readFileSync, existsSync } from "node:fs";
import { join, extname } from "node:path";
const ROOT = join(process.cwd(), "dist");
const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".glb": "model/gltf-binary", ".wasm": "application/wasm" };
const srv = createServer((req, res) => {
  let p = req.url.split("?")[0]; if (p === "/") p = "/index.html";
  const f = join(ROOT, p);
  if (!existsSync(f)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { "Content-Type": MIME[extname(f)] || "application/octet-stream" });
  res.end(readFileSync(f));
});
await new Promise((r) => srv.listen(8936, r));
const browser = await chromium.launch({ headless: false, env: { ...process.env, DISPLAY: ":99" } });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, hasTouch: true });
const errors = [];
page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
await page.goto("http://localhost:8936/", { waitUntil: "networkidle" });
await page.waitForFunction(() => window.__app && window.__app.firstFrameMs != null, null, { timeout: 30000 });

// ---- 1. wire disconnect/cancel display state ----
const r1 = await page.evaluate(async () => {
  const app = window.__app;
  app.reset();
  const mk = async (m, x, z, props) => { const e = app.experiment.addElement({ modelId: m, label: m, position: { x, y: 0.78, z }, properties: props }); await app.instantiate(e); return e; };
  const bat = await mk("Battery Source", 0, 0, { 电压: 3 });
  const res = await mk("Resistor", 0.25, 0, { 电阻: 100 });
  app.experiment.addWire(bat.id, 1, res.id, 0, "红色导线");
  app.syncWires();
  const out = {};
  out.wireMeshesBefore = app.wireSystem.group.children.length;
  // 断开连接：点起点 pin → 点对端 pin（已连线）→ 应移除且显示复位
  app.handlePin(app.elementObjects.get(bat.id), 1);
  out.pendingAfterStart = !!app.rails.pendingWire;
  app.handlePin(app.elementObjects.get(res.id), 0);
  const batPin1 = app.elementObjects.get(bat.id).getObjectByName("pins").children[1];
  out.expWiresAfterDisconnect = app.experiment.wires.length;
  out.wireMeshesAfterDisconnect = app.wireSystem.group.children.length;
  out.batPin1HotAfterDisconnect = batPin1.userData.hot;
  out.batPin1MatHot = batPin1.material.color.getHexString();
  out.wireBarHiddenAfter = document.getElementById("wirebar").classList.contains("hidden");
  out.inspectorHiddenAfter = document.getElementById("inspector").classList.contains("hidden");
  // Esc 取消待定接线：pin 复位 + 预览线移除
  app.handlePin(app.elementObjects.get(bat.id), 1);
  const previewBefore = !!app._wirePreview;
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  out.previewShownWhilePending = previewBefore;
  out.pendingAfterEsc = !!app.rails.pendingWire;
  out.batPin1HotAfterEsc = app.elementObjects.get(bat.id).getObjectByName("pins").children[1].userData.hot;
  out.previewRemovedAfterEsc = !app._wirePreview;
  return out;
});

// ---- 2. palette drag to table (real pointer events) ----
await page.evaluate(() => {
  const app = window.__app;
  app.reset();
  // 抽屉初始即展开，勿点 btn-add（会收起）
});
await page.waitForTimeout(200);
const cardCount = await page.locator("#palette-cards .pcard").count();
const card = page.locator("#palette-cards .pcard").first();
const cb = await card.boundingBox();
// 从卡片中心按下，拖到画布中央松手
await page.mouse.move(cb.x + cb.width / 2, cb.y + cb.height / 2);
await page.mouse.down();
await page.mouse.move(640, 380, { steps: 12 });
const placingDuringDrag = await page.evaluate(() => !!window.__app.rails.placing);
await page.mouse.up();
await page.waitForTimeout(400);
const r2 = await page.evaluate(() => {
  const app = window.__app;
  return {
    elementsAfterDrag: app.experiment.elements.length,
    ghostCleanedUp: !app.rails.placing,
    elementLabel: app.experiment.elements[0]?.label,
  };
});

// ---- 3. two-step click still works (no drag started) ----
await page.mouse.click(cb.x + cb.width / 2, cb.y + cb.height / 2); // 点卡片 → 进入放置
const placingAfterClick = await page.evaluate(() => {
  const placing = !!window.__app.rails.placing;
  if (placing) window.__app.cancelPlacing(true); // 清场，给触摸测试干净起点
  return placing;
});

// ---- 3b. TOUCH drag to table（触摸隐式捕获：target 全程锁在卡片）----
// CDP 派发原始触摸序列才会带上隐式指针捕获语义，mouse API 仿不了
await page.evaluate(() => window.__app.reset());
await page.waitForTimeout(200);
const cbT = await page.locator("#palette-cards .pcard").first().boundingBox();
const cdp = await page.context().newCDPSession(page);
const tx = cbT.x + cbT.width / 2;
const ty = cbT.y + cbT.height / 2;
await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: tx, y: ty }] });
const touchSteps = 8;
for (let i = 1; i <= touchSteps; i++) {
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchMove",
    touchPoints: [{ x: tx + ((640 - tx) * i) / touchSteps, y: ty + ((380 - ty) * i) / touchSteps }],
  });
  await page.waitForTimeout(16);
}
const touchDuringDrag = await page.evaluate(() => !!window.__app.rails.placing);
await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
await page.waitForTimeout(400);
const r3b = await page.evaluate(() => {
  const app = window.__app;
  return { touchElements: app.experiment.elements.length, touchGhostClean: !app.rails.placing, touchLabel: app.experiment.elements[0]?.label };
});
cdp.detach();

// ---- 4. wire select via tap + inspector delete button ----
const r4 = await page.evaluate(async () => {
  const app = window.__app;
  app.reset();
  const mk = async (m, x, z, props) => { const e = app.experiment.addElement({ modelId: m, label: m, position: { x, y: 0.78, z }, properties: props }); await app.instantiate(e); return e; };
  const bat = await mk("Battery Source", 0, 0, { 电压: 3 });
  const res = await mk("Resistor", 0.25, 0, { 电阻: 100 });
  app.experiment.addWire(bat.id, 1, res.id, 0, "红色导线");
  app.syncWires();
  // 投影导线曲线中点到屏幕坐标（与 pickWire 同套数学）
  const r = app.canvas.getBoundingClientRect();
  const mid = [...app.wireSystem.views.values()][0].curve.getPoints(24)[12].clone().project(app.world.camera);
  return { wireViews: app.wireSystem.views.size, sx: r.left + ((mid.x + 1) / 2) * r.width, sy: r.top + ((-mid.y + 1) / 2) * r.height };
});
await page.mouse.click(r4.sx, r4.sy);
const sel = await page.evaluate(() => {
  const app = window.__app;
  const insp = document.getElementById("inspector");
  const delBtn = [...insp.querySelectorAll(".insp-actions .btn.danger")].find((b) => b.textContent === "删除");
  return { selected: !!app.rails.selWire, inspectorHidden: insp.classList.contains("hidden"), hasDeleteBtn: !!delBtn };
});
await page.evaluate(() => {
  const delBtn = [...document.querySelectorAll(".insp-actions .btn.danger")].find((b) => b.textContent === "删除");
  if (delBtn) delBtn.click();
});
await page.waitForTimeout(300);
const afterDel = await page.evaluate(() => ({
  wires: window.__app.experiment.wires.length,
  meshes: window.__app.wireSystem.group.children.length,
  toast: document.getElementById("toast")?.textContent,
}));
console.log("wire-select+delete:", JSON.stringify(sel), JSON.stringify(afterDel));
console.log("disconnect/cancel:", JSON.stringify(r1, null, 1));
console.log("palette drag (mouse):", JSON.stringify({ cardCount, placingDuringDrag, placingAfterClick, ...r2 }));
console.log("palette drag (touch):", JSON.stringify({ touchDuringDrag, ...r3b }));
console.log("pageerrors:", errors.length ? errors : "none");
await browser.close(); srv.close();
