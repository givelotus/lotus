First, I want to congratulate fiatjaf and everyone who built Nostr. An open social network needs people to show up before there’s much of a network to join. Nostr grew a community of users and developers, then earned funding to keep going. Jack Dorsey contributed 14 BTC to fiatjaf in December 2022. Dorsey’s #startsmall initiative later helped launch the OpenSats Nostr Fund. [Dorsey’s announcement](https://x.com/jack/status/1603535971114487816) · [OpenSats Nostr Fund](https://opensats.org/funds/nostr)

Shortly before the first Nostr commits, I was working on a similar project called StampChat. It was a chat app with a cryptocurrency wallet, built on a protocol I called CashWeb. CashWeb let independently run servers carry encrypted messages. With StampChat, you could attach a small payment to a message to deter spam and pay a contact at a fresh address to improve privacy.

I believe my work on CashWeb helped shape the design that became Nostr. I’m glad fiatjaf found CashWeb useful and built on some of its ideas. Building on earlier work is how science and open source make progress. Citing that work is part of the practice. Nostr’s core protocol centers on signed posts and the servers that carry them. Per-message payments and wallet privacy sit outside that core. I’m asking the Nostr project to cite the 2020 CashWeb paper and acknowledge my work on CashWeb and StampChat.

Harry Barber, David Schlesinger, and I wrote the paper. Harry and I demonstrated StampChat publicly in May 2020. I hired and paid Harry Barber and Tobias Ruck for engineering work on CashWeb and StampChat. Harry helped build the early software, and Tobias later worked on the wallet and the server that kept track of users’ public keys. [May 2020 StampChat demo](https://www.youtube.com/watch?v=PpdfhC_TIQs) · [Archived CashWeb paper](https://web.archive.org/web/20210111213657/https://getstamp.io/whitepaper.pdf) · [Harry Barber](https://github.com/hlbarber) · [Tobias Ruck](https://github.com/EyeOfPython)

## When fiatjaf read CashWeb

I met fiatjaf through my friend JC Crown, who was active in both Bitcoin and Bitcoin Cash circles and made the case for Lightning in BCH chats. I sent JC an early copy of the paper for feedback. On July 27, 2020, JC sent me fiatjaf’s review. Fiatjaf opened with “I read it” and “This is awesome.” Fiatjaf described a social network he’d already been thinking about. People would identify themselves with cryptographic keys and could publish to and read from several relays, the servers that carry the posts. He linked a June 11 Telegram message sketching that idea. [June 11, 2020 Telegram post](https://t.me/zeusLN/13304?embed=1)

Fiatjaf suggested using Lightning for payments. JC also forwarded a message in which fiatjaf wrote, “I wish I knew enough and had enough time to fork these servers and clients they made and strip out all the bch things from them.”

![JC Crown’s July 27, 2020 Telegram message sharing the review and forwarding fiatjaf’s comments about forking the servers and clients.](/assets/writing/cashweb-nostr-01-july-27-telegram-context.jpeg)

![Close-up of fiatjaf’s review. He says he read CashWeb, describes a similar relay idea, and discusses how Lightning might be used.](/assets/writing/cashweb-nostr-02-fiatjaf-whitepaper-review.jpeg)

*The July 27 exchange, followed by a close-up of the review JC sent.*

Fiatjaf liked the design and thought CashWeb could work without money. Here is the passage where he explains why.

> I think it could work well without any money involved, and they are just including money on their mix mostly as an afterthought to get funding from BCH millionaires, and it is still pretty much optional.

In his follow-up, fiatjaf distinguished CashWeb from StampChat and recognized that StampChat required a payment as an anti-spam measure. He wondered whether that payment went to miners. The CashWeb paper calls for senders to pay recipients. We designed those payments into the protocol from the start to deter spam and abuse. [CashWeb paper, section 2.2.2](https://web.archive.org/web/20210111213657/https://getstamp.io/whitepaper.pdf#page=4)

On August 19, JC sent me a group-chat screenshot in which fiatjaf wrote “matrix is crap” and “cashweb is better.” He called CashWeb “a simple and good idea” while discussing whether Mastodon clients could fetch posts directly from the servers of people they follow.

![The August 19, 2020 date in Telegram above the group chat screenshot JC sent.](/assets/writing/cashweb-nostr-04-august-19-telegram-context.jpeg)

![Close-up of the group chat where fiatjaf calls CashWeb a simple and good idea.](/assets/writing/cashweb-nostr-05-august-19-group-chat.jpeg)

*The August 19 exchange and a close-up of the group chat screenshot.*

Fiatjaf built a separate implementation. The first surviving commit contains a small relay written in Go and dates to November 7, 2020. That’s 103 days after the July review and 80 days after the August exchange. The November 9 README describes people identified by public keys, signed posts, and clients that choose their relays. Fiatjaf renamed the project Nostr on November 15. I don’t know when he began working on it privately. [First surviving commit](https://github.com/nostr-protocol/nostr/commit/6158017db0b12686218113232fff175a45953e2f) · [November 9 README](https://github.com/nostr-protocol/nostr/blob/bdeb03aeaf2d44db954e0eb1356a3f585ee7c50d/README.md) · [Rename to Nostr](https://github.com/nostr-protocol/nostr/commit/83a55210098e69079cd3077a2f18c132c4fec7d9)

## What it costs to send

StampChat put a price beside the Send button. A sender attached a small payment, or stamp, to a message. Two people in a conversation could pass value back and forth. Someone sending a million unsolicited messages would have to put up value a million times and would have little reason to expect it back. [CashWeb paper, sections 2.2.2 and 3.3](https://web.archive.org/web/20210111213657/https://getstamp.io/whitepaper.pdf#page=4)

CashWeb built on Hal Finney’s Reusable Proofs of Work (RPOW). Finney turned proofs of work into tokens people could pass on. CashWeb used spendable coins from a proof-of-work chain in that role, starting with Bitcoin Cash. The recipient could reuse the payment to send a message of their own. [Finney’s RPOW notes](https://nakamotoinstitute.org/finney/rpow/index.html)

Nostr clients check which key signed a post. A relay can charge for access or require proof of work, which makes a sender spend computing time. A Lightning zap is a tip a reader can send after a post appears. StampChat put the payment in the act of sending. [Base protocol](https://github.com/nostr-protocol/nips/blob/master/01.md) · [Relay fees](https://github.com/nostr-protocol/nips/blob/master/11.md) · [Proof of work](https://github.com/nostr-protocol/nips/blob/master/13.md) · [Lightning zaps](https://github.com/nostr-protocol/nips/blob/master/57.md)

## Privacy in everyday payments

Ambient privacy means getting privacy protections as part of an ordinary payment. StampChat built this into its wallet by using a fresh address each time you paid a contact. The payments remained visible on the blockchain. Using a fresh address removes one signal that blockchain analytics firms such as Chainalysis and TRM Labs can use to group payments. [Taking Back Our Identities, 2020](https://lotus.net/writing/taking-back-our-identities/) · [CashWeb’s ambient privacy design](https://rapture.im/docs/protocol/ambient-privacy)

## The acknowledgment I’m asking for

In February 2023, I asked JC to pass along my request for a citation. He told me he had messaged fiatjaf and recalled that fiatjaf was already working on Nostr when he introduced him to CashWeb. We remember the timing differently.

I usually keep private conversations private. I’m sharing these screenshots because they’re the only direct record I have of fiatjaf’s response to the paper. More than six years after the July 2020 exchange, I still haven’t seen the Nostr project cite CashWeb.

I stepped away from Bitcoin Cash development after United American Corp. named me in a federal antitrust lawsuit over the 2018 Bitcoin Cash fork. The court dismissed the amended complaint with prejudice in March 2021. Defending the case cost more than $500,000. Bitcoin ABC was released under the MIT license, which says the software is provided “as is” and “without warranty of any kind.” [Court’s dismissal order](https://business.cch.com/ald/UNITEDAMERICANvBITMAIN20210331.pdf#page=2) · [Bitcoin ABC’s MIT license](https://raw.githubusercontent.com/Bitcoin-ABC/bitcoin-abc/v0.18.4/COPYING)

The Electronic Frontier Foundation declined to take the case, and I saw little interest from the wider open-source community, including in crypto. Anyone who publishes code under the MIT license has a stake in what happens when a developer gets sued. I thought the case had no merit. It still took years to get it dismissed. That’s a risk for developers who publish under their own names and may have to bear the cost of defending themselves.

I’ve kept a lower profile since then, and raising outside funding has been hard. I used my own money to build CashWeb and StampChat and put in time I could have spent on paid work. A citation that links to the paper would give people a way to find the work, see who built it, and discover Rapture. That matters when you’re trying to grow a community and raise funding.

I’d like the maintainers to add an acknowledgment like this to Nostr’s README or public history.

> In July 2020, before the first surviving Nostr commits, fiatjaf read and discussed CashWeb by Shammah Chancellor, Harry Barber, and David Schlesinger. The paper describes the protocol behind StampChat, including portable identity, messaging relays, and payments to deter spam. [CashWeb paper](https://web.archive.org/web/20210111213657/https://getstamp.io/whitepaper.pdf)

## From StampChat to Rapture

We’ve continued the StampChat project as Rapture.im, with private messages, public forums, and wallet payments. We’ve brought CashWeb’s stealth-payment design to Bitcoin (BTC), Ethereum, and related chains. The Solana implementation is experimental. [Rapture.im](https://rapture.im/) · [CashWeb protocol](https://rapture.im/docs/protocol/cashweb-full-spec)

Bitcoin’s base-layer fees can cost more than a stamp. Putting a transaction on Bitcoin for every stamped message would also use a lot of block space. We’ve integrated the Rapture wallet and relay with the Lotus v2 testnet. Lotus is a Bitcoin-derived chain built to carry forward the Bitcoin Cash goal of scaling low-cost on-chain payments. Lotus v2 targets about 100,000 transactions per second. We want to support the kinds of stateful contracts people build on Ethereum while keeping Bitcoin’s model of tracking individual spendable outputs. [Rapture on Lotus](https://lotus.net/rapture/) · [Lotus v2 script specification](https://lotus.net/developers/specs/00505898/script-abi/)

![A side-by-side comparison of StampChat, early Nostr, Astral, Rapture, Frank, and Signet.](/assets/writing/cashweb-nostr-side-by-side.png)

*StampChat and early Nostr in 2020, Astral’s Lightning tip, and later CashWeb clients. The Rapture screenshot shows its Monad configuration. The Lotus integration described above is on testnet.*

Congratulations again to fiatjaf and the people who run Nostr’s relays, build its clients, and bring others into the network. Building a network and keeping a community around it took years. I’m glad to see how far you’ve taken it.
