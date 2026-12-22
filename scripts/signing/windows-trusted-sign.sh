#!/usr/bin/env bash
# Sign Windows .exe/.msi binaries on Linux (or macOS) via jsign + Azure Trusted Signing.
#
# Compatible with:
#   - Tauri bundle.windows.signCommand (pass "%1" as the target path)
#   - NSIS installer .exe signing
#   - Lotus GPU Miner Windows binaries (lotus-miner-cli.exe, lotus-miner-gui.exe)
#
# Required environment variables:
#   AZURE_TENANT_ID
#   AZURE_CLIENT_ID
#   AZURE_CLIENT_SECRET
#   AZURE_TRUSTED_SIGNING_ENDPOINT   (e.g. https://eus.codesigning.azure.net or eus.codesigning.azure.net)
#   AZURE_TRUSTED_SIGNING_ACCOUNT
#   AZURE_TRUSTED_SIGNING_PROFILE
#
# Optional environment variables:
#   WINDOWS_SIGN_TSA_URL             (default: http://timestamp.acs.microsoft.com)
#   WINDOWS_SIGN_ALG                 (default: SHA-256)
#   JSIGN_BIN                        (default: jsign)
#   JSIGN_JAR                        (if set and JSIGN_BIN is not found, invokes java -jar "$JSIGN_JAR")

set -euo pipefail
umask 077

usage() {
    cat <<'EOF'
Usage:
  windows-trusted-sign.sh [--dry-run] <file.exe> [file2.exe ...]

Options:
  --dry-run    Validate required Azure Trusted Signing env vars and print the
               planned jsign invocation without fetching a token or signing.
  -h, --help   Show this help message.
EOF
}

DRY_RUN=0
TARGETS=()

while [[ $# -gt 0 ]]; do
    case "$1" in
        --dry-run)
            DRY_RUN=1
            shift
            ;;
        -h|--help)
            usage
            exit 0
            ;;
        --)
            shift
            while [[ $# -gt 0 ]]; do
                TARGETS+=("$1")
                shift
            done
            ;;
        -*)
            echo "Unknown option: $1" >&2
            usage >&2
            exit 2
            ;;
        *)
            TARGETS+=("$1")
            shift
            ;;
    esac
done

if [[ ${#TARGETS[@]} -eq 0 ]]; then
    echo "Missing target file(s) to sign." >&2
    usage >&2
    exit 2
fi

required_vars=(
    AZURE_TENANT_ID
    AZURE_CLIENT_ID
    AZURE_CLIENT_SECRET
    AZURE_TRUSTED_SIGNING_ENDPOINT
    AZURE_TRUSTED_SIGNING_ACCOUNT
    AZURE_TRUSTED_SIGNING_PROFILE
)

missing_vars=()
for var in "${required_vars[@]}"; do
    if [[ -z "${!var:-}" ]]; then
        missing_vars+=("$var")
    fi
done

if [[ ${#missing_vars[@]} -gt 0 ]]; then
    echo "Missing required Azure Trusted Signing environment variables:" >&2
    for var in "${missing_vars[@]}"; do
        printf '  - %s\n' "$var" >&2
    done
    exit 2
fi

if [[ "$DRY_RUN" -eq 0 ]]; then
    for target in "${TARGETS[@]}"; do
        if [[ ! -f "$target" ]]; then
            echo "Target file not found: $target" >&2
            exit 2
        fi
    done
fi

# Strip protocol and trailing slash so jsign receives the endpoint hostname.
ENDPOINT_HOST="${AZURE_TRUSTED_SIGNING_ENDPOINT#https://}"
ENDPOINT_HOST="${ENDPOINT_HOST#http://}"
ENDPOINT_HOST="${ENDPOINT_HOST%/}"
ALIAS="${AZURE_TRUSTED_SIGNING_ACCOUNT}/${AZURE_TRUSTED_SIGNING_PROFILE}"
TSA_URL="${WINDOWS_SIGN_TSA_URL:-http://timestamp.acs.microsoft.com}"
DIGEST_ALG="${WINDOWS_SIGN_ALG:-SHA-256}"

JSIGN_CMD=()
if [[ -n "${JSIGN_BIN:-}" ]]; then
    JSIGN_CMD=("$JSIGN_BIN")
elif command -v jsign >/dev/null 2>&1; then
    JSIGN_CMD=("jsign")
elif [[ -n "${JSIGN_JAR:-}" ]]; then
    JSIGN_CMD=("java" "-jar" "$JSIGN_JAR")
elif [[ "$DRY_RUN" -eq 1 ]]; then
    JSIGN_CMD=("jsign")
else
    echo "jsign not found in PATH and JSIGN_JAR is unset." >&2
    exit 2
fi

if [[ "$DRY_RUN" -eq 1 ]]; then
    printf '[dry-run] acquire Azure Entra ID OAuth2 token for tenant %s (scope https://codesigning.azure.net/.default)\n' \
        "$AZURE_TENANT_ID"
    for target in "${TARGETS[@]}"; do
        printf '[dry-run]'
        printf ' %q' "${JSIGN_CMD[@]}" \
            --storetype TRUSTEDSIGNING \
            --keystore "$ENDPOINT_HOST" \
            --storepass "<azure-oauth2-token>" \
            --alias "$ALIAS" \
            --tsaurl "$TSA_URL" \
            --alg "$DIGEST_ALG" \
            "$target"
        printf '\n'
    done
    exit 0
fi

command -v curl >/dev/null 2>&1 || { echo "Missing required command: curl" >&2; exit 2; }
command -v python3 >/dev/null 2>&1 || { echo "Missing required command: python3" >&2; exit 2; }

TOKEN_URL="https://login.microsoftonline.com/${AZURE_TENANT_ID}/oauth2/v2.0/token"
TOKEN_JSON="$(
    curl --fail --silent --show-error --retry 3 --proto '=https' \
        -X POST "$TOKEN_URL" \
        -H 'Content-Type: application/x-www-form-urlencoded' \
        --data-urlencode 'grant_type=client_credentials' \
        --data-urlencode "client_id=${AZURE_CLIENT_ID}" \
        --data-urlencode "client_secret=${AZURE_CLIENT_SECRET}" \
        --data-urlencode 'scope=https://codesigning.azure.net/.default'
)"

ACCESS_TOKEN="$(
    python3 -c 'import json, sys; tok = json.load(sys.stdin).get("access_token", ""); assert tok, "empty access_token"; print(tok)' \
        <<<"$TOKEN_JSON"
)"
unset TOKEN_JSON

for target in "${TARGETS[@]}"; do
    "${JSIGN_CMD[@]}" \
        --storetype TRUSTEDSIGNING \
        --keystore "$ENDPOINT_HOST" \
        --storepass "$ACCESS_TOKEN" \
        --alias "$ALIAS" \
        --tsaurl "$TSA_URL" \
        --alg "$DIGEST_ALG" \
        "$target"
done
unset ACCESS_TOKEN
