package storage

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"
)

// exercisePushAlerts checks registration, repeat registration and removal.
func exercisePushAlerts(t *testing.T, store PushAlertStore) {
	t.Helper()
	ctx := context.Background()
	first := PushAlert{Address: "xpi1first", Topic: strings.Repeat("a", 64)}
	second := PushAlert{Address: "xpi1first", Topic: strings.Repeat("b", 64)}
	for _, alert := range []PushAlert{first, second, first} {
		if err := store.AddPushAlert(ctx, alert); err != nil {
			t.Fatalf("AddPushAlert(%+v): %v", alert, err)
		}
	}
	list := func() []PushAlert {
		t.Helper()
		got, err := store.PushAlerts(ctx)
		if err != nil {
			t.Fatal(err)
		}
		slices.SortFunc(got, func(a, b PushAlert) int { return strings.Compare(a.Topic, b.Topic) })
		return got
	}
	if got := list(); !slices.Equal(got, []PushAlert{first, second}) {
		t.Fatalf("after registering: %+v", got)
	}
	// Removing one pair leaves the address's other topic, and is repeatable.
	for range 2 {
		if err := store.RemovePushAlert(ctx, first); err != nil {
			t.Fatal(err)
		}
	}
	if got := list(); !slices.Equal(got, []PushAlert{second}) {
		t.Fatalf("after removing: %+v", got)
	}
}

func TestMemoryPushAlerts(t *testing.T) {
	store := NewMemoryStore()
	exercisePushAlerts(t, store)

	ctx := context.Background()
	for i := 1; i < MaxPushAlerts; i++ {
		if err := store.AddPushAlert(ctx, PushAlert{Address: fmt.Sprint("xpi1fill", i), Topic: strings.Repeat("c", 64)}); err != nil {
			t.Fatal(err)
		}
	}
	existing := PushAlert{Address: "xpi1first", Topic: strings.Repeat("b", 64)}
	if err := store.AddPushAlert(ctx, existing); err != nil {
		t.Fatalf("re-registering at the limit: %v", err)
	}
	if err := store.AddPushAlert(ctx, PushAlert{Address: "xpi1extra", Topic: strings.Repeat("c", 64)}); !errors.Is(err, ErrPushAlertsFull) {
		t.Fatalf("expected ErrPushAlertsFull, got %v", err)
	}
}
