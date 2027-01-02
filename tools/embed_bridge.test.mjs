import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { modelAssetURL } from '../web/src/model-assets.js';

const bridgeSource = (await readFile(new URL('../web/src/embed-bridge.js', import.meta.url), 'utf8')).replaceAll('export function', 'function');
const appSource = await readFile(new URL('../web/src/app.js', import.meta.url), 'utf8');
const componentSource = await readFile(new URL('../web/src/components.js', import.meta.url), 'utf8');
const sceneSource = await readFile(new URL('../web/src/scene.js', import.meta.url), 'utf8');
const mainSource = await readFile(new URL('../web/src/main.js', import.meta.url), 'utf8');
const appInitBody = appSource.match(/\n  async init\(onReady\) \{([\s\S]*?)\n  \}/)[1];
const appLoopBody = appSource.match(/\n  loop\(\) \{([\s\S]*?)\n  \}/)[1];
const componentTemplateBody = componentSource.match(/\nasync function template\(modelId\) \{([\s\S]*?)\n\}/)[1];
const sceneLoadRoomBody = sceneSource.match(/\nexport async function loadRoom\(roomGroup\) \{([\s\S]*?)\n\}/)[1];
const mainCatchBody = mainSource.match(/boot\(\)\.catch\(\(err\) => \{([\s\S]*?)\n\}\);/)[1];
const channel = 'plweb2:phy-engine-web:v1';
const origin = 'https://portal.example';
const tick = () => new Promise(resolve => setImmediate(resolve));

function harness(app = {}, { connect = true } = {}) {
  const responses = [];
  const handlers = {};
  const parent = { postMessage: message => responses.push(message) };
  const window = {
    parent,
    addEventListener: (type, handler) => { (handlers[type] ||= []).push(handler); },
  };
  const context = vm.createContext({
    window, location: { origin, search: '?portal=1' }, URLSearchParams, setTimeout, clearTimeout, modelAssetURL,
    document: {
      createElement: () => ({ getContext: () => ({ drawImage() {} }), toDataURL: () => 'thumbnail' }),
      getElementById: () => null,
    },
    app,
  });
  vm.runInContext(`${bridgeSource}\n${connect ? "connectPortal(app);" : ""}`, context);
  return {
    context,
    responses,
    pagehide: event => (handlers.pagehide || []).forEach(handler => handler(event)),
    send: (data, source = parent, eventOrigin = origin) =>
      (handlers.message || []).forEach(handler => handler({ source, origin: eventOrigin, data: { channel, ...data } })),
  };
}

function compileTemplate(state, loadAsync) {
  const context = state.context;
  context.templateCache = new Map();
  context.loader = { loadAsync };
  context.byId = () => ({ glb: 'component.glb' });
  context.chipSpec = () => null;
  context.chipBoardPins = () => null;
  context.THREE = { SRGBColorSpace: 'srgb' };
  const body = componentTemplateBody.replaceAll('import.meta.env.BASE_URL', '"./"');
  return vm.runInContext(`(async function template(modelId) {${body}\n})`, context);
}

function compileRoomLoader(state, loadAsync) {
  const context = state.context;
  context.GLTFLoader = class { loadAsync(url) { return loadAsync(url); } };
  context.THREE = { DoubleSide: 'double', SRGBColorSpace: 'srgb' };
  context.addOutdoorBackdrop = () => {};
  const body = sceneLoadRoomBody.replaceAll('import.meta.env.BASE_URL', '"./"');
  return vm.runInContext(`(async function loadRoom(roomGroup) {${body}\n})`, context);
}

function makeApp(state, { onPalette = () => {}, rendererError = null } = {}) {
  const context = state.context;
  const frames = [];
  context.performance = { now: () => 10 };
  context.requestAnimationFrame = callback => { frames.push(callback); return frames.length; };
  context.setLoading = () => {};
  context.initEngine = async () => {};
  context.showLoadingError = () => {};
  context.console = { error() {} };
  const app = {
    canvas: {},
    world: {
      roomGroup: {},
      controls: { update() {} },
      renderer: { render() { if (rendererError) throw rendererError; } },
      scene: {}, camera: {},
    },
    ui: {
      buildPalette() { onPalette(); },
      buildWireBar() {},
      setPerf() {},
      chart: { update() {} },
      setFps() {},
    },
    rails: { selection: null },
    running: true,
    bindUI() {}, bindPointer() {}, bindPaletteDrag() {},
    advanceSimulation() {}, applyJoystick() {}, updateWireDeletePins() {},
    updateComponentOverlays() {}, updateArrows() {}, updateMeters() {},
    updateEffects() {}, updateLabels() {},
  };
  const init = vm.runInContext(`(async function(onReady) {${appInitBody}\n})`, context);
  app.loop = vm.runInContext(`(function() {${appLoopBody}\n})`, context);
  return { app, frames, init };
}

function runMainCatch(state, error) {
  const catcher = vm.runInContext(`(function(err) {${mainCatchBody}\n})`, state.context);
  catcher(error);
}

async function runSceneFailureWithPendingComponent(componentResult) {
  const state = harness({});
  state.context.beginPortalStartup();
  let finishComponent;
  const componentPromiseSource = new Promise((resolve, reject) => {
    finishComponent = { resolve, reject };
  });
  const template = compileTemplate(state, () => componentPromiseSource);
  const loadRoom = compileRoomLoader(state, () => Promise.reject(new Error('HTTP 503 room response')));
  state.context.loadRoom = loadRoom;
  const fixture = makeApp(state, {
    onPalette: () => { fixture.componentPromise = template('model').catch(error => error); },
  });
  const startupPromise = fixture.init.call(fixture.app, () => {
    state.context.notifyPortalProgress('editor-ready', 'ready');
  });
  await assert.rejects(startupPromise, /HTTP 503 room response/);
  runMainCatch(state, new Error('HTTP 503 room response'));
  if (componentResult === 'ready') finishComponent.resolve({ scene: { traverse() {} } });
  else finishComponent.reject(new Error('Failed to fetch /components/model.glb?token=private'));
  await fixture.componentPromise;
  return state;
}

test('the real App.init driver marks first frame before render and replays ready after a later resource failure', async () => {
  const failed = harness({});
  failed.context.beginPortalStartup();
  const failedFixture = makeApp(failed, { rendererError: new Error('renderer failed') });
  failed.context.loadRoom = compileRoomLoader(failed, async () => ({ scene: { scale: {}, traverse() {} } }));
  failedFixture.app.world.roomGroup = { add() {} };
  await assert.rejects(failedFixture.init.call(failedFixture.app, () => {
    failed.context.notifyPortalProgress('editor-ready', 'ready');
  }), /renderer failed/);
  assert.equal(failed.context.getPortalProgress().stage, 'editor-ready');
  assert.equal(failed.context.getPortalProgress().state, 'loading');
  runMainCatch(failed, new Error('renderer failed'));
  assert.equal(failed.responses.at(-1).type, 'editor:error');
  assert.equal(failed.responses.at(-1).stage, 'editor-ready');
  assert.equal(failed.responses.at(-1).diagnostic.category, 'runtime');
  assert.equal(failed.responses.some(item => item.type === 'editor:ready'), false);

  const ready = harness({});
  ready.context.beginPortalStartup();
  const fixture = makeApp(ready);
  ready.context.loadRoom = compileRoomLoader(ready, async () => ({ scene: { scale: {}, traverse() {} } }));
  fixture.app.world.roomGroup = { add() {} };
  let readyCalls = 0;
  await fixture.init.call(fixture.app, () => {
    ready.context.notifyPortalProgress('editor-ready', 'ready');
    ready.context.notifyPortal('editor:ready');
    readyCalls++;
  });
  assert.equal(ready.context.getPortalProgress().stage, 'editor-ready');
  assert.equal(ready.context.getPortalProgress().state, 'loading');
  assert.equal(readyCalls, 0);
  fixture.frames[1]();
  fixture.frames.at(-1)();
  assert.equal(ready.context.getPortalProgress().state, 'ready');
  assert.equal(readyCalls, 1);

  const template = compileTemplate(ready, async () => { throw new Error('Failed to fetch /late/model.glb?token=secret'); });
  await assert.rejects(template('late-model'), /Failed to fetch/);
  ready.responses.length = 0;
  ready.send({ type: 'portal:init' });
  assert.equal(ready.responses[0].scope, 'startup');
  assert.equal(ready.responses[0].state, 'ready');
  assert.equal(ready.responses.some(item => item.type === 'editor:ready'), true);
  const resource = ready.responses.find(item => item.scope === 'resource');
  assert.equal(resource.state, 'failed');
  assert.equal(ready.responses.some(item => item.type === 'editor:error'), false);
  assert.equal(JSON.stringify(ready.responses).includes('secret'), false);
});

test('real scene and component loaders keep concurrent startup failure terminal through late resource completion', async () => {
  const failedResource = await runSceneFailureWithPendingComponent('failed');
  assert.equal(failedResource.context.getPortalProgress().scope, 'startup');
  assert.equal(failedResource.context.getPortalProgress().stage, 'scene');
  assert.equal(failedResource.context.getPortalProgress().state, 'failed');
  failedResource.responses.length = 0;
  failedResource.send({ type: 'portal:init' });
  assert.equal(failedResource.responses.filter(item => item.type === 'editor:error').length, 1);
  assert.equal(failedResource.responses.find(item => item.type === 'editor:error').stage, 'scene');
  assert.equal(failedResource.responses.some(item => item.scope === 'resource' && item.state === 'failed'), true);
  assert.equal(failedResource.responses.some(item => item.type === 'editor:ready'), false);
  assert.equal(JSON.stringify(failedResource.responses).includes('private'), false);

  const lateSuccess = await runSceneFailureWithPendingComponent('ready');
  assert.equal(lateSuccess.context.getPortalProgress().stage, 'scene');
  assert.equal(lateSuccess.context.getPortalProgress().state, 'failed');
  lateSuccess.responses.length = 0;
  lateSuccess.send({ type: 'portal:init' });
  assert.equal(lateSuccess.responses.filter(item => item.type === 'editor:error').length, 1);
  assert.equal(lateSuccess.responses.some(item => item.scope === 'resource' && item.state === 'ready'), true);
  assert.equal(lateSuccess.responses.some(item => item.type === 'editor:ready'), false);
});

test('a resource from an older startup generation cannot update the current generation', () => {
  const state = harness({});
  const oldGeneration = state.context.beginPortalStartup();
  state.context.beginPortalStartup();
  state.responses.length = 0;
  assert.equal(state.context.notifyPortalResourceProgress('component', 'ready', undefined, oldGeneration), null);
  state.send({ type: 'portal:init' });
  assert.equal(state.responses.some(item => item.scope === 'resource'), false);
  assert.equal(state.responses[0].generation, oldGeneration + 1);
});

test('resource stages are allowlisted and never update startup progress', () => {
  const state = harness({});
  state.context.beginPortalStartup();
  state.context.notifyPortalProgress('scene', 'loading');
  state.responses.length = 0;
  assert.equal(state.context.notifyPortalResourceProgress('scene', 'failed', undefined), null);
  const event = state.context.notifyPortalResourceProgress('component', 'ready');
  assert.equal(event.scope, 'resource');
  assert.equal(event.stage, 'component');
  assert.equal(state.context.getPortalProgress().stage, 'scene');
  assert.equal(state.context.getPortalProgress().state, 'loading');
  assert.equal(state.responses.length, 1);
  assert.equal(state.responses[0].scope, 'resource');
});

test('startup progress is replayed after a late portal init with safe failure details', () => {
  const state = harness({ engine: { destroy() {} } });
  state.context.beginPortalStartup();
  state.context.notifyPortalProgress('scene', 'loading');
  state.responses.length = 0;
  state.send({ type: 'portal:init' });
  assert.equal(state.responses[0].channel, channel);
  assert.equal(state.responses[0].type, 'editor:progress');
  assert.equal(state.responses[0].scope, 'startup');
  assert.equal(state.responses[0].stage, 'scene');
  assert.equal(state.responses[0].state, 'loading');
  assert.equal(state.responses[0].generation, 1);
  assert.equal(state.responses[0].revision, 2);
  assert.equal(state.responses[0].replay, true);

  state.responses.length = 0;
  state.context.notifyPortalError('wasm', new Error('fetch https://example.test/private?token=secret returned HTTP 503'));
  assert.equal(state.responses[0].type, 'editor:progress');
  assert.equal(state.responses[0].error.category, 'http');
  assert.equal(state.responses[0].error.status, 503);
  assert.equal(state.responses[0].error.message, undefined);
  assert.equal(state.responses[1].type, 'editor:error');
  assert.equal(typeof state.responses[1].error, 'string');
  assert.equal(state.responses[1].error, 'Editor startup failed (HTTP 503).');
  assert.equal(new Error(state.responses[1].error).message, 'Editor startup failed (HTTP 503).');
  assert.equal(state.responses[1].diagnostic.category, 'http');
  assert.equal(state.responses[1].diagnostic.status, 503);
  assert.equal(JSON.stringify(state.responses).includes('secret'), false);

  state.responses.length = 0;
  state.send({ type: 'portal:init' });
  assert.equal(state.responses[0].type, 'editor:progress');
  assert.equal(state.responses[0].replay, true);
  assert.equal(state.responses[0].stage, 'wasm');
  assert.equal(state.responses[1].type, 'editor:error');
  assert.equal(typeof state.responses[1].error, 'string');
  assert.equal(state.responses[1].diagnostic.category, 'http');
  assert.equal(state.responses[1].revision, state.responses[0].revision);
  assert.equal(state.responses[1].replay, true);
  assert.equal(JSON.stringify(state.responses).includes('secret'), false);

  state.responses.length = 0;
  state.context.beginPortalStartup();
  state.context.notifyPortalProgress('editor-ready', 'ready');
  state.responses.length = 0;
  state.send({ type: 'portal:init' });
  assert.equal(state.responses[0].type, 'editor:progress');
  assert.equal(state.responses[0].stage, 'editor-ready');
  assert.equal(state.responses[0].state, 'ready');
  assert.equal(state.responses[1].type, 'editor:ready');
  state.pagehide({ persisted: false });
  state.context.notifyPortalProgress('editor-ready', 'ready');
  assert.equal(state.responses.length, 2);
});

test('progress failure payloads use only allowlisted stages and error categories', () => {
  const state = harness({});
  const cases = [
    [new Error('Failed to fetch https://host.example/assets/room.glb?key=private'), 'network', undefined],
    [new Error('Module script has an unsupported MIME type: text/html?secret=yes'), 'mime', undefined],
    [new Error('Unexpected token < in JSON response from /private?document=secret'), 'parse', undefined],
    [new Error('WebAssembly.compile(): invalid magic word'), 'runtime', undefined],
    [new Error('HTTP 404 at https://host.example/private?token=secret'), 'http', 404],
    [new Error('HTTP/1.1 502 Bad Gateway'), 'http', 502],
    [new Error('HTTP status code 503 for the room download'), 'http', 503],
    [Object.assign(new Error('fetch for "https://host.example/private?token=secret" responded with 403: Forbidden'), { response: { status: 403 } }), 'http', 403],
    [new Error('Unexpected token at position 401'), 'parse', undefined],
    [new Error('Failed to load https://host.example/release/500/?token=404'), 'network', undefined],
    [new Error('opaque internal details with secret'), 'unknown', undefined],
  ];
  for (const [error, category, status] of cases) {
    state.context.beginPortalStartup();
    state.responses.length = 0;
    state.context.notifyPortalError('wasm', error);
    assert.equal(state.responses[0].stage, 'wasm');
    assert.equal(state.responses[0].state, 'failed');
    assert.equal(state.responses[0].error.category, category);
    assert.equal(state.responses[0].error.status, status);
    assert.equal(typeof state.responses[1].error, 'string');
    assert.equal(state.responses[1].diagnostic.category, category);
    assert.equal(state.responses[1].diagnostic.status, status);
    assert.equal(JSON.stringify(state.responses).includes('secret'), false);
    assert.equal(JSON.stringify(state.responses).includes('https://'), false);
  }
  state.context.beginPortalStartup();
  state.responses.length = 0;
  state.context.notifyPortalError('untrusted-stage', new Error('private detail'));
  assert.equal(state.responses[0].stage, 'bootstrap');
  assert.deepEqual(Object.keys(state.responses[0]).sort(), ['channel', 'error', 'generation', 'revision', 'scope', 'stage', 'state', 'type']);
});

test('progress and error messages require the exact parent origin and window', () => {
  const state = harness({});
  state.context.notifyPortalProgress('catalog', 'loading');
  state.responses.length = 0;
  state.send({ type: 'portal:init' });
  state.send({ type: 'portal:init' }, {}, origin);
  state.send({ type: 'portal:init' }, {}, 'https://other.example');
  assert.equal(state.responses.length, 1);
  assert.equal(state.responses[0].replay, true);
});

const save = name => ({ Experiment: { Type: 0, StatusSave: JSON.stringify({ Elements: [], Wires: [] }), Subject: name } });

test('loads and snapshots wait for the preceding model load', async () => {
  const started = [];
  const finish = [];
  let current;
  const app = {
    async loadJson(doc) {
      started.push(doc.Experiment.Subject);
      await new Promise(resolve => finish.push(resolve));
      current = doc;
    },
    world: { renderer: { render() {} } },
    experiment: { toPlsave: () => current },
  };
  const { send, responses } = harness(app);
  send({ type: 'editor:load', id: 'a', document: save('A') });
  send({ type: 'editor:load', id: 'b', document: save('B') });
  send({ type: 'editor:snapshot', id: 'snapshot' });
  await tick();
  assert.deepEqual(started, ['A']);
  assert.equal(responses.length, 0);
  finish.shift()();
  await tick();
  assert.deepEqual(started, ['A', 'B']);
  assert.deepEqual(responses.map(item => item.id), ['a']);
  finish.shift()();
  await tick();
  assert.deepEqual(responses.map(item => item.id), ['a', 'b', 'snapshot']);
  assert.equal(responses[2].result.document.Experiment.Subject, 'B');
});

test('a rejected load does not block subsequent requests and foreign messages are ignored', async () => {
  let loads = 0;
  const { send, responses } = harness({ async loadJson() { loads++; } });
  send({ type: 'editor:load', id: 'foreign', document: save('foreign') }, {}, origin);
  send({ type: 'editor:load', id: 'cross-origin', document: save('foreign') }, undefined, 'https://other.example');
  send({ type: 'editor:load', id: 'bad', document: {} });
  send({ type: 'editor:load', id: 'good', document: save('good') });
  await tick();
  assert.equal(loads, 1);
  assert.deepEqual(responses.map(item => item.id), ['bad', 'good']);
  assert.match(responses[0].error, /not a circuit/);
  assert.equal(responses[1].result.loaded, true);
});

test('BFCache preserves the engine until a non-persisted pagehide', () => {
  let destroys = 0;
  const { pagehide } = harness({ engine: { destroy: () => destroys++ } });
  pagehide({ persisted: true });
  assert.equal(destroys, 0);
  pagehide({ persisted: false });
  assert.equal(destroys, 1);
});

test('parse and model failures preserve the current document', async () => {
  const source = await readFile(new URL('../web/src/app.js', import.meta.url), 'utf8');
  const method = source.match(/\n  async applyDoc\(root, \{ toast = true \} = \{\}\) \{([\s\S]*?)\n  \}/)[1];
  for (const failure of ['parse', 'model']) {
    const current = { clear() { throw new Error('current document was cleared'); } };
    const app = { experiment: current, elementObjects: new Map([['old', {}]]) };
    const context = vm.createContext({
      app, root: {},
      Experiment: { fromPlsave() {
        if (failure === 'parse') throw new Error('parse failed');
        return { elements: [{ modelId: 'missing' }] };
      } },
      createComponent: async () => { throw new Error('model failed'); },
    });
    await assert.rejects(vm.runInContext(`(async function(root) {${method}\n}).call(app, root)`, context), new RegExp(`${failure} failed`));
    assert.equal(app.experiment, current);
    assert.equal(app.elementObjects.size, 1);
  }
});

test('snapshot remains available if thumbnail rendering is unavailable', async () => {
  const responses = [];
  const parent = { postMessage: message => responses.push(message) };
  let handler;
  const app = {
    canvas: {},
    world: { renderer: { render() { throw new Error('renderer should not be forced to render'); } } },
    experiment: { toPlsave: () => ({ Type: 0 }) },
  };
  let captures = 0;
  const context = vm.createContext({
    window: { parent, addEventListener: (type, callback) => { if (type === 'message') handler = callback; } },
    location: { origin, search: '?portal=1' }, URLSearchParams, setTimeout, clearTimeout, app,
    document: { createElement() { captures++; throw new Error('thumbnail unavailable'); } },
  });
  vm.runInContext(`${bridgeSource}\nconnectPortal(app);`, context);
  handler({ source: parent, origin, data: { channel, type: 'editor:snapshot', id: 'document-only', includeThumbnail: false } });
  handler({ source: parent, origin, data: { channel, type: 'editor:snapshot', id: 'legacy' } });
  await tick();
  assert.deepEqual(responses.map(response => response.id), ['document-only', 'legacy']);
  for (const { result } of responses) {
    assert.deepEqual(result.document, { Type: 0 });
    assert.equal(result.thumbnail, null);
  }
  assert.equal(captures, 1);
});

test('embedded autosave preserves the standalone recovery document', async () => {
  const source = await readFile(new URL('../web/src/app.js', import.meta.url), 'utf8');
  const method = source.match(/\n  autosave\(\) \{([\s\S]*?)\n  \}/)[1];
  for (const embedded of [true, false]) {
    const saved = [];
    const notified = [];
    const context = vm.createContext({
      isPortalEmbedded: () => embedded,
      saveAutosave: value => saved.push(value),
      notifyPortal: type => notified.push(type),
      app: { experiment: { toPlsave: () => 'document' } },
    });
    vm.runInContext(`(function() {${method}\n}).call(app)`, context);
    assert.deepEqual(saved, embedded ? [] : ['document']);
    assert.deepEqual(notified, ['editor:changed']);
  }
});


test('early init works without an app and terminal startup states survive late updates', () => {
  const state = harness({}, { connect: false });
  state.send({ type: 'portal:init' });
  assert.equal(state.responses.length, 1);
  assert.equal(state.responses[0].stage, 'bootstrap');
  assert.equal(state.responses[0].state, 'loading');
  const generation = state.context.beginPortalStartup();
  state.context.notifyPortalError('scene', new Error('HTTP 503'));
  const failureRevision = state.context.getPortalProgress().revision;
  assert.equal(state.context.notifyPortalProgress('wasm', 'ready'), null);
  assert.equal(state.context.notifyPortalError('wasm', new Error('HTTP 404')), null);
  state.context.notifyPortalResourceProgress('component', 'ready');
  assert.equal(state.context.getPortalProgress().revision, failureRevision);
  state.responses.length = 0;
  state.send({ type: 'portal:init' });
  const replay = state.responses.find(event => event.type === 'editor:error');
  assert.equal(replay.stage, 'scene');
  assert.equal(replay.scope, 'startup');
  assert.equal(replay.generation, generation);
  assert.equal(replay.diagnostic.status, 503);
  assert.equal(state.responses.some(event => event.type === 'editor:ready'), false);
  state.context.beginPortalStartup();
  assert.equal(state.context.notifyPortalProgress('wasm', 'ready', undefined, generation), null);
  state.context.notifyPortalProgress('editor-ready', 'ready');
  assert.equal(state.context.notifyPortalProgress('scene', 'loading'), null);
  assert.equal(state.context.notifyPortalError('scene', new Error('HTTP 500')), null);
  state.responses.length = 0;
  state.send({ type: 'portal:init' });
  assert.equal(state.responses.some(event => event.type === 'editor:error'), false);
  assert.equal(state.responses.some(event => event.type === 'editor:ready'), true);
});

test('a failed thumbnail cannot suppress a subsequent real scene startup failure', async () => {
  const state = harness({});
  state.context.beginPortalStartup();
  let rejectRoom;
  const roomPending = new Promise((resolve, reject) => { rejectRoom = reject; });
  const template = compileTemplate(state, async () => { throw new Error('Failed to fetch component'); });
  state.context.loadRoom = compileRoomLoader(state, () => roomPending);
  let thumbnail;
  const fixture = makeApp(state, {
    onPalette: () => { thumbnail = template('missing-model').catch(error => error); },
  });
  const startup = fixture.init.call(fixture.app, () => state.context.notifyPortal('editor:ready'));
  const rejected = assert.rejects(startup, /HTTP 502/);
  await thumbnail;
  assert.equal(state.context.getPortalProgress().stage, 'scene');
  assert.equal(state.context.getPortalProgress().state, 'loading');
  rejectRoom(new Error('HTTP 502 scene response'));
  await rejected;
  runMainCatch(state, new Error('HTTP 502 scene response'));
  const failure = state.responses.find(event => event.type === 'editor:error');
  assert.equal(failure.stage, 'scene');
  assert.equal(failure.diagnostic.status, 502);
});


test('first-frame UI preparation failures are not attributed to the initialized WASM', async () => {
  const state = harness({});
  state.context.beginPortalStartup();
  const fixture = makeApp(state);
  state.context.initEngine = async () => state.context.notifyPortalProgress('wasm', 'ready');
  state.context.loadRoom = compileRoomLoader(state, async () => ({ scene: { scale: {}, traverse() {} } }));
  fixture.app.world.roomGroup = { add() {} };
  fixture.app.ui.setPerf = () => { throw new Error('frame UI failed'); };
  await assert.rejects(fixture.init.call(fixture.app, () => state.context.notifyPortal('editor:ready')), /frame UI failed/);
  runMainCatch(state, new Error('frame UI failed'));
  const failure = state.responses.find(event => event.type === 'editor:error');
  assert.equal(failure.stage, 'editor-ready');
  assert.equal(failure.diagnostic.category, 'runtime');
  assert.equal(fixture.frames.length, 0);
  assert.equal(state.responses.some(event => event.type === 'editor:ready'), false);
});

test('catalog loading preserves the HTTP status of a failed response', async () => {
  const catalogSource = await readFile(new URL('../web/src/catalog.js', import.meta.url), 'utf8');
  const run = async (fetchImpl) => {
    const context = vm.createContext({ fetch: fetchImpl, Promise, modelAssetURL });
    vm.runInContext(catalogSource.replace(/^import .*;\n/gm, '').replace(/^export /gm, '').replaceAll('import.meta.env.BASE_URL', '"./"'), context);
    return context.loadCatalog();
  };
  const failed = await run(async (url) => ({ ok: false, status: url.endsWith('chips.json') ? 503 : 404, json: async () => ({}) }))
    .then(() => null, error => error);
  assert.equal(failed.status, 404);
  assert.equal(failed.message.includes('HTTP 404'), true);
  const loaded = await run(async (url) => ({
    ok: true, status: 200,
    json: async () => url.endsWith('chips.json') ? { chip: {} } : [{ ModelID: 'Resistor' }],
  }));
  assert.equal(loaded[0].ModelID, 'Resistor');
});
