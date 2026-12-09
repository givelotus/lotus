package main

import (
	"net"
	"net/http"
	"path"
	"regexp"
	"strings"
)

var xpiCashClaimIDRe = regexp.MustCompile(`^[A-Za-z0-9_-]{6,32}$`)

var appleAppSiteAssociationJSON = []byte(`{
  "applinks": {
    "details": [
      {
        "appIDs": [
          "86TJ5856DD.org.cryptonumismatics.cashew"
        ],
        "components": [
          {
            "/": "/s",
            "comment": "Short Lotus payment intent Universal Link on xpi.cash (aliases /send)."
          },
          {
            "/": "/s/*",
            "comment": "Short Lotus payment intent subpaths."
          },
          {
            "/": "/a",
            "comment": "Short Sign in with Vase / payout-address Universal Link on xpi.cash (aliases /auth)."
          },
          {
            "/": "/a/*",
            "comment": "Short Sign in with Vase / payout-address subpaths."
          },
          {
            "/": "/p",
            "comment": "Short Vase device pairing Universal Link on xpi.cash (aliases /pair)."
          },
          {
            "/": "/p/*",
            "comment": "Short Vase device pairing subpaths."
          },
          {
            "/": "/c",
            "comment": "Short server-blind Lotus Gift / Claim Universal Link on xpi.cash (aliases /claim)."
          },
          {
            "/": "/c/*",
            "comment": "Short server-blind Lotus Gift / Claim subpaths."
          },
          {
            "/": "/send",
            "comment": "Lotus payment intent Universal Link (falls back to Web Vase PWA if Dart Vase is not installed)."
          },
          {
            "/": "/send/*",
            "comment": "Lotus payment intent subpaths."
          },
          {
            "/": "/auth",
            "comment": "Sign in with Vase and payout-address return Universal Link."
          },
          {
            "/": "/auth/*",
            "comment": "Sign in with Vase and payout-address return subpaths."
          },
          {
            "/": "/pair",
            "comment": "Vase device pairing Universal Link (vase-pair:v1)."
          },
          {
            "/": "/pair/*",
            "comment": "Vase device pairing subpaths."
          },
          {
            "/": "/claim",
            "comment": "Server-blind Lotus Gift / Claim Universal Link (falls back to Web Vase PWA if Dart Vase is not installed)."
          },
          {
            "/": "/claim/*",
            "comment": "Server-blind Lotus Gift / Claim subpaths."
          }
        ]
      }
    ]
  },
  "webcredentials": {
    "apps": [
      "86TJ5856DD.org.cryptonumismatics.cashew"
    ]
  }
}
`)

var androidAssetLinksJSON = []byte(`[
  {
    "relation": [
      "delegate_permission/common.handle_all_urls",
      "delegate_permission/common.get_login_creds"
    ],
    "target": {
      "namespace": "android_app",
      "package_name": "org.cashweb.cashew",
      "sha256_cert_fingerprints": [
        "ANDROID_RELEASE_SHA256_CERT_FINGERPRINT_PLACEHOLDER"
      ]
    }
  }
]
`)

// registerXpiCashRoutes mounts the zero-disk xpi.cash universal-link redirector
// and Apple/Android app-link manifests on the citizens HTTP mux. When fallback
// is non-nil (LOTUS_VASE_STATIC_DIR configured), non-xpi.cash requests to "/"
// delegate to fallback instead of returning 404.
func registerXpiCashRoutes(routes *http.ServeMux, fallback http.Handler) {
	routes.HandleFunc("GET /.well-known/apple-app-site-association", serveXpiCashWellKnown(appleAppSiteAssociationJSON))
	routes.HandleFunc("GET /.well-known/assetlinks.json", serveXpiCashWellKnown(androidAssetLinksJSON))

	for _, prefix := range []string{"/s", "/a", "/p", "/c"} {
		routes.HandleFunc("GET "+prefix, handleXpiCashShortLink)
		routes.HandleFunc("GET "+prefix+"/", handleXpiCashShortLink)
	}

	routes.HandleFunc("GET /{$}", func(w http.ResponseWriter, r *http.Request) {
		if isXpiCashHost(r.Host) {
			writeShortUniversalLinkRedirect(w, vaseWalletOrigin+"/")
			return
		}
		if fallback != nil {
			fallback.ServeHTTP(w, r)
			return
		}
		http.NotFound(w, r)
	})
}

func serveXpiCashWellKnown(payload []byte) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.Header().Set("Cache-Control", "public, max-age=3600")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.WriteHeader(http.StatusOK)
		if r.Method != http.MethodHead {
			_, _ = w.Write(payload)
		}
	}
}

func handleXpiCashShortLink(w http.ResponseWriter, r *http.Request) {
	reqPath := r.URL.Path
	if strings.Contains(reqPath, "\x00") || strings.Contains(reqPath, "\\") || strings.Contains(reqPath, "..") {
		http.NotFound(w, r)
		return
	}
	cleanPath := path.Clean("/" + reqPath)
	switch {
	case cleanPath == "/s" || cleanPath == "/a" || cleanPath == "/p" || cleanPath == "/c":
		if reqPath != cleanPath && reqPath != cleanPath+"/" {
			http.NotFound(w, r)
			return
		}
	case strings.HasPrefix(reqPath, "/c/"):
		id := strings.TrimPrefix(reqPath, "/c/")
		if !xpiCashClaimIDRe.MatchString(id) || cleanPath != "/c/"+id {
			http.NotFound(w, r)
			return
		}
	default:
		http.NotFound(w, r)
		return
	}
	target, ok := shortUniversalLinkRedirect(cleanPath, r.URL.RawQuery)
	if !ok {
		http.NotFound(w, r)
		return
	}
	writeShortUniversalLinkRedirect(w, target)
}

func isXpiCashHost(host string) bool {
	h := strings.TrimSpace(host)
	if splitHost, _, err := net.SplitHostPort(h); err == nil {
		h = splitHost
	}
	return strings.EqualFold(h, "xpi.cash")
}
