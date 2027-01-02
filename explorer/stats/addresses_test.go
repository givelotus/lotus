package main

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/givelotus/lotus/explorer/stats/chronikpb"
)

const walletA, walletB, walletC, walletD = "aa", "bb", "cc", "dd"

func branchOf(name string) string {
	if name == "treasury" {
		return defaultTreasuryBranch
	}
	return strings.Repeat(name, 32)
}

// coinScript is an output as the node's core routes give it.
func coinScript(flags byte, atoms int64, extra string, names ...string) []byte {
	script := binary.LittleEndian.AppendUint64([]byte{flags}, uint64(atoms))
	script = append(append(script, mustHex(extra)...), byte(len(names)))
	for _, name := range names {
		script = append(script, mustHex(branchOf(name))...)
	}
	script = append(script, byte(len(names)))
	for i := range names {
		script = append(script, 1, byte(i))
	}
	return script
}

func pay(atoms int64, names ...string) *chronikpb.TxOutput {
	return &chronikpb.TxOutput{OutputScript: coinScript(0, atoms, "", names...), Sats: atoms}
}

// ledgerNode is a node whose blocks are made from the transactions given to it.
type ledgerNode struct {
	fake   *fakeChronik
	mu     sync.Mutex
	blocks map[string][]*chronikpb.Tx
	nextTx int
}

func (n *ledgerNode) tx(inputs []*chronikpb.TxInput, outputs ...*chronikpb.TxOutput) *chronikpb.Tx {
	n.nextTx++
	return &chronikpb.Tx{Txid: mustHex(digest(0x10000 + n.nextTx)), Inputs: inputs, Outputs: outputs}
}

func (n *ledgerNode) coinbase(outputs ...*chronikpb.TxOutput) *chronikpb.Tx {
	tx := n.tx([]*chronikpb.TxInput{{PrevOut: &chronikpb.OutPoint{Txid: mustHex(zeroHash)}}}, outputs...)
	tx.IsCoinbase = true
	return tx
}

func spend(tx *chronikpb.Tx, output int) *chronikpb.TxInput {
	o := tx.Outputs[output]
	return &chronikpb.TxInput{PrevOut: &chronikpb.OutPoint{Txid: tx.Txid, OutIdx: uint32(output)}, OutputScript: o.OutputScript, Sats: o.Sats, IsLegacy: o.IsLegacy}
}

// extend adds a block to the chain; the hash of another branch's block differs.
func (n *ledgerNode) extend(chain []block, branch int, txs ...*chronikpb.Tx) []block {
	n.mu.Lock()
	defer n.mu.Unlock()
	height := len(chain)
	b := block{int64(height), firstDay + int64(height), int64(len(txs)), digest(height + 1 + branch*1000), zeroHash}
	if height > 0 {
		b.parent = chain[height-1].hash
	}
	n.blocks[b.hash] = txs
	return append(slices.Clone(chain), b)
}

func (n *ledgerNode) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if !strings.HasPrefix(r.URL.Path, "/block-txs/") {
		n.fake.ServeHTTP(w, r)
		return
	}
	n.mu.Lock()
	defer n.mu.Unlock()
	txs := n.blocks[convertNodeHash(path.Base(r.URL.Path), defaultNodeHashOrder)]
	page, _ := strconv.Atoi(r.URL.Query().Get("page"))
	size, _ := strconv.Atoi(r.URL.Query().Get("page_size"))
	if txs == nil || size < 1 || size > 200 {
		http.Error(w, "no such block or page", http.StatusNotFound)
		return
	}
	writeProto(w, &chronikpb.TxHistoryPage{Txs: txs[min(page*size, len(txs)):min((page+1)*size, len(txs))], NumTxs: uint32(len(txs))})
}

func TestBlockFinder(t *testing.T) {
	to := func(name string, amount int64) paidOutput { return paidOutput{amount, branchOf(name)} }
	treasury := to("treasury", 25)
	for name, tc := range map[string]struct {
		paid []paidOutput
		want string
	}{
		"solo":                       {[]paidOutput{to(walletA, 76), treasury}, branchOf(walletA)},
		"solo in two outputs":        {[]paidOutput{to(walletA, 40), to(walletA, 36), treasury}, branchOf(walletA)},
		"solo with a staking reward": {[]paidOutput{to(walletA, 51), to(walletB, 25), treasury}, branchOf(walletA)},
		"pool":                       {[]paidOutput{to(walletA, 75), to(walletB, 1), treasury}, finderShared},
		"one worker and a pool fee":  {[]paidOutput{to(walletA, 72), to("treasury", 4), treasury}, finderShared},
		"no address":                 {[]paidOutput{{76, otherCoins}, treasury}, finderUnknown},
		"another treasury slate":     {[]paidOutput{to(walletA, 76), to(walletB, 25)}, finderUnknown},
	} {
		if got := blockFinder(tc.paid); got != tc.want {
			t.Errorf("%s: %s", name, got)
		}
	}
}

func TestPostgresAddresses(t *testing.T) {
	pg := newTestPostgres(t)
	admin := pg.open(t, fixtureAdmin)
	ctx, cancel := context.WithTimeout(t.Context(), time.Minute)
	defer cancel()

	node := &ledgerNode{blocks: make(map[string][]*chronikpb.Tx)}
	chain := node.extend(nil, 0, node.coinbase(&chronikpb.TxOutput{OutputScript: []byte{0x51}, Sats: 100, IsLegacy: true}),
		node.coinbase(&chronikpb.TxOutput{OutputScript: []byte{0x51}, Sats: 7, IsLegacy: true})) // The genesis block has two.
	first := node.coinbase(pay(75, walletA), pay(25, "treasury"))
	chain = node.extend(chain, 0, first)
	for len(chain) < 101 { // Until the first reward can be spent.
		chain = node.extend(chain, 0, node.coinbase(pay(75, walletD), pay(25, "treasury")))
	}
	// Block 101 is found by a pool. In it A spends its reward, burns some and
	// pays B, who pays on in the same block; the node lists the later one first.
	message := &chronikpb.TxOutput{OutputScript: append([]byte{0x6a}, coinScript(2, 5, "", walletA)...), Sats: 5}
	token := &chronikpb.TxOutput{OutputScript: coinScript(1, 9, digest(77), walletC)}
	toB := node.tx([]*chronikpb.TxInput{spend(first, 0)}, pay(50, walletB), message, token, pay(19, walletA))
	mint := &chronikpb.TxInput{PrevOut: &chronikpb.OutPoint{Txid: mustHex(digest(77))}, IsMint: true}
	toC := node.tx([]*chronikpb.TxInput{spend(toB, 0), mint}, pay(30, walletC), pay(20, walletA, walletB))
	chain = node.extend(chain, 0, node.coinbase(pay(40, walletB), pay(35, walletA), pay(25, "treasury")), toC, toB)
	old := node.extend(chain, 0, node.coinbase(pay(50, walletA), pay(25, walletB), pay(25, "treasury")),
		node.tx([]*chronikpb.TxInput{spend(toC, 0), spend(toB, 2)}, pay(30, walletA)))

	id := identity{"fixture-testnet", binding{digest(99), chain[0].hash, digest(100)}, chain[1].hash}
	node.fake = &fakeChronik{binding: id.Binding}
	node.fake.set(old, "")
	server := httptest.NewServer(node)
	t.Cleanup(server.Close)
	upstream := source{base: mustParseURL(t, server.URL), http: sourceClient(), id: id, hashOrder: defaultNodeHashOrder}

	if _, err := admin.Exec(ctx, `CREATE ROLE lotus_stats_owner LOGIN; CREATE ROLE lotus_stats_stage_chain LOGIN; CREATE ROLE lotus_stats_stage_sources LOGIN; CREATE ROLE lotus_stats_stage_reader LOGIN; GRANT CREATE ON DATABASE lotus_stats_test TO lotus_stats_owner`); err != nil {
		t.Fatal(err)
	}
	if err := (store{db: pg.open(t, fixtureOwner), id: id}).initManaged(ctx, "stage"); err != nil {
		t.Fatal(err)
	}
	writer := store{db: pg.open(t, "lotus_stats_stage_chain"), id: id}
	reader := store{db: pg.open(t, "lotus_stats_stage_reader"), id: id}
	follow := func(chain []block) {
		t.Helper()
		if chain != nil {
			node.fake.set(chain, "")
			if err := reconcile(ctx, writer, upstream); err != nil {
				t.Fatal(err)
			}
		}
		if err := followAddresses(ctx, writer, upstream); err != nil {
			t.Fatal(err)
		}
	}
	type holding struct{ atoms, mined, immature string }
	type finder struct{ recent, all int64 }
	names := make(map[string]string)
	for _, name := range []string{walletA, walletB, walletC, walletD, "treasury"} {
		names[convertNodeHash(branchOf(name), defaultNodeHashOrder)] = name
	}
	check := func(subject, height, total, other string, top map[string]holding, finders map[string]finder) {
		t.Helper()
		got, err := reader.topAddresses(ctx)
		if err != nil {
			t.Fatal(err)
		}
		if !got.Complete || got.AsOf.Height != height || got.TotalAtoms != total || got.OtherAtoms != other || got.Addresses != strconv.Itoa(len(top)) {
			t.Fatalf("%s: %+v", subject, got)
		}
		gotTop, gotFinders := make(map[string]holding), make(map[string]finder)
		previous := int64(1 << 62)
		for _, row := range got.Top {
			atoms, _ := strconv.ParseInt(row.Atoms, 10, 64)
			if atoms > previous || row.Treasury != (names[row.Branch] == "treasury") {
				t.Fatalf("%s: wrong order or treasury label: %+v", subject, got.Top)
			}
			previous = atoms
			gotTop[names[row.Branch]] = holding{row.Atoms, row.MinedAtoms, row.ImmatureAtoms}
		}
		for _, row := range got.Finders {
			gotFinders[row.Kind+names[row.Branch]] = finder{row.Recent, row.All}
		}
		if !reflect.DeepEqual(gotTop, top) {
			t.Fatalf("%s: holdings\n%v\nwant\n%v", subject, gotTop, top)
		}
		if !reflect.DeepEqual(gotFinders, finders) {
			t.Fatalf("%s: finders\n%v\nwant\n%v", subject, gotFinders, finders)
		}
	}

	if err := reconcile(ctx, writer, upstream); err != nil {
		t.Fatal(err)
	}
	if early, err := reader.topAddresses(ctx); err != nil || early.Complete || len(early.Top) != 0 || early.AsOf.Height != "-1" || early.TipHeight != "102" {
		t.Fatalf("before the count: %+v %v", early, err)
	}
	// 10,200 atoms paid, 5 burned and 1 left as a fee. Of the heights 4 to 102
	// no reward can be spent yet.
	checkOld := func(subject string) {
		t.Helper()
		check(subject, "102", "10194", "20", map[string]holding{
			walletD:    {"7425", "7425", "7275"},
			"treasury": {"2550", "2550", "2475"},
			walletA:    {"134", "85", "85"},
			walletB:    {"65", "65", "65"},
		}, map[string]finder{"address" + walletA: {1, 2}, "address" + walletD: {98, 99}, "shared": {1, 1}})
	}
	follow(nil)
	checkOld("first count")
	follow(nil)
	checkOld("nothing new")

	// Another block 102 and two more replace the last block: what it paid and
	// spent is undone. C's coin is unspent again, and A spends the coin that
	// needs A and B.
	odd := node.coinbase(pay(60, walletC), pay(40, walletB))
	fork := node.extend(chain, 1, odd)
	fork = node.extend(fork, 1, node.coinbase(pay(75, walletD), pay(25, "treasury")), node.tx([]*chronikpb.TxInput{spend(toC, 1)}, pay(20, walletA)))
	follow(fork)
	check("after the reorganisation", "103", "10294", "0", map[string]holding{
		walletD:    {"7500", "7500", "7275"},
		"treasury": {"2550", "2550", "2450"},
		walletC:    {"90", "60", "60"},
		walletB:    {"80", "80", "80"},
		walletA:    {"74", "35", "35"},
	}, map[string]finder{"address" + walletA: {0, 1}, "address" + walletD: {98, 100}, "shared": {1, 1}, "unknown": {1, 1}})
	follow(old)
	checkOld("back again")

	// A shorter chain with nothing new to add.
	follow(chain)
	if short, err := reader.topAddresses(ctx); err != nil || short.AsOf.Height != "101" || short.TotalAtoms != "10094" {
		t.Fatalf("shorter chain: %+v %v", short, err)
	}
	follow(old)
	checkOld("after the shorter chain")

	// None of the kept blocks is in the served chain: it counts from genesis.
	if _, err := admin.Exec(ctx, `UPDATE lotus_stats.address_blocks SET hash = reverse(hash)`); err != nil {
		t.Fatal(err)
	}
	follow(nil)
	checkOld("counted again")

	// Balances that disagree with the supply are not published.
	supply := func(atoms int) {
		t.Helper()
		if _, err := admin.Exec(ctx, `UPDATE lotus_stats.blocks SET issued_total_atoms = $1, protocol_burned_total_atoms = 1, output_burned_total_atoms = 5 WHERE height = 103`, atoms); err != nil {
			t.Fatal(err)
		}
	}
	next := node.extend(old, 0, node.coinbase(pay(75, walletD), pay(25, "treasury")))
	node.fake.set(next, "")
	if err := reconcile(ctx, writer, upstream); err != nil {
		t.Fatal(err)
	}
	supply(10301)
	if err := followAddresses(ctx, writer, upstream); !errors.Is(err, errAddressSupply) {
		t.Fatalf("wrong supply: %v", err)
	}
	checkOld("after a refused block")
	supply(10300)
	follow(nil)

	// A block too large for one response is read in smaller pages.
	large := []*chronikpb.Tx{node.coinbase(pay(75, walletD), pay(25, "treasury"))}
	for range 3 {
		large = append(large, node.tx([]*chronikpb.TxInput{{PrevOut: mint.PrevOut, IsMint: true, InputScript: make([]byte, 7<<20)}}))
	}
	follow(node.extend(next, 0, large...))
	if got, err := reader.topAddresses(ctx); err != nil || got.AsOf.Height != "104" || got.TotalAtoms != "10394" {
		t.Fatalf("large block: %+v %v", got, err)
	}
}

func TestTopAddressesRoute(t *testing.T) {
	id := identity{"fixture-testnet", binding{digest(99), digest(1), digest(100)}, digest(2)}
	served := addressRanking{Binding: displayIdentity(id, defaultNodeHashOrder).Binding, Complete: true, TotalAtoms: "7"}
	server := &explorerServer{cfg: webConfig{statsIdentity: id, nodeHashOrder: defaultNodeHashOrder}, hasStats: true}
	server.statsRead = func(_ context.Context, route string) ([]byte, error) {
		if route != addressStatsPath {
			return nil, fmt.Errorf("read %s", route)
		}
		return json.Marshal(served)
	}
	get := func(method string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		server.ServeHTTP(w, httptest.NewRequest(method, explorerAPIPrefixes[0]+addressesRoute, nil))
		return w
	}
	w := get(http.MethodGet)
	var body struct{ Data addressRanking }
	if json.Unmarshal(w.Body.Bytes(), &body) != nil || w.Code != http.StatusOK || body.Data.TotalAtoms != "7" {
		t.Fatalf("%d %s", w.Code, w.Body)
	}
	if w := get(http.MethodPost); w.Code != http.StatusMethodNotAllowed {
		t.Fatalf("POST: %d", w.Code)
	}
	served.Binding.Genesis = digest(3)
	if w := get(http.MethodGet); w.Code != http.StatusServiceUnavailable {
		t.Fatalf("the ranking of another chain: %d %s", w.Code, w.Body)
	}
	server.hasStats = false
	if w := get(http.MethodGet); w.Code != http.StatusNotFound {
		t.Fatalf("without statistics: %d", w.Code)
	}
}
