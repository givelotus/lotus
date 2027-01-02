import assert from 'node:assert/strict'
import test from 'node:test'
import { toCsv } from './csv.mjs'

test('no cell can run as a formula, and quotes and commas stay inside their cell', () => {
  assert.equal(
    toCsv([['a@example.test', null, true], ['=1+1', '+a@b.test', '-a'], ['@SUM(A1)', '\t=1', 'say "hi", ok']]),
    '"a@example.test","","true"\r\n"\'=1+1","\'+a@b.test","\'-a"\r\n"\'@SUM(A1)","\'\t=1","say ""hi"", ok"\r\n',
  )
})
