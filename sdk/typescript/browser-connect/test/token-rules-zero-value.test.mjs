import assert from 'node:assert/strict'
import test from 'node:test'
import { inferTokenTransferRulesRoot } from '../dist/index.js'

test('inferTokenTransferRulesRoot rejects 0-value token copies and trusts only wallet-owned or universal rules (A9/B9)', () => {
  const universal = '77'.repeat(32)
  const owned = '11'.repeat(32)
  const customRules = '22'.repeat(32)
  const baitA = 'aa'.repeat(32)
  const baitB = 'bb'.repeat(32)
  const ownsRoot = (r) => r.toLowerCase() === owned

  for (const value of [0n, '0', 0]) {
    assert.equal(
      inferTokenTransferRulesRoot(
        { tokenId: 'cc'.repeat(32), value, branches: [customRules, owned], paths: [[0, 1]] },
        ownsRoot,
        universal,
      ),
      undefined,
      `a token coin with value ${value} decided the transfer rules`,
    )
    assert.equal(
      inferTokenTransferRulesRoot(
        { tokenId: 'cc'.repeat(32), value, branches: [owned, customRules], paths: [[0, 1]] },
        ownsRoot,
        universal,
      ),
      undefined,
      `a token coin with value ${value} (flipped branches) decided the transfer rules`,
    )
    assert.equal(
      inferTokenTransferRulesRoot(
        { tokenId: 'cc'.repeat(32), value, branches: [universal, baitA], paths: [[0, 1]] },
        ownsRoot,
        universal,
      ),
      undefined,
      `a token coin with value ${value} (universal rules) decided the transfer rules`,
    )
  }

  for (const value of [1n, '1', 1000n]) {
    assert.equal(
      inferTokenTransferRulesRoot(
        { tokenId: 'cc'.repeat(32), value, branches: [customRules, owned], paths: [[0, 1]] },
        ownsRoot,
        universal,
      ),
      customRules,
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
