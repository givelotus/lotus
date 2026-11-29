const flow = (description, steps) => ({ kind: 'flow', description, steps })
const compare = (description, bars) => ({ kind: 'compare', description, bars })
const fork = (description, root, paths) => ({ kind: 'fork', description, root, paths })
const ledger = (description, heading, rows) => ({ kind: 'ledger', description, heading, rows })
const poll = (description, rounds, outcome) => ({ kind: 'poll', description, rounds, outcome })
const split = (description, heading, shares) => ({ kind: 'split', description, heading, shares })

export const chapterArtwork = {
  'andresen-faucet': flow('The faucet took a CAPTCHA and a receiving address, then paid five BTC.', [
    ['Solve CAPTCHA', 'Prove you’re human'], ['Paste address', 'Tell the faucet where'], ['Receive 5 BTC', 'Try your first coins'],
  ]),
  'first-halving': compare('The block subsidy falls from 50 to 25 BTC at block 210,000.', [
    ['Before block 210,000', '50 BTC', 100], ['From block 210,000', '25 BTC', 50],
  ]),
  'the-night-bitcoin-split': fork('Bitcoin 0.8 accepted block 225,430. Some older nodes rejected it.', 'Bitcoin before block 225,430', [
    ['Newer software', 'Accepts the block'], ['Older software', 'Rejects the block'],
  ]),
  'silk-road': ledger('The marketplace was shut down while the wider Bitcoin network continued producing blocks.', 'October 2013', [
    ['Silk Road', 'Marketplace goes offline'], ['Bitcoin', 'Network keeps making blocks'],
  ]),
  'bitcoin-xt': compare('Bitcoin XT implemented a proposal to increase the maximum block size from one to eight megabytes.', [
    ['Bitcoin limit', '1 MB', 12.5], ['XT proposal', '8 MB', 100],
  ]),
  'the-other-roadmap': fork('Bitcoin Core proposed counting signature data differently and opening off-chain payment channels.', 'More payments', [
    ['SegWit', 'Count signatures differently'], ['Payment channels', 'Settle repeated payments together'],
  ]),
  'three-big-block-plans': ledger('XT proposed a schedule, Classic a two-megabyte block, and Unlimited operator choice.', 'Three approaches to the capacity limit', [
    ['XT', 'Scheduled growth'], ['Classic', '2 MB limit'], ['Unlimited', 'Operator choice'],
  ]),
  'unlimited-under-pressure': ledger('A rejected January block cost a reward, while a separate March outage took nodes offline.', 'Two Bitcoin Unlimited failures', [
    ['January 29', 'Lost a block reward'], ['March 14', 'Hundreds of nodes offline'],
  ]),
  'segwit-activates': flow('At block 481,824 Bitcoin activated SegWit, changing how signature data counted.', [
    ['Block 481,824', 'SegWit activates'], ['Signature data', 'Counts at a lower weight'], ['Payment channels', 'More practical to build'],
  ]),
  'bch-november-volume': compare('Reported 24-hour trading volume was $5.14 billion for BCH and $4.91 billion for BTC.', [
    ['Bitcoin Cash', '$5.14B', 100], ['Bitcoin', '$4.91B', 95.53],
  ]),
  'fixing-the-block-clock': ledger('Three Bitcoin Cash difficulty proposals were considered. Séchet’s was shipped for the November upgrade.', 'Proposals to steady block production', [
    ['Neil Booth', 'Candidate'], ['Tom Harding', 'Candidate'], ['Amaury Séchet', 'Shipped November 13'],
  ]),
  cashaddr: flow('CashAddr added a bitcoincash prefix while leaving the spending rules unchanged.', [
    ['Same payment rules', 'An existing coin'], ['New written form', 'bitcoincash:…'], ['Clearer network', 'Bitcoin Cash'],
  ]),
  'lightning-mainnet-beta': flow('Participants open a Lightning channel, make repeated payments, and settle it on Bitcoin.', [
    ['Open', 'Record on Bitcoin'], ['Pay · Pay · Pay', 'Update the channel'], ['Settle', 'Record on Bitcoin'],
  ]),
  'may-2018-opcodes': ledger('The May upgrade restored nine script instructions and increased the block limit to 32 MB.', 'May 2018 upgrade', [
    ['Block size limit', '8 MB → 32 MB'], ['Restored instructions', '9'], ['OP_RETURN relay', '223 bytes'],
  ]),
  'the-avalanche-paper': poll('Illustrative peer samples increasingly agree over several rounds of voting.', [
    ['Sample 1', [true, false, true, false]], ['Sample 2', [true, true, false, true]], ['Sample 3', [true, true, true, true]],
  ], 'Repeated samples build confidence'),
  'the-order-of-payments': flow('Canonical ordering gives checks a predictable order and can help distribute the validation work.', [
    ['Payments in a block', 'A common set'], ['Sort by ID', 'Same order for each node'], ['Share checks', 'Use multiple cores'],
  ]),
  'paying-for-maintenance': split('Bitcoin ABC required eight percent of the block reward for infrastructure. Bitcoin Cash Node omitted the required payment.', 'Bitcoin ABC’s block reward rule', [
    ['for other allocations', 92], ['for infrastructure', 8],
  ]),
  taproot: fork('Taproot can reveal the spending route a transaction used while keeping other agreed conditions hidden.', 'One Taproot output', [
    ['Path used', 'Published as needed'], ['Other paths', 'Stay hidden'],
  ]),
  'avalanche-on-ecash': flow('eCash miners produce a proof-of-work block, and Avalanche nodes poll peers after seeing that block.', [
    ['Mine block', 'Proof of work'], ['Poll peers', 'Avalanche voting'], ['Settle on block', 'Voting nodes'],
  ]),
  'ecash-staking-rewards': split('At launch, ten percent of the block reward went to an eligible Avalanche voting node.', 'eCash block reward at launch', [
    ['for other allocations', 90], ['for the selected voting node', 10],
  ]),
  'ecash-preconsensus': flow('Avalanche nodes can vote on a payment that is still waiting to be recorded in a block.', [
    ['Payment arrives', 'Before a block'], ['Poll peers', 'Check the votes'], ['Mine block', 'Record the payment'],
  ]),
  'spot-bitcoin-funds': fork('A brokerage position owns fund shares. A wallet can hold bitcoin that can be spent directly.', 'Two ways to hold exposure', [
    ['Brokerage account', 'Fund shares'], ['Bitcoin wallet', 'Coins you can pay with'],
  ]),
  'stablecoin-law': ledger('The GENIUS Act includes rules for payment stablecoin reserves and redemption.', 'Federal rules for payment stablecoins', [
    ['Backing', 'Hold required reserves'], ['Redemption', 'Return the promised dollars'],
  ]),
}
