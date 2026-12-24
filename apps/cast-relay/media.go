package main

import (
	"context"
	"errors"
	"sync"
	"sync/atomic"
	"time"

	lk "github.com/livekit/server-sdk-go/v2"
	"github.com/pion/rtcp"
	"github.com/pion/rtp"
	"github.com/pion/webrtc/v4"
)

type tracks map[lk.TrackKind]*feed

type broadcast struct {
	sender     string
	subscribed tracks
}

// The source is pinned to the first performer. Switching screen/camera can
// replace one track without disturbing the other or changing the performer.
func (b *broadcast) sync(ctx context.Context, now time.Time, chosen map[lk.TrackKind]input) (tracks, error) {
	if b.subscribed == nil {
		b.subscribed = tracks{}
	}
	for kind, f := range b.subscribed {
		if f.publication != chosen[kind].publication {
			f.cancel()
			_ = f.publication.SetSubscribed(false)
			delete(b.subscribed, kind)
		}
	}
	ready := tracks{}
	for kind, in := range chosen {
		if b.sender != "" && b.sender != in.owner.SID() {
			return nil, errors.New("source presenter changed")
		}
		b.sender = in.owner.SID()
		f := b.subscribed[kind]
		if f == nil {
			if err := in.publication.SetSubscribed(true); err != nil {
				return nil, errors.New("Cast subscription refused")
			}
			run, stop := context.WithCancel(ctx)
			f = &feed{input: in, ctx: run, cancel: stop, waitingSince: now, listeners: map[chan *rtp.Packet]struct{}{}}
			b.subscribed[kind] = f
		}
		if f.track == nil {
			track := in.publication.TrackRemote()
			if track == nil {
				if in.publication.IsMuted() {
					f.waitingSince = now
				}
				if now.Sub(f.waitingSince) > 15*time.Second {
					return nil, errors.New("Cast media did not arrive")
				}
				continue
			}
			f.track = track
			f.ended = make(chan struct{})
			go f.read()
		}
		select {
		case <-f.ended:
			// The SFU may end RTP just before the unpublish notification.
			if f.endedAt.IsZero() {
				f.endedAt = now
			}
			if now.Sub(f.endedAt) > time.Second {
				return nil, errors.New("source media interrupted")
			}
			continue
		default:
			ready[kind] = f
		}
	}
	return ready, nil
}

type feed struct {
	input
	ctx                   context.Context
	cancel                context.CancelFunc
	waitingSince, endedAt time.Time
	track                 *webrtc.TrackRemote
	ended                 chan struct{}
	mu                    sync.Mutex
	listeners             map[chan *rtp.Packet]struct{}
}

func (f *feed) read() {
	defer close(f.ended)
	for f.ctx.Err() == nil {
		packet, _, err := f.track.ReadRTP()
		if err != nil {
			return
		}
		if f.publication.IsMuted() {
			continue
		}
		// Transport extension IDs and contributing source IDs belong to the
		// sending room. Each receiving connection negotiates its own headers.
		packet.Extension = false
		packet.Extensions = nil
		packet.ExtensionProfile = 0
		packet.CSRC = nil
		f.send(packet)
	}
}

func (f *feed) send(packet *rtp.Packet) {
	f.mu.Lock()
	defer f.mu.Unlock()
	for queue := range f.listeners {
		// Each WebRTC connection mutates its own RTP header. Never block the
		// source or another room on a slow destination.
		select {
		case queue <- packet.Clone():
		default:
		}
	}
}

type output struct {
	flowing atomic.Bool
	feed    *feed
	local   *lk.LocalTrackPublication
	cancel  context.CancelFunc
	failed  chan error
}

func (f *feed) publish(ctx context.Context, dst *lk.Room) (*output, error) {
	track := f.track
	video := track.Kind() == webrtc.RTPCodecTypeVideo
	requestKeyframe := func() {
		if video {
			f.owner.WritePLI(track.SSRC())
		}
	}
	out, err := lk.NewLocalTrack(track.Codec().RTPCodecCapability, lk.WithRTCPHandler(func(packet rtcp.Packet) {
		switch packet.(type) {
		case *rtcp.PictureLossIndication, *rtcp.FullIntraRequest:
			requestKeyframe()
		}
	}))
	if err != nil {
		return nil, errors.New("unsupported Cast codec")
	}
	// PublishTrack can return before WebRTC finishes negotiating RTP header
	// extensions. Only write after the SDK has finished binding this track.
	bound := make(chan struct{}, 1)
	out.OnBind(func() {
		select {
		case bound <- struct{}{}:
		default:
		}
	})
	info := f.publication.TrackInfo()
	pub, err := dst.LocalParticipant.PublishTrack(out, &lk.TrackPublicationOptions{
		Name: "Virvi Cast " + string(f.publication.Kind()), Source: f.publication.Source(),
		VideoWidth: int(info.GetWidth()), VideoHeight: int(info.GetHeight()), Stereo: info.GetStereo(), Stream: relayStream,
	})
	if err != nil {
		_ = out.Close()
		return nil, errors.New("could not publish to the destination")
	}

	run, cancel := context.WithCancel(ctx)
	output := &output{feed: f, local: pub, cancel: cancel, failed: make(chan error, 1)}
	go func() {
		defer out.Close()
		select {
		case <-run.Done():
			return
		case <-f.ctx.Done():
			return
		case <-time.After(15 * time.Second):
			output.failed <- errors.New("destination media did not bind")
			return
		case <-bound:
		}
		queue := make(chan *rtp.Packet, 64)
		f.mu.Lock()
		f.listeners[queue] = struct{}{}
		f.mu.Unlock()
		defer func() { f.mu.Lock(); delete(f.listeners, queue); f.mu.Unlock() }()
		requestKeyframe()
		for {
			select {
			case <-run.Done():
				return
			case <-f.ctx.Done():
				return
			case packet := <-queue:
				if run.Err() != nil || f.ctx.Err() != nil {
					return
				}
				if !out.IsBound() || f.publication.IsMuted() {
					continue
				}
				if err := out.WriteRTP(packet, nil); err != nil {
					output.failed <- errors.New("destination media write failed")
					return
				}
				output.flowing.Store(true)
			}
		}
	}()
	return output, nil
}
