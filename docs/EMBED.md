# Portal embed contract

The editor has two Vite entry points: `web/index.html` for standalone use and `web/embed.html` for portal use. Both load the same application; `web/embed.html` imports `web/src/embed.js`, which reuses the standalone bootstrap. The bridge activates only when the page is inside an iframe and the URL includes `?portal=1`.

## Host setup

Serve the built `web/dist/` directory from the same origin as the portal shell, then embed:

```html
<iframe src="/path-to-editor/embed.html?portal=1"></iframe>
```

The portal shell must send messages to the iframe's `contentWindow` and listen for messages from that window. The editor validates inbound messages with both `event.source === window.parent` and `event.origin === location.origin`. Host and editor therefore need to be same-origin. Outbound messages use the editor origin as `targetOrigin`; packaged `file:` embeds use `*` because the document has an opaque origin. The receiver still checks source and origin for inbound messages.

## Message envelope

Messages use the channel `plweb2:phy-engine-web:v1`. The `type` and other fields are top-level properties.

```js
{
  channel: "plweb2:phy-engine-web:v1",
  type: "editor:load",
  id: "request-1",
  document: plsaveDocument
}
```

Use a unique `id` for each request that expects a response. The editor ignores messages with a different channel, source window, or origin.

## Host to editor

### `editor:load`

Load a circuit document:

```js
iframe.contentWindow.postMessage({
  channel: "plweb2:phy-engine-web:v1",
  type: "editor:load",
  id: "load-1",
  document: plsaveDocument
}, location.origin);
```

The document may be a native envelope with an `Experiment` property or the inner experiment object. It must describe a circuit (`Type: 0`) and have `StatusSave` containing `Elements` and `Wires` arrays. `StatusSave` may be an object or a JSON string. The editor replies with `editor:response` and either `result: { loaded: true }` or an `error` string.

### `editor:snapshot`

Ask the editor for its current save document:

```js
iframe.contentWindow.postMessage({
  channel: "plweb2:phy-engine-web:v1",
  type: "editor:snapshot",
  id: "snapshot-1"
}, location.origin);
```

The response is `editor:response` with `result: { document, thumbnail }`. `document` is a `.plsave` envelope. `thumbnail` is a JPEG data URL when canvas capture is available and `null` otherwise.

Load and snapshot operations are serialized. A snapshot sent after a load waits for that load to finish. A rejected load responds with an error and does not block later requests.

## Editor to host

| Type | Payload | Meaning |
|---|---|---|
| `editor:ready` | none | The scene and engine initialized. |
| `editor:error` | `scope`, `generation`, `stage`, `error`, `diagnostic`, `revision` | A startup stage failed; `error` remains a safe string. |
| `editor:changed` | none | The experiment changed and the host may request a snapshot. |
| `editor:progress` | `scope`, `generation`, `stage`, `state`, `revision`, optional `error` | Independent startup and resource status, replayed on `portal:init`. |
| `editor:back` | none | The user selected the editor's back action. |
| `editor:response` | `id`, `result` or `error` | Response to `editor:load` or `editor:snapshot`. |
| `api:request` | `id`, `path`, `body` | The embedded editor asks the host to proxy a community API request. |

`editor:progress` uses this restricted shape:

```ts
type EditorProgressStage =
  | 'bootstrap' | 'catalog' | 'scene' | 'component'
  | 'engine-js' | 'wasm' | 'editor-ready'
type EditorProgressState = 'loading' | 'ready' | 'failed'
type EditorProgressError = {
  category: 'network' | 'http' | 'mime' | 'parse' | 'runtime' | 'unknown'
  status?: number
}
type EditorError = {
  scope: 'startup'
  generation: number
  stage: Exclude<EditorProgressStage, 'component'>
  error: string
  diagnostic: EditorProgressError
  revision: number
  replay?: boolean
}
type EditorProgress = {
  channel: 'plweb2:phy-engine-web:v1'
  type: 'editor:progress'
  scope: 'startup' | 'resource'
  generation: number
  stage: EditorProgressStage
  state: EditorProgressState
  revision: number
  error?: EditorProgressError
  replay?: boolean
}
```

Startup and resource progress are stored independently. `scope: 'startup'` accepts every stage except `component`; `scope: 'resource'` accepts only `component`. Beginning a startup increments `generation` and clears the previous resource state. `revision` increases across newly emitted progress events; replay preserves the original revision. Hosts must compare revisions within each scope and generation, because replay includes independently cached startup and resource events. Progress never extends the existing startup timeout.

A failed startup remains failed until a new generation begins. Final `editor-ready/ready` is also terminal. Intermediate stage readiness (for example `wasm/ready`) does not mean the editor is usable. Component loading or failure cannot overwrite startup state, and a component completion from an older generation is ignored. The first frame enters `editor-ready/loading` before rendering; a synchronous render failure is reported in that stage instead of as a WASM failure.

Failed startup stages also send `editor:error` with `{ scope: 'startup', generation, stage, error, diagnostic, revision }`. `error` stays a safe string for existing hosts using `new Error(message.error)`; `diagnostic` contains only the category and optional HTTP status. A late `portal:init`, including one before the app connects, replays the startup progress and latest resource progress. Only a failed **startup** replays `editor:error`; only final startup readiness replays `editor:ready`. A nonfatal component failure never becomes an initialization failure on replay.

New progress and startup-error payloads contain no original exception, URL, query string, save document, or credentials. HTTP status is derived only from a structured status field or explicit HTTP status wording, not arbitrary three-digit numbers. Existing `editor:response` request errors retain their prior string format; the new sanitization guarantee does not change that older protocol. Catalog JSON parse failures may lack an HTTP status, and static module fetches that fail before this bridge executes cannot emit progress. A host must retain its legacy startup-timeout fallback for those failures.

Example response to `api:request`:

```js
iframe.contentWindow.postMessage({
  channel: "plweb2:phy-engine-web:v1",
  type: "api:response",
  id: request.id,
  result: apiResult
}, location.origin);
```

On failure, send `error: "..."` instead of `result`. The request rejects after 30 seconds if no matching response arrives. The editor uses this bridge for community API calls while embedded; standalone mode uses its direct API client and the Vite `/community-api` proxy during development.

## Lifecycle and persistence

The embedded editor does not restore or write standalone local autosave. It sends `editor:changed` to let the host decide when to save. The host can request a snapshot at any time. When a page is placed in the browser back-forward cache, the WASM engine is kept alive; on a non-persisted `pagehide`, the editor destroys the engine instance.

## Protocol checks

The bridge behavior is covered by:

```sh
node --test tools/embed_bridge.test.mjs
```

The test covers source/origin validation, queued loads and snapshots, rejected load recovery, startup progress replay, restricted failure payloads, snapshot without thumbnail rendering, BFCache teardown, and embedded autosave behavior. The host portal shell lives in the separate `plweb2` repository.
