package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"testing"

	"github.com/google/uuid"
	lk "github.com/livekit/server-sdk-go/v2"
	"github.com/pion/rtp"
)

const exampleKey = "private_Example-key"
const worldRoom = "world-prod-scene-room-auroracity.dcl.eth-bafysample"

func TestSpeakerLinks(t *testing.T) {
	for _, base := range []string{"https://cast2.decentraland.org/s/", "https://decentraland.org/cast/s/"} {
		got, err := speakerKey(" " + base + exampleKey + "\n")
		if got != exampleKey || err != nil {
			t.Fatal("expected a Speaker link")
		}
	}
	for _, base := range []string{"https://cast2.decentraland.org/w/", "https://decentraland.org/cast/w/", "http://cast2.decentraland.org/s/", "https://cast2.decentraland.org.example.org/s/", "https://someone@cast2.decentraland.org/s/", "https://cast2.decentraland.org/s/?key=", "https://cast2.decentraland.org/s/%2F", ""} {
		if _, err := speakerKey(base + exampleKey); err == nil || strings.Contains(err.Error(), exampleKey) {
			t.Fatalf("accepted invalid input or leaked a key for %s", base)
		}
	}
}

type transport func(*http.Request) (*http.Response, error)

func (f transport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestCastGrants(t *testing.T) {
	valid := session{URL: "wss://rtc.example.org", Token: "example-grant", RoomID: worldRoom, Identity: "stream:23:" + uuid.NewString()}
	for _, test := range []struct {
		name   string
		status int
		change func(*session)
	}{
		{"ok", 200, nil},
		{"credentials missing", 200, func(s *session) { s.Token = "" }},
		{"different world", 200, func(s *session) { s.RoomID = strings.Replace(worldRoom, "auroracity", "another", 1) }},
		{"lookalike world", 200, func(s *session) { s.RoomID = strings.Replace(worldRoom, "auroracity", "wrong-auroracity", 1) }},
		{"avatar", 200, func(s *session) { s.Identity = "0x123" }},
		{"insecure", 200, func(s *session) { s.URL = "ws://rtc.example.org" }},
		{"expired", 403, nil},
		{"redirect", 307, nil},
		{"unavailable", 0, nil},
	} {
		t.Run(test.name, func(t *testing.T) {
			client := castClient()
			client.Transport = transport(func(r *http.Request) (*http.Response, error) {
				if r.Method != "POST" || r.URL.String() != gatekeeper || r.Header.Get("Content-Type") != "application/json" {
					t.Fatal("unexpected request")
				}
				var req map[string]string
				if json.NewDecoder(r.Body).Decode(&req) != nil || req["token"] != exampleKey || req["identity"] != "Virvi relay" {
					t.Fatal("unexpected request body")
				}
				if test.status == 0 {
					return nil, errors.New(exampleKey)
				}
				body := valid
				if test.change != nil {
					test.change(&body)
				}
				encoded, _ := json.Marshal(map[string]string{"roomId": body.RoomID, "identity": body.Identity, "url": body.URL, "token": body.Token})
				return &http.Response{Request: r, StatusCode: test.status, Header: http.Header{"Location": {"https://example.invalid/"}}, Body: io.NopCloser(strings.NewReader(string(encoded)))}, nil
			})
			s, err := grant(context.Background(), client, exampleKey, "auroracity.dcl.eth", scene{})
			if test.name == "ok" {
				if s != valid || err != nil {
					t.Fatal("expected Cast grant")
				}
			} else if err == nil || s != (session{}) || strings.Contains(err.Error(), exampleKey) || strings.Contains(err.Error(), valid.Token) {
				t.Fatal("invalid or leaked authorization")
			}
		})
	}
}

func TestOnlyMatchingPublisher(t *testing.T) {
	src := "stream:23:" + uuid.NewString()
	ingress := uuid.NewString() + "-streamer"
	if !eligible(ingress, lk.ParticipantIngress, src) || !eligible("stream:23:"+uuid.NewString(), lk.ParticipantStandard, src) {
		t.Fatal("missed legitimate caster")
	}
	for _, id := range []string{ingress, src, "stream:24:" + uuid.NewString(), "presentation-bot:23:" + uuid.NewString(), "stream:23:guest", "0x123", "guest-streamer"} {
		if eligible(id, lk.ParticipantStandard, src) {
			t.Fatal("non-broadcast participant accepted")
		}
	}
}

func TestRejectLoop(t *testing.T) {
	src := session{RoomID: worldRoom, Identity: "stream:1:" + uuid.NewString()}
	for _, dst := range []session{
		{RoomID: worldRoom, Identity: "stream:2:" + uuid.NewString()},
		{RoomID: worldRoom + "b", Identity: "stream:1:" + uuid.NewString()},
		{},
	} {
		if err := forward(context.Background(), src, dst); err == nil || !strings.Contains(err.Error(), "distinct") {
			t.Fatal("loop was not rejected before joining")
		}
	}
}

const sampleMap = `{
 "version":1, "world":"auroracity.dcl.eth","source":"gardens",
 "scenes":[
  {"id":"mountain","name":"Hjarta · Mountain","base":"0,19","sceneId":"bafymountain"},
  {"id":"gardens","name":"Gardens","base":"0,0","sceneId":"bafygardens"},
  {"id":"park","name":"Park","base":"-1,19","sceneId":"bafypark"}
 ]
}`

func TestWorldMap(t *testing.T) {
	cfg, err := parseConfig(strings.NewReader(sampleMap))
	if err != nil {
		t.Fatal(err)
	}
	scenes := cfg.ordered()
	if len(scenes) != 3 || scenes[0].ID != "gardens" || scenes[1].ID != "mountain" || scenes[2].ID != "park" {
		t.Fatal("expected the source first")
	}
	for _, change := range [][2]string{
		{`"version":1`, `"version":2`},
		{`"version":1`, `"version":1,"token":"private"`},
		{`"base":"0,19"`, `"base":"0,19","speaker":"private"`},
		{"Hjarta · Mountain", "https://example.invalid/private"},
		{"Hjarta · Mountain", "lower\\nUpper"},
		{"Hjarta · Mountain", "park"},
		{"Hjarta · Mountain", strings.Repeat("p", 65)},
		{"0,19", "0,0"},
		{"0,19", "-0,19"},
		{"0,19", "0,2147483648"},
		{"0,19", "-2147483648,19"},
		{`"mountain"`, `"park"`},
		{`"mountain"`, `"bad--slug"`},
		{`"source":"gardens"`, `"source":"other"`},
		{"bafypark", "bafygardens"},
		{"bafypark", "x/y"},
		{"auroracity.dcl.eth", "-bad.dcl.eth"},
		{"auroracity.dcl.eth", "bad..eth"},
		{"auroracity.dcl.eth", "bad.org"},
	} {
		raw := strings.Replace(sampleMap, change[0], change[1], 1)
		if _, err := parseConfig(strings.NewReader(raw)); err == nil {
			t.Errorf("accepted %q", change[1])
		}
	}
	for _, bad := range []string{sampleMap + " {}", sampleMap + strings.Repeat(" ", maxConfigBytes)} {
		if _, err := parseConfig(strings.NewReader(bad)); err == nil {
			t.Error("accepted extra or oversized config")
		}
	}
	s := scenes[0]
	if s.verify(cfg.World, "world-prod-scene-room-auroracity.dcl.eth-bafygardens") != nil {
		t.Fatal("valid room denied")
	}
	if s.verify(cfg.World, "world-prod-scene-room-auroracity.dcl.eth-bafypark") == nil {
		t.Fatal("wrong scene allowed")
	}
	if s.verify(cfg.World, "world-prod-scene-room-other-auroracity.dcl.eth-bafygardens") == nil {
		t.Fatal("wrong world allowed")
	}
}

func TestPairing(t *testing.T) {
	cfg, err := parseConfig(strings.NewReader(sampleMap))
	if err != nil {
		t.Fatal(err)
	}
	calls := 0
	client := castClient()
	client.Transport = transport(func(r *http.Request) (*http.Response, error) {
		calls++
		var req map[string]string
		if json.NewDecoder(r.Body).Decode(&req) != nil {
			t.Fatal("invalid request")
		}
		key := req["token"]
		s := session{RoomID: "world-prod-scene-room-auroracity.dcl.eth-bafy" + key, Token: "example", URL: "wss://example.invalid", Identity: "stream:" + key + ":" + uuid.NewString()}
		body, _ := json.Marshal(s)
		return &http.Response{Request: r, StatusCode: 200, Body: io.NopCloser(strings.NewReader(string(body)))}, nil
	})
	pair := func(keys ...string) ([]session, error) { return authorize(context.Background(), client, cfg, keys) }
	if _, err := pair("gardens", "mountain", "mountain"); err == nil || calls != 0 {
		t.Fatal("duplicate keys must be rejected before going online")
	}
	if _, err := pair("gardens", "", ""); err == nil || calls != 0 {
		t.Fatal("empty outputs must be rejected offline")
	}
	if _, err := pair("other", "mountain", "park"); err == nil || calls != 1 {
		t.Fatal("wrong source must abort")
	}
	for _, mountain := range []string{"", "wrong", "mountain"} {
		rooms, err := pair("gardens", mountain, "park")
		want := 2
		if mountain == "mountain" {
			want = 3
		}
		if err != nil || len(rooms) != want || rooms[0].label != "Gardens [0,0]" || rooms[want-1].label != "Park [-1,19]" {
			t.Fatal("expected healthy outputs to continue")
		}
	}
}

func TestDuplicateDestinations(t *testing.T) {
	room := func(name, id string) session {
		return session{RoomID: name, Identity: "stream:" + id + ":" + uuid.NewString()}
	}
	src := room("source", "1")
	dst := room("mountain", "2")
	for _, second := range []session{room("MOUNTAIN", "3"), room("park", "2"), room("source", "4")} {
		if err := forward(context.Background(), src, dst, second); err == nil || !strings.Contains(err.Error(), "distinct") {
			t.Fatal("duplicate destination escaped preflight")
		}
	}
}

func TestSlowOutputCannotBlockAnotherRoom(t *testing.T) {
	slow := make(chan *rtp.Packet, 1)
	active := make(chan *rtp.Packet, 1)
	f := feed{listeners: map[chan *rtp.Packet]struct{}{slow: {}, active: {}}}
	first := &rtp.Packet{Payload: []byte{1}}
	f.send(first)
	(<-active).Payload[0] = 10
	f.send(&rtp.Packet{Payload: []byte{2}})
	if (<-slow).Payload[0] != 1 || (<-active).Payload[0] != 2 || first.Payload[0] != 1 {
		t.Fatal("queue isolation failed")
	}
}
