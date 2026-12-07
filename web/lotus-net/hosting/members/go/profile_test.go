package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"hash/crc32"
	"image"
	"image/color"
	"image/png"
	"strings"
	"testing"
)

func makeTestPNG(t *testing.T, w, h int) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	img.Set(0, 0, color.RGBA{R: 224, G: 98, B: 147, A: 255})
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatalf("png.Encode failed: %v", err)
	}
	return buf.Bytes()
}

func injectPNGTextChunk(t *testing.T, rawPNG []byte, keyword, value string) []byte {
	t.Helper()
	// Insert a tEXt chunk right before the final IEND chunk (last 12 bytes).
	if len(rawPNG) < 20 {
		t.Fatalf("unexpectedly short PNG")
	}
	data := append([]byte(keyword), 0)
	data = append(data, []byte(value)...)
	var chunk bytes.Buffer
	_ = binary.Write(&chunk, binary.BigEndian, uint32(len(data)))
	chunk.WriteString("tEXt")
	chunk.Write(data)
	crc := crc32.ChecksumIEEE(append([]byte("tEXt"), data...))
	_ = binary.Write(&chunk, binary.BigEndian, crc)

	out := make([]byte, 0, len(rawPNG)+chunk.Len())
	out = append(out, rawPNG[:len(rawPNG)-12]...)
	out = append(out, chunk.Bytes()...)
	out = append(out, rawPNG[len(rawPNG)-12:]...)
	return out
}

func makeTestWebP(chunks ...struct {
	fourCC string
	data   []byte
}) []byte {
	var body bytes.Buffer
	body.WriteString("WEBP")
	for _, c := range chunks {
		body.WriteString(c.fourCC)
		_ = binary.Write(&body, binary.LittleEndian, uint32(len(c.data)))
		body.Write(c.data)
		if len(c.data)%2 == 1 {
			body.WriteByte(0)
		}
	}
	var out bytes.Buffer
	out.WriteString("RIFF")
	_ = binary.Write(&out, binary.LittleEndian, uint32(body.Len()))
	out.Write(body.Bytes())
	return out.Bytes()
}

func TestNormalizeCitizenHandle(t *testing.T) {
	valid := map[string]string{
		"shammah":     "shammah",
		"@Shammah":    "shammah",
		"  lotus_1  ": "lotus_1",
		"baker-pdx":   "baker-pdx",
	}
	for in, want := range valid {
		got, err := normalizeCitizenHandle(in)
		if err != nil || got != want {
			t.Fatalf("normalizeCitizenHandle(%q) = (%q, %v), want (%q, nil)", in, got, err, want)
		}
	}

	invalid := []string{"ab", "-bad", "bad-", "has space", "bad.dot", "admin", "citizens", "lotus", "reset-password"}
	for _, in := range invalid {
		if _, err := normalizeCitizenHandle(in); err == nil {
			t.Fatalf("normalizeCitizenHandle(%q) expected error, got nil", in)
		}
	}
}

func TestValidateProfilePayload(t *testing.T) {
	okPayload := memberProfilePayload{
		Handle:             "@alice_01",
		DisplayName:        "Alice Baker",
		Bio:                "Sourdough & sound money.\r\nPortland chapter.",
		City:               "Portland",
		PreferredEdition:   "Patron",
		PublicEnabled:      true,
		ShowReceiveAddress: true,
		CardTagline:        "Fresh sourdough, settled in XPI.",
		AcceptsXpi:         true,
		ShowStamps:         true,
		Links: []profileLink{
			{Label: "Website", URL: "https://example.com/alice"},
			{Label: "", URL: ""},
		},
	}
	clean, err := validateProfilePayload(okPayload)
	if err != nil {
		t.Fatalf("expected valid payload, got error: %v", err)
	}
	if clean.Handle != "alice_01" || clean.PreferredEdition != "patron" || len(clean.Links) != 1 {
		t.Fatalf("unexpected cleaned payload: %+v", clean)
	}
	if clean.AvatarMode != "lotus" || clean.BackMode != "standard" {
		t.Fatalf("expected default avatarMode=lotus and backMode=standard, got %q / %q", clean.AvatarMode, clean.BackMode)
	}
	if strings.Contains(clean.Bio, "\r") || !strings.Contains(clean.Bio, "\n") {
		t.Fatalf("expected \\r stripped and \\n preserved in bio, got %q", clean.Bio)
	}

	// Non-upload avatarMode clears avatarData.
	clearAvatar := okPayload
	clearAvatar.AvatarMode = "gravatar"
	clearAvatar.AvatarData = "data:image/png;base64,not-used"
	clean, err = validateProfilePayload(clearAvatar)
	if err != nil {
		t.Fatalf("expected gravatar mode to succeed, got %v", err)
	}
	if clean.AvatarData != "" {
		t.Fatalf("expected avatarData cleared for non-upload mode, got %q", clean.AvatarData)
	}

	// Handout backMode accepted; unknown rejected.
	handout := okPayload
	handout.BackMode = "handout"
	if _, err := validateProfilePayload(handout); err != nil {
		t.Fatalf("expected handout backMode to succeed, got %v", err)
	}
	badBack := okPayload
	badBack.BackMode = "poster"
	if _, err := validateProfilePayload(badBack); err == nil {
		t.Fatalf("expected error for unknown backMode")
	}

	// Card tagline > 90 runes rejected.
	longTagline := okPayload
	longTagline.CardTagline = strings.Repeat("a", 91)
	if _, err := validateProfilePayload(longTagline); err == nil {
		t.Fatalf("expected error for 91-rune cardTagline")
	}

	badScheme := okPayload
	badScheme.Links = []profileLink{{Label: "XSS", URL: "javascript:alert(1)"}}
	if _, err := validateProfilePayload(badScheme); err == nil {
		t.Fatalf("expected error for javascript: link")
	}

	noHandlePublic := okPayload
	noHandlePublic.Handle = ""
	noHandlePublic.PublicEnabled = true
	if _, err := validateProfilePayload(noHandlePublic); err == nil {
		t.Fatalf("expected error when publishing without handle")
	}
}

func TestValidateProfileControlChars(t *testing.T) {
	base := memberProfilePayload{
		Handle:      "alice_01",
		DisplayName: "Alice",
		Bio:         "Line 1\nLine 2",
		City:        "Portland",
		CardTagline: "Sound money",
		Links:       []profileLink{{Label: "Site", URL: "https://example.com"}},
	}

	cases := []struct {
		name   string
		mutate func(*memberProfilePayload)
	}{
		{"displayName NUL", func(p *memberProfilePayload) { p.DisplayName = "Alice\x00Bob" }},
		{"displayName newline", func(p *memberProfilePayload) { p.DisplayName = "Alice\nBob" }},
		{"city control", func(p *memberProfilePayload) { p.City = "Portland\x07" }},
		{"cardTagline control", func(p *memberProfilePayload) { p.CardTagline = "Hello\x1b[31m" }},
		{"link label control", func(p *memberProfilePayload) { p.Links = []profileLink{{Label: "Bad\tLabel", URL: "https://example.com"}} }},
		{"bio non-newline control", func(p *memberProfilePayload) { p.Bio = "Hello\x00World" }},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			p := base
			tc.mutate(&p)
			if _, err := validateProfilePayload(p); err == nil {
				t.Fatalf("expected control-char validation error for %s", tc.name)
			}
		})
	}
}

func TestAvatarValidationPNGAndWebP(t *testing.T) {
	// 1. Valid PNG with injected tEXt metadata chunk is re-encoded and stripped.
	rawPNG := makeTestPNG(t, 16, 16)
	dirtyPNG := injectPNGTextChunk(t, rawPNG, "Comment", "SECRET_EXIF_MARKER")
	inPNG := pngDataURLPrefix + base64.StdEncoding.EncodeToString(dirtyPNG)

	normalized, err := validateAndNormalizeAvatarData(inPNG)
	if err != nil {
		t.Fatalf("expected valid PNG to pass, got %v", err)
	}
	if !strings.HasPrefix(normalized, pngDataURLPrefix) {
		t.Fatalf("expected PNG data URL prefix, got %q", normalized[:min(32, len(normalized))])
	}
	outBytes, err := base64.StdEncoding.Strict().DecodeString(strings.TrimPrefix(normalized, pngDataURLPrefix))
	if err != nil {
		t.Fatalf("normalized PNG base64 decode failed: %v", err)
	}
	if bytes.Contains(outBytes, []byte("SECRET_EXIF_MARKER")) || bytes.Contains(outBytes, []byte("tEXt")) {
		t.Fatalf("expected ancillary tEXt chunk to be stripped during PNG re-encode")
	}

	// 2. Valid WebP with VP8L chunk (including odd length with pad byte).
	validWebP := makeTestWebP(
		struct {
			fourCC string
			data   []byte
		}{"VP8L", []byte{0x2f, 0x00, 0x00, 0x00, 0x01}},
	)
	inWebP := webpDataURLPrefix + base64.StdEncoding.EncodeToString(validWebP)
	if _, err := validateAndNormalizeAvatarData(inWebP); err != nil {
		t.Fatalf("expected valid WebP to pass, got %v", err)
	}

	// 3. Rejections: SVG, HTML, oversized, >512px PNG, EXIF/XMP WebP, trailing bytes, bad base64, whitespace.
	tooWidePNG := makeTestPNG(t, 513, 16)
	oversized := make([]byte, maxAvatarBytes+1)
	copy(oversized, pngMagicHeader)

	exifWebP := makeTestWebP(
		struct {
			fourCC string
			data   []byte
		}{"VP8 ", []byte{0x00, 0x01, 0x02, 0x03}},
		struct {
			fourCC string
			data   []byte
		}{"EXIF", []byte("GPS_COORDS")},
	)
	xmpWebP := makeTestWebP(
		struct {
			fourCC string
			data   []byte
		}{"VP8 ", []byte{0x00, 0x01, 0x02, 0x03}},
		struct {
			fourCC string
			data   []byte
		}{"XMP ", []byte("<x:xmpmeta/>")},
	)
	trailingWebP := append(append([]byte(nil), validWebP...), 0xde, 0xad)

	rejectCases := []struct {
		name string
		data string
	}{
		{"empty", ""},
		{"svg", "data:image/svg+xml;base64," + base64.StdEncoding.EncodeToString([]byte("<svg/>"))},
		{"html", "data:text/html;base64," + base64.StdEncoding.EncodeToString([]byte("<script>alert(1)</script>"))},
		{"whitespace", pngDataURLPrefix + " " + base64.StdEncoding.EncodeToString(rawPNG)},
		{"bad base64", pngDataURLPrefix + "!!!not-base64!!!"},
		{"oversized", pngDataURLPrefix + base64.StdEncoding.EncodeToString(oversized)},
		{"png > 512px", pngDataURLPrefix + base64.StdEncoding.EncodeToString(tooWidePNG)},
		{"webp EXIF chunk", webpDataURLPrefix + base64.StdEncoding.EncodeToString(exifWebP)},
		{"webp XMP chunk", webpDataURLPrefix + base64.StdEncoding.EncodeToString(xmpWebP)},
		{"webp trailing bytes", webpDataURLPrefix + base64.StdEncoding.EncodeToString(trailingWebP)},
		{"webp wrong magic", webpDataURLPrefix + base64.StdEncoding.EncodeToString(rawPNG)},
	}

	for _, tc := range rejectCases {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := validateAndNormalizeAvatarData(tc.data); err == nil {
				t.Fatalf("expected error for %s, got nil", tc.name)
			}
		})
	}
}

func TestGravatarAndResolveAvatarURL(t *testing.T) {
	wantHash := sha256.Sum256([]byte("alice@example.com"))
	wantURL := "https://gravatar.com/avatar/" + hex.EncodeToString(wantHash[:]) + "?s=256&d=404"

	if got := gravatarURL("  Alice@Example.COM \n"); got != wantURL {
		t.Fatalf("gravatarURL() = %q, want %q", got, wantURL)
	}
	if got := gravatarURL("   "); got != "" {
		t.Fatalf("gravatarURL(empty) = %q, want empty", got)
	}

	dataURL := pngDataURLPrefix + base64.StdEncoding.EncodeToString(makeTestPNG(t, 4, 4))
	if got := resolveAvatarURL("upload", dataURL, "alice@example.com", false); got != dataURL {
		t.Fatalf("resolveAvatarURL(upload, og=false) mismatch")
	}
	if got := resolveAvatarURL("upload", dataURL, "alice@example.com", true); got != "" {
		t.Fatalf("resolveAvatarURL(upload, og=true) = %q, want empty for data URL", got)
	}
	if got := resolveAvatarURL("gravatar", "", "alice@example.com", true); got != wantURL {
		t.Fatalf("resolveAvatarURL(gravatar, og=true) = %q, want %q", got, wantURL)
	}
	if got := resolveAvatarURL("lotus", dataURL, "alice@example.com", false); got != "" {
		t.Fatalf("resolveAvatarURL(lotus) = %q, want empty", got)
	}
}
