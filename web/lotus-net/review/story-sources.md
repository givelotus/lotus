# Working copy notes • November 26, 2026

The homepage opens with the hour someone put aside for groceries. Its first-person passage is proposed copy for Shammah’s approval. The receipt illustrates a payment between friends. Its numbers are invented for arithmetic. The purchasing-power question motivates the project without promising stable prices. The privacy claim is limited to who authorizes spending. Readers can inspect payments on the public network.

| Source in ~/repos/latex/blogs/published | Date and original | Argument and use |
| --- | --- | --- |
| 2026-01-16-the-quiet-engine-of-social-breakdown.md | Published Jan 16, 2026 on [Shablag](https://shablag.substack.com/p/the-quiet-engine-of-social-breakdown) | “Our paychecks buy fewer groceries.” Use money put aside for a real errand to explain predictability. Avoid projecting today’s prices or making a claim about XPI returns. |
| 2026-01-17-bitcoins-real-breakthrough.md | Published Jan 17, 2026 on [Shablag](https://shablag.substack.com/p/bitcoins-real-breakthrough-and-why) | “Sovereignty that only works until you need groceries isn’t sovereignty.” Give the reader a payment to make and rules that can be checked. |
| 2026-01-18-what-comes-after-bitcoin-3-of-3.md | Published Jan 18, 2026 on [Shablag](https://shablag.substack.com/p/what-comes-after-bitcoin-3-of-3) | “What remains is the unfinished work.” Give each development claim a status and place it beside something that works today. |
| 2019-04-08-the-future-of-bitcoin-cash.md | Letter sent March 15, 2018. Published April 8, 2019 at shablag.com/article/the-future-of-bitcoin-cash/. [Author’s archive](https://schancel.github.io/2019-04-08-the-future-of-bitcoin-cash.html) | “a QA process that is suitable for a currency.” Downloads use versioned manifests and verified artifacts. |
| 2020-02-09-taking-back-our-identities.md | Published Feb 9, 2020 at shablag.com/article/taking-back-our-identities/. [Author’s archive](https://schancel.github.io/2020-02-09-taking-back-our-identities.html) | Closest documented title to “Taking Back our Privacy.” The Stamp essay asks who gets personal information when you pay. Keep its concern, attribute none of Stamp’s privacy properties to Lotus. |

Only the Bitcoin Cash letter documents an earlier composition date in these records. The other dates are publication dates. The private voice guide informed cadence. No unpublished manuscript or private quotation belongs in the served files.

## Ownership and creative direction

The protocol repo owns the specifications, release links, Vase and the two SDKs. Its earlier wt-lotus-v2-website branch already uses web/ for a development portal. That portal is a paid dispatch and mining pool interface. Its version boundary is useful, but its server and claims do not fit this front door. The new site occupies web/lotus-net from local main 489e7ac109. The isolated worktree keeps the canonical checkout's in-progress daemon reconciliation intact. Retain this worktree for review, then remove it after an approved integration or explicit close.

lotus-network at 2bff8a3f is a separate social product with web/API/workers, infrastructure, and its own domain configuration. Its iteration reviews provide a precedent for a beginner walkthrough. Its account, rewards, moderation and deployment flows belong to that product. givelotus-site at 243ba6aa is the GiveLotus.org Nuxt site. The first draft used the historical site’s white flower. The subsequent brand review recovered Roost’s October 2021 guide and replaced the header and footer with the original full-colour primary linear lockup. A paper receipt, plum ink, and the existing flower put the reader’s attention on what leaves their wallet. Navigation and payment amounts are real HTML text. All visual assets are local.

## Founder quote and network labels

The hero uses the neighbor question verbatim from the supplied Lotus homepage feedback. It is proposed first-person site copy for the founder’s sign-off. The accompanying photograph is the public author photo identified in the byline metadata of the January 17 Bitcoin essay. The site serves a local copy. [Original author photograph](https://substack-post-media.s3.amazonaws.com/public/images/26b7256c-ccec-4912-85fe-04539d8f5a14_400x400.jpeg)

Use XPI for the live network in visitor instructions. Development balances are test funds that only work on their own network. The preview makes no assumption about a future launch ticker, conversion or migration.

## Why V2 and multi-chain wallet connection

The three English PDFs at givelotus.github.io are v1.1, dated February 21, 2026. The first explains expected work as an observable input and distinguishes it from actual energy expenditure. The second models issuance and burn under assumptions. The third uses paid messaging to illustrate a potential use for burn demand. CashWeb is presented as research. [Research collection](https://givelotus.github.io/)

The V2 page follows the project's [design rationale](../../../docs/lotus-v2/rationale.md), [work and Avalanche decision](../../../docs/lotus-v2/decisions/header-and-mining.md), [issuance decision](../../../docs/lotus-v2/decisions/issuance-and-time.md), [block costs](../../../docs/lotus-v2/decisions/resources-and-parameters.md), [state commitments](../../../docs/lotus-v2/decisions/commitments-and-state.md), and [conditional payments](../../../docs/lotus-v2/examples/evm-porting/markets.md). Source witnesses at the committed daemon gitlink 666033be include monetary.cpp, vm.cpp, deferred_checks.cpp, block_cost.cpp, set_reconciliation.cpp, header_history.cpp and avalanche_poll.cpp in src/lotus_v2. The public-network throughput and finality of a deployed V2 network have no corresponding release evidence. Comparison references include [Bitcoin transactions](https://developer.bitcoin.org/devguide/transactions.html), [BCH CashTokens](https://cashtokens.org/docs/spec/chip/), [eCash Avalanche](https://e.cash/avalanche) and [Ethereum proof of stake](https://ethereum.org/developers/docs/consensus-mechanisms/pos/).

“Multi-chain wallet connection” is a reader-facing description. The wire identifier is browser-connect/1. The [multi-chain dispatch table](../../../docs/lotus-v2/browser-connect.md) covers bip122, eip155 and solana. The packaged Vase MV3 extension at 05ae7167 has fixture and loopback identity checks. Its native-merchant path returns NATIVE_INTENT_UNAVAILABLE.


## Distribution and circulation

The founder's November 27 direction puts people with little money to spare first and treats broader use and steadier purchasing power as goals. The baker and grower are a hypothetical example of a payment being spent again. The public copy uses the expanding places to earn and spend as the reason to take an interest. It treats a distribution program and sustained purchasing power as goals. Current practice actions remain in the Vase guide.

The founder clarified that the chart tracks people a user can transact with. The example of a generation choosing Lotus illustrates how existing businesses could gain a practical reason to accept the currency when their customers and employees ask for it. The illustrated curve has no price, growth rate, or timeline data.

## Giving Lotus and choosing who to pay

| Source | Date and provenance | What it contributes |
| --- | --- | --- |
| [About Lotus](https://github.com/givelotus/givelotus.github.io/blob/20c62a0cd97542d8fda710b1f57b41b685ac2757/content/en/about/_index.html) | June 28, 2021 archival commit, credited to Mags in Git | The archived team page compares Lotus to giving a flower and offers Lotus in appreciation for feedback. This is the earliest concrete offer I verified in this pass. The text does not establish who first wrote the idea. |
| [Tipping Lotus](https://github.com/givelotus/givelotus.github.io/blob/85e06712e729dd40a78b128f04f7fd076dc8d9f8/content/en/docs/guides/tipping-bot.md) | June 21, 2021 document date. July 23, 2021 merge. By sunglasses | “A token of appreciation.” Mr. Turtle gave people a reason to send a first payment in a conversation they were already having. Historical evidence for the story. |
| [The need for ethical money](https://web.archive.org/web/20221029151422/https://blog.givelotus.org/ethical-money/) | October 29, 2022 archive. Shammah Chancellor | “A real alternative must be given to them initially.” The essay then argues for giving person to person and without expecting personal profit. The website uses this as a distribution goal. |
| [Money, Economies, States, Taxation and Bitcoin for Dummies](https://schancel.github.io/2019-05-02-money-economies-states-taxation-bitcoin.html) | May 2, 2019. Shammah Chancellor | “Every citizen should properly understand their daily tools.” Use ordinary language to explain how money circulates and why choosing it can be a collective act. |
| [Money, Allegiance, and the Kingdom of Heaven](https://shablag.substack.com/p/money-allegiance-and-the-kingdom) | February 1, 2026. Shammah Chancellor | The essay explores voluntary adoption by communities. The storefront uses a secular payment example and rejects a speculative acquisition story. |

The old Hugo tree has an “Announcing Lotus” stub dated October 6, 2018 in its front matter. The checked version contains no body and cannot establish an announcement or launch in 2018. The later lotus-network product has its own history. Its tracked blog is mostly about engineering and product work and did not establish an earlier Lotus distribution account. The unpublished drafts stayed local.

Ethereum.org splits learning, wallet acquisition and building into direct paths. Bitcoin.org gives individuals, businesses and developers distinct entrances. Solana.com makes its audience clear with a named live product story close to the hero. Lotus can apply those patterns by putting an ordinary payment action first, keeping the recorded receipt available, and naming the practical difference between Vase and Rapture. [Ethereum](https://ethereum.org/) · [Bitcoin](https://bitcoin.org/en/) · [Solana](https://solana.com/)

The public Vase URL served the practice app and the receipt fixture matches the pinned wallet and explorer data. Signet served a manifest named Frank with an encrypted messaging and multichain wallet description. Marketing treats it as the existing app on the path to Rapture. The private binding check and release evidence constrain the stated Lotus support. [Signet manifest](https://signet.mx/manifest.json)


## Rapture and paid messages

The Rapture section uses the public Stamp essay dated February 9, 2020, the public Frank repository README at c696f874c3ca8223c1f1465e01d0c2180383f723, the CashWeb paper, and the live Signet app manifest. Direct-message stamps paying the recipient are described in the app documentation. The distinct CashWeb research describes economic spam deterrence. The page describes encrypted message contents and public chain records in plain terms. The linked Signet deployment is named Frank, and the Lotus release path remains private. [Stamp essay](https://schancel.github.io/2020-02-09-taking-back-our-identities.html) · [Frank source](https://github.com/schancel/frank/tree/c696f874c3ca8223c1f1465e01d0c2180383f723) · [CashWeb paper](https://givelotus.github.io/pdfs/cashweb-en.pdf) · [Signet manifest](https://signet.mx/manifest.json)

## Gameplan and Lotusia

The founder described Lotusia as a grassroots community shaped by the biblical Kingdom of Heaven. Luke 17:20–21 and Matthew 13:31–33 are useful parallels for the idea taking root among people and growing from small beginnings. The Gameplan describes the project's aim in its own words. The bike mechanic and grower are a hypothetical example. Repeat participation, paid work and opportunities to spend are proposed measures. No launch, giveaway, or expected appreciation is implied. [Luke 17](https://bible.usccb.org/bible/luke/17) · [Matthew 13](https://bible.usccb.org/bible/matthew/13)

The five essays republished under Writing came from the author's local published archive. The prose and original images are retained. Cross-references now point to local copies and the originals remain here for provenance. The additional January 28 essay was published as [The Rules Beneath the Economy](https://shablag.substack.com/p/the-rules-beneath-the-economy).
