// Read-only aggregate for machine PRs. Path-filtered workflows cannot themselves
// be required on every PR: GitHub leaves unmatched required checks pending.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const repo = 'wsxiaolin/Phy-Engine-Web'
async function get(route) {
  const response = await fetch(`https://api.github.com/repos/${repo}/actions/${route}`, {
    redirect: 'error', signal: AbortSignal.timeout(15000),
    headers: { Authorization: `Bearer ${process.env.GH_TOKEN}` },
  })
  assert.ok(response.ok, `Actions API: HTTP ${response.status}`)
  return response.json()
}

export async function passed(pr, file, names, read = get) {
  const listing = await read(`workflows/${file}/runs?event=pull_request&head_sha=${pr.head.sha}&per_page=1`)
  const run = listing.workflow_runs[0]
  if (!run) return false
  assert.ok(run.event === 'pull_request' && run.head_sha === pr.head.sha && run.head_branch === pr.head.ref &&
    run.path === `.github/workflows/${file}` && run.head_repository?.full_name === repo &&
    run.repository.full_name === repo && run.pull_requests.some(p => p.number === pr.number &&
      p.head.sha === pr.head.sha && p.base.sha === pr.base.sha), `Wrong ${file} run`)
  if (run.status !== 'completed') return false
  assert.equal(run.conclusion, 'success', `Failed ${file} run`)
  const { jobs } = await read(`runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`)
  for (const name of names) {
    const matches = jobs.filter(job => job.name === name)
    assert.equal(matches.length, 1, `Expected one ${name}`)
    const [job] = matches
    assert.ok(job.head_sha === pr.head.sha && job.run_id === run.id && job.status === 'completed' &&
      job.conclusion === 'success', `Missing, skipped or failed ${name}`)
  }
  return true
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { pull_request: pr } = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'))
  assert.equal(pr.head.repo.full_name, repo)
  const match = /^automation\/sync-(circuit|rust)\/([a-f0-9]{40})-[a-f0-9]{40}-[a-f0-9]{40}$/.exec(pr.head.ref)
  assert.equal(match?.[2], pr.base.sha, 'Wait for a new proposal based on current main')
  const special = match[1] === 'circuit'
    ? ['circuit-wasm.yml', ['Pinned engine build and electrical smoke']]
    : ['electromagnetism-browser.yml', ['Rust-backed UI acceptance and screenshots']]
  const editor = ['ci.yml', ['build', 'circuit-browser (verify_wiring)', 'circuit-browser (verify_ui_layout)']]
  // The Actions job timeout fails closed if a required workflow is missing.
  while (!await passed(pr, ...editor) || !await passed(pr, ...special)) await delay(30000)
}
