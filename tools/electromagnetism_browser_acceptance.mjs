#!/usr/bin/env node
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { chromium } = require("../web/node_modules/playwright");
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const webRoot = path.join(root, "web");
const artifactDirectory = path.resolve(process.env.ARTIFACT_DIR ?? path.join(root, "artifacts/electromagnetism-browser"));
const baseUrl = process.env.ELECTROMAGNETISM_PREVIEW_URL ?? "http://127.0.0.1:4173/electromagnet.html";
const report = {
  startedAt: new Date().toISOString(),
  referenceImages: [
    "8b6cef666f5ce4ebd2622389921fcfcb97f4bd51872f7bbfc819d75081d1d38a (1920x1200): selected negative test charge, 5 µg metadata, and speed-time plot",
    "b388fd927ce21cb4eb66cd3ad02adc1a8e20747bc6d15d1a3ccadd860527151b (1920x1200): empty scene and exact tray ordering",
  ],
  checks: [],
  pageErrors: [],
  consoleErrors: [],
  requestFailures: [],
  previewLog: "",
  status: "running",
};
let preview;
let browser;
let desktopPage;

function record(name, details = {}) {
  report.checks.push({ name, ...details });
  console.log(`PASS ${name}${Object.keys(details).length ? ` ${JSON.stringify(details)}` : ""}`);
}

function visibleText(texts) {
  return texts.map((text) => text.trim()).filter(Boolean);
}

async function waitForPreview() {
  const deadline = Date.now() + 30_000;
  let lastError;
  while (Date.now() < deadline) {
    if (preview.exitCode != null) throw new Error(`Vite preview exited early (${preview.exitCode}):\n${report.previewLog}`);
    try {
      const response = await fetch(baseUrl);
      if (response.ok) return;
      lastError = new Error(`Preview returned HTTP ${response.status}`);
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Vite preview was not ready: ${lastError?.message ?? "timeout"}\n${report.previewLog}`);
}

async function canvasPoint(page, x, z) {
  const bounds = await page.locator("#scene").boundingBox();
  assert.ok(bounds, "scene must have a visible layout box");
  const scale = Math.min(bounds.width / 3, bounds.height / 2);
  return { x: bounds.x + bounds.width / 2 + x * scale, y: bounds.y + bounds.height / 2 - z * scale };
}

async function clickWorld(page, x, z) {
  const point = await canvasPoint(page, x, z);
  await page.mouse.click(point.x, point.y);
}

async function dragWorld(page, fromX, fromZ, toX, toZ) {
  const start = await canvasPoint(page, fromX, fromZ);
  const finish = await canvasPoint(page, toX, toZ);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move((start.x + finish.x) / 2, (start.y + finish.y) / 2, { steps: 4 });
  await page.mouse.move(finish.x, finish.y, { steps: 6 });
  await page.mouse.up();
}

async function screenshot(page, name) {
  const destination = path.join(artifactDirectory, name);
  await page.screenshot({ path: destination, fullPage: false, animations: "disabled" });
  record("screenshot", { file: name, viewport: await page.evaluate(() => ({ width: innerWidth, height: innerHeight })) });
}

async function screenshotCanvas(page, name) {
  const destination = path.join(artifactDirectory, name);
  await page.locator("#field-canvas").screenshot({ path: destination, animations: "disabled" });
  record("scene canvas screenshot", { file: name, size: await page.locator("#field-canvas").evaluate((canvas) => ({ width: canvas.width, height: canvas.height })) });
}

async function readProbeVector(page, index) {
  await page.locator("#menu-button").click();
  await page.locator("#measure-button").click();
  const line = await page.locator("#dialog-content .readout").nth(index).textContent();
  const components = line?.match(/[-+]?\d\.\d+e[-+]?\d+/gi)?.map(Number) ?? [];
  assert.equal(components.length, 3, `expected a real three-component Rust readout, got ${line}`);
  await page.locator('#info-dialog button[aria-label="关闭说明"]').click();
  return components;
}

async function canvasPixels(page) {
  return page.locator("#field-canvas").evaluate((canvas) => canvas.toDataURL("image/png"));
}

async function waitForCanvas(page) {
  await page.evaluate(() => document.fonts.ready);
  await page.waitForFunction(() => {
    const canvas = document.querySelector("#field-canvas");
    return canvas && canvas.width > 0 && canvas.height > 0;
  });
}

async function assertEmptyStartup(page, label) {
  assert.equal(await page.locator("#tool-tray").isVisible(), true, `${label}: empty scene starts with the component tray open`);
  assert.equal(await page.locator("#property-panel").isVisible(), false, `${label}: no object is selected at startup`);
  await page.waitForTimeout(350);
  assert.equal(await page.locator("#laboratory").getAttribute("data-simulation-time"), null,
    `${label}: an empty scene must not advance synthetic simulation time`);
  record("empty startup", { label });
}

async function run() {
  await mkdir(artifactDirectory, { recursive: true });
  const viteCli = path.join(webRoot, "node_modules/vite/bin/vite.js");
  preview = spawn(process.execPath, [viteCli, "preview", "--host", "127.0.0.1", "--port", "4173", "--strictPort"], {
    cwd: webRoot,
    stdio: ["ignore", "pipe", "pipe"],
  });
  preview.stdout.on("data", (chunk) => { report.previewLog += chunk.toString(); });
  preview.stderr.on("data", (chunk) => { report.previewLog += chunk.toString(); });
  await waitForPreview();

  browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] });
  const desktopContext = await browser.newContext({ viewport: { width: 1920, height: 1200 }, deviceScaleFactor: 1 });
  desktopPage = await desktopContext.newPage();
  desktopPage.on("pageerror", (error) => report.pageErrors.push(error.stack ?? error.message));
  desktopPage.on("console", (message) => {
    if (message.type() === "error") report.consoleErrors.push(message.text());
  });
  desktopPage.on("requestfailed", (request) => report.requestFailures.push({ url: request.url(), error: request.failure()?.errorText }));

  await desktopPage.goto(baseUrl, { waitUntil: "networkidle", timeout: 30_000 });
  await waitForCanvas(desktopPage);
  assert.equal(await desktopPage.evaluate(() => [innerWidth, innerHeight].join("x")), "1920x1200");
  await assertEmptyStartup(desktopPage, "normal URL");
  const legacyUrl = new URL(baseUrl);
  legacyUrl.searchParams.set("fixture", "selected");
  await desktopPage.goto(legacyUrl.toString(), { waitUntil: "networkidle", timeout: 30_000 });
  await waitForCanvas(desktopPage);
  await assertEmptyStartup(desktopPage, "legacy ?fixture=selected URL");
  await desktopPage.goto(baseUrl, { waitUntil: "networkidle", timeout: 30_000 });
  await waitForCanvas(desktopPage);
  assert.equal(await desktopPage.evaluate(() => [innerWidth, innerHeight].join("x")), "1920x1200");
  assert.deepEqual(visibleText(await desktopPage.locator('[role="tab"]').allTextContents()), ["静电场", "静磁场"]);
  const electricOrder = await desktopPage.locator("#electrostatic-tools [data-tool]").evaluateAll((nodes) => nodes.map((node) => node.dataset.tool));
  assert.deepEqual(electricOrder, ["negative", "negative-test", "positive", "positive-test", "uniform-electric"]);
  const magneticTab = desktopPage.locator("#magnetostatic-tab");
  await magneticTab.click();
  assert.equal(await magneticTab.getAttribute("aria-selected"), "true");
  assert.equal(await desktopPage.locator("#magnetostatic-tools").isVisible(), true);
  const magneticOrder = await desktopPage.locator("#magnetostatic-tools [data-tool]").evaluateAll((nodes) => nodes.map((node) => node.dataset.tool));
  assert.deepEqual(magneticOrder, ["magnet", "compass", "uniform-magnetic"]);
  await desktopPage.locator("#electrostatic-tab").click();
  record("tray tab sequence and card ordering", { electricOrder, magneticOrder });
  await screenshot(desktopPage, "01-empty-tray-1920x1200.png");

  const mobileContext = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
  });
  const mobilePage = await mobileContext.newPage();
  mobilePage.on("pageerror", (error) => report.pageErrors.push(error.stack ?? error.message));
  await mobilePage.goto(baseUrl, { waitUntil: "networkidle", timeout: 30_000 });
  await mobilePage.evaluate(() => document.fonts.ready);
  assert.equal(await mobilePage.locator("#tool-tray").isVisible(), true, "mobile scene keeps the tool tray available");
  record("mobile layout", { viewport: await mobilePage.evaluate(() => ({ width: innerWidth, height: innerHeight })) });
  await screenshot(mobilePage, "02-mobile-empty-tray.png");
  await mobileContext.close();

  // Build the comparison scene through the same visible placement controls a user has.
  await desktopPage.locator('[data-tool="negative"]').click();
  await desktopPage.locator("#add-button").click();
  await desktopPage.waitForFunction(() => document.querySelector("#tool-tray").hidden);
  await clickWorld(desktopPage, -0.72, 0.18);
  await desktopPage.waitForFunction(() => document.querySelector("#laboratory").dataset.engine === "ready", null, { timeout: 30_000 });
  assert.equal((await desktopPage.locator("#selected-name").textContent())?.trim(), "负电荷");
  record("place real negative source", { engine: await desktopPage.locator("#laboratory").getAttribute("data-engine-version") });

  assert.equal(await desktopPage.locator("#selection-summary").isVisible(), true);
  assert.equal(await desktopPage.locator("#property-panel").isVisible(), false);
  await desktopPage.locator("#selection-summary").click();
  assert.equal(await desktopPage.locator("#property-panel").isVisible(), true);

  // Drag the locked source as Unity's selected draggable object can be moved.
  await desktopPage.locator("#property-content summary").click();
  const sourceBefore = Number(await desktopPage.locator('#property-content input[aria-label="X 位置"]').inputValue());
  await dragWorld(desktopPage, -0.72, 0.18, -0.64, 0.18);
  const sourceAfter = Number(await desktopPage.locator('#property-content input[aria-label="X 位置"]').inputValue());
  assert.ok(Math.abs(sourceAfter - sourceBefore) > 0.05, `drag must move source position (${sourceBefore} → ${sourceAfter})`);
  record("drag source object", { beforeX: sourceBefore, afterX: sourceAfter });

  // Place a locked bar magnet from the second tab, then add a free negative test charge.
  await desktopPage.locator("#add-button").click();
  await desktopPage.locator("#magnetostatic-tab").click();
  await desktopPage.locator('[data-tool="magnet"]').click();
  await desktopPage.locator("#add-button").click();
  await desktopPage.waitForFunction(() => document.querySelector("#tool-tray").hidden);
  await clickWorld(desktopPage, 0, -0.32);
  await desktopPage.waitForFunction(() => document.querySelector("#laboratory").dataset.engine === "ready");
  assert.equal((await desktopPage.locator("#selected-name").textContent())?.trim(), "条形磁铁");
  assert.equal(await desktopPage.locator("#lock-button").getAttribute("aria-pressed"), "true");
  const probe = { x: .85, z: .45 };
  await clickWorld(desktopPage, probe.x, probe.z);
  assert.equal(await desktopPage.locator("#property-panel").isVisible(), false);
  const magneticFieldBeforeRotation = await readProbeVector(desktopPage, 1);
  await clickWorld(desktopPage, 0, -.32);
  assert.equal((await desktopPage.locator("#selected-name").textContent())?.trim(), "条形磁铁");
  await desktopPage.locator("#selection-summary").click();
  const magnetAngle = desktopPage.locator('#property-content input[aria-label="轴角"]');
  assert.ok(Math.abs(Number(await magnetAngle.inputValue()) - 180) < 1e-9,
    "new bar magnet starts at the Unity axis angle of 180 degrees");
  const magnetBeforeRotation = await desktopPage.locator("#field-canvas").screenshot();
  await screenshotCanvas(desktopPage, "03a-magnet-axis-before-rotation.png");
  await magnetAngle.fill("90");
  await magnetAngle.press("Tab");
  await desktopPage.waitForTimeout(400);
  assert.ok(Math.abs(Number(await magnetAngle.inputValue()) - 90) < 1e-9,
    "manual angle editing remains available while the magnet is locked");
  const magnetAfterRotation = await desktopPage.locator("#field-canvas").screenshot();
  assert.notDeepEqual(magnetAfterRotation, magnetBeforeRotation,
    "the locked magnet and its recomputed real field lines must visibly rotate after editing the axis");
  await writeFile(path.join(artifactDirectory, "03b-magnet-axis-after-rotation.png"), magnetAfterRotation);
  await clickWorld(desktopPage, probe.x, probe.z);
  const magneticFieldAfterRotation = await readProbeVector(desktopPage, 1);
  const magneticFieldDelta = Math.hypot(...magneticFieldBeforeRotation.map((value, index) => value - magneticFieldAfterRotation[index]));
  assert.ok(magneticFieldDelta > 1e-15,
    `editing the magnet axis must update the actual Rust B sample (${magneticFieldBeforeRotation} → ${magneticFieldAfterRotation})`);
  record("edit locked magnet axis and recompute field", { degrees: 90, rustEngine: await desktopPage.locator("#laboratory").getAttribute("data-engine-version"), fieldDeltaTesla: magneticFieldDelta });
  record("place locked bar magnet");

  await desktopPage.locator("#add-button").click();
  await desktopPage.locator("#magnetostatic-tab").click();
  await desktopPage.locator('[data-tool="compass"]').click();
  await desktopPage.locator("#add-button").click();
  await clickWorld(desktopPage, 1.1, .65);
  await desktopPage.waitForFunction(() => document.querySelector("#laboratory").dataset.selectedBody === "compass", null, { timeout: 10_000 });
  assert.equal((await desktopPage.locator("#selected-name").textContent())?.trim(), "指南针");
  assert.equal(await desktopPage.locator("#lock-button").getAttribute("aria-pressed"), "true");
  await desktopPage.locator("#selection-summary").click();
  const compassAngle = desktopPage.locator('#property-content input[aria-label="指针方向"]');
  const initialCompassAngle = Number(await compassAngle.inputValue());
  const compassStartTime = Number(await desktopPage.locator("#laboratory").getAttribute("data-simulation-time"));
  await desktopPage.waitForFunction(({ previousTime, previousAngle }) => {
    const laboratory = document.querySelector("#laboratory");
    const angle = Number(document.querySelector('#property-content input[aria-label="指针方向"]')?.value);
    return Number(laboratory.dataset.simulationTime) > previousTime + .15 && Number.isFinite(angle) && Math.abs(angle - previousAngle) > .1;
  }, { previousTime: compassStartTime, previousAngle: initialCompassAngle }, { timeout: 10_000 });
  const animatedCompassAngle = Number(await compassAngle.inputValue());
  assert.ok(animatedCompassAngle >= 0 && animatedCompassAngle < 360,
    `animated compass angle should be normalized for display: ${animatedCompassAngle}`);
  await compassAngle.focus();
  await compassAngle.fill("270");
  const focusedAngle = await compassAngle.inputValue();
  const focusedAt = Number(await desktopPage.locator("#laboratory").getAttribute("data-simulation-time"));
  await desktopPage.waitForFunction((previous) => Number(document.querySelector("#laboratory").dataset.simulationTime) > previous + .15, focusedAt, { timeout: 5_000 });
  assert.equal(await compassAngle.inputValue(), focusedAngle,
    "animation frames must not overwrite a focused compass angle editor");
  await compassAngle.press("Tab");
  record("animated Compass readout and protected focused editor", { before: initialCompassAngle, animated: animatedCompassAngle, focusedValue: focusedAngle });

  // Freeze the scene while checking a real Rust force on a zero-velocity test charge.
  const pauseButton = desktopPage.locator("#pause-button");
  await pauseButton.click();
  assert.equal(await pauseButton.getAttribute("aria-pressed"), "true");
  const forcePausedAt = Number(await desktopPage.locator("#laboratory").getAttribute("data-simulation-time"));
  await desktopPage.waitForTimeout(300);
  assert.equal(Number(await desktopPage.locator("#laboratory").getAttribute("data-simulation-time")), forcePausedAt,
    "simulation must remain paused while checking the stationary force arrow");

  await desktopPage.locator("#add-button").click();
  await desktopPage.locator("#electrostatic-tab").click();
  await desktopPage.locator('[data-tool="negative-test"]').click();
  await desktopPage.locator("#add-button").click();
  await desktopPage.waitForFunction(() => document.querySelector("#tool-tray").hidden);
  await clickWorld(desktopPage, 0.72, 0.12);
  await desktopPage.waitForFunction(() => document.querySelector("#laboratory").dataset.engine === "ready");
  assert.equal((await desktopPage.locator("#selected-name").textContent())?.trim(), "负试验电荷");
  assert.equal(await desktopPage.locator("#lock-button").getAttribute("aria-pressed"), "false");
  await desktopPage.waitForFunction(() => document.querySelector("#laboratory").dataset.selectedBody === "negative-test", null, { timeout: 5_000 });
  await desktopPage.locator("#menu-button").click();
  await desktopPage.locator("#measure-button").click();
  const forceReadout = await desktopPage.locator("#dialog-content .readout").nth(2).textContent();
  const forceComponents = forceReadout?.match(/[-+]?\d\.\d+e[-+]?\d+/gi)?.map(Number) ?? [];
  assert.ok(forceComponents.some((component) => component !== 0), `stationary test charge needs a non-zero Rust force sample: ${forceReadout}`);
  assert.equal(await desktopPage.locator('#property-content input[aria-label="X 初速度"]').inputValue(), "0");
  await desktopPage.locator('#info-dialog button[aria-label="关闭说明"]').click();
  await desktopPage.locator("#selection-summary").click();
  const stationaryForcePixels = await canvasPixels(desktopPage);
  await screenshotCanvas(desktopPage, "05a-stationary-charge-with-rust-force-arrow.png");
  const showForces = desktopPage.locator("#show-forces");
  assert.equal(await showForces.isChecked(), true);
  await desktopPage.locator("#menu-button").click();
  await showForces.uncheck();
  await desktopPage.locator("#menu-button").click();
  await desktopPage.waitForTimeout(150);
  assert.equal(await desktopPage.locator("#experiment-menu").isVisible(), false);
  const stationaryNoForcePixels = await canvasPixels(desktopPage);
  assert.notEqual(stationaryNoForcePixels, stationaryForcePixels,
    "the raw canvas pixels must change when the zero-velocity Rust force arrow is hidden");
  await screenshotCanvas(desktopPage, "05b-stationary-charge-with-forces-hidden.png");
  await desktopPage.locator("#menu-button").click();
  await showForces.check();
  await desktopPage.locator("#menu-button").click();
  await desktopPage.waitForTimeout(150);
  assert.equal(await desktopPage.locator("#experiment-menu").isVisible(), false);
  record("zero-velocity charge displays real Rust force independently", { engine: await desktopPage.locator("#laboratory").getAttribute("data-engine-version") });

  // Exercise the actual metadata editor with its source value, then give the body a real initial velocity.
  const massInput = desktopPage.locator('#property-content input[aria-label="质量"]');
  const massValue = await massInput.inputValue();
  assert.equal(massValue, "5", "the test-charge metadata should show the source value 5");
  assert.equal(await desktopPage.locator("#property-content .edit-unit").first().textContent(), "µg");
  await massInput.fill(massValue);
  await massInput.press("Tab");
  await desktopPage.locator("#property-content summary").click();
  const velocityInput = desktopPage.locator('#property-content input[aria-label="X 初速度"]');
  await velocityInput.fill("0.0134");
  await velocityInput.press("Tab");
  assert.equal(await desktopPage.locator('#property-content input[aria-label="X 初速度"]').inputValue(), "0.0134");
  record("edit test-charge mass and initial velocity", { mass: massValue, vxMetersPerSecond: "0.0134" });
  await pauseButton.click();
  assert.equal(await pauseButton.getAttribute("aria-pressed"), "false");
  await desktopPage.waitForFunction((previous) => Number(document.querySelector("#laboratory").dataset.simulationTime) > previous, forcePausedAt, { timeout: 5_000 });

  // Verify pause, resume, and the simulation-rate slider through real user events.
  await desktopPage.waitForFunction(() => Number(document.querySelector("#laboratory").dataset.simulationTime) > 0.2, null, { timeout: 10_000 });
  await pauseButton.click();
  assert.equal(await pauseButton.getAttribute("aria-pressed"), "true");
  const pausedAt = Number(await desktopPage.locator("#laboratory").getAttribute("data-simulation-time"));
  await desktopPage.waitForTimeout(350);
  const stillPausedAt = Number(await desktopPage.locator("#laboratory").getAttribute("data-simulation-time"));
  assert.equal(stillPausedAt, pausedAt, "simulation time must stay fixed while paused");
  await pauseButton.click();
  assert.equal(await pauseButton.getAttribute("aria-pressed"), "false");
  await desktopPage.waitForFunction((previous) => Number(document.querySelector("#laboratory").dataset.simulationTime) > previous, pausedAt, { timeout: 5_000 });

  await desktopPage.locator("#speed-button").click();
  const rateSlider = desktopPage.locator("#simulation-rate");
  const sliderBox = await rateSlider.boundingBox();
  assert.ok(sliderBox, "simulation rate slider must be visible");
  await desktopPage.mouse.click(sliderBox.x + sliderBox.width * 0.72, sliderBox.y + sliderBox.height / 2);
  const changedRate = Number(await rateSlider.inputValue());
  assert.ok(changedRate > 0.5 && changedRate < 0.95, `slider click must change rate from 1 (${changedRate})`);
  assert.match((await desktopPage.locator("#simulation-rate-label").textContent()) ?? "", /s\/s/);
  await rateSlider.focus();
  await desktopPage.keyboard.press("End");
  assert.equal(await rateSlider.inputValue(), "1", "keyboard End restores maximum simulation speed");
  await desktopPage.locator("#speed-button").click();
  record("pause, resume, and rate control", { changedRate, restoredRate: await rateSlider.inputValue() });

  // Reuse the pause control from the rate test and pause at a known point.
  await pauseButton.click();
  assert.equal(await pauseButton.getAttribute("aria-pressed"), "true");
  const lockPauseAt = Number(await desktopPage.locator("#laboratory").getAttribute("data-simulation-time"));
  await desktopPage.waitForTimeout(350);
  assert.equal(Number(await desktopPage.locator("#laboratory").getAttribute("data-simulation-time")), lockPauseAt,
    "simulation time must stay fixed while paused");
  const objectPositionBeforeLock = Number(await desktopPage.locator('#property-content input[aria-label="X 位置"]').inputValue());
  await desktopPage.locator("#lock-button").click();
  assert.equal(await desktopPage.locator("#lock-button").getAttribute("aria-pressed"), "true");
  assert.match((await desktopPage.locator("#speed-readout").textContent()) ?? "", /0/);
  const lockedPosition = Number(await desktopPage.locator('#property-content input[aria-label="X 位置"]').inputValue());
  assert.ok(Math.abs(lockedPosition - objectPositionBeforeLock) < 1e-4,
    `locking should preserve the paused numeric position (${objectPositionBeforeLock} → ${lockedPosition})`);
  await pauseButton.click();
  assert.equal(await pauseButton.getAttribute("aria-pressed"), "false");
  await desktopPage.waitForFunction((previous) => Number(document.querySelector("#laboratory").dataset.simulationTime) > previous + 0.2, lockPauseAt, { timeout: 5_000 });
  const stillLockedPosition = Number(await desktopPage.locator('#property-content input[aria-label="X 位置"]').inputValue());
  assert.ok(Math.abs(stillLockedPosition - lockedPosition) < 1e-4,
    `locked object position must stay fixed while simulation advances (${lockedPosition} → ${stillLockedPosition})`);
  await pauseButton.click();
  assert.equal(await pauseButton.getAttribute("aria-pressed"), "true");
  const lockedAt = Number(await desktopPage.locator("#laboratory").getAttribute("data-simulation-time"));
  await desktopPage.waitForTimeout(250);
  assert.equal(Number(await desktopPage.locator("#laboratory").getAttribute("data-simulation-time")), lockedAt,
    "pause must remain stable before changing object lock/velocity state");

  // Unlock and edit the velocity while paused, then resume for real Rust-backed samples.
  await desktopPage.locator("#lock-button").click();
  assert.equal(await desktopPage.locator("#lock-button").getAttribute("aria-pressed"), "false");
  await desktopPage.locator("#property-content summary").click();
  const resumedVelocity = desktopPage.locator('#property-content input[aria-label="X 初速度"]');
  await resumedVelocity.fill("0.0134");
  await resumedVelocity.press("Tab");
  record("lock stability, resume, and paused velocity edit");

  await desktopPage.locator('#property-content [data-plot="speed"]').click();
  await desktopPage.locator("#plot-panel").waitFor({ state: "visible" });
  await pauseButton.click();
  assert.equal(await pauseButton.getAttribute("aria-pressed"), "false");
  await desktopPage.waitForFunction(() => Number(document.querySelector("#laboratory").dataset.simulationTime) >= 25, null, { timeout: 60_000 });
  await desktopPage.waitForFunction(() => {
    const curve = document.querySelector("#motion-plot path.curve");
    return curve && (curve.getAttribute("d")?.match(/L/g)?.length ?? 0) >= 10;
  }, null, { timeout: 15_000 });
  const curvePath = await desktopPage.locator("#motion-plot path.curve").getAttribute("d");
  assert.ok(curvePath && curvePath.startsWith("M") && (curvePath.match(/L/g)?.length ?? 0) >= 10,
    "the graph must contain a sampled, multi-point motion history");
  assert.equal((await desktopPage.locator("#selected-name").textContent())?.trim(), "负试验电荷");
  assert.equal(await desktopPage.locator("#motion-plot").getAttribute("aria-label"), "速度-时间实测曲线");
  record("real Rust-backed plot samples", {
    simulationTime: await desktopPage.locator("#laboratory").getAttribute("data-simulation-time"),
    curveSegments: curvePath.match(/L/g)?.length ?? 0,
    engine: await desktopPage.locator("#laboratory").getAttribute("data-engine-version"),
  });
  await screenshot(desktopPage, "03-selected-test-charge-real-curve-1920x1200.png");

  // The late landscape reference shows a populated palette, then an inspector opened from the summary.
  await desktopPage.setViewportSize({ width: 1386, height: 620 });
  await desktopPage.locator("#menu-button").click();
  await desktopPage.locator("#example-button").click();
  await desktopPage.waitForFunction(() => Number(document.querySelector("#laboratory").dataset.fieldLines) > 0);
  await screenshot(desktopPage, "06-reference-tray-landscape.png");
  await clickWorld(desktopPage, .16, .03);
  assert.equal(await desktopPage.locator("#selection-label").textContent(), "正电荷 0m/s");
  assert.equal(await desktopPage.locator("#tool-tray").isVisible(), false);
  assert.equal(await desktopPage.locator("#property-panel").isVisible(), false);
  await desktopPage.locator("#selection-summary").click();
  assert.equal(await desktopPage.getByRole("spinbutton", { name: "电荷强度" }).inputValue(), "100");
  await screenshot(desktopPage, "07-reference-details-landscape.png");
  await desktopPage.locator("#selection-summary").click();
  const empty = await canvasPoint(desktopPage, .80, .48);
  const beforePan = await canvasPixels(desktopPage);
  await desktopPage.mouse.move(empty.x, empty.y);
  await desktopPage.mouse.down();
  await desktopPage.mouse.move(empty.x + 80, empty.y + 45, { steps: 8 });
  await desktopPage.mouse.up();
  assert.notEqual(await canvasPixels(desktopPage), beforePan, "dragging empty space pans the scene");
  assert.equal(await desktopPage.locator("#selection-summary").isVisible(), true, "panning preserves selection");
  const beforeZoom = await canvasPixels(desktopPage);
  await desktopPage.mouse.wheel(0, -180);
  await desktopPage.waitForFunction((pixels) => document.querySelector("#field-canvas").toDataURL() !== pixels, beforeZoom);
  await desktopPage.mouse.click(empty.x + 80, empty.y + 45);
  assert.equal(await desktopPage.locator("#selection-summary").isVisible(), false, "clicking empty space clears selection");
  record("landscape reference layout, pan, zoom and deselection");
  await desktopPage.locator("#menu-button").click();
  const [download] = await Promise.all([
    desktopPage.waitForEvent("download"),
    desktopPage.locator("#save-experiment").click(),
  ]);
  assert.equal(download.suggestedFilename(), "electromagnetism.emlab");
  const fileBuffer = await readFile(await download.path());
  assert.deepEqual(JSON.parse(fileBuffer).objects.map(({ type }) => type), ["negative", "positive", "magnet", "negative-test"]);
  await desktopPage.locator("#menu-button").click();
  await desktopPage.locator("#clear-scene").click();
  await desktopPage.locator("#menu-button").click();
  const [chooser] = await Promise.all([desktopPage.waitForEvent("filechooser"), desktopPage.locator("#open-experiment").click()]);
  await chooser.setFiles({ name: "test.emlab", mimeType: "application/json", buffer: fileBuffer });
  await desktopPage.waitForFunction(() => document.querySelector("#status").textContent.startsWith("已读取 Web 电磁实验"));
  await clickWorld(desktopPage, .16, .03);
  assert.equal(await desktopPage.locator("#selection-label").textContent(), "正电荷 0m/s");
  const input = desktopPage.locator("#experiment-file");
  await input.setInputFiles({ name: "invalid.emlab", mimeType: "application/json", buffer: Buffer.from("{}") });
  await desktopPage.waitForFunction(() => document.querySelector("#status").textContent === "这不是支持的 Web 电磁实验文件。");
  assert.equal(await desktopPage.locator("#selection-label").textContent(), "正电荷 0m/s", "invalid files leave the active experiment intact");
  record("local experiment save/read round-trip and failed-import isolation");

  const touchContext = await browser.newContext({ viewport: { width: 1386, height: 620 }, hasTouch: true });
  const touchPage = await touchContext.newPage();
  await touchPage.goto(baseUrl);
  const card = await touchPage.locator('[data-tool="positive"]').boundingBox();
  assert.ok(card, "positive charge card is visible");
  await touchPage.mouse.move(card.x + card.width / 2, card.y + card.height / 2);
  await touchPage.mouse.down();
  await touchPage.mouse.move(530, 360, { steps: 12 });
  await touchPage.waitForFunction(() => document.querySelector("#laboratory").dataset.engine === "ready");
  await touchPage.mouse.move(440, 290, { steps: 7 });
  await touchPage.mouse.up();
  assert.equal(await touchPage.locator("#selection-label").textContent(), "正电荷 0m/s");
  assert.equal(await touchPage.locator("#tool-tray").isVisible(), false);
  const lockBox = await touchPage.locator("#lock-button").boundingBox();
  assert.ok(lockBox && Math.abs(lockBox.x + lockBox.width / 2 - 440) < 4, "new charge follows the pointer after leaving the tray");
  const cdp = await touchContext.newCDPSession(touchPage);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: 500, y: 150, id: 0 }, { x: 650, y: 150, id: 1 }] });
  await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: 455, y: 150, id: 0 }, { x: 695, y: 150, id: 1 }] });
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await touchPage.waitForFunction((before) => document.querySelector("#lock-button").getBoundingClientRect().x < before - 30, lockBox.x);
  assert.equal(await touchPage.locator("#selection-summary").isVisible(), true, "pinch does not dispatch a blank click");
  await touchContext.close();
  record("drag directly out of the tray and pinch to zoom");

  assert.deepEqual(report.pageErrors, [], "browser must not raise pageerror");
  report.status = "passed";
  await desktopContext.close();
}

async function finish() {
  if (browser) await browser.close().catch(() => {});
  if (preview && preview.exitCode == null) {
    preview.kill("SIGTERM");
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 2_000);
      preview.once("exit", () => { clearTimeout(timer); resolve(); });
    });
  }
  report.previewLog = report.previewLog.slice(-20_000);
  report.endedAt = new Date().toISOString();
  await mkdir(artifactDirectory, { recursive: true });
  await writeFile(path.join(artifactDirectory, "acceptance-report.json"), `${JSON.stringify(report, null, 2)}\n`);
}

try {
  await run();
} catch (error) {
  report.status = "failed";
  report.failure = error.stack ?? String(error);
  if (desktopPage) {
    await desktopPage.screenshot({ path: path.join(artifactDirectory, "failure-desktop.png"), fullPage: false }).catch(() => {});
  }
  console.error(report.failure);
  process.exitCode = 1;
} finally {
  await finish();
}
