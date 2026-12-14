import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { chromium } from "playwright";

const url = process.env.UI_URL || "http://localhost:12000";
const output = process.env.UI_SCREENSHOTS || "/tmp/phy-ui-verification";
await mkdir(output, { recursive: true });
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH,
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const errors = [];
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
page.on("pageerror", (error) => errors.push(error.message));
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1, `${actual} != ${expected}`);
const visible = (selector) => page.locator(selector).isVisible();
const screenshot = (name) => page.screenshot({ path: `${output}/${name}.png` });
try {
  await page.goto(url);
  await page.waitForFunction(() => document.getElementById("loading").classList.contains("hidden"), null, { timeout: 60000 });
  await page.waitForFunction(() => [...document.querySelectorAll(".thumb")].slice(0, 8).every((img) => img.complete && img.naturalWidth > 0));
  const names = await page.locator(".pname").allTextContents();
  assert.deepEqual(names.slice(0, 8), ["一节电池", "学生电源", "白炽灯泡", "简单开关", "单刀双掷开关", "双刀双掷开关", "滑动变阻器", "定值电阻"]);
  const add = await page.locator("#btn-add").boundingBox();
  near(add.x, 1200); near(add.y, 720); near(add.width, 60);
  const palette = await page.locator("#palette").boundingBox();
  near(palette.x, 145); near(palette.y, 627); near(palette.width, 1035);
  await screenshot("palette");
  await page.click('#palette-tabs [role="tab"]:nth-child(2)');
  assert.equal(await page.locator('#palette-tabs [aria-selected="true"]').textContent(), "仪器仪表");
  await page.click('#palette-tabs [role="tab"]:first-child');
  console.log("PASS palette order, geometry, thumbnails and categories");

  await page.click("#btn-add");
  assert.equal(await page.locator("#palette").evaluate((el) => el.inert), true);
  await page.click("#btn-add");
  assert.equal(await page.locator("#palette").evaluate((el) => el.inert), false);
  await page.click("#btn-more");
  assert.equal(await visible("#more-menu"), true);
  assert.equal(await page.locator("#btn-ar").count(), 0);
  assert.equal(await page.locator("#palette").evaluate((el) => el.inert), true);
  assert.equal(await page.locator(".drawer-row").count(), 6);
  const menu = await page.locator("#more-menu").boundingBox();
  near(menu.x, 907.52); near(menu.height, 800);
  const movedAdd = await page.locator("#btn-add").boundingBox();
  near(movedAdd.x, 827.52);
  await page.waitForTimeout(250);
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
  await page.evaluate((id) => window.__app.select(id), elementId);
  assert.equal(await visible("#component-summary"), true);
  assert.equal(await visible("#inspector"), false);
  assert.equal(await page.locator("#palette").evaluate((el) => el.inert), false, "Placed component keeps the palette open");
  assert.equal(await page.locator(".component-actions button").count(), 2);
  await page.locator('#component-summary button[title="固定位置"]').click();
  assert.equal(await page.evaluate((id) => window.__app.experiment.getElement(id).locked, elementId), true);
  assert.equal(await page.evaluate((id) => JSON.parse(window.__app.experiment.toPlsave().Experiment.StatusSave).Elements.find((item) => item.Identifier === id).IsLocked, elementId), true);
  await page.locator('#component-summary button[title="解锁位置"]').click();
  assert.equal(await page.evaluate((id) => window.__app.experiment.getElement(id).locked, elementId), false);
  await page.locator('.component-actions button[title="展开详细菜单"]').click();
  assert.equal(await visible("#inspector"), true);
  const rotationBefore = await page.evaluate((id) => window.__app.experiment.getElement(id).rotY || 0, elementId);
  await page.locator("#inspector .insp-actions").getByRole("button", { name: "旋转", exact: true }).click();
  const rotationAfter = await page.evaluate((id) => ({
    model: window.__app.experiment.getElement(id).rotY,
    mesh: window.__app.elementObjects.get(id).rotation.y,
  }), elementId);
  assert.ok(Math.abs(rotationAfter.model - rotationBefore - Math.PI / 2) < 1e-6);
  assert.ok(Math.abs(rotationAfter.mesh - rotationAfter.model) < 1e-6);
  assert.equal((await page.locator('.row[data-property="角度 Y"] .stat').textContent()).trim(), `${(rotationAfter.model * 180 / Math.PI).toFixed(1)} °`);
  assert.equal(await visible("#inspector"), true, "Rotation keeps details open");
  assert.equal(await visible(".component-actions"), false, "Rotation does not restore the floating toolbar");
  await page.click("#inspector-close");
  assert.equal(await visible("#component-summary"), true, "Closing details returns to the component summary");
  await page.locator(".summary-title").click();
  near((await page.locator("#inspector").boundingBox()).height, 800);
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
  await page.evaluate(() => window.__app.simulate(false));
  assert.equal(await visible("#inspector"), false, "Simulation refresh must not reopen a closed inspector");
  assert.equal(await page.locator("body").evaluate((body) => body.classList.contains("side-open")), false);
  console.log("PASS real WASM simulation: 3V / 100Ω = 0.03A");

  for (const viewport of [{ width: 2560, height: 1600 }, { width: 1024, height: 768 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    await page.click("#btn-more");
    const box = await page.locator("#more-menu").boundingBox();
    assert.ok(box.x >= 0 && box.x + box.width <= viewport.width + 1);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await screenshot(`menu-${viewport.width}`);
    await page.click("#menu-close", { force: true });
    await page.evaluate((id) => window.__app.select(id), elementId);
    await page.locator(".summary-title").click();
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
  await page.locator("#save-name").fill("本地测试电路");
  await page.locator('#save-form button[type="submit"]').click();
  assert.equal(await visible("#save-dialog"), false);
  await page.click("#btn-more");
  await page.click('[data-act="works"]');
  assert.equal(await visible("#works-panel"), true);
  assert.equal(await page.locator(".work-card").count(), 1);
  assert.equal(await page.locator(".work-preview img").count(), 1);
  await page.locator(".work-card .work-load").click();
  assert.equal(await visible("#works-panel"), false);
  console.log("PASS save-name dialog, thumbnail-backed local works and load");
  assert.deepEqual(errors, []);
  console.log(`PASS 2560×1600, 1024×768 and portrait layouts; no page errors. Screenshots: ${output}`);
} finally {
  await browser.close();
}
