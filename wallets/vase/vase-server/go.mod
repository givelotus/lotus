module vase.lotus.net/server

go 1.26.0

require (
	github.com/coder/websocket v1.8.16
	github.com/decred/dcrd/dcrec/secp256k1/v4 v4.4.1
	github.com/givelotus/lotus/sdk/go v0.0.0
	github.com/jackc/pgx/v5 v5.11.0
	github.com/joho/godotenv v1.5.1
	google.golang.org/protobuf v1.36.12
)

require (
	github.com/jackc/pgpassfile v1.0.0 // indirect
	github.com/jackc/pgservicefile v0.0.0-20240606120523-5a60cdf6a761 // indirect
	github.com/jackc/puddle/v2 v2.2.3 // indirect
	github.com/klauspost/cpuid/v2 v2.0.9 // indirect
	golang.org/x/sync v0.24.0 // indirect
	golang.org/x/text v0.43.0 // indirect
	lukechampine.com/blake3 v1.5.3 // indirect
)

replace github.com/givelotus/lotus/sdk/go => ../../../sdk/go
