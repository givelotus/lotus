const flow = (description, steps) => ({ kind: 'flow', description, steps })
const compare = (description, bars) => ({ kind: 'compare', description, bars })
const fork = (description, root, paths) => ({ kind: 'fork', description, root, paths })
const ledger = (description, heading, rows) => ({ kind: 'ledger', description, heading, rows })
const poll = (description, rounds, outcome) => ({ kind: 'poll', description, rounds, outcome })
const split = (description, heading, shares) => ({ kind: 'split', description, heading, shares })

export const chapterArtwork = {
  'debts-and-sins': ledger('The religious texts pair the release of real debts with forgiving what others owe.', 'Release and forgiveness', [
    ['Deuteronomy', 'Release debts'], ['Matthew', 'Forgive us our debts'], ['Luke', 'Forgive us our sins'],
  ]),
  'venetian-bank-money': {
    kind: 'plate', image: 'venice-banco-del-giro', height: 523,
    description: 'An open account ledger and a dish of silver coins on a desk overlooking the Venetian lagoon.',
    caption: 'Illustration of ledger money and silver coin in 17th-century Venice.',
  },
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
  'wikileaks-debate': ledger('Bitcoin forum members discussed using Bitcoin for WikiLeaks donations. Satoshi urged them to wait.', 'The WikiLeaks discussion', [
    ['Forum proposal', 'Send donations in Bitcoin'], ['Satoshi’s reply', 'Give the project time'],
  ]),
  'gavin-cia-talk': flow('An In-Q-Tel invitation brought a Bitcoin presentation to CIA headquarters.', [
    ['In-Q-Tel', 'Invitation'], ['Gavin Andresen', 'Bitcoin talk'], ['Langley', 'Technology conference'],
  ]),
  'fincen-guidance': fork('FinCEN distinguished ordinary users from businesses that administer or exchange virtual currency.', 'FinCEN guidance', [
    ['Pays for goods', 'Ordinary user'], ['Exchanges or transmits', 'Business duties may apply'],
  ]),
  'winklevoss-trust': flow('The proposed trust would hold bitcoin and issue shares that investors could buy through a broker.', [
    ['Bitcoin', 'Held by the trust'], ['Trust shares', 'Track its holdings'], ['Brokerage account', 'Buys or holds shares'],
  ]),
  'bitcoin-senate-hearing': ledger('The Senate heard from the Justice Department, financial regulators and the Bitcoin Foundation after Silk Road.', 'Beyond Silk Road · Senate hearing', [
    ['Justice Department', 'Enforcement'], ['Financial regulators', 'Oversight'], ['Bitcoin Foundation', 'Other uses for Bitcoin'],
  ]),
  'the-next-maintainer': flow('Wladimir van der Laan took over as lead Bitcoin Core maintainer while Gavin Andresen continued contributing.', [
    ['Gavin Andresen', 'Hands off the role'], ['Wladimir van der Laan', 'Lead maintainer'],
  ]),
  'foundation-member-resignations': flow('Foundation members resigned after Brock Pierce’s election to the board.', [
    ['Board vote', 'Brock Pierce elected'], ['Amsterdam conference', 'At least ten reported resignations'],
  ]),
  'voorhees-sec-settlement': ledger('Voorhees agreed to a $35,000 penalty and to surrender about $15,844 in profits.', 'SEC settlement', [
    ['Penalty', '$35,000'], ['Profits surrendered', 'About $15,844'],
  ]),
  'bitinstant-sentencing': flow('Robert Faiella used BitInstant to fill Silk Road buyers’ bitcoin orders. Shrem received a two-year sentence.', [
    ['Silk Road buyers', 'Place orders'], ['Robert Faiella', 'Fills orders'], ['BitInstant', 'Provides bitcoin'],
  ]),
  'bitcoin-core-mit': flow('Three Bitcoin Core developers moved to MIT’s Digital Currency Initiative after the Bitcoin Foundation funding crisis.', [
    ['Bitcoin Foundation', 'Funding crisis'], ['Three developers', 'Andresen, van der Laan, Fields'], ['MIT DCI', 'New home for their work'],
  ]),
  'ito-funding-email': ledger('Ito said gift funds were used to underwrite the initiative. His email did not name a donor for those funds.', 'April 25 email', [
    ['Use of funds', 'Underwrite MIT DCI'], ['Donor for these funds', 'Unnamed in the message'],
  ]),
  'the-bitlicense': fork('The rule applied to covered virtual-currency businesses while Bitcoin’s peer payment protocol remained open.', 'Two kinds of access', [
    ['Peer payment', 'Publish to the Bitcoin network'], ['Covered business', 'Obtain a New York license'],
  ]),
  'the-forums-split': fork('As XT spread, two communities took different approaches to discussion of alternative Bitcoin clients.', 'Debate over Bitcoin XT', [
    ['r/Bitcoin', 'XT promotion restricted'], ['r/btc', 'Big-block discussion continues'],
  ]),
  'gavin-loses-access': ledger('The GitHub organization privileges removed from Andresen were distinct from the Bitcoin payment network.', 'GitHub repository access', [
    ['Account', 'Gavin Andresen'], ['Privilege', 'Organization access removed'],
  ]),
  'bitcoin-development-grant': flow('Industry backers announced a $1.2 million grant for Bitcoin protocol work across teams.', [
    ['Industry backers', 'Pledge support'], ['$1.2 million', 'Development grant'], ['Protocol teams', 'Funding for shared work'],
  ]),
  'ico-boom': flow('Ethereum-based projects could receive ether in exchange for new tokens. The SEC treated The DAO tokens as securities.', [
    ['Investor sends ETH', 'Funding for a project'], ['Contract issues tokens', 'A new asset'], ['SEC examines The DAO', 'Finds a securities offering'],
  ]),
  'ellithorpe-visits-chancellor': flow('An acquaintance from an IRC channel asked Chancellor to help with Bitcoin ABC before the fork.', [
    ['#macfilez', 'Earlier connection'], ['Ellithorpe visits', 'Asks for help'], ['Bitcoin ABC', 'Work before the fork'],
  ]),
  'august-deadline': fork('BIP 148 asked operators to reject non-signaling blocks in a fixed window.', 'BIP 148 window', [
    ['Signals for SegWit', 'Block can be accepted'], ['Does not signal', 'BIP 148 nodes reject it'],
  ]),
  'calvin-ayre-coingeek': ledger('After the Bodog case, Ayre bought the CoinGeek Bitcoin news site.', 'Calvin Ayre', [
    ['Bodog case', 'Misdemeanor plea'], ['CoinGeek', 'Bitcoin news site acquired'],
  ]),
  'inside-abc': flow('Chancellor went from earlier compiler work with Séchet to Bitcoin ABC builds and releases.', [
    ['D compiler', 'Earlier work with Séchet'], ['Bitcoin ABC', 'Builds and releases'],
  ]),
  'jason-cox-joins-abc': flow('The public record shows developer docs followed by reviews of tests for the new script instructions.', [
    ['November 2017', 'Developer documentation'], ['March 16–17, 2018', 'Script instruction test reviews'],
  ]),
  'a-letter-before-the-upgrade': ledger('Token tracking and miner signaling were separate proposals under dispute before the May upgrade.', 'Two proposals before release day', [
    ['OP_GROUP', 'Track tokens'], ['BIP 135', 'Let miners signal support'],
  ]),
  'the-bu-compromise': fork('Bitcoin Unlimited’s proposed single release let operators choose rules from different camps.', 'One client, different switches', [
    ['Bitcoin ABC', 'Choose ABC rules'], ['Bitcoin SV', 'Choose SV rules'],
  ]),
  'the-antitrust-suit': flow('United American sued after the Bitcoin Cash split and asked the court to stop checkpoint implementation.', [
    ['Chain splits', 'Competing rule sets'], ['United American sues', 'Alleges coordination'], ['In federal court', 'Challenges checkpoints'],
  ]),
  'chancellor-leaves-abc': flow('Shammah Chancellor worked on builds and releases before stepping down as a Bitcoin ABC maintainer.', [
    ['First Bitcoin Cash year', 'Builds and releases'], ['Maintainer steps down', 'Chancellor leaves ABC'],
  ]),
  'future-of-bitcoin-meeting': ledger('The published development call included contributors from Bitcoin ABC, Bitcoin Unlimited, BitPay and an independent developer.', 'Bitcoin Cash development call', [
    ['Bitcoin ABC', 'Cox, Séchet, Zegers'], ['Unlimited and BitPay', 'Suisani, Garcia'], ['Independent', 'Lundeberg'],
  ]),
  'tether-new-york-investigation': flow('The New York attorney general said Bitfinex lost access to about $850 million held at a processor and drew on Tether’s reserves.', [
    ['Payment processor', 'About $850M inaccessible'], ['Bitfinex', 'Drew on Tether reserves'], ['New York', 'Announced a court order'],
  ]),
  'may-2019-schnorr': ledger('The May upgrade added Schnorr to payment and data signature checks. A separate attack disrupted payments.', 'May 2019 upgrade', [
    ['Payment signatures', 'Schnorr checks'], ['Data signatures', 'Schnorr checks'], ['During rollout', 'Attack stalls payments'],
  ]),
  'november-2019-schnorr': fork('The November upgrade let both multisignature script instructions recognize Schnorr signatures.', 'Several keys may approve one spend', [
    ['OP_CHECKMULTISIG', 'Checks the signatures'], ['OP_CHECKMULTISIGVERIFY', 'Requires the check to pass'],
  ]),
  'may-2020-funding-vote': ledger('New script rules shipped while the separate mining vote on funding fell short.', 'May 2020 · two different outcomes', [
    ['Scripting changes', 'Activated'], ['Development funding', 'Vote fell short'],
  ]),
  'tether-and-the-2017-rally': flow('The study reports a timing pattern in Tether flows and Bitcoin prices. Tether disputed the interpretation.', [
    ['Bitcoin price falls', 'Earlier in the sample'], ['Tether flows observed', 'Linked to one participant'], ['Bitcoin price rises', 'Following the observed flows'],
  ]),
  'tesla-bitcoin': fork('Tesla disclosed a $1.5 billion bitcoin purchase and separately tried and suspended accepting it for vehicles.', 'Tesla’s two decisions', [
    ['Company holdings', 'Buys $1.5 billion'], ['Car checkout', 'Tries, then suspends BTC'],
  ]),
  'tether-settlement': ledger('The $18.5 million New York settlement required reporting on reserves and an end to covered activity with residents.', 'New York settlement', [
    ['Settlement payment', '$18.5 million'], ['Reporting', 'Disclose reserves'], ['New York activity', 'End covered transactions'],
  ]),
  'tulip-trading': flow('Tulip Trading claimed it lost access and asked a court to require developers to take steps to move coins.', [
    ['Wallet keys lost', 'According to Tulip Trading'], ['Company seeks relief', 'Asks court to intervene'], ['Developers sued', 'Asked to help make coins spendable'],
  ]),
  'beeple-auction': fork('The public can view the 5,000-image artwork. Its buyer received the NFT in the $69.3 million sale.', 'One work at Christie’s', [
    ['Digital collage', 'Anyone can view it'], ['Ethereum token', 'Buyer receives it'],
  ]),
  ecash: flow('Bitcoin Cash ABC changed its name to eCash while the chain and existing holdings continued.', [
    ['Bitcoin Cash ABC', 'BCHA'], ['Same ledger', 'Balances carry over'], ['eCash', 'XEC'],
  ]),
  'el-salvador-bitcoin-law': ledger('When the 2021 Bitcoin Law took effect, El Salvador recognized Bitcoin beside the U.S. dollar and generally required acceptance, with a technology exception.', 'El Salvador · 2021', [
    ['Dollar', 'Existing currency'], ['Bitcoin', 'Legal tender at launch'], ['Tech unavailable', 'Acceptance exception'],
  ]),
  kleiman: ledger('The jury rejected the alleged partnership and separately awarded $100 million to W&K Info Defense Research.', 'Separate claims before the jury', [
    ['Alleged partnership', 'Rejected'], ['Separate property claim', '$100 million to W&K'],
  ]),
  'bitfinex-arrests': flow('The Bitfinex theft occurred in 2016 and federal agents made arrests six years later.', [
    ['2016', 'Bitcoin stolen from Bitfinex'], ['2022', 'Two people arrested'], ['Later', 'Both plead guilty to roles in laundering'],
  ]),
  'keene-bitcoin-case': ledger('DiMezzo was sentenced to 18 months. Nobody pleaded guilty to wire fraud and Freeman received eight years.', 'Three outcomes in the Keene case', [
    ['Aria DiMezzo', '18 months'], ['Nobody', 'Guilty plea for wire fraud'], ['Ian Freeman', 'Eight years'],
  ]),
  'goklu-localbitcoins': flow('Goklu traded roughly $133,000 with an undercover DEA agent. A jury convicted him and he received 16 months.', [
    ['LocalBitcoins', 'Cash offers'], ['Undercover trades', 'About $133,000'], ['Federal sentence', '16 months'],
  ]),
  'bitcoin-kiosks-new-york': ledger('Prosecutors said Taylor’s kiosks turned more than $5.6 million of cash into bitcoin. The machines were in at least 46 locations.', 'Bitcoin kiosks in New York City', [
    ['Locations', 'At least 46'], ['Cash into bitcoin', 'Over $5.6 million alleged'], ['Trial verdict', 'Guilty on seven counts'],
  ]),
  'the-london-case': ledger('The High Court rejected Wright’s claims to have written the whitepaper, created Bitcoin or operated as Satoshi.', 'High Court findings', [
    ['Wrote the whitepaper?', 'No'], ['Created Bitcoin?', 'No'], ['Operated as Satoshi?', 'No'],
  ]),
  'roger-ver-tax-agreement': flow('A deferred prosecution agreement followed the tax charges. Ver agreed to pay taxes, interest and penalties.', [
    ['2024', 'Arrest on U.S. tax charges'], ['Agreement', 'Deferred prosecution'], ['Terms', 'Back taxes, interest and penalties'],
  ]),
  'samourai-sentencing': compare('Samourai Wallet’s Keonne Rodriguez received five years, and William Lonergan Hill received four.', [
    ['Keonne Rodriguez', '5 years', 100], ['William Lonergan Hill', '4 years', 80],
  ]),
  'money-that-serves-people': {
    kind: 'plate', image: 'money-through-a-neighborhood', height: 522,
    description: 'A shopper hands a coin across a neighborhood fruit stall, with another small workshop and shop visible on the street.',
    caption: 'Illustration of a neighborhood exchange. A coin received today can pay someone else tomorrow.',
  },
}
