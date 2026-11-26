# Host the Lotus site and explorer

Cloudflare Pages serves the prerendered marketing site. GCP project `lotus-network` (148948764834) holds Terraform state and can host a future explorer API. Firebase enrollment is unnecessary. The review baseline is http://127.0.0.1:4178/.

## Observed November 26, 2026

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
| edge | One direct-upload Pages project, production branch main | `enable_r2=true` creates a private R2 bucket. `attach_apex=true` registers the apex during cutover. |
| explorer | No resources | `enable_gcs=true` creates a private, versioned GCS exports bucket. An immutable `explorer_image` enables the Cloud Run API and creates a dedicated runtime identity and an internal Cloud Run service. When both are enabled, the service can read its exports bucket. |

Use GCS for exports read by Google workloads. R2 is available for objects you later choose to deliver through Cloudflare. A bucket does not deploy a database or sync files between providers. Neither bucket occupies the wallet hostname.

The current explorer/v2 development server binds to loopback and needs the native Chronik index. Keep it local. The Cloud Run resource is for a separately qualified stateless HTTP image that listens on PORT and has an identified upstream. Keep the chain index on suitable persistent storage. Cloud Run ingress is internal, with no public invoker grant. Public explorer access through Cloudflare and origin authentication require a separate deployment decision.

For local schema checks run `terraform init -backend=false` and `terraform validate`. For an actual deployment initialize each root with `terraform init -reconfigure`, confirm the backend bucket and prefix, then run `terraform plan -out=launch.tfplan`. Review the plan against the table and apply the saved plan only within the approved launch scope. Retain enabled resource settings on later plans.

## Marketing cutover after approval

1. Capture the working Vercel deployment URL, domain bindings and the current Cloudflare apex and www records. Freeze conflicting applies in the old Terraform root. Keep its code, Vercel configuration and all stored data recoverable.
2. Apply the edge root with the apex detached. Generate the approved Nuxt release from web/lotus-net with `npm ci` and `npm run generate`. Review the production indexing setting (the private preview uses noindex). Run `wrangler pages deploy .output/public --project-name lotus-net-public-home --branch main` using the same Cloudflare account. This publishes the static files. Verify the returned Pages hostname, deep links, 404 behavior and visitor journeys before routing the domain.
3. Register the apex with the edge root using `attach_apex=true`. The Terraform Pages domain resource does not create the DNS record. In the existing zone configuration, change **only the root CNAME** to the hostname from `terraform output -raw pages_hostname` in the edge root. The old module currently shares one target variable between root and www, so split their settings before changing the root. Review the zone plan for a single proxied apex update with automatic TTL. The existing www Vercel binding continues its 308 redirect to the apex; confirm a deep path and query survive. Keep wallet.lotus.net unassigned.
4. Verify Pages domain activation, HTTPS, the wallet and SDK journeys, and a 404 for private review notes. Record the Pages deployment ID and the prior Vercel revision. Keep the Vercel apex alias attached during the rollback window.

## Rollback

Restore the apex in its owning zone configuration to the captured proxied CNAME (observed target cname.vercel-dns.com, TTL auto). Apply and verify HTTPS returns the old social frontend, including the www redirect. Check from independent resolvers and through the previous TTL. After routing is restored, detach the Pages custom domain if retiring the cutover. Keep the separate Pages project and GCP data intact. Starting the old product’s stopped backend is an independent recovery task.

[Cloudflare direct upload](https://developers.cloudflare.com/pages/get-started/direct-upload/) · [Pages custom domains](https://developers.cloudflare.com/pages/configuration/custom-domains/) · [Terraform Pages domain resource](https://registry.terraform.io/providers/cloudflare/cloudflare/latest/docs/resources/pages_domain)
