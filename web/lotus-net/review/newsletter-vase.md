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
