package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"sync"
	"time"
	"unicode/utf8"
)

// This is an anonymous, one-shot pipe, never a socket or a path. The worker
// exits after a show so the supervisor must recheck its lease before rearming.
const maxEnvelopeBytes = maxConfigBytes + 16*600 + 128

var errWorker = errors.New("Cast worker failed")

// A quiet show may have no status writes for hours. Stop on reparenting
// even if Node died without sending SIGTERM and stdout is still open.
func watchSupervisor(parent context.Context, ppid func() int, interval time.Duration) (context.Context, context.CancelFunc) {
	ctx, cancel := context.WithCancel(parent)
	owner := ppid()
	go func() {
		ticks := time.NewTicker(interval)
		defer ticks.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticks.C:
				if ppid() != owner {
					cancel()
					return
				}
			}
		}
	}()
	return ctx, cancel
}

type event struct {
	Part  string `json:"part,omitempty"`
	State string `json:"state"`
}

// Never include room names, provider messages, identities or credentials.
// The overall relay becomes live after a packet has gone out to a destination.
type reporter struct {
	mu     sync.Mutex
	out    *json.Encoder
	last   map[string]string
	cancel context.CancelFunc
}

func (r *reporter) emit(part, state string) {
	if r == nil {
		return
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.last[part] == state {
		return
	}
	r.send(part, state)
	if part != "" && r.last[""] != "" {
		global := "waiting"
		for id, s := range r.last {
			if id != "" && s == "live" {
				global = "live"
				break
			}
		}
		if global != r.last[""] {
			r.send("", global)
		}
	}
}

func (r *reporter) send(part, state string) {
	r.last[part] = state
	if err := r.out.Encode(event{part, state}); err != nil {
		r.cancel()
	}
}

func parseEnvelope(r io.Reader) (worldConfig, map[string]string, error) {
	var payload struct {
		Config json.RawMessage   `json:"config"`
		Keys   map[string]string `json:"keys"`
	}
	b, err := io.ReadAll(io.LimitReader(r, maxEnvelopeBytes+1))
	defer clear(b)
	if err != nil || len(b) > maxEnvelopeBytes || !utf8.Valid(b) {
		return worldConfig{}, nil, errWorker
	}
	d := json.NewDecoder(bytes.NewReader(b))
	d.DisallowUnknownFields()
	if d.Decode(&payload) != nil || d.Decode(new(any)) != io.EOF {
		return worldConfig{}, nil, errWorker
	}
	cfg, err := parseConfig(bytes.NewReader(payload.Config))
	if err != nil || len(cfg.Scenes) != len(payload.Keys) {
		return worldConfig{}, nil, errWorker
	}
	seen := map[string]bool{}
	for _, room := range cfg.Scenes {
		key := payload.Keys[room.ID]
		if room.SceneID == "" || !linkKey.MatchString(key) || seen[key] {
			return worldConfig{}, nil, errWorker
		}
		seen[key] = true
	}
	return cfg, payload.Keys, nil
}

// A blocking inherited pipe may not support deadlines or be interruptible
// by Close. Only the read runs in the goroutine. The one-shot worker exits
// without contacting Gatekeeper if the parent goes away before sending EOF.
func readJob(ctx context.Context, input io.Reader) (worldConfig, map[string]string, error) {
	var cfg worldConfig
	var keys map[string]string
	var err error
	done := make(chan struct{})
	go func() {
		cfg, keys, err = parseEnvelope(input)
		close(done)
	}()
	select {
	case <-done:
		return cfg, keys, err
	case <-ctx.Done():
	case <-time.After(10 * time.Second):
	}
	return worldConfig{}, nil, errWorker
}

// Do not join even the source until all credentials are verified against the
// expected world and immutable deployment IDs. The supervisor can issue a
// smaller layout if it wants to leave out an unpaired scene.
func serverGrants(ctx context.Context, client *http.Client, input io.Reader, status *reporter) ([]session, error) {
	cfg, keys, err := readJob(ctx, input)
	if err != nil {
		return nil, errWorker
	}
	defer clear(keys)
	var sessions []session
	for _, room := range cfg.ordered() {
		if ctx.Err() != nil {
			return nil, errWorker
		}
		s, err := grant(ctx, client, keys[room.ID], cfg.World, room)
		if err != nil {
			if ctx.Err() == nil && room.ID != cfg.Source {
				status.emit(room.ID, "failed")
			}
			return nil, errWorker
		}
		s.part = room.ID
		sessions = append(sessions, s)
	}
	if distinct(sessions) != nil {
		return nil, errWorker
	}
	return sessions, nil
}

func serve(parent context.Context, input io.Reader, out io.Writer, client *http.Client, limit time.Duration, check, waitClear bool) (err error) {
	ctx, cancel := context.WithTimeout(parent, limit)
	defer cancel()
	status := &reporter{out: json.NewEncoder(out), last: map[string]string{}, cancel: cancel}
	defer func() {
		if err == nil {
			status.emit("", "ended")
		} else {
			status.emit("", "failed")
		}
	}()
	if limit <= 0 || limit > 96*time.Hour {
		return errWorker
	}
	defer client.CloseIdleConnections()
	sessions, err := serverGrants(ctx, client, input, status)
	if parent.Err() != nil {
		return nil
	}
	if err != nil || check {
		return err
	}
	if relay(ctx, status, waitClear, sessions[0], sessions[1:]...) != nil && ctx.Err() == nil {
		return errWorker
	}
	return nil
}
