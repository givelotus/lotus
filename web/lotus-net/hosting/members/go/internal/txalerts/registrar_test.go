package txalerts

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/givelotus/lotus/sdk/go/address"

	"github.com/givelotus/lotus/web/lotus-net/hosting/members/go/internal/payreq"
)

func TestRegistrarAcceptsOnlyWatchedNetworks(t *testing.T) {
	ctx := context.Background()
	store := NewMemoryStore()
	registrar := Registrar{Store: store, Networks: []address.Network{address.Mainnet}}
	mainnet := testAddress(t, address.Mainnet, 1).String()
	testnet := testAddress(t, address.Testnet, 1).String()

	for _, bad := range []string{testnet, "not-an-address", ""} {
		if err := registrar.Register(ctx, bad, key("a")); !errors.Is(err, payreq.ErrAlertAddress) {
			t.Errorf("Register(%q) = %v, want ErrAlertAddress", bad, err)
		}
		if err := registrar.Unregister(ctx, bad, key("a")); !errors.Is(err, payreq.ErrAlertAddress) {
			t.Errorf("Unregister(%q) = %v, want ErrAlertAddress", bad, err)
		}
	}
	// Differently written forms of one address are one registration.
	for _, form := range []string{mainnet, strings.ToUpper(mainnet)} {
		if err := registrar.Register(ctx, form, key("a")); err != nil {
			t.Fatalf("Register(%q): %v", form, err)
		}
	}
	regs, _ := store.Registrations(ctx)
	if len(regs) != 1 || regs[0] != (Registration{Address: mainnet, Pubkey: key("a")}) {
		t.Fatalf("registrations = %v", regs)
	}
	if err := registrar.Unregister(ctx, mainnet, key("a")); err != nil {
		t.Fatal(err)
	}
	if regs, _ := store.Registrations(ctx); len(regs) != 0 {
		t.Fatalf("registrations after removal = %v", regs)
	}

	store.regs = map[Registration]struct{}{}
	for i := range MaxRegistrations {
		store.regs[Registration{Address: string(rune(i)), Pubkey: key("f")}] = struct{}{}
	}
	if err := registrar.Register(ctx, mainnet, key("a")); !errors.Is(err, payreq.ErrAlertsFull) {
		t.Fatalf("Register when full = %v, want ErrAlertsFull", err)
	}
}
