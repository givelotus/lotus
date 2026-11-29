# Citizens backend in Go

This service is the start of the Citizens backend rewrite. It uses Go's HTTP
server and PostgreSQL via pgx. The Nuxt client still uses the existing private
pilot. The Go service currently exposes liveness and database readiness.

## Run locally

Supply a PostgreSQL connection string as `DATABASE_URL` and run `go run .`.
The server listens on `127.0.0.1:8080` by default. Set
`LOTUS_CITIZENS_LISTEN` to override it. `GET /healthz` checks the HTTP
process. `GET /readyz` returns 204 when PostgreSQL responds and 503 when it
is unavailable. Neither route is cached. Keep deployment values and
credentials in the private infrastructure repository or secret store.

## Container

Build with this directory as the context. The image runs as a non-root
UID and listens on port 8080. Inject `DATABASE_URL` at runtime. Use
`/healthz` for liveness and `/readyz` for readiness.

```sh
docker buildx build --platform linux/amd64 --load -t citizens-go:local .
```

## Replacement order

1. Port email verification, sign-in, session revocation, and password
   recovery. Select the auth implementation before defining its schema or
   importing pilot accounts. Keep the same-origin API and replay the
   existing signup and recovery browser tests against the new service.
2. Port Lotus Updates preferences with versioned SQL migrations. Test
   default opt-out, restart persistence, and retries that preserve the
   member's latest choice. Keep transactional mail and newsletter
   permissions separate.
3. Port member features individually, with explicit staging gates for
   sponsorships, meetup and trade data, and testnet wallet operations.
4. Provision PostgreSQL through the private infrastructure plan. Verify
   backups and a restore before routing the Nuxt client to the new API.
   Preserve the SQLite pilot and its backups during qualification. If
   pilot accounts need to move, test the import or re-verification flow
   before any cutover.
