package txalerts

import (
	"context"
	"errors"
	"slices"

	"github.com/givelotus/lotus/sdk/go/address"

	"github.com/givelotus/lotus/web/lotus-net/hosting/members/go/internal/payreq"
)

// Registrar is the inbox routes' view of the store: it accepts addresses of the
// watched networks only and keeps them in canonical form.
type Registrar struct {
	Store    Store
	Networks []address.Network
}

func (r Registrar) registration(addr, pubkey string) (Registration, error) {
	decoded, err := address.Decode(addr)
	if err != nil || !slices.Contains(r.Networks, decoded.Network) {
		return Registration{}, payreq.ErrAlertAddress
	}
	return Registration{Address: decoded.String(), Pubkey: pubkey}, nil
}

// Register turns alerts on for addr.
func (r Registrar) Register(ctx context.Context, addr, pubkey string) error {
	reg, err := r.registration(addr, pubkey)
	if err != nil {
		return err
	}
	if err := r.Store.Register(ctx, reg); errors.Is(err, ErrFull) {
		return payreq.ErrAlertsFull
	} else {
		return err
	}
}

// Unregister turns alerts off for addr.
func (r Registrar) Unregister(ctx context.Context, addr, pubkey string) error {
	reg, err := r.registration(addr, pubkey)
	if err != nil {
		return err
	}
	return r.Store.Unregister(ctx, reg)
}
