package chronik

import (
	"bytes"
	"context"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/givelotus/lotus/sdk/go/address"
)

const protobufContentType = "application/x-protobuf"

// APIError is returned when Chronik answers with a non-2xx HTTP status.
type APIError struct {
	StatusCode int
	Path       string
	Message    string
}

func (e *APIError) Error() string {
	if e.Message != "" {
		return fmt.Sprintf("chronik %s: HTTP %d: %s", e.Path, e.StatusCode, e.Message)
	}
	return fmt.Sprintf("chronik %s: HTTP %d", e.Path, e.StatusCode)
}

// Client is an HTTP + WebSocket client for a Lotus Chronik server.
type Client struct {
	baseURL    string
	httpClient *http.Client
	hashOrder  HashOrder
	maxRetries int
}

// Option configures a Client.
type Option func(*Client)

// WithHTTPClient overrides the default *http.Client.
func WithHTTPClient(hc *http.Client) Option {
	return func(c *Client) {
		if hc != nil {
			c.httpClient = hc
		}
	}
}

// WithHashOrder configures the text hex byte order for 32-byte hashes.
// Defaults to HashOrderReverseNative (standard Lotus display/RPC order).
func WithHashOrder(order HashOrder) Option {
	return func(c *Client) {
		c.hashOrder = order
	}
}

// WithMaxRetries sets the retry count on transient 502/503 responses.
func WithMaxRetries(n int) Option {
	return func(c *Client) {
		if n >= 0 {
			c.maxRetries = n
		}
	}
}

// NewClient constructs a Chronik client targeting baseURL (e.g. "http://127.0.0.1:8332").
func NewClient(baseURL string, opts ...Option) *Client {
	c := &Client{
		baseURL: strings.TrimRight(baseURL, "/"),
		httpClient: &http.Client{
			Timeout: 30 * time.Second,
		},
		hashOrder:  HashOrderReverseNative,
		maxRetries: 5,
	}
	for _, opt := range opts {
		opt(c)
	}
	return c
}

// BaseURL returns the normalized Chronik base URL.
func (c *Client) BaseURL() string {
	return c.baseURL
}

// BlockchainInfo fetches the current chain tip hash and height from GET /blockchain-info.
func (c *Client) BlockchainInfo(ctx context.Context) (BlockchainInfo, error) {
	body, err := c.do(ctx, http.MethodGet, "/blockchain-info", nil)
	if err != nil {
		return BlockchainInfo{}, err
	}
	return decodeBlockchainInfo(body, c.hashOrder)
}

// Tx looks up a transaction by hex txid from GET /tx/{txid}.
func (c *Client) Tx(ctx context.Context, txid string) (Tx, error) {
	path := "/tx/" + url.PathEscape(txid)
	body, err := c.do(ctx, http.MethodGet, path, nil)
	if err != nil {
		return Tx{}, err
	}
	return decodeTx(body, c.hashOrder)
}

// ScriptUTXOs fetches all UTXOs for a script type and hex payload from
// GET /script/{scriptType}/{payloadHex}/utxos.
func (c *Client) ScriptUTXOs(ctx context.Context, scriptType ScriptType, payloadHex string) ([]UTXO, error) {
	path := fmt.Sprintf("/script/%s/%s/utxos", url.PathEscape(string(scriptType)), url.PathEscape(payloadHex))
	body, err := c.do(ctx, http.MethodGet, path, nil)
	if err != nil {
		return nil, err
	}
	return decodeScriptUtxos(body, c.hashOrder)
}

// BranchUTXOs fetches all UTXOs locked to a 32-byte Lotus branch root via
// GET /script/branch/{branchRootHex}/utxos.
func (c *Client) BranchUTXOs(ctx context.Context, branchRoot [32]byte) ([]UTXO, error) {
	return c.ScriptUTXOs(ctx, ScriptTypeBranch, hex.EncodeToString(branchRoot[:]))
}

// AddressUTXOs fetches all UTXOs locked to a Lotus address.
func (c *Client) AddressUTXOs(ctx context.Context, addr address.Address) ([]UTXO, error) {
	return c.BranchUTXOs(ctx, addr.BranchRoot())
}

// TokenUTXOs fetches all UTXOs carrying the given hex token ID from
// GET /token-id/{tokenID}/utxos.
func (c *Client) TokenUTXOs(ctx context.Context, tokenID string) ([]UTXO, error) {
	path := fmt.Sprintf("/token-id/%s/utxos", url.PathEscape(tokenID))
	body, err := c.do(ctx, http.MethodGet, path, nil)
	if err != nil {
		return nil, err
	}
	return decodeUtxos(body, c.hashOrder)
}

// BroadcastTx broadcasts a raw serialized Lotus transaction via POST /broadcast-tx
// and returns the accepted transaction's hex txid.
func (c *Client) BroadcastTx(ctx context.Context, rawTx []byte, skipTokenChecks bool) (string, error) {
	payload := encodeBroadcastTxRequest(rawTx, skipTokenChecks, 0)
	body, err := c.do(ctx, http.MethodPost, "/broadcast-tx", payload)
	if err != nil {
		return "", err
	}
	return decodeBroadcastTxResponse(body, c.hashOrder)
}

func (c *Client) do(ctx context.Context, method, path string, reqBody []byte) ([]byte, error) {
	endpoint := c.baseURL + path
	var lastErr error

	for attempt := 0; attempt <= c.maxRetries; attempt++ {
		if attempt > 0 {
			delay := time.Duration(attempt) * 25 * time.Millisecond
			select {
			case <-ctx.Done():
				return nil, ctx.Err()
			case <-time.After(delay):
			}
		}

		var bodyReader io.Reader
		if reqBody != nil {
			bodyReader = bytes.NewReader(reqBody)
		}
		req, err := http.NewRequestWithContext(ctx, method, endpoint, bodyReader)
		if err != nil {
			return nil, err
		}
		req.Header.Set("Accept", protobufContentType)
		if reqBody != nil {
			req.Header.Set("Content-Type", protobufContentType)
		}

		resp, err := c.httpClient.Do(req)
		if err != nil {
			return nil, err
		}
		data, readErr := io.ReadAll(resp.Body)
		_ = resp.Body.Close()
		if readErr != nil {
			return nil, readErr
		}

		if resp.StatusCode >= 200 && resp.StatusCode < 300 {
			return data, nil
		}

		apiErr := &APIError{
			StatusCode: resp.StatusCode,
			Path:       path,
			Message:    extractErrorMessage(resp.Header.Get("Content-Type"), data),
		}

		// Retry transient 502/503 (e.g. Chronik writer lock / index_unavailable) on idempotent reads.
		if method == http.MethodGet && (resp.StatusCode == http.StatusBadGateway || resp.StatusCode == http.StatusServiceUnavailable) {
			lastErr = apiErr
			continue
		}
		return nil, apiErr
	}
	return nil, lastErr
}

func extractErrorMessage(contentType string, body []byte) string {
	if len(body) == 0 {
		return ""
	}
	if strings.Contains(contentType, protobufContentType) {
		if msg := decodeErrorProto(body); msg != "" {
			return msg
		}
	}
	if strings.Contains(contentType, "application/json") {
		var parsed struct {
			Message string `json:"message"`
			Msg     string `json:"msg"`
			Error   *struct {
				Code    string `json:"code"`
				Message string `json:"message"`
			} `json:"error"`
		}
		if json.Unmarshal(body, &parsed) == nil {
			if parsed.Error != nil && parsed.Error.Message != "" {
				return parsed.Error.Message
			}
			if parsed.Message != "" {
				return parsed.Message
			}
			if parsed.Msg != "" {
				return parsed.Msg
			}
		}
	}
	return strings.TrimSpace(string(body))
}
