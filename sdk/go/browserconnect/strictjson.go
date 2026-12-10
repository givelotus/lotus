package browserconnect

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"unicode/utf8"
)

const maxJSONDepth = 16

func isForbiddenKey(key string) bool {
	return key == "__proto__" || key == "constructor" || key == "prototype"
}

// parseStrictJSONObject validates raw UTF-8 JSON within maxBytes, rejecting:
//   - empty or oversized payloads (> maxBytes)
//   - invalid UTF-8 byte sequences
//   - duplicate keys at any nesting level (post-unescape)
//   - prototype-pollution keys (__proto__, constructor, prototype)
//   - non-object top-level values or trailing tokens
//   - excessive nesting depth
func parseStrictJSONObject(raw []byte, maxBytes int) (map[string]any, error) {
	if maxBytes <= 0 {
		maxBytes = MaxJSONBytes
	}
	if len(raw) == 0 {
		return nil, newAuthError(ErrInvalidJSON, "JSON payload is empty.")
	}
	if len(raw) > maxBytes {
		return nil, newAuthError(ErrInvalidJSON, fmt.Sprintf("JSON payload exceeds %d-byte limit.", maxBytes))
	}
	if !utf8.Valid(raw) {
		return nil, newAuthError(ErrInvalidJSON, "JSON payload is not valid UTF-8.")
	}

	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()

	tok, err := dec.Token()
	if err != nil {
		return nil, newAuthError(ErrInvalidJSON, "Malformed JSON payload.")
	}
	delim, ok := tok.(json.Delim)
	if !ok || delim != '{' {
		return nil, newAuthError(ErrInvalidJSON, "JSON payload must be an object.")
	}

	obj, err := parseStrictObjectBody(dec, 1)
	if err != nil {
		return nil, err
	}

	// Ensure no trailing tokens after top-level object.
	if _, err := dec.Token(); err != io.EOF {
		return nil, newAuthError(ErrInvalidJSON, "Unexpected trailing data after JSON object.")
	}
	return obj, nil
}

func parseStrictObjectBody(dec *json.Decoder, depth int) (map[string]any, error) {
	if depth > maxJSONDepth {
		return nil, newAuthError(ErrInvalidJSON, "JSON nesting depth exceeded.")
	}
	out := make(map[string]any)
	for dec.More() {
		keyTok, err := dec.Token()
		if err != nil {
			return nil, newAuthError(ErrInvalidJSON, "Malformed JSON object key.")
		}
		key, ok := keyTok.(string)
		if !ok {
			return nil, newAuthError(ErrInvalidJSON, "JSON object key must be a string.")
		}
		if isForbiddenKey(key) {
			return nil, newAuthError(ErrInvalidJSON, fmt.Sprintf("Forbidden JSON key %q.", key))
		}
		if _, exists := out[key]; exists {
			return nil, newAuthError(ErrInvalidJSON, fmt.Sprintf("Duplicate JSON key %q.", key))
		}
		val, err := parseStrictValue(dec, depth+1)
		if err != nil {
			return nil, err
		}
		out[key] = val
	}
	endTok, err := dec.Token()
	if err != nil {
		return nil, newAuthError(ErrInvalidJSON, "Unterminated JSON object.")
	}
	if delim, ok := endTok.(json.Delim); !ok || delim != '}' {
		return nil, newAuthError(ErrInvalidJSON, "Expected closing brace for JSON object.")
	}
	return out, nil
}

func parseStrictArrayBody(dec *json.Decoder, depth int) ([]any, error) {
	if depth > maxJSONDepth {
		return nil, newAuthError(ErrInvalidJSON, "JSON nesting depth exceeded.")
	}
	out := make([]any, 0)
	for dec.More() {
		val, err := parseStrictValue(dec, depth+1)
		if err != nil {
			return nil, err
		}
		out = append(out, val)
	}
	endTok, err := dec.Token()
	if err != nil {
		return nil, newAuthError(ErrInvalidJSON, "Unterminated JSON array.")
	}
	if delim, ok := endTok.(json.Delim); !ok || delim != ']' {
		return nil, newAuthError(ErrInvalidJSON, "Expected closing bracket for JSON array.")
	}
	return out, nil
}

func parseStrictValue(dec *json.Decoder, depth int) (any, error) {
	tok, err := dec.Token()
	if err != nil {
		return nil, newAuthError(ErrInvalidJSON, "Malformed JSON value.")
	}
	if delim, ok := tok.(json.Delim); ok {
		switch delim {
		case '{':
			return parseStrictObjectBody(dec, depth)
		case '[':
			return parseStrictArrayBody(dec, depth)
		default:
			return nil, newAuthError(ErrInvalidJSON, "Unexpected JSON delimiter.")
		}
	}
	return tok, nil
}
