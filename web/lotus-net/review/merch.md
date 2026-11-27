# Lotus merch review

The private catalog uses three concepts. The tee and mug carry “Money is what we make it.” The cap carries “We decide what counts.” The catalog offers the existing printable stickers and collects no orders. On the homepage, the lead line introduces the choice people can make with someone they already know.

The founder connected the story to overturning the money changers’ tables. The public expression is voluntary and concrete. People start locally by choosing whom to pay and what they’ll accept together. Keep the literary sources in the working notes. [Matthew 21:12–17](https://bible.usccb.org/bible/matthew/21) · [Mark 11:15–19](https://bible.usccb.org/bible/mark/11) · [Luke 19:45–48](https://bible.usccb.org/bible/luke/19)

## Fulfillment and affiliate shortlist

| Supplier | Uses for Lotus | What to verify |
| --- | --- | --- |
| Fourthwall | Hosted branded shop for mugs and embroidered hats. Use its warehouse fulfillment for shirts already printed by a screen printer. | Its Affiliate Plus program rewards referring other creators. A member-to-member commission on purchases of Lotus merch is a separate question. [Warehouse setup](https://help.fourthwall.com/create-and-sell-products/how-to-guides/send-products-to-fourthwall-warehouse/) · [Affiliate Plus](https://fourthwall.com/affiliate-plus-program) |
| Printful | No-minimum option for one-offs such as a mug or hat. Its affiliate program concerns orders on Printful placed by referred customers. | Its listed tee processes are DTG and DTFlex. Keep the screen-printed tee requirement separate from the storefront decision. [Order minimums](https://help.printful.com/hc/en-us/articles/50261163157905-How-much-does-Printful-cost) · [Tee printing method](https://help.printful.com/hc/en-us/articles/50262102047249-Do-you-charge-per-color-for-t-shirt-printing) · [Affiliate terms](https://www.printful.com/affiliates) |
| Bonfire | Batches can collect demand without stocking an entire size run. Bonfire can also run print on demand. | Get written confirmation of the actual print method for a sample and for low-order batches. [Batch and print-on-demand options](https://help.bonfire.com/en/articles/6993030-campaign-batches) · [Print quality control](https://help.bonfire.com/en/articles/1614163-print-quality-control) |
| Harborside Print Co. | Potential US sample printer. | The screen-printing page advertises no minimum. Its buyer guide says DTF enables one-offs and reserves screen printing for 25+ pieces. Ask the printer to confirm ink through a screen onto the garment for the exact one-unit order. [Screen printing](https://harborsideprint.com/screen-printing/) · [Buyer guide](https://harborsideprint.com/buyers-guide/) |

A practical path is one qualified, one-color tee sample, then a small run fulfilled one shirt at a time. This can satisfy the buyer's one-unit order even if the printer needs a batch. Confirm the blank, ink, decoration method and reorder rules before sampling. Photograph before and after repeated normal washes and look for lifting, cracking and fading. Sample an embroidered cap and test a mug in the dishwasher separately. A member referral commission needs an actual storefront feature with tracked purchases, distinct from the supplier finding new creators. No supplier is enrolled, quoted privately, or approved yet.

Shopify Collabs is a concrete option if Lotus members should earn a commission on Lotus merchandise. Merchants can invite creators directly and issue tracked links or discount codes. Shopify currently says open creator signups are paused. Test one invited affiliate and one refunded purchase before counting it as viable. Use a simple storefront first if the goal is just to make merchandise easy to buy. [Merchant programs](https://help.shopify.com/en/manual/promoting-marketing/collabs/merchants/collabs-programs) · [Creator eligibility and payments](https://help.shopify.com/en/manual/promoting-marketing/collabs/creators/payments)

## Preview and evidence

From web/lotus-net, regenerate the integrated review build with both preview services set to the same instance.

```sh
LOTUS_GCP_REVIEW_WALLET=http://127.0.0.1:42759/live.html \
LOTUS_GCP_REVIEW_EXPLORER=http://127.0.0.1:42761/ \
LOTUS_INTEGRATED_REVIEW=1 npm run generate
LOTUS_MERCH_REVIEW=1 npm run test:personas
LOTUS_MERCH_REVIEW=1 LOTUS_SITE_BROWSER=webkit npm run test:personas
```

The browser suite targets the review server on port 4179 by default. The two wallet entry points and main Explorer navigation use the GCP preview. The historical recorded receipt still opens its local explorer. A production generate omits the private catalog, its menu link and the review service URLs.

The independent review passed code candidate `33e9490dbfc7bdfd37dfacda0339ce814852b141` after the wallet and explorer entry-point fix. The preview passed 11 browser journeys in each engine. Chromium reported no PWA installability errors and a registered service worker. A fresh full run from the Chromium wallet launcher created a wallet and signed and mined two 287-byte transactions at GCP regtest blocks 667 and 668. The transaction IDs were `83c81c1e27854cee815a24aaef319db840e7ebbe50639803ee73a22136c1821e` and `9f5af3625481ce4cc14b691cdabaef033ea4879c692bae828ba461b936cbf65e`. The wallet suite read each result from RPC and Chronik.
