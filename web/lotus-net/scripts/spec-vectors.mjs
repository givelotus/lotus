import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

export async function publishVectors({ project, revision, base, git, escape }) {
  const dir = path.join(project, 'public', base, 'vectors')
  mkdirSync(dir, { recursive: true })
  const read = file => git('show', revision + ':' + file)
  const readJSON = file => JSON.parse(read(file))
  const fixtures = 'wallets/node-pwa/test/fixtures/'
  const roots = readJSON(fixtures + 'xpiaddr_v2_vectors.json')
  const keys = readJSON(fixtures + 'xpiaddr_type1_vectors.json').vectors
  const rawCodec = read('wallets/node-pwa/src/lib/xpiaddr.js')
  const codec = await import('data:text/javascript;base64,' + Buffer.from(rawCodec).toString('base64'))
  const cases = []
  const accept = (name, input, hrp, type, payload) => cases.push({
    name, input, expectedHrp: hrp, expected: { hrp, type, payload, canonical: input.toLowerCase() },
  })
  const reject = (name, input, expectedHrp, error) => cases.push({ name, input, expectedHrp, error })
  for (const row of roots.valid) accept(row.note, row.address, row.hrp, 0, row.root)
  // The historical root-only decoder rejects selector 1. The typed decoder accepts it.
  for (const row of roots.invalid) {
    if (row.note === 'version 1 with a correct checksum') {
      const root = roots.valid.find(v => v.note === "sha256('example branch root')" && v.hrp === 'xpi')
      accept('Selector 1 with a recomputed checksum', row.address, 'xpi', 1, root.root)
    } else reject(row.note, row.address, null, row.reason)
  }
  for (const { address, hrp, payload } of keys) {
    accept('Keyhash', address, hrp, 1, payload)
    accept('Uppercase QR text', address.toUpperCase(), hrp, 1, payload)
    reject('Mixed case', address[0].toUpperCase() + address.slice(1), hrp, 'mixed case')
    reject('Different wallet network', address, hrp === 'rxpi' ? 'txpi' : 'rxpi', 'wrong network')
    reject('Changed checksum symbol', address.slice(0, -1) + (address.endsWith('q') ? 'p' : 'q'), hrp, 'bad checksum')
  }
  for (const row of cases) {
    const decode = () => codec.decodeTyped(row.input, row.expectedHrp ?? undefined)
    if (row.error) {
      assert.throws(decode, err => err.reason === row.error, row.name)
    } else {
      const { hrp, type, payload } = decode()
      assert.deepEqual([hrp, type, Buffer.from(payload).toString('hex')], [row.expected.hrp, row.expected.type, row.expected.payload], row.name)
      assert.equal(codec.encodeTyped(hrp, payload, type), row.expected.canonical)
    }
  }
  const addrFile = 'address-codec-v1.json'
  const sourceFiles = [fixtures + 'xpiaddr_v2_vectors.json', fixtures + 'xpiaddr_type1_vectors.json']
  const bytes = JSON.stringify({ schema: 'lotus/typed-address-vectors/1', specRevision: revision, sourceFiles, cases }, null, 2) + '\n'
  const demo = cases.find(c => c.expected?.type === 1 && c.expected.hrp === 'rxpi')
  const negative = cases.find(c => c.error === 'nonzero padding')
  const messages = readFileSync(new URL('../../../sdk/fixtures/message-signing/digests-v1.json', import.meta.url), 'utf8')
  const hash = bytes => createHash('sha256').update(bytes).digest()
  for (const row of JSON.parse(messages).cases) {
    const body = Buffer.from(row.message, 'utf8')
    assert.equal(body.toString('hex'), row.utf8)
    const length = body.length < 253 ? Buffer.from([body.length]) : Buffer.from([253, body.length & 255, body.length >> 8])
    assert.equal(length.toString('hex'), row.lengthPrefix)
    const preimage = Buffer.concat([Buffer.from('\x16Lotus Signed Message:\n\x01'), Buffer.from(row.chainId, 'hex'), length, body])
    assert.equal(hash(hash(preimage)).toString('hex'), row.digest, row.name)
  }
  const collection = [
    { name: 'Typed address codec', file: addrFile, content: bytes, chapters: ['addresses'],
      scope: `${cases.length} exact cases for roots, keyhashes, case normalization, network checks, lengths, padding and checksums. Run both decoding and canonical re-encoding on each accepted case.` },
    { name: 'Application message digests', file: 'message-digests-v1.json', content: messages, chapters: ['message-signing'],
      scope: 'Ten digest cases cover whitespace, embedded NUL, UTF-8 normalization, the 252/253-byte CompactSize boundary and chain binding. Compare the byte string and digest before checking a signature.' },
    { name: 'Output encoding', file: 'outputs-v1.json', source: 'tools/lotus-v2-reference/fixtures/outputs-v1.json',
      chapters: ['consensus', 'decisions/encoding-and-signatures'], scope: 'Check serialized output bytes and malformed encodings.' },
    { name: 'Signed payment', file: 'signed-payment-v1.json', source: 'tools/lotus-compiler/fixtures/reference-signed-payment-v1.json',
      chapters: ['consensus','decisions/encoding-and-signatures'], scope: 'Compare a transaction’s wire bytes, IDs, signature messages and BIP340 signature. Full transaction validity is outside this vector’s scope.' },
    { name: 'Contract spending rules', file: 'contract-spends-v1.json', source: 'docs/lotus-v2/examples/evm-porting/evidence/cases.json',
      chapters: ['script-abi', 'decisions/vm-semantics'], scope: 'Reference VM examples with transaction context and expected success or rejection, including two-of-three signatures, escrow claims and the refund lock boundary. These cases exercise individual spending rules.' },
    { name: 'PSBT profile', file: 'examples/psbt-profile-vectors.json', source: 'docs/lotus-v2/examples/psbt-profile-vectors.json',
      chapters: ['psbt'], scope: 'Container parsing, rejection and merge cases for profile 0x4c560001.' },
    { name: 'Consensus smoke cases', file: 'examples/candidate-smoke-vectors.json', source: 'docs/lotus-v2/examples/candidate-smoke-vectors.json',
      chapters: ['consensus','decisions/commitments-and-state','decisions/header-and-mining','decisions/issuance-and-time','decisions/vm-semantics'], scope: 'Single-model examples for commitments, headers, issuance and VM behavior. Independent conformance testing remains open.' },
  ]
  const activeCollection = []
  for (const item of collection) {
    const external = item.file.startsWith('examples/')
    let raw = item.content
    if (raw === undefined) {
      try { raw = read(item.source) } catch { continue }
    }
    if (!external) writeFileSync(path.join(dir, item.file), raw)
    item.url = base + (external ? '' : 'vectors/') + item.file
    item.sha256 = createHash('sha256').update(raw).digest('hex')
    activeCollection.push(item)
  }
  writeFileSync(path.join(dir, 'index.json'), JSON.stringify({ specRevision: revision,
    suites: activeCollection.map(({ name, scope, chapters, url, sha256 }) => ({ name, scope, chapters, url, sha256 })) }, null, 2) + '\n')
  return chapter => {
    const suites = activeCollection.filter(suite => suite.chapters.includes(chapter))
    if (!suites.length) return ''
    const details = chapter === 'addresses' ? `<details open><summary>Worked examples</summary><p>Regtest, type 1. Encode the following 32-byte keyhash.</p><pre>${escape(demo.expected.payload)}</pre><p>Expected address</p><pre>${escape(demo.input)}</pre><p>Reject the following input with <code>nonzero padding</code>, even though its checksum is valid.</p><pre>${escape(negative.input)}</pre></details>` : ''
    return `<section aria-label="Conformance examples"><h2 id="test-vectors">Test vectors</h2><ul>${suites.map(s => `<li><a href="${s.url}">${escape(s.name)} (JSON)</a>. ${escape(s.scope)}</li>`).join('')}</ul>${details}<p><a href="${base}vectors/index.json">Vector directory and SHA-256 checksums</a></p></section>`
  }
}
