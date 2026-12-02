First, I want to congratulate fiatjaf and everyone who built Nostr. Getting people to show up before there’s much of a network to join is hard. So is getting people to fund it. In December 2022, Jack Dorsey gave fiatjaf 14 BTC. Dorsey’s #startsmall initiative later helped launch the OpenSats Nostr Fund. [Dorsey’s announcement](https://x.com/jack/status/1603535971114487816) · [OpenSats Nostr Fund](https://opensats.org/funds/nostr)

In 2020, before the first surviving Nostr commit, I was working on a similar project called StampChat. It was a chat app with a cryptocurrency wallet, built on a protocol I called CashWeb. CashWeb let independently run servers carry encrypted messages. StampChat used the wallet to attach a small payment to a message and to use a fresh address each time you paid a contact.

I believe CashWeb helped shape the Nostr that fiatjaf went on to build. He read the paper, compared it with his own idea for a network of independently run servers, and talked about adapting our software. I’m glad he found the work useful. Building on earlier work is how science and open source make progress. Citing it is part of the practice. I’m asking the Nostr project to cite the 2020 CashWeb paper and credit the work behind it.

Harry Barber, David Schlesinger, and I wrote the paper. Harry and I demonstrated StampChat publicly in May 2020. I hired and paid Harry Barber and Tobias Ruck for engineering work on CashWeb and StampChat. Harry helped build the early software, and Tobias later worked on the wallet and the server that kept track of users’ public keys. [May 2020 StampChat demo](https://www.youtube.com/watch?v=PpdfhC_TIQs) · [Archived CashWeb paper](https://web.archive.org/web/20210111213657/https://getstamp.io/whitepaper.pdf) · [Harry Barber](https://github.com/hlbarber) · [Tobias Ruck](https://github.com/EyeOfPython)

## When fiatjaf read CashWeb

I met fiatjaf through my friend JC Crown, who was active in both Bitcoin and Bitcoin Cash (BCH) circles and promoted Lightning payments in BCH chats. I sent JC an early copy of the CashWeb paper for feedback. On July 27, 2020, JC sent me fiatjaf’s review. “I read it,” fiatjaf wrote. “This is awesome.”

Fiatjaf linked to a June 11 message describing a social network he’d already been thinking about. Each person would use a cryptographic key as their public identity. Their app could publish to and read from several relays, the servers that carry the posts. [June 11, 2020 Telegram post](https://t.me/zeusLN/13304?embed=1)

Fiatjaf suggested using Lightning for payments. JC also forwarded a message in which fiatjaf wrote, “I wish I knew enough and had enough time to fork these servers and clients they made and strip out all the bch things from them.”

I usually keep private conversations private. I’m sharing the 2020 screenshots because they’re the only record I have of what fiatjaf said about the paper in 2020.

![JC Crown’s July 27, 2020 Telegram message sharing the review and forwarding fiatjaf’s comments about forking the servers and clients.](/assets/writing/cashweb-nostr-01-july-27-telegram-context.jpeg)

![Close-up of fiatjaf’s review. He says he read CashWeb, describes a similar relay idea, and discusses how Lightning might be used.](/assets/writing/cashweb-nostr-02-fiatjaf-whitepaper-review.jpeg)

*The July 27 exchange, followed by a close-up of the review JC sent.*

Fiatjaf also thought CashWeb could work without money.

> I think it could work well without any money involved, and they are just including money on their mix mostly as an afterthought to get funding from BCH millionaires, and it is still pretty much optional.

In his follow-up, fiatjaf distinguished CashWeb from StampChat. He wondered whether StampChat paid miners to deter spam. The CashWeb paper specified a payment to the recipient. We put payments at the center of the protocol to make it expensive to send unwanted messages at scale. [CashWeb paper, section 2.2.2](https://web.archive.org/web/20210111213657/https://getstamp.io/whitepaper.pdf#page=4)

On August 19, JC sent me a group-chat screenshot in which fiatjaf wrote “matrix is crap” and “cashweb is better.” He called CashWeb “a simple and good idea” while discussing whether Mastodon clients could fetch posts directly from the servers of people they follow.

![The August 19, 2020 date in Telegram above the group chat screenshot JC sent.](/assets/writing/cashweb-nostr-04-august-19-telegram-context.jpeg)

![Close-up of the group chat where fiatjaf calls CashWeb a simple and good idea.](/assets/writing/cashweb-nostr-05-august-19-group-chat.jpeg)

*The August 19 exchange and a close-up of the group chat screenshot.*

Fiatjaf wrote his own relay. The first surviving Nostr commit dates to November 7, 2020. It came 103 days after the July review and 80 days after the August exchange. On November 9, the project README described public keys, signed posts, and apps that choose their relays. Fiatjaf renamed the project Nostr on November 15. I don’t know when private development began. [First surviving commit](https://github.com/nostr-protocol/nostr/commit/6158017db0b12686218113232fff175a45953e2f) · [November 9 README](https://github.com/nostr-protocol/nostr/blob/bdeb03aeaf2d44db954e0eb1356a3f585ee7c50d/README.md) · [Rename to Nostr](https://github.com/nostr-protocol/nostr/commit/83a55210098e69079cd3077a2f18c132c4fec7d9)

## What Nostr left out

Fiatjaf’s comment that CashWeb could work without money points to where our designs diverged. Nostr’s base protocol specifies how to sign and relay posts. We built payments into CashWeb to make spam costly. StampChat’s wallet used fresh addresses for ordinary payments, which could make activity on the chain harder to trace. I think the review missed what putting payments at the center of the design let us do.

### Making spam costly

StampChat put a price beside the Send button. A sender attached a small payment, or stamp, to each message. Someone sending a million unwanted messages would have to pay a million times. [CashWeb paper, sections 2.2.2 and 3.3](https://web.archive.org/web/20210111213657/https://getstamp.io/whitepaper.pdf#page=4)

CashWeb built on Hal Finney’s Reusable Proofs of Work (RPOW). Finney turned proof of computing work into tokens people could pass on. CashWeb used spendable coins in that role, starting with Bitcoin Cash. The person who received a stamp could spend it to send a message back. [Finney’s RPOW notes](https://nakamotoinstitute.org/finney/rpow/index.html)

Nostr apps check which public key signed a post. A relay can charge for access or ask the sender to spend computing time. A Lightning zap is a tip someone can send after reading a post. In StampChat, the payment went to the recipient when you sent the message. [Base protocol](https://github.com/nostr-protocol/nips/blob/master/01.md) · [Relay fees](https://github.com/nostr-protocol/nips/blob/master/11.md) · [Proof of work](https://github.com/nostr-protocol/nips/blob/master/13.md) · [Lightning zaps](https://github.com/nostr-protocol/nips/blob/master/57.md)

### Privacy that extends beyond the wallet

On a blockchain, ambient privacy works a bit like herd immunity. When enough people use a more private way to pay, people using other wallets can benefit too.

StampChat used a fresh address each time you paid a contact. The payments still appeared on the blockchain and looked like ordinary transfers. A fresh address that an analyst might label as change going back to the sender could actually belong to someone else. As more of these payments blend into ordinary traffic, firms such as Chainalysis and TRM Labs have less reason to trust that inference when they look at similar transactions across the chain. [Taking Back Our Identities, 2020](https://lotus.net/writing/taking-back-our-identities/) · [CashWeb’s ambient privacy design](https://rapture.im/docs/protocol/ambient-privacy)

## The acknowledgment I’m asking for

In February 2023, I asked JC to pass along my request for a citation. JC remembered fiatjaf already working on Nostr when he showed him CashWeb. I remember the timing differently.

JC said he’d messaged fiatjaf. Several hours later, JC passed along what I understood to be fiatjaf’s reply. It said CashWeb had probably influenced the design a little and added, “once I come up with a place to give credit I can cite his thing.”

I’ve also tried reaching fiatjaf directly on Telegram at \@fiatjaf and haven’t received a reply.

The eCash project has since described CashWeb as a partial inspiration for Nostr. I still haven’t seen a citation in Nostr’s own documentation. [eCash’s account](https://e.cash/blog/chronik)

I’d like the Nostr project to cite CashWeb where it describes the protocol’s origins and include the paper in its references.

Chancellor, Shammah, Harry Barber, and David Schlesinger. [*CashWeb*](https://web.archive.org/web/20210111213657/https://getstamp.io/whitepaper.pdf). Version 1.0.1. White paper, July 28, 2020.

## Why the citation matters

I stepped away from Bitcoin Cash development after United American Corp. named me in a federal antitrust lawsuit over the 2018 Bitcoin Cash fork. The court dismissed the amended complaint with prejudice in March 2021. Defending the case cost more than $500,000. Bitcoin ABC’s MIT license says the software comes “as is” and “without warranty of any kind.” [Court’s dismissal order](https://business.cch.com/ald/UNITEDAMERICANvBITMAIN20210331.pdf#page=2) · [Bitcoin ABC’s MIT license](https://raw.githubusercontent.com/Bitcoin-ABC/bitcoin-abc/v0.18.4/COPYING)

The Electronic Frontier Foundation declined to take the case. I saw little interest from the wider open-source community, including in crypto. I thought the case had no merit. It still took years to get it dismissed. Anyone who publishes MIT-licensed code under their own name has a stake in whether developers can afford to defend their work.

I’ve kept a lower profile since then. I funded CashWeb and StampChat myself and put in time I could have spent on paid work. I’ve had a hard time raising outside funding.

CashWeb starts from the idea that attention is the most valuable thing we have. A stamp attaches value to a request for someone’s attention. When Nostr’s history leaves out CashWeb, readers miss a chance to discover StampChat and the work we’ve carried forward as Rapture. A citation would let them read the paper, see who built the project, and find our community.

## From StampChat to Rapture

We’ve continued the StampChat project as Rapture.im, with private messages, public forums, and wallet payments. We’ve brought CashWeb’s stealth-payment design to Bitcoin (BTC), Ethereum, and related chains. The Solana implementation is experimental. [Rapture.im](https://rapture.im/) · [CashWeb protocol](https://rapture.im/docs/protocol/cashweb-full-spec)

On Bitcoin, transaction fees can cost more than the stamp. A transaction for every stamped message would also take up block space. That’s why we integrated the Rapture wallet and relay with the Lotus v2 testnet.

We built Lotus, a Bitcoin-derived chain, to carry forward Bitcoin Cash’s goal of scaling low-cost payments on the blockchain. Lotus v2 targets about 100,000 transactions per second. We want to support the kinds of contracts people build on Ethereum while keeping Bitcoin’s model of tracking individual spendable outputs. [Rapture on Lotus](https://lotus.net/rapture/) · [Lotus v2 script specification](https://lotus.net/developers/specs/00505898/script-abi/)

![A side-by-side comparison of StampChat, early Nostr, Astral, Rapture, Frank, and Signet.](/assets/writing/cashweb-nostr-side-by-side.png)

*StampChat and early Nostr in 2020, Astral’s Lightning tip, and later CashWeb clients. The Rapture screenshot shows its Monad configuration. The Lotus integration described above is on testnet.*

## Conclusion

Congratulations again to fiatjaf and everyone who built Nostr into a network people use. Fiatjaf started with a small relay. Developers built a range of apps. Relay operators kept posts moving. Early users gave newcomers something to read and someone to talk to. Donors backed the work so developers could keep building.

People now have a working example of an open social network where they can switch apps and keep the same identity. Making that an everyday option took years of work. I’m glad to see how far you’ve taken it.
