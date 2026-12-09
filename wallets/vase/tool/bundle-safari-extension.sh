#!/usr/bin/env bash
set -euo pipefail

# Builds the Vase Safari Web Extension from wallets/vase-web with mining
# strictly disabled (VITE_VASE_ENABLE_MINING=0), verifies zero mining code
# in the resulting bundle, and copies the extension assets into
# wallets/vase/vase-client/ios/VaseSafariExtension/Resources/.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../../.." && pwd)"
VASE_WEB_DIR="${REPO_ROOT}/wallets/vase-web"
TARGET_RESOURCES_DIR="${REPO_ROOT}/wallets/vase/vase-client/ios/VaseSafariExtension/Resources"

SKIP_SDK_PREPARE=0
for arg in "$@"; do
    case "$arg" in
        --skip-sdk-prepare)
            SKIP_SDK_PREPARE=1
            ;;
        -h|--help)
            cat <<'EOF'
Usage: wallets/vase/tool/bundle-safari-extension.sh [--skip-sdk-prepare]

Builds wallets/vase-web's Safari Web Extension with VITE_VASE_ENABLE_MINING=0,
verifies zero mining code in the output, and copies the built assets into
wallets/vase/vase-client/ios/VaseSafariExtension/Resources/.
EOF
            exit 0
            ;;
        *)
            printf 'Unknown argument: %s\n' "$arg" >&2
            exit 2
            ;;
    esac
done

for bin in node npm unzip grep find; do
    command -v "$bin" >/dev/null 2>&1 || {
        printf 'Missing required tool: %s\n' "$bin" >&2
        exit 2
    }
done

if [[ ! -d "${VASE_WEB_DIR}" || ! -f "${VASE_WEB_DIR}/scripts/package-extensions.mjs" ]]; then
    printf 'Expected wallets/vase-web extension packager at %s/scripts/package-extensions.mjs\n' "${VASE_WEB_DIR}" >&2
    exit 2
fi

WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/vase-safari-ext.XXXXXXXX")"
trap 'rm -rf "${WORK_DIR}"' EXIT

export VITE_VASE_ENABLE_MINING=0
export VASE_LIVE_OUT_DIR="${WORK_DIR}/dist-safari"
mkdir -p "${VASE_LIVE_OUT_DIR}"

printf 'Building Vase Safari Web Extension (VITE_VASE_ENABLE_MINING=0)...\n'
(
    cd "${VASE_WEB_DIR}"
    if [[ "${SKIP_SDK_PREPARE}" -eq 0 ]]; then
        npm run sdk:prepare -- --live
    fi
    VITE_VASE_ENABLE_MINING=0 VASE_LIVE_OUT_DIR="${VASE_LIVE_OUT_DIR}" \
        node scripts/package-extensions.mjs
)

SAFARI_ZIP="${VASE_LIVE_OUT_DIR}/downloads/vase-safari.zip"
if [[ ! -s "${SAFARI_ZIP}" ]]; then
    printf 'Expected Safari extension archive at %s\n' "${SAFARI_ZIP}" >&2
    exit 1
fi

STAGING_DIR="${WORK_DIR}/extracted"
mkdir -p "${STAGING_DIR}"
unzip -q "${SAFARI_ZIP}" -d "${STAGING_DIR}"

# Verify required Safari Web Extension entry files exist.
for required in manifest.json background.js content.js popup.html index.html; do
    if [[ ! -s "${STAGING_DIR}/${required}" ]]; then
        printf 'Missing expected Safari extension asset: %s\n' "${required}" >&2
        exit 1
    fi
done

# Fail closed if any mining shader or mining code pattern is present.
if find "${STAGING_DIR}" -type f -name '*.wgsl' | grep -q .; then
    echo 'FAIL: Safari extension bundle contains forbidden .wgsl mining shader files.' >&2
    exit 1
fi

FORBIDDEN_PATTERNS=(
    'BrowserPoolMiner'
    '/mining/pool'
    'blake3.wgsl'
    'Direct browser mining'
)
for pattern in "${FORBIDDEN_PATTERNS[@]}"; do
    if grep -rnF --include='*.js' --include='*.mjs' --include='*.html' --include='*.css' --include='*.json' \
        -- "${pattern}" "${STAGING_DIR}" >/dev/null 2>&1; then
        printf 'FAIL: Safari extension bundle contains forbidden mining pattern: %s\n' "${pattern}" >&2
        exit 1
    fi
done

mkdir -p "${TARGET_RESOURCES_DIR}"
find "${TARGET_RESOURCES_DIR}" -mindepth 1 ! -name '.gitkeep' -exec rm -rf {} +
cp -R "${STAGING_DIR}/." "${TARGET_RESOURCES_DIR}/"

FILE_COUNT="$(find "${TARGET_RESOURCES_DIR}" -type f ! -name '.gitkeep' | wc -l | tr -d ' ')"
printf 'Bundled %s Safari Web Extension files into %s (verified 0 mining code).\n' \
    "${FILE_COUNT}" "${TARGET_RESOURCES_DIR}"
