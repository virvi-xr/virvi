package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"path/filepath"
	"regexp"
	"strings"
	"syscall"
	"time"

	"github.com/go-logr/logr"
	"github.com/livekit/protocol/logger"
	lk "github.com/livekit/server-sdk-go/v2"
	"golang.org/x/term"
)

const gatekeeper = "https://comms-gatekeeper.decentraland.org/cast/streamer-token"

var (
	linkKey = regexp.MustCompile("^[A-Za-z0-9_-]{8,512}$")

	badLink = errors.New("expected a private Decentraland Cast Speaker link")
)

// Only accept a Speaker URL, never an arbitrary server, viewer link or OBS URL.
func speakerKey(raw string) (string, error) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.Scheme != "https" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || u.ForceQuery || u.RawPath != "" {
		return "", badLink
	}
	var prefix string
	switch u.Host {
	case "cast2.decentraland.org":
		prefix = "/s/"
	case "decentraland.org":
		prefix = "/cast/s/"
	default:
		return "", badLink
	}
	key, ok := strings.CutPrefix(u.Path, prefix)
	if !ok || !linkKey.MatchString(key) {
		return "", badLink
	}
	return key, nil
}

func readLink(ctx context.Context, label string, optional bool) (string, error) {
	fd := int(os.Stdin.Fd())
	state, err := term.GetState(fd)
	if err != nil {
		return "", errors.New("cannot open a private prompt")
	}
	fmt.Fprintf(os.Stderr, "%s Cast Speaker link (hidden): ", label)
	defer fmt.Fprintln(os.Stderr)
	entry := make(chan []byte, 1)
	go func() {
		b, err := term.ReadPassword(fd)
		if err != nil {
			clear(b)
			close(entry)
			return
		}
		entry <- b
	}()
	select {
	case <-ctx.Done():
		_ = term.Restore(fd, state)
		return "", ctx.Err()
	case b, ok := <-entry:
		defer clear(b)
		if !ok {
			return "", errors.New("could not read a private link")
		}
		if optional && len(b) == 0 {
			return "", nil
		}
		return speakerKey(string(b))
	}
}

// Never log HTTP bodies, connection errors, room credentials or participant IDs.
func grant(ctx context.Context, client *http.Client, key, world string, expected scene) (session, error) {
	data, err := json.Marshal(map[string]string{"token": key, "identity": "Virvi relay"})
	if err != nil {
		return session{}, errors.New("could not prepare Cast request")
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, gatekeeper, bytes.NewReader(data))
	if err != nil {
		return session{}, errors.New("could not prepare Cast request")
	}
	req.Header.Set("Content-Type", "application/json")
	res, err := client.Do(req)
	if err != nil {
		return session{}, errors.New("could not reach Decentraland Cast")
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return session{}, errors.New("Cast authorization failed, check that the Speaker link is current")
	}
	var s session
	if err := json.NewDecoder(io.LimitReader(res.Body, 65536)).Decode(&s); err != nil {
		return session{}, errors.New("invalid Cast response")
	}
	addr, err := url.Parse(s.URL)
	if err != nil || addr.Scheme != "wss" || addr.Hostname() == "" || addr.User != nil || addr.RawQuery != "" || addr.Fragment != "" || s.Token == "" || accessID(s.Identity) == "" {
		return session{}, errors.New("invalid Cast grant")
	}
	if err := expected.verify(world, s.RoomID); err != nil {
		return session{}, err
	}
	return s, nil
}

func castClient() *http.Client {
	return &http.Client{Timeout: 12 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
}

// Separate link entry from network access so the short-lived Cast grants
// aren't expiring while the operator copies links from other scenes.
func authorize(ctx context.Context, client *http.Client, cfg worldConfig, keys []string) ([]session, error) {
	rooms := cfg.ordered()
	if len(keys) != len(rooms) || keys[0] == "" {
		return nil, errors.New("a source Speaker link is required")
	}
	seen := map[string]bool{}
	for _, key := range keys {
		if key == "" {
			continue
		}
		if seen[key] {
			return nil, errors.New("use a distinct Speaker link per scene")
		}
		seen[key] = true
	}
	if len(seen) < 2 {
		return nil, errors.New("at least one destination Speaker link is required")
	}
	authorized := []session{}
	for i, s := range rooms {
		if keys[i] == "" {
			continue
		}
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		grant, err := grant(ctx, client, keys[i], cfg.World, s)
		if err != nil {
			if i == 0 {
				return nil, fmt.Errorf("source: %w", err)
			}
			log.Printf("%s skipped. %v", s.label(), err)
			continue
		}
		grant.label = s.label()
		authorized = append(authorized, grant)
	}
	if len(authorized) < 2 {
		return nil, errors.New("no authorized destinations")
	}
	return authorized, nil
}

func run(ctx context.Context, cfg worldConfig, limit time.Duration) error {
	if !term.IsTerminal(int(os.Stdin.Fd())) {
		return errors.New("use a private terminal for hidden link entry")
	}
	if limit <= 0 {
		return errors.New("set a positive end time for this show")
	}
	fmt.Fprintln(os.Stderr, "Check each room before pasting its private Speaker link. Press Enter to skip an output.")
	rooms := cfg.ordered()
	keys := make([]string, len(rooms))
	for i, room := range rooms {
		role := "Output"
		if i == 0 {
			role = "Source"
		}
		key, err := readLink(ctx, role+" "+room.label(), i != 0)
		if err != nil {
			return err
		}
		keys[i] = key
	}
	ctx, cancel := context.WithTimeout(ctx, limit)
	defer cancel()
	client := castClient()
	sessions, err := authorize(ctx, client, cfg, keys)
	clear(keys)
	client.CloseIdleConnections()
	if err != nil {
		return err
	}
	return forward(ctx, sessions[0], sessions[1:]...)
}

func launch() error {
	server := flag.Bool("server", false, "accept one pinned World and its private keys through stdin from Virvi")
	waitClear := flag.Bool("wait-clear", false, "require two seconds of idle source before arming (server only)")
	limit := flag.Duration("duration", 4*time.Hour, "stop after this long, including wait time")
	path := flag.String("config", "", "World JSON file (default virvi-world.json beside the executable)")
	check := flag.Bool("check", false, "validate local routing offline, or verify Cast grants without joining in server mode")
	flag.Usage = func() {
		fmt.Fprintln(os.Stderr, "Virvi | Multi-Scene Worlds\nArm one Cast show with private Speaker links. Start one broadcast in the source scene.")
		flag.PrintDefaults()
	}
	flag.Parse()
	if flag.NArg() != 0 {
		flag.Usage()
		return errors.New("unexpected command argument")
	}
	if *server {
		log.SetOutput(io.Discard)
		lk.SetLogger(logger.LogRLogger(logr.Discard()))
		ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
		defer cancel()
		if *path != "" {
			return errors.New("server mode reads stdin only")
		}
		ctx, stop := watchSupervisor(ctx, os.Getppid, 2*time.Second)
		defer stop()
		return serve(ctx, os.Stdin, os.Stdout, castClient(), *limit, *check, *waitClear)
	}
	if *waitClear {
		return errors.New("use -wait-clear with -server")
	}
	if *path == "" {
		exe, err := os.Executable()
		if err != nil {
			return errors.New("specify the World with -config FILE")
		}
		*path = filepath.Join(filepath.Dir(exe), "virvi-world.json")
	}
	cfg, err := readConfig(*path)
	if err != nil {
		return err
	}
	fmt.Fprintln(os.Stderr, "Virvi | Multi-Scene Worlds |", cfg.World)
	for i, s := range cfg.ordered() {
		role := "Output"
		if i == 0 {
			role = "Source"
		}
		detail := "check room manually"
		if s.SceneID != "" {
			detail = "pinned deployment"
		}
		fmt.Fprintf(os.Stderr, "%s  %s (%s)\n", role, s.label(), detail)
	}
	if *check {
		return nil
	}
	lk.SetLogger(logger.LogRLogger(logr.Discard()))
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	return run(ctx, cfg, *limit)
}

func main() {
	if err := launch(); err != nil {
		if errors.Is(err, context.Canceled) {
			return
		}
		log.Print(err)
		os.Exit(1)
	}
}
