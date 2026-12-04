# Vase Server

Vase Server provides a hardened, self-authenticating `@handle -> payment_code`
directory API for Vase wallets. HTTP routing uses Go's standard `net/http`
package, and persistence uses an abstract `storage.HandleStore` interface with
both PostgreSQL (`pgx/v5`) and in-memory backends.

Unauthenticated location (`Longitude`/`Latitude`) and legacy `/userinfo` PII
collection have been purged. No location coordinates, phone numbers, or E.164
hashes are stored.

## API

### `GET /healthz`
Returns `200 OK` with `{"status":"ok"}`. Exempt from rate limiting.

### `PUT /v1/handles/{handle}`
Registers or updates a Vase-key-signed `@handle` record.

Request body (strict JSON, max `4096` bytes):
```json
{
  "handle": "alice",
  "payment_code": "PM8T...",
  "pubkey_hex": "02...",
  "seq": 1,
  "timestamp": 1733300000,
  "signature_hex": "..."
}
```

Validation & security rules:
- **Handle format:** `^[a-z0-9][a-z0-9_-]{1,22}[a-z0-9]$` (3–24 lowercase chars) and not in the reserved blocklist (`admin`, `support`, `security`, `vase`, `lotus`, `givelotus`, `official`, `system`, `root`, `help`, `citizens`, `explorer`, `rapture`, `frank`, `wallet`).
- **Signature verification:** `signature_hex` (64-byte compact `r||s` or DER-encoded secp256k1 ECDSA) must verify under the 33-byte compressed secp256k1 `pubkey_hex` over `SHA256` of the canonical domain-separated message:
  ```
  vase-handle/1\n<handle>\n<payment_code>\n<seq>\n<timestamp>
  ```
- **Ownership & anti-replay:** If `handle` already exists, `pubkey_hex` must match the existing owner (`403 Forbidden` otherwise) and `seq` must be strictly greater than the stored `seq` (`409 Conflict` otherwise).
- **Clock skew:** `timestamp` (Unix seconds) must be within `±5m` of server time.
- **Rate limiting:** Per-IP token-bucket rate limiter (`429 Too Many Requests` with `Retry-After`).

### `GET /v1/handles/{handle}`
Returns the stored signed `HandleRecord` JSON so clients can verify the
secp256k1 signature locally without trusting the server.

## Development & Verification

```sh
GOTOOLCHAIN=local go mod tidy
GOTOOLCHAIN=local go test -v -race -count=1 ./...
GOTOOLCHAIN=local go vet ./...
GOTOOLCHAIN=local go build -o /tmp/vase-server .
GOTOOLCHAIN=local go build -o /tmp/vase-migrate ./migrate
```

Set `STORAGE_BACKEND=memory` for local ephemeral testing without PostgreSQL, or
configure `DB_STRING` and run `go run ./migrate` for PostgreSQL persistence.
