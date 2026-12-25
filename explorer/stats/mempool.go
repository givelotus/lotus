package main

import (
	"bufio"
	"context"
	"encoding/binary"
	"errors"
	"io"
	"net/http"
	"strconv"
	"sync"
	"time"

	"google.golang.org/protobuf/encoding/protowire"
)

// The /stats mempool figure is read from the node's Chronik /unconfirmed-txs
// route (a chronik.TxHistoryPage holding every mempool transaction). The body
// is decoded as it arrives and only the count and each Tx.size are kept, so
// the figure does not depend on how large the mempool is. A reading is reused
// for mempoolCacheFor so many open pages make one request to the node.

const (
	mempoolRoute    = "/unconfirmed-txs"
	mempoolCacheFor = 10 * time.Second
	// Field numbers in chronik.proto.
	txHistoryPageTxs = 1
	txSize           = 11
)

type mempoolReader struct {
	read func(ctx context.Context) (count, size uint64, err error)
	now  func() time.Time

	mu     sync.Mutex
	cached map[string]any
	at     time.Time
}

// stats returns tx_count and bytes as decimal strings. The node publishes no
// minimum fee rate, so min_fee_per_kb_atoms is null.
func (m *mempoolReader) stats(ctx context.Context) (map[string]any, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.cached != nil && m.now().Sub(m.at) < mempoolCacheFor {
		return m.cached, true
	}
	count, size, err := m.read(ctx)
	if err != nil {
		return nil, false
	}
	m.cached = map[string]any{
		"tx_count":             strconv.FormatUint(count, 10),
		"bytes":                strconv.FormatUint(size, 10),
		"min_fee_per_kb_atoms": nil,
	}
	m.at = m.now()
	return m.cached, true
}

// readMempool counts the node's mempool, under the native read gate like
// every other pinned read.
func (p *chronikProxy) readMempool(ctx context.Context) (count, size uint64, err error) {
	read := func() error {
		body, err := p.openMempool(ctx)
		if err != nil {
			return err
		}
		defer body.Close()
		count, size, err = countMempool(bufio.NewReader(body))
		return err
	}
	if p.pinned {
		err = retryWhileBusy(ctx, func() error { return p.gate.run(ctx, read) })
	} else {
		err = read()
	}
	return count, size, err
}

func (p *chronikProxy) openMempool(ctx context.Context) (io.ReadCloser, error) {
	u := *p.origin
	u.Path = p.mountPrefix + mempoolRoute
	u.RawPath, u.RawQuery, u.Fragment = "", "", ""
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "application/x-protobuf")
	resp, err := p.client.Do(req)
	if err != nil {
		return nil, err
	}
	if resp.StatusCode != http.StatusOK {
		resp.Body.Close()
		if resp.StatusCode == http.StatusServiceUnavailable {
			return nil, errSourceBusy
		}
		return nil, errors.New("mempool unavailable (HTTP " + strconv.Itoa(resp.StatusCode) + ")")
	}
	return resp.Body, nil
}

var errMempoolWire = errors.New("malformed mempool page")

// countMempool walks a TxHistoryPage and returns how many txs it holds and the
// sum of their serialized sizes.
func countMempool(r *bufio.Reader) (count, size uint64, err error) {
	for {
		num, typ, err := readTag(r)
		if err == io.EOF {
			return count, size, nil
		}
		if err != nil {
			return 0, 0, err
		}
		if num != txHistoryPageTxs || typ != protowire.BytesType {
			if err := skipField(r, typ); err != nil {
				return 0, 0, err
			}
			continue
		}
		n, err := binary.ReadUvarint(r)
		if err != nil || n > 1<<40 {
			return 0, 0, errMempoolWire
		}
		tx := &io.LimitedReader{R: r, N: int64(n)}
		txBytes, err := txSizeField(bufio.NewReader(tx))
		if err != nil {
			return 0, 0, err
		}
		if tx.N != 0 {
			return 0, 0, errMempoolWire
		}
		count++
		size += txBytes
	}
}

func txSizeField(r *bufio.Reader) (uint64, error) {
	var size uint64
	for {
		num, typ, err := readTag(r)
		if err == io.EOF {
			return size, nil
		}
		if err != nil {
			return 0, err
		}
		if num == txSize && typ == protowire.VarintType {
			if size, err = binary.ReadUvarint(r); err != nil {
				return 0, errMempoolWire
			}
			continue
		}
		if err := skipField(r, typ); err != nil {
			return 0, err
		}
	}
}

func readTag(r *bufio.Reader) (protowire.Number, protowire.Type, error) {
	tag, err := binary.ReadUvarint(r)
	if err == io.EOF {
		return 0, 0, io.EOF
	}
	if err != nil || tag>>3 == 0 {
		return 0, 0, errMempoolWire
	}
	return protowire.Number(tag >> 3), protowire.Type(tag & 7), nil
}

func skipField(r *bufio.Reader, typ protowire.Type) error {
	var n uint64
	switch typ {
	case protowire.VarintType:
		_, err := binary.ReadUvarint(r)
		if err != nil {
			return errMempoolWire
		}
		return nil
	case protowire.Fixed32Type:
		n = 4
	case protowire.Fixed64Type:
		n = 8
	case protowire.BytesType:
		var err error
		if n, err = binary.ReadUvarint(r); err != nil {
			return errMempoolWire
		}
	default:
		return errMempoolWire
	}
	if copied, err := io.CopyN(io.Discard, r, int64(n)); err != nil || uint64(copied) != n {
		return errMempoolWire
	}
	return nil
}
