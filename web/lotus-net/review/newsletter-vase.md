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
