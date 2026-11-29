# Lotus V2 explorer

This browser client implements the private `/v2/explorer/v1` contract in
[the explorer API specification](../../docs/lotus-v2/research/plans/lotus-v2-explorer-api.md). It browses canonical blocks, both native
transaction identities, paged inputs/outputs/witnesses, bounded wire chunks,
assets/events/history/unspent outputs and branch/path predicates. Native amounts
are exact integer strings. Pending membership is unsupported; finality,
accounting, asset metadata and supply remain explicitly unknown.

A block can display a **Miner message** from a recognized Lotus V2
`lotus:vanity:v1` coinbase payload. The client follows the coinbase input's
bounded wire reference in the same pinned observation and shows valid text
in isolation. Unrecognized or invalid messages remain opaque. Inclusion
commits the bytes, but establishes no authorship.

## Explorer ancestry

Maff’s [LotusiaStewardship explorer](https://github.com/LotusiaStewardship/lotus-explorer/tree/294c50e2c2069b78b0d8bcc0ef5716ba315c9834) and [personal repository](https://github.com/maff1989/lotus-explorer/tree/294c50e2c2069b78b0d8bcc0ef5716ba315c9834) resolve to the same 2.4.7 commit. Its README lists the historical GiveLotus explorer host. That stack uses Express, Pug, MongoDB, RPC, and Chronik. The current GiveLotus dashboard serves different assets. Its exact source lineage has not been verified.

The V2 client in this directory started independently in Lotus commit
`9f2ff3596d07e9fbe29821790ebfc0e15951dee2`. The source above is a reference for
search and navigation. The native V2 Chronik contract owns chain observations.
Nakamoto can decode transaction bytes for additional inspection without acting
as a second indexer.

## Build and connect

Requires Node.js 22 or newer and the pinned TypeScript compiler:

```sh
cd explorer/v2
npm ci
npm test
npm run build
node server.mjs --port 0 --api http://127.0.0.1:18331
```

The command prints its ephemeral **127.0.0.1** browser URL. Open it directly
to use the same-origin proxy. Supply an explicit fixed local `--port` if
required. The local server requires a port and accepts a loopback HTTP origin
for `--api`. The Connect form also supports a direct loopback API origin if
the service permits the browser origin through CORS.

Run the embedded native Chronik explorer with schema 3 and a compatible index.
The proxy serves the static application and the `/v2/explorer/v1/` read API.
It accepts GET and the two read-only branch query POST routes. Incoming proxy
bodies and upstream requests have absolute 15-second deadlines. Status and data
responses are read incrementally with a 256 KiB byte cap.

## Deploy on GKE

The container runs the existing explorer and a same-origin proxy on port 8080.
Use the native Chronik from the Lotus V2 source pin in
[`daemon/sources.json`](../../daemon/sources.json), with a schema-3 explorer
index and a ready `/v2/explorer/v1/status` route. Point the proxy at a private
HTTP(S) origin for one authoritative Chronik service instance. A snapshot token
pins that instance's service epoch and generation, so distributing follow-up
requests across independent instances can invalidate an observation.

The [lotus.net explorer Terraform root](../../web/lotus-net/hosting/terraform/explorer/main.tf)
manages optional GCS exports. These Kubernetes manifests require an existing GKE
cluster, a namespace, an image repository and private connectivity to the chosen
Chronik host. Replace the example Kubernetes DNS name with the service or private
origin reachable from the explorer Pods.

Select a generated registry entry with `LOTUS_PROFILE` and supply the instance's
independently recorded block-1 RPC display hash in `LOTUS_BLOCK_ONE_RPC`.
Both readiness and the read proxy require the indexed checkpoint and selected
chain, genesis and index profile. For private local review, add `--pinned` to
the loopback server invocation and supply the same environment variables.

For the public testnet, run the container with
`node server.mjs --deployed --public-testnet`. The image must bundle a
canonical, qualified testnet registry revision and the configured checkpoint
must match. The public mode refuses a registry override. Configure Kubernetes
probes and the HTTPS frontend health check to send `Host: explorer.lotus.net`.

1. Build and publish the explorer image to your Artifact Registry, using a
   platform supported by your node pool. Run this from `explorer/v2`.

   ```sh
   docker buildx build --build-context profiles=../../docs/lotus-v2/network-profiles --platform linux/amd64 --push \
     -t "$EXPLORER_IMAGE:$EXPLORER_RELEASE" .
   ```

2. Set the image repository and returned image digest, private Chronik origin,
   and approved network IDs in [the GKE overlay](deploy/gke/overlay/kustomization.yaml).
   Render and server-side dry-run the manifests against the intended GKE
   context and namespace before the approved rollout.

   ```sh
   kubectl kustomize deploy/gke/overlay
   kubectl --context "$GKE_CONTEXT" -n "$GKE_NAMESPACE" apply \
     --dry-run=server -k deploy/gke/overlay
   kubectl --context "$GKE_CONTEXT" -n "$GKE_NAMESPACE" apply -k deploy/gke/overlay
   kubectl --context "$GKE_CONTEXT" -n "$GKE_NAMESPACE" rollout status deployment/lotus-v2-explorer
   ```

3. Verify the internal service through a loopback port-forward.

   ```sh
   kubectl --context "$GKE_CONTEXT" -n "$GKE_NAMESPACE" port-forward \
     service/lotus-v2-explorer 4182:80
   curl -fsS http://127.0.0.1:4182/readyz
   curl -fsS http://127.0.0.1:4182/v2/explorer/v1/blocks
   ```

The deployment uses a [GKE ClusterIP Service](https://docs.cloud.google.com/kubernetes-engine/docs/concepts/service-networking).
A public link requires a separately provisioned HTTPS frontend and DNS. Configure
that frontend to health-check `/readyz` and route the explorer hostname's root and
API paths to this Service. The
[lotus.net explorer status page](https://lotus.net/developers/explorer/) is served
by Cloudflare Pages. Link from that page to the explorer hostname when the
approved frontend is live. Near a rollout or Chronik restart, the page reports
unavailable or stale observations until the index is ready again.

## Observations and error states

The first data response pins the complete screen. Every following detail,
page, witness and wire request carries its opaque snapshot token. Epoch,
generation, chain/profile, anchor and token must agree before rendering.
Navigating cancels earlier requests. A 409 from initial composition or continuation clears pages and retries the whole
screen once; repeated changes require a manual reload. For temporary 503 responses,
read requests retry at most three times within one five-second deadline, including
response-body reads. Retries keep the exact snapshot token and request body;
navigation cancels them. Only GET and the two read-only branch query POST routes
retry. A 409, network failure or other POST is not retried by this request policy.
If the retry budget or deadline expires, the prior observation is retained,
marked stale, and its continuation buttons are disabled. A 404 means
only absence from covered canonical history. Empty work-limited pages keep their
continuation button; no holdings or supply are calculated from a page.

Branch roots are ORed within each set and positions are ANDed on the same
output. Each positional filter is `{"position":"0","roots":["<hex32>"]}`.
All ordered branches and paths are displayed without interpreting hidden
scripts or ownership. Script/witness data is escaped hex, never executed.

## Validation boundaries

Runtime responses have bounded reads and explicit envelope, identity, integer,
coverage and route checks, including full frozen creations, witness table counts,
route identity matching, wire ranges, status anchors/capabilities and cursor limits. Rendering uses DOM text nodes, never HTML insertion.
Tests use clearly synthetic contract fixtures under `tests/`; fixtures are not
served by the dev server and the live adapter has no mock-data fallback.

`npm test` checks identity order, maximum u64/u128 decimal rendering, malformed
responses, snapshot restart/generation mixtures, branch POST/token semantics,
wire bounds, malformed primitive mutations for every route, request cancellation,
malicious field escaping, a real stalled incoming socket deadline, screen navigation
and stale states, bounded 503 retries, cancellation during backoff/body reads,
and preservation of snapshot tokens across retries. Fixture success establishes client behavior only. Actual
native API screen validation remains a separate integration gate and must name
the exact native service revision and observed chain/profile.

## Public testnet origin

Run the VM origin in `--public-testnet` mode. Keep the
`dist/network-profiles.json` copied by `npm run build:public-testnet` in the reviewed release
bundle. Configure its active owner-approved and release-eligible row,
the matching block-one RPC hash, and a loopback Chronik URL. Public mode
rejects runtime registry overrides. The process
requires the canonical explorer Host header and serves only read routes.
Readiness requires Chronik to match the profile, checkpoint and current
authoritative tip. The private `--hosted-review` mode remains available for
testing an exact provisional profile.
