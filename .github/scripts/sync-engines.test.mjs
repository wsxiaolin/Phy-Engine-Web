import assert from 'node:assert/strict'
import test from 'node:test'
import { buildState, forward, predecessors } from './sync-engines.mjs'
import { currentLock, names, resolveLock, validateLock } from '../../tools/electromagnetism-package.mjs'
import { passed } from './verify-engine-checks.mjs'

const repo = 'wsxiaolin/Phy-Engine-Web'
const base = 'a'.repeat(40)
const target = 'b'.repeat(40)
const head = 'c'.repeat(40)
const ref = `automation/circuit-build/${base}-${target}`
const run = {
  id: 12, run_attempt: 2, path: '.github/workflows/circuit-wasm.yml', event: 'workflow_dispatch',
  repository: { full_name: repo }, head_repository: { full_name: repo }, head_sha: head, head_branch: ref,
  status: 'completed', conclusion: 'success',
}
const artifact = {
  name: 'circuit-wasm-2', expired: false, digest: `sha256:${'d'.repeat(64)}`, workflow_run: { head_sha: head },
}
const state = (runs, artifacts = []) => buildState(ref, head, async path => path.includes('/artifacts?')
  ? { artifacts } : { workflow_runs: runs })

test('compare only accepts forward changes and unchanged needs no comparison', async () => {
  assert.equal(await forward(repo, head, head, () => assert.fail()), false)
  const lookup = async () => ({ status: 'ahead', behind_by: 0, merge_base_commit: { sha: base } })
  assert.equal(await forward(repo, base, head, lookup), true)
  await assert.rejects(forward(repo, head, base, lookup))
  await assert.rejects(forward(repo, base, head, async () => ({ status: 'diverged' })))
})

test('preflight sees page two and refuses a rewind relative to an unmerged proposal', async () => {
  const bot = 'sync[bot]'
  const prefix = 'automation/sync-rust/'
  const old = { user: { login: bot }, head: { sha: head, repo: { full_name: repo }, ref: `${prefix}${base}-${head}-${base}` } }
  const get = async path => {
    if (path === `git/commits/${head}`) return { tree: { sha: base }, parents: [{ sha: base }] }
    if (path.endsWith('&page=2')) return [old]
    assert.ok(path.endsWith('per_page=100'))
    return Array(100).fill({ user: { login: 'other' } })
  }
  const inspect = compare => predecessors('new', target, bot, prefix, get, compare)
  assert.deepEqual(await inspect(async () => {}), [old])
  await assert.rejects(inspect(async (_, from, to) => {
    if (from === head && to === target) throw new Error('rollback')
  }), /rollback/)
})

test('candidate needs an exact successful run and current unexpired artifact', async () => {
  assert.equal(await state([]), 'dispatch')
  assert.equal(await state([{ ...run, status: 'queued' }]), 'pending')
  assert.equal(await state([run], [{ ...artifact, expired: true }]), 'dispatch')
  assert.equal(await state([run], [{ ...artifact, name: 'circuit-wasm-1' }]), 'dispatch')
  assert.deepEqual(await state([run], [artifact]), run)
  await assert.rejects(state([run], [artifact, artifact]))
  await assert.rejects(state([run], [{ ...artifact, digest: null }]))
  await assert.rejects(state([{ ...run, head_sha: target }], [artifact]))
  await assert.rejects(state([{ ...run, head_repository: { full_name: 'other/fork' } }], [artifact]))
  await assert.rejects(state([{ ...run, event: 'pull_request' }], [artifact]))
  await assert.rejects(state([run], [{ ...artifact, workflow_run: { head_sha: base } }]))
})

test('a lock cannot invent a path or partially resolve a Rust package', async t => {
  const original = currentLock()
  assert.equal(names.length, 5)
  assert.throws(() => validateLock({ ...original, commit: 'main' }))
  assert.throws(() => validateLock({ ...original, files: { ...original.files, '../extra': '0'.repeat(64) } }))
  const bytes = ['export function run_json(){}', new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]), 'types', 'more types', '{"type":"module"}']
  const fetch = t.mock.method(globalThis, 'fetch', async url => {
    const index = names.findIndex(name => url.endsWith(`/${target}/pkg/${name}`))
    assert.notEqual(index, -1)
    return new Response(bytes[index])
  })
  const resolved = await resolveLock(target)
  assert.equal(fetch.mock.callCount(), 5)
  assert.deepEqual(Object.keys(resolved.files), names)
  bytes[1] = 'version https://git-lfs.github.com/spec/v1'
  await assert.rejects(resolveLock(target))
  assert.deepEqual(currentLock(), original)
})

test('gate rejects skipped or stale CI, even on a nominally successful workflow', async () => {
  const pr = { number: 1, head: { sha: head, ref }, base: { sha: base } }
  const job = { run_id: run.id, name: 'build', head_sha: head, status: 'completed', conclusion: 'success' }
  const ci = { ...run, path: '.github/workflows/ci.yml', event: 'pull_request', pull_requests: [pr] }
  const check = () => passed(pr, 'ci.yml', ['build'], async () => ({ workflow_runs: [ci], jobs: [job] }))
  assert.equal(await check(), true)
  job.conclusion = 'skipped'
  await assert.rejects(check())
  ci.head_sha = base
  await assert.rejects(check())
})
