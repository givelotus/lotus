#!/usr/bin/env python3
"""Check the public FairClassifieds OIDC contract for a Lotus issuer."""

import argparse
import base64
import binascii
import json
import sys
from urllib.error import URLError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, build_opener


class RejectRedirects(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def require(condition, message):
    if not condition:
        raise ValueError(message)


def require_https(url):
    require(isinstance(url, str), "expected an HTTPS URL")
    parsed = urlsplit(url)
    require(
        parsed.scheme == "https" and parsed.hostname and not parsed.netloc.endswith(":")
        and parsed.username is None and parsed.password is None and not parsed.fragment,
        "expected an absolute HTTPS URL without credentials or a fragment",
    )
    return parsed


def fetch_json(url):
    require_https(url)
    with build_opener(RejectRedirects()).open(url, timeout=10) as response:
        data = json.load(response)
    require(isinstance(data, dict), "expected a JSON object")
    return data


def decode_uint(value):
    require(isinstance(value, str) and value, "invalid RSA public key parameter")
    raw = base64.b64decode(value + "=" * (-len(value) % 4), altchars=b"-_", validate=True)
    return int.from_bytes(raw, "big")


def check(issuer, fetch=fetch_json):
    parts = require_https(issuer)
    require(not (parts.path or parts.query), "expected an issuer origin without a trailing slash")
    metadata = fetch(issuer + "/.well-known/openid-configuration")
    require(metadata.get("issuer") == issuer, "discovery issuer does not exactly match the configured issuer")

    for name in ("authorization_endpoint", "token_endpoint", "userinfo_endpoint", "jwks_uri"):
        try:
            require_https(metadata.get(name))
        except ValueError as error:
            raise ValueError(f"{name}: {error}") from error

    exact_values = {
        "response_types_supported": ["code"],
        "grant_types_supported": ["authorization_code"],
        "code_challenge_methods_supported": ["S256"],
        "subject_types_supported": ["pairwise"],
        "scopes_supported": ["openid", "email", "profile"],
    }
    for name, expected in exact_values.items():
        values = metadata.get(name)
        require(isinstance(values, list) and sorted(values) == sorted(expected), f"{name} differs from the pilot contract")

    for name, required in (
        ("token_endpoint_auth_methods_supported", "client_secret_basic"),
        ("id_token_signing_alg_values_supported", "RS256"),
    ):
        values = metadata.get(name)
        require(isinstance(values, list) and required in values, f"{name} must advertise {required}")

    keys = fetch(metadata["jwks_uri"]).get("keys")
    require(isinstance(keys, list) and keys, "JWKS must publish at least one key")
    signing_kids = set()
    for key in keys:
        require(isinstance(key, dict), "JWKS keys must be objects")
        require(not any(field in key for field in ("d", "p", "q", "dp", "dq", "qi", "oth", "k")),
                "JWKS contains private key material")
        if key.get("kty") != "RSA" or key.get("use", "sig") != "sig" or key.get("alg", "RS256") != "RS256":
            continue
        kid = key.get("kid")
        require(isinstance(kid, str) and kid and kid not in signing_kids, "RS256 keys need distinct nonempty kid values")
        require(decode_uint(key.get("n")).bit_length() >= 2048, "RS256 modulus must be at least 2048 bits")
        exponent = decode_uint(key.get("e"))
        require(exponent >= 3 and exponent % 2 == 1, "invalid RSA public exponent")
        signing_kids.add(kid)
    require(signing_kids, "JWKS has no usable RS256 signing key")
    return len(signing_kids)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("issuer", help="exact HTTPS issuer origin, without a trailing slash")
    args = parser.parse_args()
    try:
        key_count = check(args.issuer)
    except (ValueError, TypeError, URLError, OSError, binascii.Error) as error:
        print(f"Metadata check failed: {error}", file=sys.stderr)
        return 1
    print(f"Discovery and JWKS passed for {args.issuer} ({key_count} RS256 signing keys)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
