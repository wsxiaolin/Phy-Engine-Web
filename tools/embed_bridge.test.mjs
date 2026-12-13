import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const bridgeSource = (await readFile(new URL('../web/src/embed-bridge.js', import.meta.url), 'utf8')).replaceAll('export function', 'function');
const channel = 'plweb2:phy-engine-web:v1';
const origin = 'https://portal.example';
const tick = () => new Promise(resolve => setImmediate(resolve));

function harness(app) {
  const responses = [];
  const handlers = {};
  const parent = { postMessage: message => responses.push(message) };
  const window = { parent, addEventListener: (type, handler) => { handlers[type] = handler; } };
  const context = vm.createContext({
    window, location: { origin, search: '?portal=1' }, URLSearchParams, setTimeout, clearTimeout,
    document: { createElement: () => ({ getContext: () => ({ drawImage() {} }), toDataURL: () => 'thumbnail' }) },
    app,
  });
  vm.runInContext(`${bridgeSource}\nconnectPortal(app);`, context);
  return {
    responses,
    pagehide: event => handlers.pagehide(event),
    send: (data, source = parent, eventOrigin = origin) => handlers.message({ source, origin: eventOrigin, data: { channel, ...data } }),
  };
}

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
  const context = vm.createContext({
    window: { parent, addEventListener: (type, callback) => { if (type === 'message') handler = callback; } },
    location: { origin, search: '?portal=1' }, URLSearchParams, setTimeout, clearTimeout, app,
    document: { createElement: () => ({ getContext: () => null }) },
  });
  vm.runInContext(`${bridgeSource}\nconnectPortal(app);`, context);
  handler({ source: parent, origin, data: { channel, type: 'editor:snapshot', id: 'snapshot' } });
  await tick();
  assert.equal(responses[0].id, 'snapshot');
  assert.deepEqual(responses[0].result.document, { Type: 0 });
  assert.equal(responses[0].result.thumbnail, null);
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
