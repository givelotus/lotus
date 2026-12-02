Congratulations to fiatjaf and everyone who built Nostr. Getting people to use an open social protocol is hard. Nostr gave people a way to keep their identity across clients and choose which relays carry their posts. Jack Dorsey contributed 14 BTC to fiatjaf for Nostr in December 2022. His #startsmall initiative also helped launch the OpenSats Nostr Fund, which supports developers across the ecosystem. I’m glad this work earned that support. [Dorsey’s announcement](https://x.com/jack/status/1603535971114487816) · [OpenSats Nostr Fund](https://opensats.org/funds/nostr)

I’m asking the Nostr project to cite the 2020 CashWeb paper in its public history and credit the people who wrote it. Harry Barber, David Schlesinger, and I wrote the paper behind Stamp. We were building an open communications system around portable public-key identities, encrypted messages, and relays users could switch between. We used Bitcoin Cash to make sending spam expensive. Harry and I showed Stamp publicly in May 2020. [May 2020 Stamp demo](https://www.youtube.com/watch?v=PpdfhC_TIQs) · [Archived CashWeb paper, July 28, 2020](https://web.archive.org/web/20210111213657/https://getstamp.io/whitepaper.pdf)

## What the July exchange shows

I met fiatjaf through my friend JC Crown. At the time, JC was active in both the Bitcoin Cash and Bitcoin communities. He spent a lot of time in BCH chats ribbing people and making the case for Lightning. I sent him an early copy of the paper for feedback. On July 27, 2020, JC sent me fiatjaf’s review. It began, “I read it” and “This is awesome.” Fiatjaf described a social network he’d already been thinking about, where keypairs identify users and clients publish to and read from multiple relays. He called CashWeb similar and said it “seems better thought.” In a forwarded message, he said he wished he had the time to fork our servers and clients and “strip out all the bch things from them.” His review also suggested using Lightning for payments. [June 2020 Telegram post linked in the review](https://t.me/zeusLN/13304?embed=1)

![JC Crown’s July 27, 2020 Telegram message sharing the review and forwarding fiatjaf’s comments about forking the servers and clients.](/assets/writing/cashweb-nostr-01-july-27-telegram-context.jpeg)

![Close-up of fiatjaf’s review. He says he read CashWeb, describes a similar relay idea, and discusses how Lightning might be used.](/assets/writing/cashweb-nostr-02-fiatjaf-whitepaper-review.jpeg)

*The July 27 exchange, followed by a close-up of the review JC sent.*

On August 19, JC sent me another screenshot. In it, fiatjaf calls CashWeb “a simple and good idea” while discussing how a client could fetch data from the servers of people it follows.

![The August 19, 2020 date in Telegram above the group chat screenshot JC sent.](/assets/writing/cashweb-nostr-04-august-19-telegram-context.jpeg)

![Close-up of the group chat where fiatjaf calls CashWeb a simple and good idea.](/assets/writing/cashweb-nostr-05-august-19-group-chat.jpeg)

*The August 19 exchange and a close-up of the group chat screenshot.*

The earliest Nostr commit I found is dated November 7, 2020, just over three months after the July exchange. The November 9 README describes public-key identities, signed posts, and clients that choose which relays to read from and publish to. It discusses Secure Scuttlebutt and Mastodon and leaves out CashWeb. The July review records both the overlap fiatjaf saw and the relay idea he described as his own. The record leaves room for both contributions. [First surviving relay commit](https://github.com/nostr-protocol/nostr/commit/6158017db0b12686218113232fff175a45953e2f) · [Early Nostr README](https://github.com/nostr-protocol/nostr/blob/bdeb03aeaf2d44db954e0eb1356a3f585ee7c50d/README.md)

## What happens when sending is free

A signature tells you which key sent a message. A spammer can make new keys cheaply. Sending a million messages costs the spammer little, while everyone else pays in bandwidth, storage, and attention. CashWeb proposed attaching a small amount of transferable value to each message. Two people in a conversation can pass value back and forth. A sender blasting a million strangers has to put up value for every message and has little reason to expect it back. That changes the cost of reaching strangers at scale. [CashWeb paper, §§ 2.2.2 and 3.3](https://web.archive.org/web/20210111213657/https://getstamp.io/whitepaper.pdf#page=4)

Nostr’s base protocol lets people publish signed events without attaching a payment. Relays can charge for access or require proof of work, and Lightning zaps let users send value. Those are useful options. CashWeb put a different question at the center of the design. Who pays when someone sends a message, and who receives the value? I’d like that question to get more attention as open networks take on more of our daily communication. [Base protocol](https://github.com/nostr-protocol/nips/blob/master/01.md) · [Relay fees](https://github.com/nostr-protocol/nips/blob/master/11.md) · [Proof of work](https://github.com/nostr-protocol/nips/blob/master/13.md) · [Lightning zaps](https://github.com/nostr-protocol/nips/blob/master/57.md)

## The credit I’m asking for

I believe the divide between Bitcoin Cash and the BTC and Lightning community helped determine which work people heard about. When the public history leaves CashWeb out, people who find Nostr have a harder time finding my work, my coauthors’ work, and the case we made for putting a cost on unsolicited messages.

I’d like fiatjaf and the Nostr maintainers to add a short acknowledgment to the project’s public history or README, with a link readers can follow. Something like this would do it.

> In July 2020, before the first Nostr commits, fiatjaf read and discussed CashWeb by Shammah Chancellor, Harry Barber, and David Schlesinger, the paper behind Stamp. CashWeb explored portable public-key identity, relay-based messaging, and cryptocurrency payments to deter spam. [Read the paper](https://web.archive.org/web/20210111213657/https://getstamp.io/whitepaper.pdf)

Congratulations again to fiatjaf and the Nostr community. I’d like readers to be able to find both projects and see what each contributed.

We’re continuing the CashWeb work with Rapture, our alternative for private messaging and public discussion. Rapture carries forward the idea that sending a message can carry real value. [Explore Rapture](https://rapture.im/) · [Learn about Lotus](https://lotus.net/)
