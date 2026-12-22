#!/usr/bin/env bash
# Reusable macOS signing, notarization, and Mac App Store packaging script.
#
# Supports:
#   --mode direct : Developer ID Application hardened-runtime signing +
#                   xcrun notarytool submit --wait + xcrun stapler staple.
#   --mode store  : 3rd Party Mac Developer Application + Installer signing +
#                   embedded provisioning profile + productbuild .pkg output.
#   --dry-run     : Validate arguments, required env vars, and print the
#                   ephemeral keychain + signing lifecycle without calling live
#                   Apple signing/notarization tools.
#
# Ephemeral keychain security:
#   When APPLE_CERT_P12_BASE64 is provided, a per-build temporary keychain is
#   created under a 0700 mktemp directory, unlocked with a random password,
#   granted partition-list access for codesign/productbuild, and ALWAYS deleted
#   along with all decoded credentials in a trap EXIT handler.

set -euo pipefail
umask 077

usage() {
    cat <<'EOF'
Usage:
  macos-sign-and-notarize.sh --mode <direct|store> --target <path> [options]

Options:
  --mode <direct|store>         Signing/packaging mode (required).
  --target <path>               Target .app, .dmg, or Mach-O binary (required).
  --output-pkg <path>           Output .pkg path (required for --mode store).
  --entitlements <path>         Optional entitlements plist for codesign.
  --identity <name>             Override signing identity env var.
  --installer-identity <name>   Override Mac App Store installer identity env var.
  --provisioning-profile <path> Override APPLE_PROVISIONING_PROFILE_BASE64 with a file path.
  --skip-notarize               In direct mode, sign and verify without notarytool/stapler.
  --dry-run                     Validate inputs/env and print planned commands without executing.
  -h, --help                    Show this help message.

Environment variables (direct mode):
  APPLE_DEVELOPER_ID_APPLICATION   Developer ID Application identity (unless --identity set)
  APPLE_API_KEY_ID                 App Store Connect API Key ID (unless --skip-notarize)
  APPLE_API_ISSUER_ID              App Store Connect Issuer UUID (unless --skip-notarize)
  APPLE_API_KEY_P8_BASE64          Base64-encoded .p8 private key (or APPLE_API_KEY_PATH)
  APPLE_CERT_P12_BASE64            Optional base64-encoded .p12 certificate for ephemeral keychain
  APPLE_CERT_P12_PASSWORD          Password for APPLE_CERT_P12_BASE64 (required if p12 is set)

Environment variables (store mode):
  APPLE_MAC_APP_STORE_APP_IDENTITY       3rd Party Mac Developer Application identity
  APPLE_MAC_APP_STORE_INSTALLER_IDENTITY 3rd Party Mac Developer Installer identity
  APPLE_PROVISIONING_PROFILE_BASE64      Base64-encoded .provisionprofile (unless --provisioning-profile)
  APPLE_CERT_P12_BASE64                  Optional base64-encoded app cert .p12
  APPLE_CERT_P12_PASSWORD                Password for APPLE_CERT_P12_BASE64
  APPLE_INSTALLER_CERT_P12_BASE64        Optional base64-encoded installer cert .p12
  APPLE_INSTALLER_CERT_P12_PASSWORD      Password for APPLE_INSTALLER_CERT_P12_BASE64
EOF
}

MODE=""
TARGET=""
OUTPUT_PKG=""
ENTITLEMENTS=""
IDENTITY=""
INSTALLER_IDENTITY=""
PROVISIONING_PROFILE_PATH=""
SKIP_NOTARIZE=0
DRY_RUN=0

while [[ $# -gt 0 ]]; do
    case "$1" in
        --mode)
            [[ $# -ge 2 ]] || { echo "Missing value for --mode" >&2; exit 2; }
            MODE="$2"
            shift 2
            ;;
        --target)
            [[ $# -ge 2 ]] || { echo "Missing value for --target" >&2; exit 2; }
            TARGET="$2"
            shift 2
            ;;
        --output-pkg)
            [[ $# -ge 2 ]] || { echo "Missing value for --output-pkg" >&2; exit 2; }
            OUTPUT_PKG="$2"
            shift 2
            ;;
        --entitlements)
            [[ $# -ge 2 ]] || { echo "Missing value for --entitlements" >&2; exit 2; }
            ENTITLEMENTS="$2"
            shift 2
            ;;
        --identity)
            [[ $# -ge 2 ]] || { echo "Missing value for --identity" >&2; exit 2; }
            IDENTITY="$2"
            shift 2
            ;;
        --installer-identity)
            [[ $# -ge 2 ]] || { echo "Missing value for --installer-identity" >&2; exit 2; }
            INSTALLER_IDENTITY="$2"
            shift 2
            ;;
        --provisioning-profile)
            [[ $# -ge 2 ]] || { echo "Missing value for --provisioning-profile" >&2; exit 2; }
            PROVISIONING_PROFILE_PATH="$2"
            shift 2
            ;;
        --skip-notarize)
            SKIP_NOTARIZE=1
            shift
            ;;
        --dry-run)
            DRY_RUN=1
            shift
            ;;
        -h|--help)
            usage
            exit 0
            ;;
        *)
            echo "Unknown argument: $1" >&2
            usage >&2
            exit 2
            ;;
    esac
done

if [[ "$MODE" != "direct" && "$MODE" != "store" ]]; then
    echo "Invalid or missing --mode: '${MODE}' (expected 'direct' or 'store')" >&2
    exit 2
fi

if [[ -z "$TARGET" ]]; then
    echo "Missing required --target <path>" >&2
    exit 2
fi

if [[ "$DRY_RUN" -eq 0 && ! -e "$TARGET" ]]; then
    echo "Target path does not exist: $TARGET" >&2
    exit 2
fi

if [[ -n "$ENTITLEMENTS" && "$DRY_RUN" -eq 0 && ! -f "$ENTITLEMENTS" ]]; then
    echo "Entitlements file not found: $ENTITLEMENTS" >&2
    exit 2
fi

# Resolve identities and validate required environment variables (fail closed).
missing_vars=()

if [[ "$MODE" == "direct" ]]; then
    IDENTITY="${IDENTITY:-${APPLE_DEVELOPER_ID_APPLICATION:-}}"
    [[ -n "$IDENTITY" ]] || missing_vars+=("APPLE_DEVELOPER_ID_APPLICATION (or --identity)")
    if [[ "$SKIP_NOTARIZE" -eq 0 ]]; then
        [[ -n "${APPLE_API_KEY_ID:-}" ]] || missing_vars+=("APPLE_API_KEY_ID")
        [[ -n "${APPLE_API_ISSUER_ID:-}" ]] || missing_vars+=("APPLE_API_ISSUER_ID")
        if [[ -z "${APPLE_API_KEY_P8_BASE64:-}" && -z "${APPLE_API_KEY_PATH:-}" ]]; then
            missing_vars+=("APPLE_API_KEY_P8_BASE64 (or APPLE_API_KEY_PATH)")
        fi
    fi
else
    if [[ -z "$OUTPUT_PKG" ]]; then
        echo "Missing required --output-pkg <path> for --mode store" >&2
        exit 2
    fi
    IDENTITY="${IDENTITY:-${APPLE_MAC_APP_STORE_APP_IDENTITY:-}}"
    INSTALLER_IDENTITY="${INSTALLER_IDENTITY:-${APPLE_MAC_APP_STORE_INSTALLER_IDENTITY:-}}"
    [[ -n "$IDENTITY" ]] || missing_vars+=("APPLE_MAC_APP_STORE_APP_IDENTITY (or --identity)")
    [[ -n "$INSTALLER_IDENTITY" ]] || missing_vars+=("APPLE_MAC_APP_STORE_INSTALLER_IDENTITY (or --installer-identity)")
    if [[ -z "$PROVISIONING_PROFILE_PATH" && -z "${APPLE_PROVISIONING_PROFILE_BASE64:-}" ]]; then
        missing_vars+=("APPLE_PROVISIONING_PROFILE_BASE64 (or --provisioning-profile)")
    fi
fi

if [[ -n "${APPLE_CERT_P12_BASE64:-}" && -z "${APPLE_CERT_P12_PASSWORD:-}" ]]; then
    missing_vars+=("APPLE_CERT_P12_PASSWORD")
fi
if [[ -n "${APPLE_INSTALLER_CERT_P12_BASE64:-}" && -z "${APPLE_INSTALLER_CERT_P12_PASSWORD:-}" ]]; then
    missing_vars+=("APPLE_INSTALLER_CERT_P12_PASSWORD")
fi

if [[ ${#missing_vars[@]} -gt 0 ]]; then
    printf 'Missing required signing environment variables for --mode %s:\n' "$MODE" >&2
    for var in "${missing_vars[@]}"; do
        printf '  - %s\n' "$var" >&2
    done
    exit 2
fi

# Ephemeral workspace and keychain cleanup handler.
WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/lotus-macos-sign.XXXXXX")"
KEYCHAIN_PATH=""
KEYCHAIN_CREATED=0
CLEANED_UP=0
PRIOR_KEYCHAINS=()

capture_prior_keychains() {
    PRIOR_KEYCHAINS=()
    local line
    local has_login=0
    local login_kc="${HOME}/Library/Keychains/login.keychain-db"
    while IFS= read -r line; do
        [[ -z "$line" ]] && continue
        case "$line" in
            */miner-signing.keychain-db|*/build-signing.keychain-db) continue ;;
        esac
        [[ "$line" == "$login_kc" ]] && has_login=1
        PRIOR_KEYCHAINS+=("$line")
    done < <(security list-keychains -d user | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' -e 's/^"//' -e 's/"$//')

    # Always preserve the user's login.keychain-db if it exists on disk so Safari
    # WebCrypto and other macOS apps can never lose access to the login keychain.
    if [[ "$has_login" -eq 0 && -f "$login_kc" ]]; then
        PRIOR_KEYCHAINS+=("$login_kc")
    fi
}

cleanup() {
    local rc=$?
    if [[ "$CLEANED_UP" -eq 1 ]]; then
        return "$rc"
    fi
    CLEANED_UP=1
    if [[ "$KEYCHAIN_CREATED" -eq 1 && -n "$KEYCHAIN_PATH" ]]; then
        if [[ "$DRY_RUN" -eq 1 ]]; then
            printf '[dry-run] security delete-keychain %q\n' "$KEYCHAIN_PATH"
        else
            if [[ ${#PRIOR_KEYCHAINS[@]} -gt 0 ]]; then
                security list-keychains -d user -s "${PRIOR_KEYCHAINS[@]}" >/dev/null 2>&1 || true
            elif [[ -f "${HOME}/Library/Keychains/login.keychain-db" ]]; then
                security list-keychains -d user -s "${HOME}/Library/Keychains/login.keychain-db" >/dev/null 2>&1 || true
            fi
            security delete-keychain "$KEYCHAIN_PATH" >/dev/null 2>&1 || true
        fi
    fi
    if [[ -n "$WORK_DIR" && -d "$WORK_DIR" ]]; then
        rm -rf -- "$WORK_DIR"
    fi
    return "$rc"
}
trap cleanup EXIT
trap 'cleanup; exit 130' INT
trap 'cleanup; exit 143' TERM

decode_b64() {
    local b64_value="$1"
    local dest="$2"
    python3 -c '
import base64, os, sys
dest = sys.argv[1]
raw = base64.b64decode(sys.stdin.read().strip())
fd = os.open(dest, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
try:
    os.write(fd, raw)
finally:
    os.close(fd)
' "$dest" <<<"$b64_value"
}

run_cmd() {
    if [[ "$DRY_RUN" -eq 1 ]]; then
        printf '[dry-run]'
        printf ' %q' "$@"
        printf '\n'
    else
        "$@"
    fi
}

setup_ephemeral_keychain() {
    if [[ -z "${APPLE_CERT_P12_BASE64:-}" && -z "${APPLE_INSTALLER_CERT_P12_BASE64:-}" ]]; then
        return 0
    fi

    KEYCHAIN_PATH="${WORK_DIR}/build-signing.keychain-db"
    local kc_pass
    if [[ "$DRY_RUN" -eq 1 ]]; then
        kc_pass="<ephemeral-random-password>"
    else
        kc_pass="$(openssl rand -hex 24)"
        capture_prior_keychains
    fi

    KEYCHAIN_CREATED=1
    if [[ "$DRY_RUN" -eq 1 ]]; then
        printf '[dry-run] security create-keychain -p <redacted> %q\n' "$KEYCHAIN_PATH"
        printf '[dry-run] security set-keychain-settings -lut 21600 %q\n' "$KEYCHAIN_PATH"
        printf '[dry-run] security unlock-keychain -p <redacted> %q\n' "$KEYCHAIN_PATH"
        printf '[dry-run] security list-keychains -d user -s %q <existing-keychains>\n' "$KEYCHAIN_PATH"
        if [[ -n "${APPLE_CERT_P12_BASE64:-}" ]]; then
            printf '[dry-run] security import %q -k %q -P <redacted> -T /usr/bin/codesign -T /usr/bin/productbuild -T /usr/bin/security\n' \
                "${WORK_DIR}/app-cert.p12" "$KEYCHAIN_PATH"
        fi
        if [[ -n "${APPLE_INSTALLER_CERT_P12_BASE64:-}" ]]; then
            printf '[dry-run] security import %q -k %q -P <redacted> -T /usr/bin/codesign -T /usr/bin/productbuild -T /usr/bin/security\n' \
                "${WORK_DIR}/installer-cert.p12" "$KEYCHAIN_PATH"
        fi
        printf '[dry-run] security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k <redacted> %q\n' "$KEYCHAIN_PATH"
        return 0
    fi

    security create-keychain -p "$kc_pass" "$KEYCHAIN_PATH"
    security set-keychain-settings -lut 21600 "$KEYCHAIN_PATH"
    security unlock-keychain -p "$kc_pass" "$KEYCHAIN_PATH"
    security list-keychains -d user -s "$KEYCHAIN_PATH" ${PRIOR_KEYCHAINS[@]+"${PRIOR_KEYCHAINS[@]}"}

    # Ensure Apple Developer ID G2 intermediate CA is present in the ephemeral keychain
    # so codesign can build the full chain even on headless CI runners.
    local g2_cer="${WORK_DIR}/DeveloperIDG2CA.cer"
    if curl -fsSL "https://www.apple.com/certificateauthority/DeveloperIDG2CA.cer" -o "$g2_cer"; then
        security import "$g2_cer" -k "$KEYCHAIN_PATH" -A >/dev/null 2>&1 || true
    fi

    if [[ -n "${APPLE_CERT_P12_BASE64:-}" ]]; then
        local app_p12="${WORK_DIR}/app-cert.p12"
        decode_b64 "$APPLE_CERT_P12_BASE64" "$app_p12"
        security import "$app_p12" -k "$KEYCHAIN_PATH" -P "$APPLE_CERT_P12_PASSWORD" \
            -A -T /usr/bin/codesign -T /usr/bin/productbuild -T /usr/bin/security >/dev/null
    fi
    if [[ -n "${APPLE_INSTALLER_CERT_P12_BASE64:-}" ]]; then
        local inst_p12="${WORK_DIR}/installer-cert.p12"
        decode_b64 "$APPLE_INSTALLER_CERT_P12_BASE64" "$inst_p12"
        security import "$inst_p12" -k "$KEYCHAIN_PATH" -P "$APPLE_INSTALLER_CERT_P12_PASSWORD" \
            -A -T /usr/bin/codesign -T /usr/bin/productbuild -T /usr/bin/security >/dev/null
    fi

    security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$kc_pass" "$KEYCHAIN_PATH" >/dev/null
}

codesign_item() {
    local item="$1"
    local with_entitlements="$2"
    local cmd=(codesign --force --timestamp --sign "$IDENTITY")
    if [[ "$MODE" == "direct" ]]; then
        cmd+=(--options runtime)
    fi
    if [[ -n "$KEYCHAIN_PATH" ]]; then
        cmd+=(--keychain "$KEYCHAIN_PATH")
    fi
    if [[ "$with_entitlements" == "1" && -n "$ENTITLEMENTS" ]]; then
        cmd+=(--entitlements "$ENTITLEMENTS")
    fi
    cmd+=("$item")
    run_cmd "${cmd[@]}"
}

sign_bundle_inner_first() {
    local bundle="$1"
    if [[ "$DRY_RUN" -eq 0 && -d "$bundle/Contents" ]]; then
        # Sign embedded frameworks, dylibs, helpers, and inner executables before the outer bundle.
        while IFS= read -r -d '' inner; do
            codesign_item "$inner" 0
        done < <(
            find "$bundle/Contents" \
                \( -name '*.dylib' -o -name '*.so' -o -name '*.framework' -o -name '*.app' -o -name '*.xpc' \) \
                -print0 2>/dev/null || true
        )
        if [[ -d "$bundle/Contents/MacOS" ]]; then
            while IFS= read -r -d '' bin; do
                codesign_item "$bin" 0
            done < <(find "$bundle/Contents/MacOS" -maxdepth 1 -type f -print0 2>/dev/null || true)
        fi
    fi
    codesign_item "$bundle" 1
    run_cmd codesign --verify --strict --deep "$bundle"
}

setup_ephemeral_keychain

if [[ "$MODE" == "direct" ]]; then
    if [[ "$TARGET" == *.app ]]; then
        sign_bundle_inner_first "$TARGET"
    else
        codesign_item "$TARGET" 1
        run_cmd codesign --verify --strict "$TARGET"
    fi

    if [[ "$SKIP_NOTARIZE" -eq 0 ]]; then
        KEY_FILE=""
        if [[ -n "${APPLE_API_KEY_P8_BASE64:-}" ]]; then
            KEY_FILE="${WORK_DIR}/AuthKey_${APPLE_API_KEY_ID}.p8"
            if [[ "$DRY_RUN" -eq 0 ]]; then
                decode_b64 "$APPLE_API_KEY_P8_BASE64" "$KEY_FILE"
            fi
        else
            KEY_FILE="$APPLE_API_KEY_PATH"
            if [[ "$DRY_RUN" -eq 0 && ! -f "$KEY_FILE" ]]; then
                echo "APPLE_API_KEY_PATH not found: $KEY_FILE" >&2
                exit 2
            fi
        fi

        SUBMIT_PATH="$TARGET"
        if [[ "$TARGET" == *.app ]]; then
            SUBMIT_PATH="${WORK_DIR}/$(basename "$TARGET" .app)-notary.zip"
            run_cmd ditto -c -k --keepParent "$TARGET" "$SUBMIT_PATH"
        elif [[ "$TARGET" != *.dmg && "$TARGET" != *.pkg && "$TARGET" != *.zip ]]; then
            SUBMIT_PATH="${WORK_DIR}/$(basename "$TARGET")-notary.zip"
            run_cmd ditto -c -k --keepParent "$TARGET" "$SUBMIT_PATH"
        fi

        run_cmd xcrun notarytool submit "$SUBMIT_PATH" \
            --key "$KEY_FILE" \
            --key-id "$APPLE_API_KEY_ID" \
            --issuer "$APPLE_API_ISSUER_ID" \
            --wait

        if [[ "$TARGET" == *.app || "$TARGET" == *.dmg || "$TARGET" == *.pkg ]]; then
            run_cmd xcrun stapler staple "$TARGET"
        else
            echo "Note: standalone binary notarized; stapler only applies to .app/.dmg/.pkg."
        fi
    fi
else
    # Mac App Store (--mode store)
    if [[ "$TARGET" != *.app ]]; then
        echo "--mode store requires a .app bundle target, got: $TARGET" >&2
        exit 2
    fi

    EMBEDDED_PROFILE="${TARGET}/Contents/embedded.provisionprofile"
    if [[ "$DRY_RUN" -eq 1 ]]; then
        printf '[dry-run] embed provisioning profile -> %q\n' "$EMBEDDED_PROFILE"
    elif [[ -n "$PROVISIONING_PROFILE_PATH" ]]; then
        cp "$PROVISIONING_PROFILE_PATH" "$EMBEDDED_PROFILE"
    else
        decode_b64 "$APPLE_PROVISIONING_PROFILE_BASE64" "$EMBEDDED_PROFILE"
    fi

    sign_bundle_inner_first "$TARGET"

    pb_cmd=(productbuild --component "$TARGET" /Applications --sign "$INSTALLER_IDENTITY")
    if [[ -n "$KEYCHAIN_PATH" ]]; then
        pb_cmd+=(--keychain "$KEYCHAIN_PATH")
    fi
    pb_cmd+=("$OUTPUT_PKG")
    run_cmd "${pb_cmd[@]}"
    run_cmd pkgutil --check-signature "$OUTPUT_PKG"
fi
