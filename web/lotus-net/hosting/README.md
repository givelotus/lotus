# Host the Lotus site and explorer

Cloudflare Pages serves the prerendered marketing site. Cloudflare R2 is the default for new object storage. GCP project `lotus-network` (148948764834) holds Terraform state. Firebase enrollment is unnecessary. The review baseline is http://127.0.0.1:4178/.

The marketing site is live at https://lotus.net/. The [production cutover record](cutover-2026-11-26.md) identifies the deployed revision, current routes and rollback. For the live edge root use `terraform plan -var-file=production.tfvars.json` so the plan includes the attached domain. R2 remains the preferred object store when application storage is needed.

## Observed before cutover on November 26, 2026

| Layer | Live observation |
| --- | --- |
| Domain | Cloudflare nameservers alexis.ns.cloudflare.com and sandy.ns.cloudflare.com. A read-only zone query returned proxied CNAMEs for **both** lotus.net and www.lotus.net, target `cname.vercel-dns.com`, TTL auto (API value 1). Preserve these exact routing values for rollback. Public A/AAAA responses resolve Cloudflare edge addresses. |
| Web | HTTPS apex returned 200 and the page title “Lotus Network - Neural Network Social Platform”. www returned 308 to the apex. Both responses carried Vercel headers behind Cloudflare. The old checkout’s .vercel/project.json identifies the frontend project. Vercel denied authenticated deployment inspection, so the serving revision still needs verification in the owning account. [Current domain](https://lotus.net/) |
| Vase | The zone returned no A, AAAA or CNAME at wallet.lotus.net. Public DNS returned NXDOMAIN. Reserve this exact hostname for the web wallet. |
| Compute | Project ACTIVE. GCP listed zero GKE clusters and forwarding rules. Two Compute Engine VMs (tc-agent-small1 and tc-agent-small2) are TERMINATED. Eight persistent disks remain, including six Kubernetes PVC disks. Three external ingress addresses and one private allocation remain reserved. |
| Services and storage | Cloud SQL lotus-db-prod in us-central1 reports instance state RUNNABLE and activation policy NEVER (stopped). The us-central1 Redis list was empty. The project still holds the lotus-network-terraform-state, lotus-prod-avatars, lotus-prod-images and lotus-prod-videos buckets, plus the lotus-docker-prod Artifact Registry repository. Cloud DNS lists no managed zone. Firebase Hosting, Cloud Run, App Engine Admin and Cloud Functions were absent from the enabled API list. Inventory covered project resource listings and avoided application data. |

The old repository’s terraform/modules/cloudflare/main.tf owns the two web DNS records. Its operations guide describes the GKE and Vercel design. The live resource inventory above describes what remains provisioned today. The existing checkout has local edits. Preserve its Vercel bindings, code, Terraform state, disks, database, buckets and credentials for independent recovery. Keep legacy Terraform applies affecting the web records paused across cutover. Record which configuration owns those two records before resuming legacy automation.

## Terraform layout

Run each root independently from its directory under `hosting/terraform`. Both reuse the existing GCS state bucket with unique object prefixes. The old product retains its state and resource ownership. Supply Google application-default credentials for the state bucket and GCP provider, plus a scoped Cloudflare API token through `CLOUDFLARE_API_TOKEN` and the zone owner’s account ID through `TF_VAR_account_id` for the edge root. Keep credentials outside the repository.

| Root | Default plan for empty state | Optional resources |
| --- | --- | --- |
| edge | A direct-upload Pages project and the private `lotus-network-objects` R2 bucket | Set `enable_r2=false` before initial provisioning for a Pages-only deployment. `attach_apex=true` registers the apex during cutover. |
| explorer | No resources | `enable_gcs=true` creates a private, versioned GCS exports bucket. |

Store new explorer exports, completed snapshots and downloadable files in R2. Public distribution can be configured separately for approved artifacts. Enable the optional GCS exports bucket only for an integration that specifically needs GCS. Keep Terraform state in the existing GCS bucket and live chain and index files on the node’s persistent disk.

Run Lotus V2 and its Chronik index on a persistent host. An existing compatible node, a dedicated OVH server, or a GKE workload with a persistent volume can fill this role. Select the host after measuring disk growth and sync time, then test recovery from backup. The explorer UI can query the node through a read-only endpoint behind Cloudflare after approval. Its current development proxy stays on loopback.

Build Nuxt with the existing local or CI runner and publish its generated files to Pages after approval. A managed build runner such as Google Cloud Build is an optional CI choice.

For local schema checks run `terraform init -backend=false` and `terraform validate`. For an actual deployment initialize each root with `terraform init -reconfigure`, confirm the backend bucket and prefix, then run `terraform plan -out=launch.tfplan`. Review the plan against the table and apply the saved plan only within the approved launch scope. Retain enabled resource settings on later plans.

## Marketing cutover after approval

1. Capture the working Vercel deployment URL, domain bindings and the current Cloudflare apex and www records. Freeze conflicting applies in the old Terraform root. Keep its code, Vercel configuration and all stored data recoverable.
2. Apply the edge root with the apex detached. Generate the approved Nuxt release from web/lotus-net with `npm ci` and `LOTUS_PUBLIC_BUILD=1 npm run generate`. The default preview build retains noindex. Run `wrangler pages deploy .output/public --project-name lotus-net-public-home --branch main` using the same Cloudflare account. This publishes the static files. Verify the returned Pages hostname, deep links, 404 behavior and visitor journeys before routing the domain.
3. Register the apex with the edge root using `attach_apex=true`. The Terraform Pages domain resource does not create the DNS record. In the existing zone configuration, change **only the root CNAME** to the hostname from `terraform output -raw pages_hostname` in the edge root. The old module currently shares one target variable between root and www, so split their settings before changing the root. Review the zone plan for a single proxied apex update with automatic TTL. The existing www Vercel binding continues its 308 redirect to the apex; confirm a deep path and query survive. Keep wallet.lotus.net unassigned.
4. Verify Pages domain activation, HTTPS, the wallet and SDK journeys, and a 404 for private review notes. Record the Pages deployment ID and the prior Vercel revision. Keep the Vercel apex alias attached during the rollback window.

## Roll back a marketing release

Before publishing an update to the existing Pages project, record its current successful production deployment ID and verify that its immutable deployment URL serves the expected pages. Generate the public build in a fresh output directory with `LOTUS_PUBLIC_BUILD=1`. Check that private registry URLs return 404, the explorer navigation opens its public status page, and the Wallets page contains only approved destinations. Upload only the reviewed public files after owner approval.

If the update fails, open **Deployments** in the existing Pages project, select the recorded successful production deployment and choose **Rollback to this deployment**. Check the homepage, wallet listing, SDK quickstart and release links through lotus.net. This rolls back website content while keeping the apex binding. Returning the domain to the earlier social product is a separate operation below. [Cloudflare Pages rollback procedure](https://developers.cloudflare.com/pages/configuration/rollbacks/)

## Restore the social product’s domain

Restore the apex in its owning zone configuration to the captured proxied CNAME (observed target cname.vercel-dns.com, TTL auto). Apply and verify HTTPS returns the old social frontend, including the www redirect. Check from independent resolvers and through the previous TTL. After routing is restored, detach the Pages custom domain if retiring the cutover. Keep the separate Pages project and GCP data intact. Starting the old product’s stopped backend is an independent recovery task.

[Cloudflare direct upload](https://developers.cloudflare.com/pages/get-started/direct-upload/) · [Pages custom domains](https://developers.cloudflare.com/pages/configuration/custom-domains/) · [Terraform Pages domain resource](https://registry.terraform.io/providers/cloudflare/cloudflare/latest/docs/resources/pages_domain)

## Hosted testnet reviewer build

Generate the reviewer site with `LOTUS_HOSTED_REVIEW=1 npm run generate`.
The normal marketing build still uses `LOTUS_PUBLIC_BUILD=1`. Build into
separate output directories and record each revision. The two flags are
mutually exclusive. The reviewer bundle prerenders `/review/`,
`/review/account/`, `/review/reset-password/`, and `/review/meetups/`.
Cloudflare's response headers mark those review routes noindex. The local trade
and circulation pilots and private registry downloads stay in local builds.

Reserve `https://wallet.lotus.net/live.html` for the network-bound Vase status
and `https://explorer.lotus.net/` for the explorer. Before routing the reviewer
bundle, prove both use the same testnet profile, block-one checkpoint and
working tip as the member mining service. The wallet status endpoint is
read-only. The build's configured URLs do not install either service.

Serve member account requests same-origin under `/api/auth/` and
`/api/member/`. Configure a route allowlist for the hosted features and send
only those requests to the loopback member service. Preserve the canonical
Host and Origin, keep authentication and member APIs out of caches, and
apply the member service's HTTPS mail and edge rate-limit requirements.
Approve and verify account email delivery before enabling signup. Record
the prior Pages deployment and edge route settings for rollback.

The local release review proved static routes and browser hydration using
local artifacts. Repeat the actual hosted journey once routing and the
pinned node are live. See [member hosting](members/README.md) and
[the testnet mining evidence](../review/member-mining-pilot-20261128.md).

### Read-only testnet origins

For the wallet artifact, set `VITE_VASE_HOSTED_TESTNET=1` at both Vite
build and gateway start. Use the selected `VITE_VASE_TESTNET_REVIEW_PROFILE`
and `VITE_VASE_TESTNET_REVIEW_CHECKPOINT` at build time. Start the gateway
with the same checkpoint and the protected RPC cookie. The gateway listens
on loopback and accepts the Host header `wallet.lotus.net`. Its status API
requires the pinned peer and an agreeing Chronik index. Browser Connect
and native broadcast are unavailable in this mode.

For the explorer, start `node explorer/v2/server.mjs --hosted-review --port
<port> --api http://127.0.0.1:<chronik-port>` with `LOTUS_PROFILE_REGISTRY`,
`LOTUS_PROFILE` and `LOTUS_BLOCK_ONE_RPC` set to the reviewed testnet and
checkpoint. The explorer accepts `explorer.lotus.net`, binds loopback and
uses the existing read-only proxy. This mode is separate from `--deployed`.
Keep both backends off the public interface and preserve their canonical
Host headers at the HTTPS edge. Use the same testnet and tip for the member
miner. The reviewer site links these two origins but does not change DNS.

Run the read-only origin preflight from the Lotus repo before advertising the
preview, and repeat it after a persistent-volume restart. Supply the approved
review profile ID and trusted block-one RPC hash from the deployment record.

```sh
node web/lotus-net/hosting/check-review-origins.mjs \
  --profile "$LOTUS_PROFILE" --checkpoint "$LOTUS_BLOCK_ONE_RPC"
```

The default targets are the canonical Vase and explorer HTTPS origins. Pass
both `--wallet` and `--explorer` with HTTP loopback origins for a private run.
Keep the JSON receipt. The check requires a peer-connected wallet, matching
RPC and Chronik identity at Vase, and the same checkpoint and current tip at
the explorer. If reading across a new block or service restart causes a
snapshot mismatch, repeat the check. It exercises only reads. The separate
cross-host peer, installed wallet, payment, and member mining checks remain
part of the reviewer gate.

The hosted Vase shell at `037efffe02` passed a loopback TLS rehearsal with
the actual wallet and explorer hostnames and a live local testnet. Chromium
installed the app, reloaded it offline, applied the current shell, retained
local storage and opened the verified block. WebKit recovered after an
offline reload and applied the update by keyboard with `controllerchange`
suppressed. The rehearsal used a test certificate and a unique previous
shell. Repeat installation and updates on the actual edge. Native Safari
Home Screen behavior remains a separate check. Evidence is in
`~/repos/lotus-private-release-evidence/peer-runtime-recovery.ild6I7/hosted-readers.JKmlg6/tls-pwa.GtgoTK/`.
