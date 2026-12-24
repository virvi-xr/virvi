package main

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"
)

const envelope = `{"config":` + sampleMap + `,"keys":{"mountain":"mock_mount","park":"mock_park","gardens":"mock_garden"}}`

func TestSupervisorDiesWithOpenPipe(t *testing.T) {
	var ppid atomic.Int32
	ppid.Store(321)
	ctx, cancel := watchSupervisor(context.Background(), func() int { return int(ppid.Load()) }, time.Millisecond)
	defer cancel()
	reader, writer := io.Pipe()
	defer writer.Close()
	done := make(chan error, 1)
	var out bytes.Buffer
	go func() { done <- serve(ctx, reader, &out, castClient(), time.Hour, false, false) }()
	select {
	case <-done:
		t.Fatal("stopped before supervisor exit")
	case <-time.After(10 * time.Millisecond):
	}
	ppid.Store(1)
	select {
	case err := <-done:
		if err != nil || out.String() != "{\"state\":\"ended\"}\n" {
			t.Fatal("not a clean worker shutdown")
		}
	case <-time.After(time.Second):
		t.Fatal("orphaned worker kept running")
	}
}

func TestPrivatePipe(t *testing.T) {
	cfg, keys, err := parseEnvelope(strings.NewReader(envelope))
	if err != nil || cfg.Source != "gardens" || keys["mountain"] != "mock_mount" {
		t.Fatal("valid pipe rejected")
	}
	for _, invalid := range []string{
		"", envelope + "{}", strings.Repeat(" ", maxEnvelopeBytes) + envelope,
		strings.Replace(envelope, "mock_park", "mock_mount", 1),
		strings.Replace(envelope, "mock_park", "short", 1),
		strings.Replace(envelope, "mock_park", "https://example.org/s/mock_park", 1),
		strings.Replace(envelope, "mock_park", strings.Repeat("x", 513), 1),
		strings.Replace(envelope, `"park":"mock_park",`, "", 1),
		strings.Replace(envelope, `"park":"mock_park"`, `"park":"mock_park","extra":"mock_extra"`, 1),
		strings.Replace(envelope, `"keys"`, `"log":true,"keys"`, 1),
		strings.Replace(envelope, `,"sceneId":"bafypark"`, "", 1),
		strings.Replace(envelope, "bafypark", "bafygardens", 1),
		strings.Replace(envelope, "mock_park", "\xff", 1),
	} {
		if _, _, err := parseEnvelope(strings.NewReader(invalid)); err != errWorker {
			t.Fatal("invalid envelope accepted or raw error exposed")
		}
	}
}

func TestCheckPinnedRooms(t *testing.T) {
	for _, mode := range []string{"ok", "swapped", "expired", "duplicate-grant", "too-long", "invalid-source", "canceled"} {
		t.Run(mode, func(t *testing.T) {
			cancelCtx, cancel := context.WithCancel(context.Background())
			defer cancel()
			client := castClient()
			count := 0
			client.Transport = transport(func(r *http.Request) (*http.Response, error) {
				count++
				if r.Method != "POST" || r.URL.String() != gatekeeper {
					t.Fatal("unexpected request")
				}
				var body map[string]string
				if json.NewDecoder(r.Body).Decode(&body) != nil {
					t.Fatal("unexpected body")
				}
				id := map[string]string{"mock_park": "park", "mock_mount": "mountain", "mock_garden": "gardens"}[body["token"]]
				if id == "" {
					t.Fatal("unexpected secret")
				}
				room, access, code := id, id, 200
				switch mode {
				case "swapped":
					if id == "mountain" {
						room = "park"
					}
				case "invalid-source":
					if id == "gardens" {
						room = "mountain"
					}
				case "expired":
					if id == "park" {
						code = 401
					}
				case "duplicate-grant":
					access = "gardens"
				}
				reply, _ := json.Marshal(session{RoomID: "world-prod-scene-room-auroracity.dcl.eth-bafy" + room, Token: "sensitive-grant", URL: "wss://example.invalid", Identity: "stream:" + access + ":" + uuid.NewString()})
				return &http.Response{Request: r, StatusCode: code, Body: io.NopCloser(bytes.NewReader(reply))}, nil
			})
			var out bytes.Buffer
			limit := 96 * time.Hour
			if mode == "too-long" {
				limit++
			}
			if mode == "canceled" {
				cancel()
			}
			err := serve(cancelCtx, strings.NewReader(envelope), &out, client, limit, true, false)
			switch mode {
			case "ok", "canceled":
				want := 3
				if mode == "canceled" {
					want = 0
				}
				if err != nil || count != want || out.String() != "{\"state\":\"ended\"}\n" {
					t.Fatal("unexpected success status")
				}
			default:
				if err != errWorker || !strings.HasSuffix(out.String(), "{\"state\":\"failed\"}\n") || strings.Contains(out.String(), "mock") || strings.Contains(out.String(), "sensitive") || strings.Contains(out.String(), "stream:") {
					t.Fatal("unexpected output or secret exposure")
				}
				if mode == "expired" && !strings.Contains(out.String(), `{"part":"park","state":"failed"}`) {
					t.Fatal("missing expired-room status")
				}
				if mode == "invalid-source" && count != 1 {
					t.Fatal("continued with invalid source")
				}
				if mode == "too-long" && count != 0 {
					t.Fatal("sent requests before validation")
				}
			}
		})
	}
}

func TestStatusIsBounded(t *testing.T) {
	var out bytes.Buffer
	r := &reporter{out: json.NewEncoder(&out), last: map[string]string{}, cancel: func() { t.Fatal("unexpected write failure") }}
	for _, e := range []event{{"", "paused"}, {"", "waiting"}, {"park", "connected"}, {"park", "live"}, {"mountain", "live"}, {"park", "busy"}, {"mountain", "failed"}, {"", "failed"}} {
		for i := 0; i < 40; i++ {
			r.emit(e.Part, e.State)
		}
	}
	var overall []string
	count := 0
	d := json.NewDecoder(&out)
	for d.More() {
		var e event
		if d.Decode(&e) != nil {
			t.Fatal("invalid event")
		}
		if e.Part == "" {
			overall = append(overall, e.State)
		}
		count++
	}
	if count != 10 || strings.Join(overall, ",") != "paused,waiting,live,waiting,failed" {
		t.Fatalf("unexpected sequence %d %v", count, overall)
	}
}
