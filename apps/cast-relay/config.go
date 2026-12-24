package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"regexp"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"
)

// Downloaded from the Virvi dashboard. These fields only describe routing.
// Neither an authentication endpoint nor a Speaker credential belongs here.
type worldConfig struct {
	Version int     `json:"version"`
	World   string  `json:"world"`
	Source  string  `json:"source"`
	Scenes  []scene `json:"scenes"`
}

type scene struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Base    string `json:"base"`
	SceneID string `json:"sceneId,omitempty"`
}

const maxConfigBytes = 32 * 1024

var (
	worldLabel  = regexp.MustCompile("^[a-z0-9]([a-z0-9-]*[a-z0-9])?$")
	sceneSlug   = regexp.MustCompile("^[a-z][a-z0-9]*(-[a-z0-9]+)*$")
	parcel      = regexp.MustCompile("^(0|-?[1-9][0-9]*),(0|-?[1-9][0-9]*)$")
	entityID    = regexp.MustCompile("^[a-zA-Z0-9]{1,128}$")
	worldRoomID = regexp.MustCompile("(?i)^world-(?:[a-z0-9]+-)*?scene-room-(.+)-([a-z0-9]+)$")
)

func validBase(s string) bool {
	if !parcel.MatchString(s) {
		return false
	}
	for _, n := range strings.Split(s, ",") {
		v, err := strconv.ParseInt(n, 10, 32)
		if err != nil || v < -2147483647 {
			return false
		}
	}
	return true
}

func readConfig(path string) (worldConfig, error) {
	file, err := os.Open(path)
	if err != nil {
		return worldConfig{}, errors.New("download virvi-world.json beside this program or use -config FILE")
	}
	defer file.Close()
	return parseConfig(file)
}

func parseConfig(r io.Reader) (worldConfig, error) {
	raw, err := io.ReadAll(io.LimitReader(r, maxConfigBytes+1))
	if err != nil || len(raw) > maxConfigBytes || !utf8.Valid(raw) {
		return worldConfig{}, errors.New("expected a UTF-8 World config up to 32 KB")
	}
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	var cfg worldConfig
	if decoder.Decode(&cfg) != nil || decoder.Decode(new(any)) != io.EOF || cfg.Version != 1 {
		return worldConfig{}, errors.New("expected one Virvi World config, version 1, without private credentials")
	}
	if len(cfg.World) > 253 || !strings.HasSuffix(cfg.World, ".eth") {
		return worldConfig{}, errors.New("expected a Decentraland World ending in .eth")
	}
	for _, label := range strings.Split(cfg.World, ".") {
		if !worldLabel.MatchString(label) {
			return worldConfig{}, errors.New("invalid World name")
		}
	}
	if len(cfg.Scenes) < 2 || len(cfg.Scenes) > 16 {
		return worldConfig{}, errors.New("choose 2 to 16 scenes")
	}
	ids, labels, bases, entities := map[string]bool{}, map[string]bool{}, map[string]bool{}, map[string]bool{}
	for i, room := range cfg.Scenes {
		label := strings.ToLower(room.Name)
		invalidLabel := room.Name == "" || utf8.RuneCountInString(room.Name) > 64 || strings.Contains(room.Name, "://") || strings.TrimSpace(room.Name) != room.Name ||
			strings.IndexFunc(room.Name, func(r rune) bool { return !unicode.IsPrint(r) }) >= 0
		if invalidLabel || len(room.ID) > 48 || !sceneSlug.MatchString(room.ID) || !validBase(room.Base) ||
			(room.SceneID != "" && !entityID.MatchString(room.SceneID)) {
			return worldConfig{}, fmt.Errorf("invalid scene at position %d", i+1)
		}
		entity := strings.ToLower(room.SceneID)
		if ids[room.ID] || labels[label] || bases[room.Base] || (entity != "" && entities[entity]) {
			return worldConfig{}, errors.New("each scene needs a distinct ID, name, base and deployment")
		}
		ids[room.ID], labels[label], bases[room.Base], entities[entity] = true, true, true, true
	}
	if !ids[cfg.Source] {
		return worldConfig{}, errors.New("source must identify a scene in this World")
	}
	return cfg, nil
}

func (cfg worldConfig) ordered() []scene {
	result := make([]scene, 1, len(cfg.Scenes))
	for _, room := range cfg.Scenes {
		if room.ID == cfg.Source {
			result[0] = room
		} else {
			result = append(result, room)
		}
	}
	return result
}

func (s scene) label() string {
	return fmt.Sprintf("%s [%s]", s.Name, s.Base)
}

// A World name followed by the exact entity suffix, never a substring match.
// A pinned entity protects against accidentally swapping two same-World links.
func (s scene) verify(world, roomID string) error {
	parts := worldRoomID.FindStringSubmatch(roomID)
	if parts == nil || !strings.EqualFold(parts[1], world) {
		return errors.New("Speaker link belongs to a different World or unsupported room")
	}
	if s.SceneID != "" && !strings.EqualFold(parts[2], s.SceneID) {
		return errors.New("Speaker link does not match the configured deployment")
	}
	return nil
}
