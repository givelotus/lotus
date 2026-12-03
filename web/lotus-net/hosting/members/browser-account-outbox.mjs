import assert from 'node:assert/strict'
import { readFile, readdir, stat } from 'node:fs/promises'
import path from 'node:path'

export const origin = process.env.LOTUS_MEMBER_ORIGIN ?? 'http://127.0.0.1:4183'
assert.equal(new URL(origin).hostname, '127.0.0.1')
assert.ok(process.env.LOTUS_MEMBER_STATE, 'Set LOTUS_MEMBER_STATE to the disposable member service directory.')
const outbox = path.join(process.env.LOTUS_MEMBER_STATE, 'outbox')

export async function findLink(email, kind, previous) {
  for (const name of await readdir(outbox)) {
    const file = path.join(outbox, name)
    const contents = await readFile(file, 'utf8')
    if (!contents) continue
    const entry = JSON.parse(contents)
    if (entry.to === email && entry.kind === kind && entry.url !== previous) {
      assert.equal((await stat(file)).mode & 0o777, 0o600)
      assert.equal(new URL(entry.url).origin, origin)
      return entry.url
    }
  }
}

export async function waitForLink(email, kind, previous) {
  for (let attempt = 0; attempt < 40; attempt++) {
    const url = await findLink(email, kind, previous)
    if (url) return url
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  assert.fail('No matching private outbox message.')
}
