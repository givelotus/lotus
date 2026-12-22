package main

import (
	"errors"
	"fmt"
	"io"
	"io/fs"
	"mime"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"strings"
)

var claimPathIDRe = regexp.MustCompile(`^/claim/[A-Za-z0-9_-]{6,32}$`)

// newVaseStaticHandler serves a built Vase web/PWA static directory with
// Safari-safe caching headers, `/live.html` root aliasing, `sw.js` &
// `wallet.webmanifest` content types, and `/downloads/vase-*.zip` archives.
func newVaseStaticHandler(dir string) (http.Handler, error) {
	cleaned := filepath.Clean(strings.TrimSpace(dir))
	if cleaned == "" || cleaned == "." {
		return nil, errors.New("LOTUS_VASE_STATIC_DIR must be a non-empty directory path")
	}
	info, err := os.Stat(cleaned)
	if err != nil {
		return nil, fmt.Errorf("LOTUS_VASE_STATIC_DIR unavailable: %w", err)
	}
	if !info.IsDir() {
		return nil, errors.New("LOTUS_VASE_STATIC_DIR must be a directory")
	}

	rootFS := os.DirFS(cleaned)

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api" || strings.HasPrefix(r.URL.Path, "/api/") {
			http.NotFound(w, r)
			return
		}
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			w.Header().Set("Allow", "GET, HEAD")
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}

		reqPath := r.URL.Path
		if strings.Contains(reqPath, "\x00") || strings.Contains(reqPath, "\\") {
			http.NotFound(w, r)
			return
		}
		cleanPath := path.Clean("/" + reqPath)

		if target, ok := shortUniversalLinkRedirect(cleanPath, r.URL.RawQuery); ok {
			writeShortUniversalLinkRedirect(w, target)
			return
		}

		var rel string
		var noStoreEntry bool
		switch {
		case cleanPath == "/" || cleanPath == "/live.html":
			rel = "index.html"
		case cleanPath == "/send" || cleanPath == "/auth" || cleanPath == "/pair" || cleanPath == "/claim" || claimPathIDRe.MatchString(cleanPath):
			rel = "index.html"
			noStoreEntry = true
		default:
			rel = strings.TrimPrefix(cleanPath, "/")
		}

		if rel == "" || rel == "." || strings.HasPrefix(rel, "..") || !fs.ValidPath(rel) || (hasHiddenSegment(rel) && !isAllowedWellKnown(rel)) {
			http.NotFound(w, r)
			return
		}

		file, err := rootFS.Open(rel)
		if err != nil {
			http.NotFound(w, r)
			return
		}
		defer file.Close()

		stat, err := file.Stat()
		if err != nil || stat.IsDir() {
			http.NotFound(w, r)
			return
		}

		rs, ok := file.(io.ReadSeeker)
		if !ok {
			http.Error(w, "static file is not seekable", http.StatusInternalServerError)
			return
		}

		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Referrer-Policy", "no-referrer")
		setVaseStaticHeaders(w, cleanPath, rel, noStoreEntry)
		http.ServeContent(w, r, path.Base(rel), stat.ModTime(), rs)
	}), nil
}

const vaseWalletOrigin = "https://wallet.lotus.net"

func writeShortUniversalLinkRedirect(w http.ResponseWriter, target string) {
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Location", target)
	w.WriteHeader(http.StatusFound)
}

func shortUniversalLinkRedirect(cleanPath, rawQuery string) (string, bool) {
	var dest string
	switch {
	case cleanPath == "/s":
		dest = "/send"
	case strings.HasPrefix(cleanPath, "/s/"):
		dest = "/send" + strings.TrimPrefix(cleanPath, "/s")
	case cleanPath == "/a":
		dest = "/auth"
	case strings.HasPrefix(cleanPath, "/a/"):
		dest = "/auth" + strings.TrimPrefix(cleanPath, "/a")
	case cleanPath == "/p":
		dest = "/pair"
	case strings.HasPrefix(cleanPath, "/p/"):
		dest = "/pair" + strings.TrimPrefix(cleanPath, "/p")
	case cleanPath == "/c":
		dest = "/claim"
	case strings.HasPrefix(cleanPath, "/c/"):
		dest = "/claim" + strings.TrimPrefix(cleanPath, "/c")
	default:
		return "", false
	}
	target := vaseWalletOrigin + dest
	if rawQuery != "" {
		target += "?" + rawQuery
	}
	return target, true
}

func isAllowedWellKnown(rel string) bool {
	return rel == ".well-known/apple-app-site-association" || rel == ".well-known/assetlinks.json"
}

func hasHiddenSegment(rel string) bool {
	for segment := range strings.SplitSeq(rel, "/") {
		if strings.HasPrefix(segment, ".") {
			return true
		}
	}
	return false
}

func setVaseStaticHeaders(w http.ResponseWriter, cleanPath, rel string, noStoreEntry bool) {
	switch {
	case isAllowedWellKnown(rel):
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.Header().Set("Cache-Control", "public, max-age=3600")
	case rel == "index.html":
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		if noStoreEntry {
			w.Header().Set("Cache-Control", "no-store")
			w.Header().Set("X-Robots-Tag", "noindex")
		} else {
			w.Header().Set("Cache-Control", "no-cache")
		}
	case rel == "sw.js":
		w.Header().Set("Content-Type", "application/javascript; charset=utf-8")
		w.Header().Set("Cache-Control", "no-cache")
	case rel == "wallet.webmanifest":
		w.Header().Set("Content-Type", "application/manifest+json; charset=utf-8")
		w.Header().Set("Cache-Control", "no-cache")
	case strings.HasPrefix(rel, "assets/"):
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		if ct := mime.TypeByExtension(path.Ext(rel)); ct != "" {
			w.Header().Set("Content-Type", ct)
		}
	case isVaseDownloadZip(cleanPath):
		w.Header().Set("Content-Type", "application/zip")
		w.Header().Set("Content-Disposition", fmt.Sprintf("attachment; filename=%q", path.Base(rel)))
		w.Header().Set("Cache-Control", "public, max-age=300")
	default:
		w.Header().Set("Cache-Control", "public, max-age=300")
		if ct := mime.TypeByExtension(path.Ext(rel)); ct != "" {
			w.Header().Set("Content-Type", ct)
		}
	}
}

func isVaseDownloadZip(cleanPath string) bool {
	if !strings.HasPrefix(cleanPath, "/downloads/") {
		return false
	}
	base := path.Base(cleanPath)
	return strings.HasPrefix(base, "vase-") && strings.HasSuffix(base, ".zip") && path.Dir(cleanPath) == "/downloads"
}
