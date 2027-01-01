import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import {
  CONTRACT_APPROVAL_TEMPLATES,
  collectContinuationBackingContractRoots,
  collectExecutedSpentContractRoots,
  deriveContractCallActionSummary,
  deriveContractCallTerms,
  drawContinuationBudget,
  formatSignedTokenDeltaPlain,
  formatTokenAmountPlain,
  inferTokenTransferRulesRoot,
  isContractContinuationOutput,
  isNativeCurrencyLookalike,
  reverseTxidHex,
  rpcTxidToWireHex,
  sanitizeVerifiedTokenMetadata,
  verifyCryptographicTokenMetadataBundle,
  wireTxidToRpcHex,
} from '../dist/index.js'

const continuationVectors = JSON.parse(
  fs.readFileSync(new URL('../vectors/contract-continuation.json', import.meta.url), 'utf8'),
)
const txidByteOrderVectors = JSON.parse(
  fs.readFileSync(new URL('../vectors/txid-byte-order.json', import.meta.url), 'utf8'),
)
const approvalDisplayVectors = JSON.parse(
  fs.readFileSync(new URL('../vectors/contract-approval-display.json', import.meta.url), 'utf8'),
)
const approvalTemplatesDoc = JSON.parse(
  fs.readFileSync(new URL('../vectors/contract-approval-templates.json', import.meta.url), 'utf8'),
)

test('shared contract-continuation vectors (F1/F5/A1)', () => {
  assert.ok(Array.isArray(continuationVectors.cases) && continuationVectors.cases.length > 0)
  for (const tc of continuationVectors.cases) {
    const actual = isContractContinuationOutput(
      tc.output,
      tc.spentContractRoots,
      tc.excludedRoots,
    )
    assert.equal(
      actual,
      tc.expectedContinuation,
      `continuation vector "${tc.name}" failed: ${tc.description}`,
    )
    if (Array.isArray(tc.expectedBackingRoots)) {
      const actualBacking = [
        ...collectContinuationBackingContractRoots(
          tc.output,
          tc.spentContractRoots,
          tc.excludedRoots,
        ),
      ].sort()
      const expectedBacking = tc.expectedBackingRoots.map((r) => r.toLowerCase()).sort()
      assert.deepEqual(
        actualBacking,
        expectedBacking,
        `backing roots vector "${tc.name}" failed: ${tc.description}`,
      )
    }
  }
})

test('inferTokenTransferRulesRoot trusts only wallet-owned or universal rules (B9)', () => {
  const universal = '77'.repeat(32)
  const owned = '11'.repeat(32)
  const customRules = '22'.repeat(32)
  const baitA = 'aa'.repeat(32)
  const baitB = 'bb'.repeat(32)
  const ownsRoot = (r) => r.toLowerCase() === owned
  for (const [value, expected] of [[0n, undefined], ['0', undefined], [1n, customRules]]) {
    assert.equal(
      inferTokenTransferRulesRoot(
        { tokenId: 'cc'.repeat(32), value, branches: [customRules, owned], paths: [[0, 1]] },
        ownsRoot,
        universal,
      ),
      expected,
      `a token coin with value ${value} decided the transfer rules`,
    )
  }
  assert.equal(
    inferTokenTransferRulesRoot(
      { tokenId: 'cc'.repeat(32), branches: [customRules, owned], paths: [[0, 1]] },
      ownsRoot,
      universal,
    ),
    customRules,
  )
  assert.equal(
    inferTokenTransferRulesRoot(
      { tokenId: 'cc'.repeat(32), branches: [owned, customRules], paths: [[0, 1]] },
      ownsRoot,
      universal,
    ),
    customRules,
  )
  assert.equal(
    inferTokenTransferRulesRoot(
      { tokenId: 'cc'.repeat(32), branches: [universal, baitA], paths: [[0, 1]] },
      ownsRoot,
      universal,
    ),
    universal,
  )
  assert.equal(
    inferTokenTransferRulesRoot(
      { tokenId: 'cc'.repeat(32), branches: [baitA, baitB], paths: [[0, 1]] },
      ownsRoot,
      universal,
    ),
    undefined,
  )
})

test('shared executed-branch spent-contract-roots vectors (F5)', () => {
  assert.ok(
    Array.isArray(continuationVectors.spentRootCases) &&
      continuationVectors.spentRootCases.length > 0,
  )
  for (const tc of continuationVectors.spentRootCases) {
    const actual = [...collectExecutedSpentContractRoots(tc.spentInputs, tc.excludedRoots)].sort()
    const expected = [...tc.expectedSpentContractRoots].map((r) => r.toLowerCase()).sort()
    assert.deepEqual(
      actual,
      expected,
      `spent-root vector "${tc.name}" failed: ${tc.description}`,
    )
  }
})

test('shared co-presence continuation budget vectors (A1 Variant H-Ransom)', () => {
  assert.ok(
    Array.isArray(continuationVectors.budgetCases) && continuationVectors.budgetCases.length > 0,
  )
  for (const tc of continuationVectors.budgetCases) {
    const spentContractRoots = collectExecutedSpentContractRoots(tc.spentInputs, tc.excludedRoots)
    const budgetEntries = []
    for (const input of tc.spentInputs) {
      const executedRoots = collectExecutedSpentContractRoots([input], tc.excludedRoots)
      const val = BigInt(input.value)
      if (executedRoots.size > 0 && val > 0n) {
        budgetEntries.push({ executedRoots, remainingAtoms: val })
      }
    }
    for (let i = 0; i < tc.outputs.length; i++) {
      const out = tc.outputs[i]
      const backingRoots = collectContinuationBackingContractRoots(
        out,
        spentContractRoots,
        tc.excludedRoots,
      )
      const unbacked = drawContinuationBudget(backingRoots, BigInt(out.value), budgetEntries)
      assert.equal(
        unbacked,
        BigInt(out.expectedUnbackedAtoms),
        `budget vector "${tc.name}" output[${i}] failed: ${tc.description}`,
      )
    }
  }
})

test('shared real regtest txid byte-order vectors (S3)', () => {
  assert.ok(Array.isArray(txidByteOrderVectors.vectors) && txidByteOrderVectors.vectors.length > 0)
  for (const v of txidByteOrderVectors.vectors) {
    assert.notEqual(v.rpcTxid, v.wireTxid, `${v.name}: real txid must not be a palindrome`)
    assert.equal(rpcTxidToWireHex(v.rpcTxid), v.wireTxid, `${v.name}: rpcTxidToWireHex`)
    assert.equal(wireTxidToRpcHex(v.wireTxid), v.rpcTxid, `${v.name}: wireTxidToRpcHex`)
    assert.equal(reverseTxidHex(v.rpcTxid.toUpperCase()), v.wireTxid, `${v.name}: uppercase input`)
    assert.equal(rpcTxidToWireHex(v.rpcTxhash), v.wireTxhash, `${v.name}: rpcTxhash -> wireTxhash`)
    assert.equal(wireTxidToRpcHex(v.wireTxhash), v.rpcTxhash, `${v.name}: wireTxhash -> rpcTxhash`)
  }
  assert.throws(() => reverseTxidHex('not-a-txid'))
  assert.throws(() => reverseTxidHex('00'.repeat(31)))
})

test('a token is named from the script of its own mint, and a lie gets no name (D3)', () => {
  assert.ok(approvalDisplayVectors.mintScriptCases.length > 0)
  for (const tc of approvalDisplayVectors.mintScriptCases) {
    const verified = verifyCryptographicTokenMetadataBundle(tc.bundle)
    assert.deepEqual(verified ? { ...verified.metadata } : null, tc.expected, `mint script vector "${tc.name}"`)
  }
})

test('shared plain-English approval display and decimal token vectors (D3)', () => {
  assert.equal(
    approvalDisplayVectors.schema,
    'lotus-browser-connect-contract-approval-display-vectors/1',
  )
  assert.ok(Array.isArray(approvalDisplayVectors.tokenFormatCases) && approvalDisplayVectors.tokenFormatCases.length > 0)
  for (const tc of approvalDisplayVectors.tokenFormatCases) {
    const atoms = BigInt(tc.atoms)
    assert.equal(
      formatTokenAmountPlain(atoms, tc.tokenId, tc.metadata, { isNftContext: tc.isNftContext }),
      tc.expectedPlain,
      `token format vector "${tc.name}" plain amount`,
    )
    assert.equal(
      formatSignedTokenDeltaPlain(atoms, tc.tokenId, tc.metadata, { isNftContext: tc.isNftContext }),
      tc.expectedPositiveDelta,
      `token format vector "${tc.name}" positive delta`,
    )
    assert.equal(
      formatSignedTokenDeltaPlain(-atoms, tc.tokenId, tc.metadata, { isNftContext: tc.isNftContext }),
      tc.expectedNegativeDelta,
      `token format vector "${tc.name}" negative delta`,
    )
  }

  assert.equal(
    approvalTemplatesDoc.schema,
    'lotus-browser-connect-contract-approval-templates/1',
  )
  assert.deepEqual(
    CONTRACT_APPROVAL_TEMPLATES,
    approvalTemplatesDoc.templates,
    'embedded TS contract approval templates must match vectors/contract-approval-templates.json byte-for-byte',
  )
  assert.equal(isNativeCurrencyLookalike('XPI'), true)
  assert.equal(isNativeCurrencyLookalike('XPl'), true)
  assert.equal(isNativeCurrencyLookalike('Lotus'), true)
  assert.equal(isNativeCurrencyLookalike('ХРІ'), true)
  assert.equal(isNativeCurrencyLookalike('ΧΡΙ'), true)
  assert.equal(isNativeCurrencyLookalike('WK'), false)
  assert.equal(sanitizeVerifiedTokenMetadata({ name: 'X', symbol: 'XPI\u00a0', decimals: 6 })?.symbol, undefined)

  assert.ok(Array.isArray(approvalDisplayVectors.actionCases) && approvalDisplayVectors.actionCases.length > 0)
  for (const tc of approvalDisplayVectors.actionCases) {
    const inp = tc.input
    const parseOutputs = (list) =>
      (list ?? []).map((o) => ({
        index: o.index,
        value: BigInt(o.value),
        ...(o.tokenId ? { tokenId: o.tokenId } : {}),
        ...(o.stateRoot ? { stateRoot: o.stateRoot } : {}),
        branches: o.branches,
        paths: o.paths,
        ...(o.burn ? { burn: true } : {}),
      }))
    const derivationInput = {
      contractName: inp.contractName,
      methodName: inp.methodName,
      contractRoot: inp.contractRoot,
      artifact: inp.artifact,
      executedWitnesses: (inp.executedWitnesses ?? []).map((w) => ({
        ...w,
        ...(w.coinValue !== undefined ? { coinValue: BigInt(w.coinValue) } : {}),
      })),
      mintInputs: inp.mintInputs,
      mode: inp.mode,
      xpiDeltaAtoms: BigInt(inp.xpiDeltaAtoms),
      feeAtoms: BigInt(inp.feeAtoms),
      contractContinuationAtoms: BigInt(inp.contractContinuationAtoms ?? '0'),
      tokenDeltas: (inp.tokenDeltas ?? []).map((d) => ({
        tokenId: d.tokenId,
        deltaAtoms: BigInt(d.deltaAtoms),
      })),
      lockedInContractXpiAtoms: BigInt(inp.lockedInContractXpiAtoms ?? '0'),
      lockedInContractTokens: (inp.lockedInContractTokens ?? []).map((t) => ({
        tokenId: t.tokenId,
        value: BigInt(t.value),
      })),
      txOutputs: parseOutputs(inp.txOutputs),
      tokensIn: (inp.tokensIn ?? []).map((t) => ({ tokenId: t.tokenId, value: BigInt(t.value) })),
      lockedOutputs: parseOutputs(inp.lockedOutputs),
      walletOwnedRoots: inp.walletOwnedRoots ?? [],
      walletOwnedPubKeys: inp.walletOwnedPubKeys ?? [],
      thirdPartyNativeOutAtoms: BigInt(inp.thirdPartyNativeOutAtoms ?? '0'),
      thirdPartyTokenOutCount: inp.thirdPartyTokenOutCount ?? 0,
      thirdPartyTokensOut: (inp.thirdPartyTokensOut ?? []).map((t) => ({
        tokenId: t.tokenId,
        value: BigInt(t.value),
      })),
      tokenMetadataById: inp.tokenMetadataById ?? {},
    }
    const summary = deriveContractCallActionSummary(derivationInput)
    assert.deepEqual(
      deriveContractCallTerms(derivationInput, summary.actionTitle),
      tc.expectedTerms,
      `action vector "${tc.name}" terms`,
    )
    assert.equal(
      summary.actionTitle,
      tc.expectedActionTitle,
      `action vector "${tc.name}" actionTitle`,
    )
    assert.equal(
      summary.contractDetailLabel,
      tc.expectedContractDetailLabel,
      `action vector "${tc.name}" contractDetailLabel`,
    )
  }
})
