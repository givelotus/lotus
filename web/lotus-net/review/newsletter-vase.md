# Lotus newsletter and optional Vase payouts

## Project updates and the member email address

A Lotusia member provides an email address at account signup. Verify it before use. Offer a separate, unchecked “Email me Lotus project updates” choice during signup and in account settings. Attach that choice to the version of the consent text and the verified address. Once verified and opted in, sync the address to a dedicated Lotus Updates list in Brevo. An email change must be verified before migrating that subscription. Never sync a person just because they belong to a group or have RSVP’d. Apply opt-outs and delivery suppressions before a subsequent campaign. The hosted signup-form idea has been retired.

Publish the web update first. Add the issue to `app/data/updates.json`, newest first. The normal site build renders the archive and RSS. From web/lotus-net, export an HTML email with the Brevo unsubscribe placeholder.

```sh
npm run --silent email:draft -- a-gameplan-for-the-first-meetup > /tmp/lotus-update.html
```

Paste that HTML into Brevo, or set `LOTUS_BREVO_API_KEY` and `LOTUS_BREVO_SENDER_ID` in the shell and use `npm run email:brevo-draft -- a-gameplan-for-the-first-meetup`. This creates an unscheduled campaign with no audience attached. Preview it, select the confirmed opt-in list in Brevo and inspect recipients before sending there. Configure and verify the sender domain before the first test. Keep credentials server-side. [Campaign API](https://developers.brevo.com/reference/create-email-campaign) · [Unsubscribe placeholder](https://help.brevo.com/hc/en-us/articles/209553645-Insert-a-custom-unsubscribe-link-in-your-emails) · [Sender-domain authentication](https://help.brevo.com/hc/en-us/articles/12163873383186-Authenticate-your-domain-with-Brevo-Brevo-code-DKIM-DMARC)

Account verification, RSVP confirmations, and attendee notices for changes or cancellations use transactional messages, separate from campaigns. Commit meetup revisions and delivery jobs together. Store one job per event revision, recipient and message kind. Require authorized staff for templates and delivery controls, honor bounce and deferral outcomes, and reconcile ambiguous provider results before retrying. Check current event eligibility and the latest verified account address at delivery. A pilot with test inboxes must show that opting out of the newsletter leaves necessary RSVP updates available, duplicate jobs send once, and no member sees someone else’s address. [Brevo transactional delivery](https://developers.brevo.com/docs/send-a-transactional-email)

## Optional Vase payouts

A subscriber who wants Lotus can choose **Receive Lotus with updates** from Vase. Show the exact network and the address that will be shared. After they confirm control of the email, store the opt-in and a receiving address in a separate Lotus service. Keep keys and backups on the device. Reveal the address association to the subscriber so they can replace it or remove it. Subscription and wallet linkage each have their own consent and revocation.

For a first run use verified test-network addresses and a separately funded distribution wallet. Review the recipient count and total before broadcast. Give each issue a stable identifier and record one payout per opt-in subscriber for that issue. Retry by looking up the original transaction and its state before attempting any replacement. Track payments and newsletter delivery separately. Include the transaction link in an issue or a follow-up only when the recipient has consented to that association. Public transaction data can link reused addresses, so Vase should offer a fresh receiving address for this purpose.

The first end-to-end test is an approved disposable email confirming signup, opting in from Vase, receiving test XPI, and seeing the payout in Activity. Run unsubscribe, address replacement and interrupted payout cases before sending a campaign.

### Brevo account setup

The signed-in Brevo workspace now has a dedicated Lotus folder and a
[Lotus Updates list](https://app.brevo.com/contact/list-listing/id/5), list
ID 5. It was empty when created. Keep this list ID in the signup service's
configuration when the service is ready.

Brevo authenticated `lotus.net` and verified **Lotus Updates <news@lotus.net>**.
Use this sender for the Lotus Updates list. Google Workspace routes replies
to `shammah@lotus.net` through the `news@lotus.net` alias.

Cloudflare holds the Brevo verification TXT record at the root and the two
DNS-only CNAMEs `brevo1._domainkey` and `brevo2._domainkey`. The existing
`_dmarc` record retains `p=none` and reports to `rua@dmarc.brevo.com`.
Google Workspace's MX records and DKIM selector continue to serve normal mail.
The earlier `news.lotus.net` configuration is unused. Test the sender and
consent flow with an approved test inbox before selecting a campaign audience.

### Private consent sync checkpoint

The member pilot records explicit Lotus Updates choices for the current verified email and saves the latest desired list membership in the same SQLite transaction. Existing pilot choices without a recorded address require a fresh Save. A replaceable worker job keeps retrying failures with backoff. The worker removes an old address if verification is withdrawn or the account changes addresses, and requires fresh consent for the new one. SQLite serializes workers sharing the pilot state directory while allowing preferences to change during a provider request. Brevo additions check for campaign blocklisting and unsubscribes from the dedicated list. Opt-out only removes membership from that list. [Read a contact](https://developers.brevo.com/reference/get-contact-info) · [Update list membership](https://developers.brevo.com/reference/update-contact)

Run the local provider contract suite from `web/lotus-net` with `node --test hosting/members/newsletter.test.mjs`. It uses disposable addresses, a temporary SQLite database and an isolated loopback HTTP fixture. It covers missing configuration, restart after saving, startup from older preference rows, repeated choices, address changes, suppression and opt-out races. For a separately approved live pilot, set both `LOTUS_BREVO_API_KEY` and `LOTUS_BREVO_LIST_ID` in the member server environment. Leave both absent to retain local choices and jobs while pausing sync.

No live Brevo workspace verification was performed because its credential and list ID were absent from the overnight environment. Before a campaign, confirm the intended workspace and list, qualify live opt-in and opt-out with an approved inbox, and reconcile the list after any request with an unknown outcome. A timed-out request can complete at the provider after the client gives up. Review unresolved jobs and Brevo suppressions before selecting recipients. See the [private issue draft](lotus-updates-2026-11-private-draft.md).

### What happened after Save

[Private account preview](http://127.0.0.1:55013/review/account/).
The Lotus Updates panel shows whether email is off in this preview,
whether a list change is pending, and the last confirmed opt-in or
opt-out. It also reports when the provider kept email off for the
address. The checkbox represents the member’s saved choice. It starts
unchecked, independently of account verification or meetup emails.
Readers can open the site’s Updates archive from the same panel.

The first simulated draw at seed `20261128129` included a reader using
English as a second language, an archive reader, a keyboard reader, an
email-free member, a privacy reviewer, a sponsorship reader and a
parent with a shared inbox. The previous wording left the first three
uncertain whether Save had changed the mailing list or just the account.
The follow-up draw at `20261128130` included a phone reader, a
newsletter-only reader, an archive reader, a spam-conscious reader,
an email-free member, a sponsorship reader and a parent sharing an
inbox. The pending copy now tells them when to check again. A keyboard
reader can complete Save and follow the archive without losing focus.
These are simulated reactions. Ask a real member “After opting in, how
would you tell whether you can expect an email?”

The service records the provider outcome against the verified address,
queued revision and configured Brevo destination. It stores a keyed
digest to bind confirmation to the list and credential. The member
endpoint exposes the status label only. A list or credential change
and old completed jobs without confirmation metadata show unconfirmed.
That status is a record of the last completed check. It does not query
Brevo on each page view. Existing state can be reopened or rolled back
with its nullable columns in place. Older workers that advance a job
revision cannot make their result look newly confirmed. A credential
rotation does not itself re-enroll previous rows. [Brevo contact fields](https://developers.brevo.com/reference/get-contact-info)
· [Brevo list operations](https://developers.brevo.com/reference/update-contact)

Both independent reviews passed `1121b5553fbe0e129c2b032d66414a7e50f03635`.
Chromium and WebKit both used verified accounts and a real local member
service. Runs without a provider and with controlled provider
confirmation and suppression all passed at 320 px and 200% text.
They checked pending status, reload, opt-out and the archive link.
A held authenticated Save preserved focus and a second Enter sent no
duplicate. The first held-request harness unloaded its route before
delivery. The final test waits for the UI acknowledgment.
Nine newsletter tests exercised retries, restart, legacy migration,
provider and revision changes, simultaneous opt-out and suppression.
The full member suite passed 55 with the disposable daemon enabled.
Logs and the generated private build are under
`~/repos/lotus-private-release-evidence/newsletter-status.y2ulcU/`.
The provider responses were controlled locally. Inbox delivery through
the real Brevo workspace still needs a separately approved test inbox.

## Private member receiving-address pilot

[Open the private account preview](http://127.0.0.1:52431/review/account/).
Create a disposable account and use the local verification outbox at
`~/repos/lotus-private-release-evidence/member-receive.fF96Dl/webkit-dev2/members/outbox/`.
Once signed in, open Vase from the test distribution panel, choose
**Receive**, and copy the address. Save it or remove it at any time.
The field starts blank and changes neither the member's Lotus Updates
choice nor their mining address. This stores a test receiving address.
There is no campaign payout scheduler or live distribution.

The candidate `746a01261603420e2325573e889eff1420e7b759` uses the admitted
Lotus V2 regtest daemon `0464de78596d78db30c769b09f7241ad15a99eb5` with
binary SHA-256
`fa5177a32b1b3589300b8dfacc861f27d9a553885a56a3f6a59e2462291792e7`.
The pilot is switched on only when `LOTUS_MEMBER_DISTRIBUTION_CHECKPOINT`
specifies block one of that regtest instance. Set
`LOTUS_MEMBER_DISTRIBUTION_VASE_PORT` to its loopback Vase gateway; RPC
and Chronik must agree before the service offers the link or accepts an
address. Removal is available while the gateway is down. The verified
account, profile, checkpoint, and latest revision govern updates. Email
changes or verification revocation discard the previous enrollment.

Independent boundary and UX reviews passed the exact feature commit.
All 57 member tests passed with the daemon configured. The live HTTP
check verified that an unavailable gateway returned 503 for enrollment,
removal still returned 200, and signing out during an in-flight network
check returned 401. Chromium and WebKit each funded a separate Vase
wallet and signed a 1.25 XPI payment to the enrolled address. The
recipient's history and Chronik agreed. Chromium also rejected
enrollment when the gateway itself was healthy on a different block one.

| Browser | Vase transaction ID | Receipt SHA-256 |
|---|---|---|
| Chromium | `44a2c53eae0800f1e8e74411e2ef22585e2033b2d76623a51605fa9fbcf6a30d` | `8464a75bae14df0cd41f4150e5c269d8685b45c3dd67ad2ad9a62dd5bd19857e` |
| WebKit | `6ba8f0b5b3fd2b8be6eb26f0a109fb63cd09f11c3eafd1c523523a3673fd354f` | `3bb5f34c6e1873737ccc4f7d032efc2be4bcd6c299dfaa396ddcb629c94ffedf` |

After reopening the same daemon volume, Chromium and WebKit each
opened the WebKit transaction in the private explorer at block 103 and
checked the live response used to render it. One earlier redundant API
request returned 503 while the daemon suite held the host build lock.
The successful browser responses identified native block
`2ac44d92d9fcd31e09af4b57e69c979a84298cd37b8347dc6ff6d4bb5518f67b`.
Evidence and logs are under
`~/repos/lotus-private-release-evidence/member-receive.fF96Dl/`.
The browser proofs above use Nuxt's loopback development server with the
existing Vase build. The generated static preview check is queued under
the shared build lock.

The fresh simulated draw `202611280943` included a small merchant,
second-language reader, parent sharing an inbox, and privacy-conscious
wallet holder, plus a keyboard-only meetup organizer. They looked for
what the address was for, where they could find it, whether it would
change their email setting, and whether it would sign them up for a
payment. The early browser pass showed unnecessary empty rows after the
Vase link, and the copy assumed the reader knew where Vase shows an
address. At `cabb96e3cd783a9b5f05ba2456010414ba8b7265`, the text gives the
Receive instruction and conditions any payment on an actual test
distribution. The second pass opened the wallet or the checkpoint
details, confirmed the newsletter choice was off, and observed no page
overflow at 320 px and 200% text. The fifth reader reached the checkpoint
details and address with the keyboard. The shared preview rate-limited
the fourth rapid signup. That lens and the keyboard lens ran successfully
after the limit cleared. These are simulated reactions. Ask a real
member, “If you save that address, what do you expect to happen next?”

The next distribution slice is to define a reviewed issue-specific
recipient list and idempotent payment record using a separate funded
wallet, then verify resumption after interruption on a private network.
The browser action here was a manually initiated regtest payment.

## Preview the recipient count for an issue

The local operator command for `a-gameplan-for-the-first-meetup` accepts
an amount in whole atoms per member. It verifies the running Vase gateway
against the pinned private regtest instance. It reads the current verified
accounts, local Lotus Updates opt-ins and saved receiving addresses as one
snapshot. The summary includes the recipient count, distinct destination
count, exact total and a fingerprint. It leaves out emails, account IDs
and receiving addresses. A mismatch on the gateway exits with no summary.
See the [operator command](../hosting/members/README.md#preview-a-test-distribution-for-a-lotus-updates-issue).

Chromium and WebKit opened the private account and Vase, created a wallet,
and saved its actual regtest address. The issue preview stayed the same
with the address alone. Opting into Lotus Updates brought the disposable
roster from one recipient to two and the total to 2,500,000 atoms at
1,250,000 atoms each. A second preview matched, and opting out and removing
the address restored the original summary. Both browsers used the live
gateway. The wrong-checkpoint CLI test returned an error with empty
stdout. Logs are in `~/repos/lotus-private-release-evidence/issue-distribution.SV2Q1G/`.

Both independent reviews passed `f2825783eb8eb1727bf4e23dd0703d33e19816dd`.
All 59 member tests passed with the disposable daemon enabled. The
command reads member rows and schema read-only. SQLite can create
WAL and shared-memory sidecars alongside a stopped database.

The operator preview uses local newsletter consent and says nothing
about whether Brevo delivered a message. A next private checkpoint is to
freeze a reviewed payout and reconcile one signed regtest transaction
after interruption before attempting any retry. The preview neither
creates that record nor moves funds.

## Generated account preview and payout restart proof

[Private generated account](http://127.0.0.1:60509/review/account/) uses
the reviewed Vue change `cabb96e3cd783a9b5f05ba2456010414ba8b7265` and a
separate disposable member database. Its verification outbox is in
`~/repos/lotus-private-release-evidence/member-receive.fF96Dl/webkit-final/members/outbox/`.
Chromium and WebKit each passed signup, verification, address
enrollment and removal, a signed 1.25 XPI test payment, preference
changes and the narrow account checks on generated builds. A third run
rejected enrollment when the running gateway belonged to a different
checkpoint. The receipt hashes are:

| Browser | Transaction ID in the explorer | Receipt SHA-256 |
|---|---|---|
| Chromium | `ca4678b009e4bf466fbd3cd5a243f21b58f3274e14a034bbf0ba561ab1a208ef` | `050c16c2d0e5a308b8e94d1c2f673b849c99be928031b442e18c61a2b2fed07b` |
| WebKit | `7acf934283ea2b23089ec777610ac9988e03923ff249b4ac906150efe4da882b` | `4422db7a67f04f278ea4b78eb57fd78afbe3f97e14e9cf453719c9367a4af19b` |

The generated preview's explorer confirmed
[the WebKit test payment](http://127.0.0.1:60508/#/transactions/by-id/7acf934283ea2b23089ec777610ac9988e03923ff249b4ac906150efe4da882b)
at height 103 after a same-volume restart.

A separate two-recipient payout rehearsal funded a disposable operator
wallet on isolated Lotus V2 regtest. Its wallet-funded PSBT produced a
signed v7 transaction paying 1.25 XPI to each of two native destinations
with a 332-atom fee. The test persisted the signed bytes and transaction
identity in a private file before broadcast. After reopening the same
node volume it sent those exact bytes. Another restart found the existing
pending transaction by ID. The last restart found it confirmed at height
102. Nakamoto derived both recipient commitments from their addresses.
Native Chronik confirmed the same commitments and amounts at output
positions 0 and 2.

The explorer-order transaction ID is
`1c8d0f4b6a0a1c612d078f4fd5bd807d2516eb149d4c9de20fd3356b50332029`.
Its receipt SHA-256 is
`334a05f7543fb299d6451b5de57a8d85da8f2f8a5ccc95d78a39f51f4d237d13`.
The runnable rehearsal is
`~/repos/lotus-private-release-evidence/issue-payout.6saXkr/restart-payout.mjs`,
with logs and the receipt under `restart-final.4XwtY2/`. It uses the
same checksummed daemon binary as the address enrollment proof.
The input recipients were two fresh wallets in the payout lab. Wiring
the reviewed issue roster to durable operator authorization and a payout
record is the next step. No contact records or email provider were
involved in the payout rehearsal.

### Recover the operator's issue approval

At `0bda4f028303a7bbeb2643dfb69f6ea11b73454a`, the CLI accepts the
exact preview fingerprint and rechecks eligibility in the same SQLite
transaction as it records the approval. The record is keyed by issue,
profile and checkpoint. It carries the approved per-member amount and
recipient count without copying account, email or receiving-address
fields. A repeat for the same roster returns the original approval time.
The status command recovers the historical record when consent has
changed or the wallet gateway is unavailable. It uses the pinned
pilot's current archive and registry. A future archive or profile
retirement needs an explicit historical lookup path.

Both independent reviews passed. All 61 member tests passed with the
disposable daemon enabled. In a separate CLI run with the actual Vase
gateway and a private SQLite backup from the browser pilot, the reviewed
count was one and the amount was 1,250,000 atoms. Two processes returned
the same approval. A third recovered the record with the gateway port
deliberately set to an unusable value. The backup and aggregate logs are
under `~/repos/lotus-private-release-evidence/issue-approval.8kMQ5i/`.

The next private checkpoint is to recheck the current roster before
preparing signed transaction bytes and store those bytes and their ID
before broadcast. The approval command cannot sign or send.

### Match signed bytes to the approved newsletter roster

The private operator CLI at `ff2147ce103e02e0a94b1c7a4a2f667f841845cf`
accepts a previously signed native transaction and the funding wallet's
declared change address. It checks the live isolated regtest identity and
matches the payout outputs to the current approved roster before passing
the signed bytes to the node's admission check. It checks consent and
addresses again under the SQLite write lock before saving one transaction
per issue and checkpoint. Historical status returns the transaction ID
and digest. The signed bytes are retained only in the private store and
are capable of being submitted to that isolated network.
[Operator commands](../hosting/members/README.md#preview-a-test-distribution-for-a-lotus-updates-issue)

The disposable live run used two enrolled wallets and proved that a
wrong amount stopped before any transaction-bearing RPC call. It
also withdrew consent while admission was in progress and observed
no prepared row. After restoring the exact reviewed choices, it
prepared one v7 transaction for 1.25 XPI to each wallet with a 332-atom
fee. Repeating the CLI call returned the same transaction. The mempool
remained empty until the harness performed a separate explicit send
using the bytes recovered from SQLite after the first restart. Native
Chronik confirmed both outputs at height 102 after three restarts.

- Exact regtest checkpoint `6ba8f8b3dd4a9fb3dc3258412f16466cec014daacb238d9c496f5f78295ff7da`
- Explorer-order transaction ID `54f70a4e79461668029f72107a466305f52159cee6696394a3036999a6a3c472`
- Receipt SHA-256 `5e6e38d33bf5a8178d03d3c4c677dcf279ef0714912650c00f85c54abc0eddff`
- Reproduction, receipt, and tests in `~/repos/lotus-private-release-evidence/issue-prepared-exact.bDILRK/`

Two independent reviews passed. All 62 member and targeted wire tests
and the full 30-test Vase set passed. The command has no broadcast
operation. The next step is a private reconcile-and-submit operation
that checks the same transaction's status before attempting any retry,
rechecks the operator's authorization, and preserves one settlement
receipt even if the submission response is lost.

### Reconcile the prepared payment after an interruption

At `07ba8fbae517df9a5d8108830ac9686c51b2522b`,
`--reconcile` reads the prepared transaction's ID and digest, then
checks the exact isolated regtest instance. Chronik must cover the full
canonical history at the verified tip. A confirmed reply also needs
the matching RPC block. A pending reply requires the exact ID in
the local mempool. The observed wire bytes must match the digest,
including the witness. The command returns a point-in-time observation
and leaves the database and chain unchanged.

The exact candidate used a disposable two-member roster. It observed
`unseen` before the harness submitted the recorded bytes, `pending`
after reopen, and `confirmed` after mining and another restart. It
then invalidated the block, saw `pending`, reconsidered the same
block and saw `confirmed` again. Native Chronik checked both 1.25 XPI
outputs. Unit tests also reject incomplete or stale chain views,
malformed mempool entries, and a matching transaction ID with other
wire bytes. Both independent reviews and all 63 member tests passed.

- Regtest checkpoint `0905f954ccde3aecc6bb754e161c5cdcd20ac1f25a51bd5ebdd6889a42459c8d`
- Explorer-order transaction ID `87b8e1f101788832c62a18ff1a2fe9596dcbebc932ef476790014e5db5ecfa2c`
- Receipt SHA-256 `c13fb4b386cd79c36108c3689df14ba615f4ca52ffd1f9029e0def80d167e352`
- Reproduction and receipts in `~/repos/lotus-private-release-evidence/issue-reconcile-final.BcCKS8/`

This gives the operator evidence after an ambiguous submission. The
next step is an explicit private submit command that binds a new
authorization to the stored transaction and reconciles on retry.

### Submit the exact payout on isolated regtest

The implementation tip is `03dd3ee97a3772019b8ee13beb038388222adaba`.
The operator uses the explorer-order ID from prepared status. The
command serializes submissions and consent updates while checking the
stored bytes, derived transaction ID, gateway checkpoint and RPC
identity. It uses the same RPC credential for verification and send.
Peer networking must stay disabled for the operation. An existing exact
pending or confirmed transaction is reported without a second send.

In a disposable two-recipient run, the pinned daemon accepted the only
`sendrawtransaction` call and the test dropped its response. A concurrent
submit recovered the pending observation. Another explicit retry also
reported pending. The command rejected revoked consent and a different
operator-specified ID before sending. Chronik verified both 1.25 XPI outputs
at height 102 after three daemon restarts. Invalidation moved the payment
back to pending, and reconsideration restored confirmation. Two
independent reviewers passed the exact tip. All 63 member tests passed.

- Daemon SHA-256 `fa5177a32b1b3589300b8dfacc861f27d9a553885a56a3f6a59e2462291792e7`
- Regtest checkpoint `7dd0a5883516afb058a2dbf1e62b205c238a2ccca0c5e97d215065b69bb785e6`
- Explorer-order transaction ID `395bf3e0c7c5c7d282dff0c22569d3e879e1feb1fd51af71b0c2bff123ae07a7`
- Receipt SHA-256 `9fd0dd7fd410cd6f29e63c30361acbeda51cd2cdbdb2ac410d64afb08b3d74e9`
- Private reproduction and receipt in `~/repos/lotus-private-release-evidence/issue-submit.eYYFqF/`

Before a live payout, select the approved network, then separately
qualify its funding and signing boundary. The submitted transaction
above used the isolated regtest with disposable keys and funds.

### Return from the archive to the email preference

[Private Updates archive](http://127.0.0.1:55823/updates/) ·
[Email preference](http://127.0.0.1:55823/review/account/#newsletter-heading).

The archive's **Manage email updates** link now leads to the Lotus
Updates preference. An existing member sees it immediately or after
signing in. A new member who starts from the archive can verify in a
different tab and continue to the same preference. The account starts
with the newsletter box unchecked. The browser focuses the heading when
it can, and preserves focus when the user has already moved elsewhere.

A returning reader wanted to verify a choice without scanning membership
and sponsorship settings. A first-time reader trusted the unchecked box
and wanted verification to bring them back to what they were trying to
do. The browser reproduced the generic account link in the earlier
preview. Ask a real reader “If you only wanted to change what Lotus
emails you, where would you go from the Updates page?”

Chromium and WebKit each followed the archive link by keyboard with an
active session, then signed out and used it again to sign back in. Both
verified a visible, focused preference and durable opt-out. The real
private member service used controlled list confirmation and suppression
responses. An independent browser pass opened local verification links
in new tabs for fresh members in both engines at 320 px and 200% text.
Both landed on the preference with email off. All 63 regular member
tests passed with one optional daemon-dependent check skipped. These
runs used the local verification outbox and made no live Brevo contact
or campaign changes.

Application commit `39a88c4016c19b1679984689e70370fc03700f78`.
Account HTML SHA-256
`61379f70e9c35f03038b676fee0a51b4f6341cb820c796aecf32d7ff248d55a6`.
Updates HTML SHA-256
`f97eed41140ba6780687d32a6089f22a2fc6efc70f616793ea8b6b87aa995058`.
Builds and logs are under
`~/repos/lotus-private-release-evidence/newsletter-archive-return.mBFAKR/`.

### Manage both email choices in one place

[Private email preferences](http://127.0.0.1:49948/review/account/#email-preferences).
The account has a **Manage email preferences** link beside the signed-in
identity. Lotus Updates and meetup schedule emails each keep their own
checkbox and save action. The meetup notification inbox remains separate and
still shows notices without either email preference. The three email settings
links keep their destination when account verification opens another tab.

Six simulated roles per round came from this ordered pool using Python
`Random(seed).sample`: newsletter-only reader, meetup host, guest waiting for a
location, worker using phone mail, second-language reader, keyboard user,
low-vision reader, privacy skeptic, infrequent visitor, reader checking
delivery, organizer abroad and new member.

| Seed | Reaction and revision |
| --- | --- |
| `2026112904` | The host needed to know what would reach email. The guest wanted decision notices without subscribing. The worker and new member wanted the original destination after verification. The privacy and delivery lenses wanted separate choices and an explicit preview status. Grouped the settings while retaining separate actions and the in-account inbox. |
| `2026112905` | The infrequent visitor and new member needed a direct settings link. The low-vision reader needed the heading to fit at 200% text. The organizer and guest needed notice links to keep their position. The delivery reader wanted to distinguish a saved choice from an email sent. Added the jump, tightened the heading, and kept the inbox ahead of the forms once the browser caught a scroll shift there. |

At `d76273d357e919adff5b79f8f4000c242a69d8d7`, Chromium and WebKit
used the real local member service and separate databases. Both verified a
fresh member through the local outbox in another tab, landed at the selected
preference with both options unchecked, and changed and reloaded each choice
independently at 320 px and 200% text. Both also passed the wider account suite,
including return from the Updates archive. The full Chromium meetup suite
passed, including inbox focus and schedule draft withdrawal. The member tests
passed 64 with one daemon-dependent test skipped. No provider, campaign or
outgoing email was involved in this pass.

The 49948 account HTML SHA-256 is
`83d9d31e78abc23eea53e3dc47394514c8b5cce96b543e9913a2a4e395d7be42`.
[Private browser evidence](../../../../lotus-private-release-evidence/member-email-choices.NpWLjO/).
Ask a real member “What would you expect to receive if you turned on only
meetup emails?”
