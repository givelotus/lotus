import assert from 'node:assert/strict'
import test from 'node:test'
import { toCsv } from './csv.mjs'

test('no cell can run as a formula, and quotes and commas stay inside their cell', () => {
  assert.equal(
    toCsv([['a@example.test', null, true], ['=1+1', '+a@b.test', '-a'], ['@SUM(A1)', '\t=1', 'say "hi", ok']]),
    '\uFEFF"a@example.test","","true"\r\n"\'=1+1","\'+a@b.test","\'-a"\r\n"\'@SUM(A1)","\'\t=1","say ""hi"", ok"\r\n',
  )
})

test('the file starts with a byte order mark, so that Excel reads headers in any language', () => {
  const bytes = Buffer.from(toCsv([['メール', 'Почта']]))
  assert.deepEqual([...bytes.subarray(0, 3)], [0xEF, 0xBB, 0xBF])
  assert.equal(bytes.toString('utf8').slice(1), '"メール","Почта"\r\n')
})
