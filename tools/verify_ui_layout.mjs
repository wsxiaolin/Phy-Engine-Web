import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
const require = createRequire(new URL("../web/package.json", import.meta.url));
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");

const url = process.env.UI_URL || "http://localhost:12000";
const output = process.env.UI_SCREENSHOTS || "/tmp/phy-ui-verification";
await mkdir(output, { recursive: true });
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH,
  args: ["--no-sandbox", "--enable-unsafe-swiftshader"],
});
const errors = [];
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
if (process.env.CI) page.setDefaultTimeout(90_000);
page.on("pageerror", (error) => errors.push(error.message));
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1, `${actual} != ${expected}`);
const visible = (selector) => page.locator(selector).isVisible();
const exact = (name) => ({ name, exact: true });
const showDetails = () => page.locator("#component-summary").getByRole("button", exact("详细")).click();
const switchButton = (action) => page.locator(`#component-actions [data-interaction="${action}"]`);
try {
  await page.goto(url);
  await page.waitForFunction(() => !!window.__app, null, { timeout: 120000 });
  await page.evaluate(() => { window.__app.ui.enablePaletteThumbnails = () => {}; });
  await page.waitForFunction(() => window.__app?.firstFrameMs && !document.getElementById("loading"), null, { timeout: 120000 });
  // SwiftShader otherwise redraws the room and its shadow map on every idle
  // frame while Playwright waits for DOM actions. Keep the real animation loop
  // (simulation, chart, labels, transforms) and draw at visual checkpoints.
  const frames = await page.evaluateHandle(() => {
    const { renderer, scene, camera } = window.__app.world;
    const render = renderer.render.bind(renderer);
    let live = false, draws = 0, idle = 0;
    renderer.render = (target, view) => {
      if (live || target !== scene || view !== camera) {
        draws++;
        return render(target, view);
      }
      // Three normally updates these during render, including for picking.
      scene.updateMatrixWorld();
      camera.updateMatrixWorld();
      idle++;
    };
    return {
      async draw() {
        await new Promise(requestAnimationFrame);
        render(scene, camera);
        draws++;
      },
      setLive(value) { live = value; },
      stats() { return { draws, idle }; },
    };
  });
  const draw = () => frames.evaluate((f) => f.draw());
  const screenshot = async (name) => {
    await draw();
    await page.screenshot({ path: `${output}/${name}.png` });
  };
  const pause = page.locator("#btn-pause");
  assert.equal(await pause.getAttribute("aria-label"), "开始仿真");
  await pause.click();
  assert.equal(await pause.getAttribute("aria-label"), "暂停仿真");
  await pause.click();
  assert.equal(await pause.getAttribute("aria-label"), "继续仿真");
  assert.equal(await visible("#btn-pause .play-glyph"), true);
  await pause.click();
  assert.equal(await visible("#btn-pause .pause-glyph"), true);
  const names = await page.locator(".pname").allTextContents();
  assert.deepEqual(names.slice(0, 8), ["一节电池", "学生电源", "白炽灯泡", "简单开关", "单刀双掷开关", "双刀双掷开关", "滑动变阻器", "定值电阻"]);
  const add = await page.locator("#btn-add").boundingBox();
  near(add.x, 1200); near(add.y, 720); near(add.width, 60);
  const palette = await page.locator("#palette").boundingBox();
  near(palette.x, 145); near(palette.y, 627); near(palette.width, 1035);
  const previewScaleX = await page.locator(".pcard .thumb").evaluateAll(images =>
    images.slice(0, 3).map(img => new DOMMatrixReadOnly(getComputedStyle(img).transform).a));
  assert.deepEqual(previewScaleX, [1, -1, 1], "Only the raw Student Source preview needs an X flip");
  await screenshot("palette");
  await page.click('#palette-tabs [role="tab"]:nth-child(2)');
  assert.equal(await page.locator('#palette-tabs [aria-selected="true"]').textContent(), "仪器仪表");
  await page.click('#palette-tabs [role="tab"]:first-child');
  console.log("PASS palette order, geometry, thumbnails and categories");

  await page.click("#btn-add");
  assert.equal(await page.locator("#palette").evaluate((el) => el.inert), true);
  await page.click("#btn-add");
  assert.equal(await page.locator("#palette").evaluate((el) => el.inert), false);
  assert.equal(await page.locator("#btn-ar").count(), 1);
  assert.equal(await visible("#btn-info"), true);
  assert.equal(await visible("#experiment-info"), false, "No community experiment is open yet");
  await page.click("#btn-info");
  assert.equal(await page.locator("#experiment-dialog").evaluate((el) => el.open), true);
  await page.click("#experiment-dialog-close");
  await page.click("#btn-ar");
  assert.equal(await page.locator("#ar-dialog").evaluate((el) => el.open), true);
  await page.click("#ar-dialog-close");
  await page.click("#btn-more");
  assert.equal(await visible("#more-menu"), true);
  assert.equal(await page.locator("#palette").evaluate((el) => el.inert), true);
  assert.equal(await page.locator(".drawer-row").count(), 6);
  const menu = await page.locator("#more-menu").boundingBox();
  near(menu.x, 907.52); near(menu.height, 800);
  const movedAdd = await page.locator("#btn-add").boundingBox();
  near(movedAdd.x, 827.52);
  await page.locator("#palette").evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
  await screenshot("menu");
  await page.click("#btn-speed");
  assert.equal(await visible("#more-menu"), true);
  assert.equal(await visible("#speed-bar"), true);
  await page.locator("#speed-slider").fill("37");
  assert.equal(await page.locator("#speed-label").textContent(), "37轮/s");
  await page.locator("#speed-slider").fill("1");
  assert.equal(await page.locator("#speed-label").textContent(), "1轮/s");
  await screenshot("speed");
  await page.click('[data-act="io"]');
  assert.equal(await visible("#io-menu"), true);
  await page.click("#btn-more");
  assert.equal(await visible("#io-menu"), false);
  console.log("PASS drawer geometry, tool repositioning, speed slider and import/export menu");

  await page.click("#btn-add");
  await page.locator(".pcard").first().click();
  await page.mouse.click(520, 420);
  await page.waitForFunction(() => window.__app.experiment.elements.length === 1);
  const elementId = await page.evaluate(() => window.__app.experiment.elements[0].id);
  // Placement adds the element before its GLB loads; let commitPlacing select it.
  await page.waitForFunction((id) => window.__app.elementObjects.has(id) && window.__app.rails.selection === id, elementId);
  await draw();
  assert.equal(await visible("#component-summary"), true);
  assert.equal(await visible("#inspector"), false);
  assert.equal(await visible(".component-actions"), true);
  assert.equal(await page.locator("#palette").evaluate((el) => el.inert), false, "Placed component keeps the palette open");
  assert.equal(await page.locator(".component-actions button").count(), 3);
  await page.locator('.component-actions button[title="固定位置"]').click();
  assert.equal(await page.evaluate((id) => window.__app.experiment.getElement(id).locked, elementId), true);
  assert.equal(await page.evaluate((id) => JSON.parse(window.__app.experiment.toPlsave().Experiment.StatusSave).Elements.find((item) => item.Identifier === id).IsLocked, elementId), true);
  await page.locator('.component-actions button[title="解锁位置"]').click();
  assert.equal(await page.evaluate((id) => window.__app.experiment.getElement(id).locked, elementId), false);
  const rotationBefore = await page.evaluate((id) => window.__app.experiment.getElement(id).rotY || 0, elementId);
  await page.locator("#component-actions").getByRole("button", exact("翻转方向")).click();
  const rotationAfter = await page.evaluate((id) => ({
    model: window.__app.experiment.getElement(id).rotY,
    mesh: window.__app.elementObjects.get(id).rotation.y,
  }), elementId);
  assert.ok(Math.abs(Math.abs(rotationAfter.model - rotationBefore) - Math.PI) < 1e-6);
  assert.ok(Math.abs(rotationAfter.mesh - rotationAfter.model) < 1e-6);
  await showDetails();
  assert.equal(await visible("#component-summary"), false);
  assert.equal(await visible("#inspector"), true);
  assert.deepEqual(await page.locator("#inspector .insp-actions button").allTextContents(), ["删除"]);
  const angleZ = parseFloat(await page.locator('.row[data-property="角度 Z"] .stat').textContent());
  const degrees = ((rotationAfter.model * 180 / Math.PI) % 360 + 360) % 360;
  assert.ok(Math.abs(angleZ - degrees) <= 0.01, `Expected Z angle ${degrees}°, got ${angleZ}°`);
  assert.equal(await visible(".component-actions"), false, "The brown toolbar is hidden while details are open");
  await page.locator(".stat-chart").first().click();
  assert.equal(await visible("#chart-panel"), true);
  await page.waitForFunction(() => document.getElementById("chart-line").getAttribute("d").includes("L"));
  await screenshot("inspector");
  await page.locator(".row.editable").filter({ hasText: "输出电压" }).click();
  assert.equal(await visible("#value-dialog"), true);
  assert.equal(await page.locator("#vdlg-title").textContent(), "输出电压");
  const dialog = await page.locator(".vdlg-card").boundingBox();
  near(dialog.width, 640);
  await screenshot("dialog");
  await page.locator("#vdlg-range").fill("1000");
  assert.equal(await page.evaluate((id) => window.__app.experiment.getElement(id).properties.电压, elementId), 10);
  await page.locator('.vdlg-tab[data-mode="keyboard"]').click();
  await page.locator("#vdlg-input").fill("2.5");
  assert.equal(await page.evaluate((id) => window.__app.experiment.getElement(id).properties.电压, elementId), 2.5);
  await page.locator("#vdlg-input").fill("not-a-number");
  assert.equal(await page.locator("#vdlg-input").getAttribute("aria-invalid"), "true");
  assert.equal(await page.evaluate((id) => window.__app.experiment.getElement(id).properties.电压, elementId), 2.5);
  await page.locator("#vdlg-input").fill("1.5");
  await page.click("#vdlg-close");
  assert.equal(await visible("#value-dialog"), false);
  await page.click("#chart-close");
  assert.equal(await visible("#chart-panel"), false);
  console.log("PASS real component placement, inspector, live chart, logarithmic slider and validated keyboard input");

  const positionLock = page.locator("#inspector .insp-position-lock");
  const editableX = page.locator('#inspector .row.editable[data-property="位置 X"]');
  assert.equal(await positionLock.textContent(), "固定位置后编辑");
  assert.equal(await editableX.count(), 0);
  await positionLock.click();
  assert.equal(await positionLock.textContent(), "解锁位置");
  const targetX = parseFloat(await editableX.locator(".stat").textContent()) === -0.12 ? 0.21 : -0.12;
  await editableX.click();
  await page.locator('#value-dialog .vdlg-tab[data-mode="keyboard"]').click();
  await page.locator("#vdlg-input").fill(String(targetX));
  await page.click("#vdlg-close");
  const moved = await page.evaluate((id) => {
    const app = window.__app, el = app.experiment.getElement(id);
    return { locked: el.locked, model: el.position.x, mesh: app.elementObjects.get(id).position.x };
  }, elementId);
  assert.deepEqual(moved, { locked: true, model: targetX, mesh: targetX });
  assert.equal(parseFloat(await editableX.locator(".stat").textContent()), targetX);
  await positionLock.click();
  assert.equal(await page.evaluate((id) => window.__app.experiment.getElement(id).locked, elementId), false);
  assert.equal(await editableX.count(), 0);
  assert.equal(await visible('#inspector .row.editable[data-property="角度 Z"]'), true);
  console.log("PASS inspector lock, position X edit and unlock with rotation still available");

  const result = await page.evaluate(async (id) => {
    const app = window.__app;
    const battery = app.experiment.getElement(id);
    battery.properties.电压 = 3;
    battery.properties.内阻 = 0;
    const resistor = app.experiment.addElement({ modelId: "Resistor", label: "定值电阻", position: { x: 0.2, y: 0.78, z: 0 }, properties: { 电阻: 100 } });
    await app.instantiate(resistor);
    app.experiment.addWire(battery.id, 1, resistor.id, 0, "红色导线");
    app.experiment.addWire(resistor.id, 1, battery.id, 0, "黑色导线");
    app.syncWires();
    app.simulate(false);
    return Math.abs(battery.statistics.电流);
  }, elementId);
  assert.ok(Math.abs(result - 0.03) < 0.001, `Expected 0.03A, received ${result}`);
  await page.click("#inspector-close");
  assert.equal(await visible("#component-summary"), true);
  await page.evaluate(() => window.__app.simulate(false));
  assert.equal(await visible("#inspector"), false, "Simulation refresh must not reopen a closed inspector");
  assert.equal(await page.locator("body").evaluate((body) => body.classList.contains("side-open")), false);
  console.log("PASS real WASM simulation: 3V / 100Ω = 0.03A");

  const batteryAction = page.getByRole("button", exact("拔出电池"));
  const batteryState = () => page.evaluate((id) => {
    const app = window.__app;
    app.simulate(false);
    const battery = app.experiment.getElement(id);
    return { current: Math.abs(battery.statistics.电流), voltage: battery.properties.电压,
      wireCount: app.experiment.wires.length, cellVisible: app.elementObjects.get(id).getObjectByName("Battery").visible };
  }, elementId);
  await draw();
  await batteryAction.click();
  await draw();
  assert.deepEqual(await batteryState(), { current: 0, voltage: 3, wireCount: 2, cellVisible: false });
  await page.locator("#component-summary").getByRole("button", exact("详细")).click();
  await page.locator(".row.editable").filter({ hasText: "拔出" }).click();
  await page.locator('.vdlg-tab[data-mode="keyboard"]').click();
  await page.locator("#vdlg-input").fill("0");
  await page.click("#vdlg-close");
  assert.equal(await page.evaluate((id) => window.__app.elementObjects.get(id).getObjectByName("Battery").visible, elementId), true);
  await page.click("#inspector-close");
  const restored = await batteryState();
  await draw();
  assert.ok(restored.cellVisible && Math.abs(restored.current - 0.03) < 0.001);

  const documentBeforeReload = await page.evaluate(() => window.__app.experiment.toPlsave());
  await showDetails();
  await page.locator('.row.editable').filter({ hasText: '输出电压' }).click();
  assert.equal(await visible('#value-dialog'), true);
  await page.evaluate(async (doc) => {
    // A slow CI runner can drop a component GLB fetch; retry once before failing.
    for (let attempt = 0; ; attempt++) {
      try { await window.__app.loadJson(doc); return; }
      catch (error) { if (attempt) throw error; await new Promise(resolve => setTimeout(resolve, 1000)); }
    }
  }, documentBeforeReload);
  assert.equal(await visible('#value-dialog'), false);
  assert.equal(await visible('#inspector'), false);
  console.log('PASS replacing a circuit clears its previous component editor');

  for (const viewport of [{ width: 2560, height: 1600 }, { width: 1024, height: 768 }, { width: 390, height: 844 }]) {
    console.log(`Checking ${viewport.width}×${viewport.height} layout`);
    await page.setViewportSize(viewport);
    await page.click("#btn-more");
    const box = await page.locator("#more-menu").boundingBox();
    assert.ok(box.x >= 0 && box.x + box.width <= viewport.width + 1);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await screenshot(`menu-${viewport.width}`);
    await page.click("#menu-close", { force: true });
    await page.evaluate((id) => window.__app.select(id), elementId);
    await page.locator("#component-summary").getByRole("button", { name: "详细" }).click();
    await page.locator(".row.editable").filter({ hasText: "输出电压" }).click();
    const modal = await page.locator(".vdlg-card").boundingBox();
    assert.ok(modal.x >= 0 && modal.x + modal.width <= viewport.width);
    await screenshot(`dialog-${viewport.width}`);
    await page.click("#vdlg-close");
    await page.click("#inspector-close", { force: true });
  }
  await page.click("#btn-more");
  await page.click('[data-act="save-work"]');
  assert.equal(await visible("#save-dialog"), true);
  assert.ok((await page.locator(".save-card").boundingBox()).width <= 420);
  await page.locator("#save-name").fill("本地测试电路");
  // saveToLocal renders synchronously and copies the canvas in the submit handler.
  await frames.evaluate((f) => f.setLive(true));
  await page.locator('#save-form button[type="submit"]').click();
  await frames.evaluate((f) => f.setLive(false));
  assert.equal(await visible("#save-dialog"), false);
  await page.click("#btn-more");
  await page.click('[data-act="works"]');
  assert.equal(await visible("#works-panel"), true);
  assert.ok((await page.locator("#works-panel").boundingBox()).width <= 330);
  assert.equal(await page.locator(".work-row").count(), 1);
  assert.equal(await page.locator(".work-thumb img").count(), 1);
  await page.locator(".work-row .work-load").click();
  assert.equal(await visible("#works-panel"), false);
  console.log("PASS save-name dialog, thumbnail-backed local works and load");
  await page.setViewportSize({ width: 1280, height: 800 });
  const ids = await page.evaluate(async () => {
    const app = window.__app;
    app.reset();
    app.resetView();
    app.ui.setPaletteOpen(false);
    const parts = [["Simple Switch", 0, -0.08], ["SPDT Switch", 0.25, 0.05],
      ["DPDT Switch", -0.25, 0.05], ["Push Switch", -0.16, -0.15],
      ["Logic Input", 0.1, 0.18], ["Logic Output", -0.1, 0.18], ["Multimeter", 0.22, -0.13]];
    // Start the independent GLB requests together in this page, in document order.
    const elements = await Promise.all(parts.map(([model, x, z]) => app.addPart(model, x, z)));
    const result = Object.fromEntries(elements.map((el) => [el.modelId, el.id]));
    app.experiment.getElement(result.Multimeter).properties.状态 = 15;
    app.experiment.addWire(result["Logic Input"], 0, result["Logic Output"], 0, "蓝色导线");
    app.syncWires();
    app.simulate(false);
    return result;
  });
  const select = (name) => page.evaluate((id) => window.__app.select(id), ids[name]);
  await select("Simple Switch");
  await screenshot("component-summary");
  // The remaining checks exercise moving switches and live instrument displays.
  await frames.evaluate((f) => f.setLive(true));
  for (const model of ["SPDT Switch", "DPDT Switch"]) {
    await select(model);
    await switchButton("left").click();
    await showDetails();
    assert.equal(await visible("#component-actions"), false);
    const position = page.getByRole("combobox", exact("开关位置"));
    assert.equal(await position.inputValue(), "1");
    await position.selectOption("2");
    await page.click("#inspector-close");
    assert.equal(await switchButton("right").getAttribute("aria-pressed"), "true");
  }
  await select("Push Switch");
  await showDetails();
  await page.getByRole("combobox", exact("默认开关")).selectOption("1");
  const currentState = page.locator('[data-property="当前状态"] .stat');
  assert.equal(await currentState.textContent(), "闭合");
  await page.click("#inspector-close");
  const summaryState = page.locator('[data-summary-property="开关"]');
  await switchButton("hold").focus();
  await page.keyboard.down("Space");
  assert.equal(await summaryState.textContent(), "0");
  await page.keyboard.up("Space");
  assert.equal(await summaryState.textContent(), "1");
  await select("Logic Input");
  const label = (id) => page.locator(`#labels [data-component-id="${id}"]`);
  const logicIds = [ids["Logic Input"], ids["Logic Output"]];
  for (const expected of ["HIGH", "LOW"]) {
    await switchButton("toggle").click();
    await page.waitForFunction(({ logicIds, expected }) => logicIds.every((id) =>
      window.__app.elementObjects.get(id)?.userData.logicScreen?.text === expected), { logicIds, expected });
    for (const id of logicIds) {
      assert.equal(await label(id).count(), 0, `Logic component ${id} must not show a floating label at ${expected}`);
    }
  }
  await select("Multimeter");
  await showDetails();
  assert.notEqual(await page.locator('[data-property="屏显读数"] .stat').textContent(), "—");
  await label(ids.Multimeter).waitFor({ state: "attached" });
  await page.getByRole("combobox", exact("档位")).selectOption("0");
  await label(ids.Multimeter).waitFor({ state: "detached" });
  assert.equal(await page.locator('[data-property="屏显读数"] .stat').textContent(), "—");
  assert.equal(await label(ids["Simple Switch"]).count(), 0, "Ordinary components must not show floating measurements");
  console.log("PASS live logic screens, multimeter readout and editable switch settings");

  await frames.evaluate((f) => f.setLive(false));
  const supply = await page.evaluate(async () => {
    const app = window.__app;
    app.clearDocument();
    const el = await app.addPart("Student Source", 0, 0);
    const group = app.elementObjects.get(el.id);
    const point = (x, y, z) => group.localToWorld(group.position.clone().set(x, y, z));
    const { camera, controls } = app.world;
    controls.minDistance = 0.3;
    camera.position.copy(point(0, 0.12, 0.39));
    controls.target.copy(point(0, 0.068, 0));
    controls.update();
    // Sample the title strip from the front. Its atlas reads left to right.
    const direction = point(0, 0, -1).sub(point(0, 0, 0)).normalize();
    const u = [-0.035, 0.035].map(x => {
      app.raycaster.set(point(x, 0.12, 0.3), direction);
      return app.raycaster.intersectObject(group.getObjectByName("Box003"))[0].uv.x;
    });
    return { u, sockets: group.userData.pinLocal.map(p => Math.round(p.x * 1000)) };
  });
  assert.ok(supply.u[0] < supply.u[1], "Student Source panel text must not be mirrored");
  assert.deepEqual(supply.sockets, [-112, -71, 15, 66], "DC and AC sockets must match catalog X positions (mm)");
  await screenshot("student-source");
  const { draws, idle } = await frames.evaluate((f) => f.stats());
  console.log(`Layout rendering after startup: ${draws} draws, ${idle} idle redraws avoided`);
  if (process.env.REQUIRE_WEBGL === "1") {
    assert.equal(await page.evaluate(() => window.__app.world.renderer.getContext().isContextLost()), false, "Visual artifacts require a functioning WebGL context");
  }
  assert.deepEqual(errors, []);
  console.log(`PASS 2560×1600, 1024×768 and portrait layouts; no page errors. Screenshots: ${output}`);
} finally {
  await browser.close();
}
