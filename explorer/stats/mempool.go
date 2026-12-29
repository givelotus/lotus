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

	"github.com/givelotus/lotus/explorer/stats/chronikpb"
	"google.golang.org/protobuf/encoding/protowire"
	"google.golang.org/protobuf/proto"
)

// Every mempool figure the Explorer shows comes from this one reading of the
// node's Chronik /unconfirmed-txs route (a chronik.TxHistoryPage holding every
// mempool transaction, oldest first): the /stats tile and the Live page. The
// body is decoded one transaction at a time. The count and the sizes cover all
// of them; details are kept for the newest mempoolNewest only, so memory does
// not depend on how large the mempool is. A reading is reused for
// mempoolCacheFor so many open pages make one request to the node.

const (
	mempoolRoute    = "/unconfirmed-txs"
	mempoolCacheFor = 10 * time.Second
	mempoolNewest   = 250
	// Field number in chronik.proto.
	txHistoryPageTxs = 1
)

type mempoolReading struct {
	startedAt   time.Time
	count, size uint64
	newest      []liveTxMeta // oldest first, as the node sorts them
}

type mempoolReader struct {
	read func(ctx context.Context) (*mempoolReading, error)
	now  func() time.Time

	mu   sync.Mutex
	last *mempoolRead // the newest one that is done
	busy *mempoolRead // the one in progress
}

type mempoolRead struct {
	startedAt, doneAt time.Time
	done              chan struct{}
	reading           *mempoolReading
	err               error
}

// reading returns the last reading, or a new one if that is too old or was
// started before notBefore. A failure is reused like a reading, so a failing
// node is not asked again by every visitor. There is one read at a time, shared
// by everyone who waits for it; whoever stops waiting does not end it.
func (m *mempoolReader) reading(ctx context.Context, notBefore time.Time) (*mempoolReading, error) {
	for {
		m.mu.Lock()
		if last := m.last; last != nil && m.now().Sub(last.doneAt) < mempoolCacheFor && !last.startedAt.Before(notBefore) {
			m.mu.Unlock()
			return last.reading, last.err
		}
		if m.busy == nil {
			m.busy = &mempoolRead{startedAt: m.now(), done: make(chan struct{})}
			go m.run(m.busy)
		}
		read := m.busy
		m.mu.Unlock()
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-read.done:
		}
		if !read.startedAt.Before(notBefore) {
			return read.reading, read.err
		}
	}
}

func (m *mempoolReader) run(read *mempoolRead) {
	ctx, cancel := context.WithTimeout(context.Background(), proxyRequestDeadline)
	defer cancel()
	reading, err := m.read(ctx)
	m.mu.Lock()
	defer m.mu.Unlock()
	if err == nil {
		reading.startedAt = read.startedAt
		read.reading = reading
	}
	read.err, read.doneAt = err, m.now()
	m.last, m.busy = read, nil
	close(read.done)
}

// stats returns tx_count and bytes as decimal strings. The node publishes no
// minimum fee rate, so min_fee_per_kb_atoms is null.
func (m *mempoolReader) stats(ctx context.Context) (map[string]any, bool) {
	reading, err := m.reading(ctx, time.Time{})
	if err != nil {
		return nil, false
	}
	return map[string]any{
		"tx_count":             strconv.FormatUint(reading.count, 10),
		"bytes":                strconv.FormatUint(reading.size, 10),
		"min_fee_per_kb_atoms": nil,
	}, true
}

// readMempool reads the node's mempool. It does not take the native read gate:
// this is a core Chronik route, not a pinned index read, and holding the gate
// for a long mempool would fail every other page and the live feed's own check
// of the node.
func (p *chronikProxy) readMempool(ctx context.Context) (reading *mempoolReading, err error) {
	read := func() error {
		body, err := p.openMempool(ctx)
		if err != nil {
			return err
		}
		defer body.Close()
		reading, err = decodeMempool(bufio.NewReader(body), p.hashOrder())
		return err
	}
	err = retryWhileBusy(ctx, read)
	return reading, err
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

// decodeMempool walks a TxHistoryPage.
func decodeMempool(r *bufio.Reader, order string) (*mempoolReading, error) {
	reading := &mempoolReading{}
	for {
		num, typ, err := readTag(r)
		if err == io.EOF {
			return reading, nil
		}
		if err != nil {
			return nil, err
		}
		if num != txHistoryPageTxs || typ != protowire.BytesType {
			if err := skipField(r, typ); err != nil {
				return nil, err
			}
			continue
		}
		n, err := binary.ReadUvarint(r)
		if err != nil || n > 1<<40 {
			return nil, errMempoolWire
		}
		raw, err := io.ReadAll(io.LimitReader(r, int64(n)))
		var tx chronikpb.Tx
		if err != nil || uint64(len(raw)) != n || proto.Unmarshal(raw, &tx) != nil {
			return nil, errMempoolWire
		}
		reading.count++
		reading.size += uint64(tx.GetSize())
		reading.newest = append(reading.newest, summarizeTx(&tx, order))
		if len(reading.newest) > 2*mempoolNewest {
			reading.newest = append(reading.newest[:0], reading.newest[len(reading.newest)-mempoolNewest:]...)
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
