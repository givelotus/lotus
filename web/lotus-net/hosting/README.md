# Launch lotus.net in the lotus-network GCP project

The private review baseline lives at http://127.0.0.1:4178/. The proposed launch uses a separate Firebase Hosting site named `lotus-net-public-home` inside project `lotus-network` (148948764834). Static files need no application server, database, or old-product credentials. The new site has its own deployment configuration. Keep its sources and release history in the Lotus repository.

## Observed November 26, 2026

| Layer | Live observation |
| --- | --- |
| Domain | Cloudflare nameservers alexis.ns.cloudflare.com and sandy.ns.cloudflare.com. A read-only zone query returned proxied CNAMEs for **both** lotus.net and www.lotus.net, target `cname.vercel-dns.com`, TTL auto (API value 1). Preserve these exact routing values for rollback. Public A/AAAA responses resolve Cloudflare edge addresses. |
| Web | HTTPS apex returned 200 and the page title “Lotus Network - Neural Network Social Platform”. www returned 308 to the apex. Both responses carried Vercel headers behind Cloudflare. The old checkout’s .vercel/project.json identifies the frontend project. Vercel denied authenticated deployment inspection, so the serving revision still needs verification in the owning account. [Current domain](https://lotus.net/) |
| Vase | The zone returned no A, AAAA or CNAME at wallet.lotus.net. Public DNS returned NXDOMAIN. Reserve this exact hostname for the web wallet. |
| Compute | Project ACTIVE. GCP listed zero GKE clusters and forwarding rules. Two Compute Engine VMs (tc-agent-small1 and tc-agent-small2) are TERMINATED. Eight persistent disks remain, including six Kubernetes PVC disks. Three external ingress addresses and one private allocation remain reserved. |
| Services and storage | Cloud SQL lotus-db-prod in us-central1 reports instance state RUNNABLE and activation policy NEVER (stopped). The us-central1 Redis list was empty. The project still holds the lotus-network-terraform-state, lotus-prod-avatars, lotus-prod-images and lotus-prod-videos buckets, plus the lotus-docker-prod Artifact Registry repository. Cloud DNS lists no managed zone. Firebase Hosting, Cloud Run, App Engine Admin and Cloud Functions were absent from the enabled API list. Inventory covered project resource listings and avoided application data. |

The old repository’s terraform/modules/cloudflare/main.tf owns the two web DNS records. Its operations guide describes the GKE and Vercel design. The live resource inventory above describes what remains provisioned today. The existing checkout has local edits. Preserve its Vercel bindings, code, Terraform state, disks, database, buckets and credentials for independent recovery. Keep legacy Terraform applies affecting the web records paused across cutover. Record which configuration owns those two records before resuming legacy automation.

## After the owner approves public cutover

1. Capture the current Cloudflare record types, targets, proxy flags, TTLs and record comments in the private operations record. Capture Vercel’s working deployment URL, project ID, attached domains and apex/www behavior. Confirm the social frontend still responds. These are the recovery inputs. The old backend’s stopped state is its existing baseline.
2. In the Firebase console add Firebase to the **existing** Google Cloud project `lotus-network`, if needed. Verify the project number above. Create the dedicated Hosting site with the identifier in firebase.json. Site names are global; confirm ownership/availability before use. If occupied by another project, choose an available name and update this file first. Firebase CLI access and project enrollment still need verification. [Existing Google Cloud projects](https://firebase.google.com/docs/projects/learn-more) · [Multiple Hosting sites](https://firebase.google.com/docs/hosting/multisites)
3. Build from the approved clean branch into an empty temporary checkout so the output contains only the approved public files. The upload directory contains the built pages/assets only. The following commands run from web/lotus-net after the public launch is approved. The preview currently sets noindex in HTML. Remove that directive from the public release candidate and review that one change before the build.

   ```sh
   npm ci
   npm run generate
   lotus_stage=$(mktemp -d)
   cp hosting/firebase.json "$lotus_stage/"
   cp -R .output/public "$lotus_stage/dist"
   (cd "$lotus_stage" && firebase deploy --only hosting --project lotus-network)
   ```

   Check the assigned site URL, assets, missing-page response and the wallet, acquisition, documentation and SDK paths. The deploy makes the generated Firebase hostname public. Retain the previous release ID and new release ID in the private operations record.
4. Use Hosting’s **Advanced setup** for the apex. Configure www as a redirect to the apex. Complete DNS ownership and certificate challenges for each name using the values Firebase provides. Keep production traffic on Vercel while certificates provision. Then replace only the apex and www routing records with Firebase’s exact instructed targets, using DNS-only routing for those names. Preserve unrelated records, including MX and existing TXT records. Keep the old Vercel aliases attached throughout the rollback window. Leave wallet.lotus.net unassigned. [Custom-domain migration](https://firebase.google.com/docs/hosting/custom-domain)
5. From independent resolvers verify DNS convergence and TLS for both names, the www redirect including a deep path, and the four visitor journeys. Check a private note URL returns 404. Record the time, routing values and results. Allow DNS caches to expire before retiring any temporary release staging directory.

## Switch back

If TLS, the redirect, or a critical visitor journey fails, restore **both** Cloudflare records to the snapshot captured immediately before cutover. The observed baseline for each was CNAME → cname.vercel-dns.com, proxy enabled, TTL auto. Remove only conflicting A/AAAA records introduced for the new web routing. If a Vercel alias changed, reattach it to the recorded working deployment. Verify forced refresh and independent DNS resolve the social homepage again and www redirects there. Observe through the prior TTL. The Firebase deployment can remain isolated on its assigned hostname while the new release is repaired. Restoring the previously stopped social backend is a separate recovery operation.
