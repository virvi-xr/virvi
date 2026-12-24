package main

import (
	"context"
	"errors"
	"log"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/livekit/protocol/livekit"
	lk "github.com/livekit/server-sdk-go/v2"
)

type session struct {
	URL, Token, RoomID, Identity string
	part                         string
	label                        string
}

const relayStream = "virvi-cast"

// Gatekeeper assigns the identity, independent of the presenter's display name.
// Match the access ID of our authenticated source connection. Never subscribe
// to an avatar, even one promoted to presenter, or to a watcher's microphone.
func accessID(identity string) string {
	parts := strings.Split(identity, ":")
	if len(parts) != 3 || parts[0] != "stream" || uuid.Validate(parts[2]) != nil {
		return ""
	}
	return parts[1]
}

func eligible(identity string, kind lk.ParticipantKind, source string) bool {
	if identity == source || accessID(source) == "" {
		return false
	}
	if kind == lk.ParticipantIngress {
		id, ok := strings.CutSuffix(identity, "-streamer")
		return ok && uuid.Validate(id) == nil
	}
	return kind == lk.ParticipantStandard && accessID(identity) == accessID(source)
}

// A previous speaker grant or slides bot occupying the destination is still
// a conflict even though we would not accept it as a source.
func destinationBusy(dst *lk.Room) bool {
	for _, p := range dst.GetRemoteParticipants() {
		if len(p.TrackPublications()) == 0 {
			continue
		}
		if p.Kind() == lk.ParticipantIngress || accessID(p.Identity()) != "" || strings.HasPrefix(p.Identity(), "presentation-bot:") {
			return true
		}
	}
	return false
}

type input struct {
	owner       *lk.RemoteParticipant
	publication *lk.RemoteTrackPublication
}

// Exactly one broadcaster. Prefer the shared screen and its stereo audio
// over a presenter's camera and microphone. Never mix across participants.
func selectInputs(room *lk.Room, source string) (map[lk.TrackKind]input, error) {
	selected := make(map[lk.TrackKind]input)
	var broadcaster string
	for _, p := range room.GetRemoteParticipants() {
		if !eligible(p.Identity(), p.Kind(), source) {
			continue
		}
		for _, pub := range p.TrackPublications() {
			remote, ok := pub.(*lk.RemoteTrackPublication)
			if !ok {
				continue
			}
			if remote.TrackInfo().GetStream() == relayStream || strings.HasPrefix(remote.Name(), "Virvi Cast ") {
				return nil, errors.New("refusing a relay as an input")
			}
			if broadcaster != "" && broadcaster != p.SID() {
				return nil, errors.New("multiple Cast publishers in the source room")
			}
			broadcaster = p.SID()
			if prev, active := selected[remote.Kind()]; active {
				if prev.publication.Source() == remote.Source() {
					return nil, errors.New("duplicate Cast tracks")
				}
				if remote.Source() != livekit.TrackSource_SCREEN_SHARE && remote.Source() != livekit.TrackSource_SCREEN_SHARE_AUDIO {
					continue
				}
			}
			selected[remote.Kind()] = input{p, remote}
		}
	}
	return selected, nil
}

func join(s session, closed context.CancelFunc) (*lk.Room, error) {
	room, err := lk.ConnectToRoomWithToken(s.URL, s.Token, &lk.RoomCallback{
		OnDisconnected: closed, OnReconnecting: closed,
	}, lk.WithAutoSubscribe(false))
	if err != nil {
		return nil, errors.New("could not join Cast room")
	}
	if room.Name() != s.RoomID || room.LocalParticipant.Identity() != s.Identity {
		room.Disconnect()
		return nil, errors.New("unexpected Cast room or presenter")
	}
	return room, nil
}

var busy = errors.New("destination already has a broadcaster")

// Refuse a loop or duplicate grant before joining any room. Gatekeeper assigns
// a new presenter identity on every request, so compare access IDs as well.
func distinct(sessions []session) error {
	rooms, permissions := map[string]bool{}, map[string]bool{}
	for _, s := range sessions {
		id := accessID(s.Identity)
		room := strings.ToLower(s.RoomID)
		if room == "" || id == "" || rooms[room] || permissions[id] {
			return errors.New("distinct rooms and Cast authorizations are required")
		}
		rooms[room], permissions[id] = true, true
	}
	return nil
}

// One source connection owns subscriptions. Each destination manages its own
// WebRTC session independently, including waiting for codecs and writing RTP.
// There is no read path from the destinations and no data channel forwarding.
func forward(ctx context.Context, source session, destinations ...session) error {
	return relay(ctx, nil, false, source, destinations...)
}

// On a change of booking, treat every existing Cast presenter, OBS ingress
// and slide deck as private to the previous booking. No media subscriptions
// or destination connections exist during this phase.
func waitForQuiet(ctx context.Context, status *reporter, source *lk.Room) error {
	tick := time.NewTicker(50 * time.Millisecond)
	defer tick.Stop()
	var since time.Time
	for {
		if destinationBusy(source) {
			status.emit("", "paused")
			since = time.Time{}
		} else if since.IsZero() {
			since = time.Now()
		} else if time.Since(since) >= 2*time.Second {
			return nil
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-tick.C:
		}
	}
}

func relay(ctx context.Context, status *reporter, waitClear bool, source session, destinations ...session) error {
	if len(destinations) == 0 {
		return errors.New("choose at least one destination")
	}
	if err := distinct(append([]session{source}, destinations...)); err != nil {
		return err
	}
	run, cancel := context.WithCancel(ctx)
	defer cancel()
	src, err := join(source, cancel)
	if err != nil {
		return err
	}
	defer src.Disconnect()
	if waitClear {
		if err := waitForQuiet(run, status, src); err != nil {
			return err
		}
	}
	if run.Err() != nil {
		return errors.New("source disconnected")
	}
	status.emit("", "waiting")

	outputs := make([]chan tracks, len(destinations))
	stopped := make(chan error, len(destinations))
	var wg sync.WaitGroup
	for i, destination := range destinations {
		updates := make(chan tracks, 1)
		outputs[i] = updates
		wg.Add(1)
		go func() {
			defer wg.Done()
			err := sendToRoom(run, status, destination, updates)
			if err != nil && run.Err() == nil {
				if errors.Is(err, busy) {
					status.emit(destination.part, "busy")
				} else {
					status.emit(destination.part, "failed")
				}
				log.Printf("%s offline. %v", destination.label, err)
			}
			stopped <- err
		}()
	}
	defer func() { cancel(); wg.Wait() }()

	active := len(outputs)
	show := new(broadcast)
	ticker := time.NewTicker(100 * time.Millisecond)
	defer ticker.Stop()
	log.Printf("%s connected. Start one Cast broadcast in the source scene.", source.label)
	for {
		select {
		case <-run.Done():
			if ctx.Err() != nil {
				return nil
			}
			return errors.New("source Cast connection interrupted")
		case err := <-stopped:
			active--
			if active == 0 && run.Err() == nil {
				if err != nil {
					return err
				}
				return errors.New("no destinations remain")
			}
		case now := <-ticker.C:
			chosen, err := selectInputs(src, source.Identity)
			if err != nil {
				return err
			}
			if show.sender != "" && len(chosen) == 0 {
				log.Print("Broadcaster left. Relay stopped.")
				return nil
			}
			current, err := show.sync(run, now, chosen)
			if err != nil {
				return err
			}
			for _, out := range outputs {
				// Replace the last snapshot if this room is still negotiating.
				select {
				case <-out:
				default:
				}
				select {
				case out <- current:
				default:
				}
			}
		}
	}
}

func sendToRoom(ctx context.Context, status *reporter, destination session, updates <-chan tracks) error {
	run, cancel := context.WithCancel(ctx)
	defer cancel()
	dst, err := join(destination, cancel)
	if err != nil {
		return err
	}
	defer dst.Disconnect()
	if destinationBusy(dst) {
		return busy
	}
	log.Printf("%s ready.", destination.label)
	status.emit(destination.part, "connected")
	published := map[lk.TrackKind]*output{}
	defer func() {
		for _, o := range published {
			o.cancel()
		}
	}()
	for {
		select {
		case <-run.Done():
			if ctx.Err() != nil {
				return nil
			}
			return errors.New("destination connection interrupted")
		case latest := <-updates:
			if destinationBusy(dst) {
				return busy
			}
			for kind, o := range published {
				if o.feed != latest[kind] {
					o.cancel()
					if err := dst.LocalParticipant.UnpublishTrack(o.local.SID()); err != nil {
						return errors.New("could not end forwarded track")
					}
					delete(published, kind)
				}
			}
			flowing := false
			for kind, feed := range latest {
				if run.Err() != nil || feed.ctx.Err() != nil {
					continue
				}
				o := published[kind]
				if o == nil {
					if destinationBusy(dst) {
						return busy
					}
					o, err = feed.publish(run, dst)
					if err != nil {
						return err
					}
					published[kind] = o
					log.Printf("%s forwarding %s.", destination.label, kind)
				}
				if muted := feed.publication.IsMuted(); o.local.IsMuted() != muted {
					o.local.SetMuted(muted)
				}
				flowing = flowing || o.flowing.Load()
				select {
				case err := <-o.failed:
					return err
				default:
				}
			}
			if flowing {
				status.emit(destination.part, "live")
			} else {
				status.emit(destination.part, "connected")
			}
		}
	}
}
