package storage

import (
	"context"
	"errors"
)

// MaxPushAlerts bounds how many address registrations the server keeps.
const MaxPushAlerts = 10000

// ErrPushAlertsFull indicates the registration limit has been reached.
var ErrPushAlertsFull = errors.New("push alert registrations are full")

// PushAlert asks for a push alert on Topic whenever Address has activity.
// Topic is the opaque topic hash the wallet's devices subscribed to at the
// push service, so this server never sees a device token.
type PushAlert struct {
	Address string
	Topic   string
}

// PushAlertStore persists push alert registrations.
type PushAlertStore interface {
	AddPushAlert(ctx context.Context, alert PushAlert) error
	RemovePushAlert(ctx context.Context, alert PushAlert) error
	PushAlerts(ctx context.Context) ([]PushAlert, error)
}

// AddPushAlert registers alert; registering it again is a no-op.
func (s *MemoryStore) AddPushAlert(ctx context.Context, alert PushAlert) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, ok := s.alerts[alert]; !ok && len(s.alerts) >= MaxPushAlerts {
		return ErrPushAlertsFull
	}
	if s.alerts == nil {
		s.alerts = make(map[PushAlert]struct{})
	}
	s.alerts[alert] = struct{}{}
	return nil
}

// RemovePushAlert removes alert if it is registered.
func (s *MemoryStore) RemovePushAlert(ctx context.Context, alert PushAlert) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	s.mu.Lock()
	delete(s.alerts, alert)
	s.mu.Unlock()
	return nil
}

// PushAlerts returns every registration.
func (s *MemoryStore) PushAlerts(ctx context.Context) ([]PushAlert, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]PushAlert, 0, len(s.alerts))
	for alert := range s.alerts {
		out = append(out, alert)
	}
	return out, nil
}

// AddPushAlert registers alert; registering it again is a no-op.
func (s *PostgresStore) AddPushAlert(ctx context.Context, alert PushAlert) error {
	// An existing row always matches, so only a new row can hit the limit.
	tag, err := s.pool.Exec(ctx, `
		INSERT INTO push_alerts (address, topic_hash)
		SELECT $1, $2
		WHERE EXISTS (SELECT 1 FROM push_alerts WHERE address = $1 AND topic_hash = $2)
		   OR (SELECT count(*) FROM push_alerts) < $3
		ON CONFLICT (address, topic_hash) DO UPDATE SET topic_hash = EXCLUDED.topic_hash`,
		alert.Address, alert.Topic, MaxPushAlerts)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrPushAlertsFull
	}
	return nil
}

// RemovePushAlert removes alert if it is registered.
func (s *PostgresStore) RemovePushAlert(ctx context.Context, alert PushAlert) error {
	_, err := s.pool.Exec(ctx, `DELETE FROM push_alerts WHERE address = $1 AND topic_hash = $2`, alert.Address, alert.Topic)
	return err
}

// PushAlerts returns every registration.
func (s *PostgresStore) PushAlerts(ctx context.Context) ([]PushAlert, error) {
	rows, err := s.pool.Query(ctx, `SELECT address, topic_hash FROM push_alerts`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []PushAlert
	for rows.Next() {
		var alert PushAlert
		if err := rows.Scan(&alert.Address, &alert.Topic); err != nil {
			return nil, err
		}
		out = append(out, alert)
	}
	return out, rows.Err()
}
