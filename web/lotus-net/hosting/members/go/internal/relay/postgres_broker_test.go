package relay

import (
	"context"
	"os"
	"strings"
	"testing"
	"time"
)

func TestPostgresShardAndNotifyHelpers(t *testing.T) {
	seenShards := make(map[int]bool)
	for i := 0; i < 256; i++ {
		var topic [TopicByteLen]byte
		topic[0] = byte(i)
		topic[31] = byte(255 - i)
		shard := ShardForTopic(topic)
		if shard < 0 || shard >= NumNotifyShards {
			t.Fatalf("shard out of range: %d", shard)
		}
		seenShards[shard] = true
		ch := ShardChannel(shard)
		if !strings.HasPrefix(ch, "relay_shard_") {
			t.Fatalf("unexpected shard channel: %s", ch)
		}

		payload := FormatNotifyPayload(topic, int64(i+1))
		gotTopic, gotSeq, err := ParseNotifyPayload(payload)
		if err != nil {
			t.Fatalf("ParseNotifyPayload(%q): %v", payload, err)
		}
		if gotTopic != topic || gotSeq != int64(i+1) {
			t.Fatalf("round-trip mismatch: got (%x, %d) want (%x, %d)", gotTopic, gotSeq, topic, i+1)
		}
	}

	if len(seenShards) < 32 {
		t.Fatalf("expected broad shard distribution, got only %d distinct shards", len(seenShards))
	}

	for _, bad := range []string{"", "not-hex:1", strings.Repeat("a", 64) + ":0", strings.Repeat("a", 64) + ":-5", strings.Repeat("a", 64) + ":abc"} {
		if _, _, err := ParseNotifyPayload(bad); err == nil {
			t.Fatalf("expected error for malformed notify payload %q", bad)
		}
	}
}

func TestPostgresSchemaDefinition(t *testing.T) {
	for _, needle := range []string{
		"CREATE UNLOGGED TABLE IF NOT EXISTS relay_messages",
		"topic      BYTEA",
		"seq        BIGSERIAL",
		"ciphertext BYTEA",
		"expires_at TIMESTAMPTZ",
	} {
		if !strings.Contains(RelayMessagesSchemaSQL, needle) {
			t.Fatalf("RelayMessagesSchemaSQL missing %q", needle)
		}
	}
}

func TestPostgresBrokerIntegration(t *testing.T) {
	dbURL := os.Getenv("TEST_DATABASE_URL")
	if dbURL == "" {
		t.Skip("TEST_DATABASE_URL not set; skipping live Postgres integration test")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()

	brokerA, err := NewPostgresBroker(ctx, PostgresBrokerConfig{DatabaseURL: dbURL, Logger: testLogger()})
	if err != nil {
		t.Fatalf("NewPostgresBroker A: %v", err)
	}
	defer func() { _ = brokerA.Close() }()

	brokerB, err := NewPostgresBroker(ctx, PostgresBrokerConfig{DatabaseURL: dbURL, Logger: testLogger()})
	if err != nil {
		t.Fatalf("NewPostgresBroker B: %v", err)
	}
	defer func() { _ = brokerB.Close() }()

	var topic [TopicByteLen]byte
	copy(topic[:], []byte("lotus-postgres-integration-test!"))

	ch, unsub, err := brokerB.Subscribe(ctx, topic)
	if err != nil {
		t.Fatalf("Subscribe: %v", err)
	}
	defer unsub()

	// Allow LISTEN registration to settle on brokerB.
	time.Sleep(150 * time.Millisecond)

	ct := []byte("encrypted-postgres-envelope")
	pubMsg, err := brokerA.Publish(ctx, topic, ct, 60*time.Second)
	if err != nil {
		t.Fatalf("Publish: %v", err)
	}

	select {
	case got := <-ch:
		if got.Seq != pubMsg.Seq || string(got.Ciphertext) != string(ct) {
			t.Fatalf("unexpected message: %+v", got)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for cross-replica Postgres LISTEN/NOTIFY delivery")
	}

	fetched, err := brokerB.FetchAfter(ctx, topic, pubMsg.Seq-1)
	if err != nil {
		t.Fatalf("FetchAfter: %v", err)
	}
	if len(fetched) == 0 || fetched[0].Seq != pubMsg.Seq {
		t.Fatalf("unexpected FetchAfter result: %+v", fetched)
	}
}
