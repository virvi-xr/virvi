//go:build integration

package main

import (
	"bytes"
	"context"
	"encoding/hex"
	"encoding/json"
	"io"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/livekit/protocol/auth"
	"github.com/livekit/protocol/livekit"
	lk "github.com/livekit/server-sdk-go/v2"
	"github.com/pion/rtp/codecs"
	"github.com/pion/webrtc/v4"
	"github.com/pion/webrtc/v4/pkg/media"
)

// Run against livekit-server --dev --bind 127.0.0.1 --node-ip 127.0.0.1 --port 17880.
// No production credentials, DCL clients, microphones or external media.
func TestCastRoomHandoff(t *testing.T) {
	for _, mode := range []string{"browser", "ingress", "occupied", "armed", "conflict-before", "conflict-during", "relay-input", "after-booking", "idle-booking"} {
		t.Run(mode, func(t *testing.T) { runCastHandoff(t, mode) })
	}
}

func runCastHandoff(t *testing.T, mode string) {
	const frame = 20 * time.Millisecond
	ctx, cancel := context.WithTimeout(context.Background(), 25*time.Second)
	defer cancel()
	local := func(room, id string) session {
		kind := livekit.ParticipantInfo_STANDARD
		if mode == "ingress" && strings.HasSuffix(id, "-streamer") {
			kind = livekit.ParticipantInfo_INGRESS
		}
		token, err := auth.NewAccessToken("devkey", "secret").
			SetKind(kind).SetIdentity(id).SetVideoGrant(&auth.VideoGrant{RoomJoin: true, Room: room}).ToJWT()
		if err != nil {
			t.Fatal(err)
		}
		return session{URL: "ws://127.0.0.1:17880", RoomID: room, Identity: id, Token: token}
	}
	join := func(s session, callbacks *lk.RoomCallback, listen bool) *lk.Room {
		r, err := lk.ConnectToRoomWithToken(s.URL, s.Token, callbacks, lk.WithAutoSubscribe(listen))
		if err != nil {
			t.Fatal(err)
		}
		return r
	}
	access := "stream:" + uuid.NewString() + ":"
	source := local("gardens-"+uuid.NewString(), access+uuid.NewString())
	destAccess := "stream:" + uuid.NewString() + ":"
	dest := local("mountain-"+uuid.NewString(), destAccess+uuid.NewString())
	parkAccess := "stream:" + uuid.NewString() + ":"
	park := local("park-"+uuid.NewString(), parkAccess+uuid.NewString())
	source.part, dest.part, park.part = "gardens", "mountain", "park"
	takeoverID := parkAccess + uuid.NewString()

	// FFmpeg-generated single-frame Opus tones (440/800 Hz) and 16x16 VP8
	// keyframes (blue/red). Distinct payloads catch accidental guest mixing.
	decode := func(s string) []byte {
		data, err := hex.DecodeString(s)
		if err != nil {
			t.Fatal(err)
		}
		return data
	}
	tone := decode("7881a75d6c7e40e600000a3f644cfde7b45933264f56f15dbdc8a3ee57a565cb7563ae7dbef27d9e7c6c7232420d1fbcd53719a897a71830f205bd757d24b4c81e3926d5a1aa751ed00378a6eeabe30910b0d58ea17144537c62cbc25767055dfffa042f04bed81cd59b0c6df57a34")
	blue := decode("b002009d012a1000100000470885858885848802020275aa03f8020cfd2800feff4d12fffc5857f1615fc5857ff1615ffcfcceedc5fce600")
	guestTone := decode("78822d52818b7915b22250bd2d1641b30a0f6684be54137ba4a3872cbb05be3f68f525116cc71133da61c86c96066acb0487d2c1ad8b27095d267882b4d906ba4e16e699b8a73665b3df0ead00a79ba8da1c6bebf97ea4a1e4fce15aad36559e")
	blank := decode("1002009d012a080008000047088585888584880202000c0d6000feffab5080")
	red := decode("f002009d012a1000100000470885858885848802020275aa03f803fa020d4d1800fefd6ef3ffe3993730c4ff8e6dfff1613c0e28c8fff15100")

	publish := func(r *lk.Room, audio, video []byte) func() {
		makeTrack := func(codec webrtc.RTPCodecCapability, options lk.TrackPublicationOptions) *webrtc.TrackLocalStaticSample {
			track, err := webrtc.NewTrackLocalStaticSample(codec, uuid.NewString(), "broadcast")
			if err != nil {
				t.Fatal(err)
			}
			if mode == "relay-input" && strings.HasPrefix(r.LocalParticipant.Identity(), access) {
				options.Stream = relayStream
			}
			if _, err := r.LocalParticipant.PublishTrack(track, &options); err != nil {
				t.Fatal(err)
			}
			return track
		}
		a := makeTrack(webrtc.RTPCodecCapability{MimeType: webrtc.MimeTypeOpus, ClockRate: 48000, Channels: 2},
			lk.TrackPublicationOptions{Source: livekit.TrackSource_MICROPHONE, DisableDTX: true})
		v := makeTrack(webrtc.RTPCodecCapability{MimeType: webrtc.MimeTypeVP8, ClockRate: 90000},
			lk.TrackPublicationOptions{Source: livekit.TrackSource_CAMERA, VideoWidth: 16, VideoHeight: 16})
		return func() {
			if err := a.WriteSample(media.Sample{Data: audio, Duration: frame}); err != nil {
				t.Fatal(err)
			}
			if err := v.WriteSample(media.Sample{Data: video, Duration: frame}); err != nil {
				t.Fatal(err)
			}
		}
	}

	type received struct {
		index    int
		identity string
		kind     webrtc.RTPCodecType
		payload  []byte
	}
	packets := make(chan received, 128)
	listen := func(index int, room session) *lk.Room {
		cb := lk.NewRoomCallback()
		cb.OnTrackSubscribed = func(track *webrtc.TrackRemote, _ *lk.RemoteTrackPublication, peer *lk.RemoteParticipant) {
			go func() {
				for {
					p, _, err := track.ReadRTP()
					if err != nil {
						return
					}
					if len(p.Payload) == 0 {
						continue
					}
					select {
					case packets <- received{index, peer.Identity(), track.Kind(), bytes.Clone(p.Payload)}:
					case <-ctx.Done():
						return
					}
				}
			}()
		}
		return join(local(room.RoomID, "listener"), cb, true)
	}
	if mode == "occupied" {
		occupant := join(local(dest.RoomID, destAccess+uuid.NewString()), nil, false)
		defer occupant.Disconnect()
		publish(occupant, tone, blue)()
		if err := forward(ctx, source, dest); err == nil || err.Error() != "destination already has a broadcaster" {
			t.Fatalf("expected destination conflict, got %v", err)
		}
		return
	}
	viewer := listen(0, dest)
	defer viewer.Disconnect()
	parkViewer := listen(1, park)
	defer parkViewer.Disconnect()
	takeover := func() *lk.Room {
		competing := join(local(park.RoomID, takeoverID), nil, false)
		publish(competing, guestTone, red)()
		return competing
	}
	competing := false
	if mode == "conflict-before" {
		p := takeover()
		defer p.Disconnect()
		competing = true
	}
	guest := join(local(source.RoomID, "0x0000000000000000000000000000000000000001"), nil, false)
	defer guest.Disconnect()
	sendGuest := publish(guest, guestTone, red)
	publisherID := access + uuid.NewString()
	if mode == "ingress" {
		publisherID = uuid.NewString() + "-streamer"
	}
	var presenter *lk.Room
	var sendCast func()
	begin := func() {
		presenter = join(local(source.RoomID, publisherID), nil, false)
		sendCast = publish(presenter, tone, blue)
	}
	waitClear := mode == "after-booking" || mode == "idle-booking"
	if mode != "armed" && mode != "idle-booking" {
		begin()
	}
	defer func() {
		if presenter != nil {
			presenter.Disconnect()
		}
	}()
	if mode == "relay-input" {
		if err := forward(ctx, source, dest, park); err == nil || !strings.Contains(err.Error(), "refusing a relay") {
			t.Fatalf("expected relay input rejection, got %v", err)
		}
		return
	}
	done := make(chan error, 1)
	status := &reporter{out: json.NewEncoder(io.Discard), last: map[string]string{}, cancel: cancel}
	state := func(part string) string {
		status.mu.Lock()
		defer status.mu.Unlock()
		return status.last[part]
	}
	idleSince := time.Now()
	oldShow := mode == "after-booking"
	go func() {
		defer close(done)
		done <- relay(ctx, status, waitClear, source, dest, park)
	}()
	finished := (<-chan error)(done)
	defer func() {
		cancel()
		select {
		case <-done:
		case <-time.After(5 * time.Second):
			t.Error("relay did not shut down")
		}
	}()

	tick := time.NewTicker(frame)
	defer tick.Stop()
	audio, video := [2]int{}, [2]int{}
	parkLeft := false
	idleTicks := 0
	for {
		select {
		case <-ctx.Done():
			t.Fatalf("handoff timed out (audio %v, video %v, presenter online %v)", audio, video, presenter != nil)
		case err := <-finished:
			if err != nil {
				t.Fatalf("relay failed: %v", err)
			}
			if presenter != nil || sendCast == nil {
				t.Fatal("relay stopped during show")
			}
			// Wait for the destination to confirm the tracks disappeared.
			finished = nil
		case p := <-packets:
			if oldShow || sendCast == nil {
				t.Fatal("media crossed the booking boundary")
			}
			if p.index == 1 && p.identity == takeoverID {
				continue
			}
			if p.identity != [2]string{dest.Identity, park.Identity}[p.index] {
				t.Fatalf("unexpected publisher %q", p.identity)
			}
			// LiveKit adds Opus silence and blank 8x8 keyframes at track boundaries.
			// Ignore only these exact filler payloads, never count them as media.
			if p.kind == webrtc.RTPCodecTypeVideo {
				frame, err := new(codecs.VP8Packet).Unmarshal(p.payload)
				if err != nil {
					t.Fatal(err)
				}
				p.payload = frame
				if bytes.Equal(frame, blank) {
					continue
				}
			}
			switch {
			case p.kind == webrtc.RTPCodecTypeAudio && bytes.Equal(bytes.TrimRight(p.payload, "\x00"), []byte{0xf8, 0xff, 0xfe}):
				continue
			case p.kind == webrtc.RTPCodecTypeAudio && bytes.Equal(p.payload, tone):
				audio[p.index]++
			case p.kind == webrtc.RTPCodecTypeVideo && bytes.Equal(p.payload, blue):
				video[p.index]++
			default:
				t.Fatalf("guest or unexpected %s media reached room %d: %x", p.kind, p.index, p.payload)
			}
		case <-tick.C:
			sendGuest()
			peer := viewer.GetParticipantByIdentity(dest.Identity)
			parkPeer := parkViewer.GetParticipantByIdentity(park.Identity)
			if oldShow {
				sendCast()
				if peer != nil || parkPeer != nil || state("") == "waiting" || state("") == "live" {
					t.Fatal("relay joined outputs during the previous booking")
				}
				if state("") == "paused" {
					idleTicks++
					if idleTicks == 20 {
						idleSince = time.Now()
						presenter.Disconnect()
						presenter, sendCast, oldShow = nil, nil, false
						publisherID = access + uuid.NewString()
						idleTicks = 0
					}
				}
				continue
			}
			if sendCast == nil {
				if waitClear && time.Since(idleSince) < 2*time.Second && (peer != nil || parkPeer != nil || state("") == "waiting") {
					t.Fatal("relay armed without two quiet seconds")
				}
				if peer != nil && parkPeer != nil {
					if state("") != "waiting" {
						t.Fatal("relay did not report waiting after arming")
					}
					if len(peer.TrackPublications()) != 0 || len(parkPeer.TrackPublications()) != 0 {
						t.Fatal("guest activated relay before the show")
					}
					idleTicks++
					if idleTicks == 20 {
						begin()
					}
				}
				continue
			}
			if presenter == nil {
				if finished == nil && (peer == nil || len(peer.TrackPublications()) == 0) && (parkPeer == nil || len(parkPeer.TrackPublications()) == 0) {
					return
				}
				continue
			}
			sendCast()

			if competing && !parkLeft && parkPeer == nil {
				// Verify the other output continues after the occupied output is gone.
				parkLeft = true
				audio[0], video[0] = 0, 0
			}
			if audio[0] < 10 || video[0] < 10 {
				continue
			}
			if peer == nil || len(peer.TrackPublications()) != 2 {
				t.Fatal("mountain should receive only two Cast tracks")
			}
			if competing {
				if mode == "conflict-before" && (audio[1] > 0 || video[1] > 0) {
					t.Fatal("initially occupied park received forwarded media")
				}
				if !parkLeft {
					continue
				}
			} else {
				if audio[1] < 10 || video[1] < 10 {
					continue
				}
				if parkPeer == nil || len(parkPeer.TrackPublications()) != 2 {
					t.Fatal("park should receive only two Cast tracks")
				}
				if mode == "conflict-during" {
					p := takeover()
					defer p.Disconnect()
					competing = true
					continue
				}
			}
			// Source plus two outputs must still have just one relay input.
			relays := 0
			admin := lk.NewRoomServiceClient("http://127.0.0.1:17880", "devkey", "secret")
			members, err := admin.ListParticipants(ctx, &livekit.ListParticipantsRequest{Room: source.RoomID})
			if err != nil {
				t.Fatal(err)
			}
			for _, p := range members.GetParticipants() {
				if p.GetIdentity() != publisherID && accessID(p.GetIdentity()) == accessID(source.Identity) {
					relays++
					if len(p.GetTracks()) != 0 {
						t.Fatal("audio or video flowed back to the source")
					}
				}
			}
			if relays != 1 {
				t.Fatalf("expected one relay connection to the source, got %d", relays)
			}
			wantPark := "live"
			if competing {
				wantPark = "busy"
			}
			if state("") != "live" || state("park") != wantPark || state("mountain") != "live" {
				t.Fatalf("incorrect worker status %q mountain %q park %q", state(""), state("mountain"), state("park"))
			}
			presenter.Disconnect()
			presenter = nil
		}
	}
}
