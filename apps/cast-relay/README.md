# Virvi Multi-Scene Worlds · Cast relay

One performer starts one Decentraland Cast in the source scene. The relay waits for a broadcaster, subscribes once, then publishes audio and video into each paired room. The artist can use browser Cast or the source scene’s OBS stream key. Each output needs a copy of the media feed. Rehearse with real Decentraland rooms before an event.

## Hosted worker

Deploy the Virvi image with migration 0034. Set `VIRVI_CAST_RELAY_KEY` through the server's secret manager to 32 independently generated random bytes encoded as 64 hex characters. Use the same value across replicas. Rotation requires pairing again. Do not reuse a JWT key or wallet credential. Leave it unset to disable hosting. Outside Docker, point `VIRVI_CAST_RELAY_BIN` at the absolute path to a trusted executable. The SDK only submits signed credentials to the Virvi production API. Verify outbound HTTPS and WebRTC connectivity to Decentraland before enabling real shows.

An owner must opt in under **Sync & Worlds**. The desktop Explorer must sign the request body. Each scene pairs when loaded by the verified World owner. The server stores AES-GCM encrypted grants bound to the setup, wallet, part, deployment and expiry. A short PostgreSQL lease keeps one replica in charge. The supervisor allows eight simultaneous workers per process and rechecks room mappings and ownership about once per minute. Each worker uploads a copy for each output. Watch CPU, egress, connection status and busy rooms before expanding capacity.

The server image includes `/app/virvi-cast-relay`. Virvi starts a worker with `-server` and a positive `-duration` bounded by current authorization. The default is four hours and the maximum is 96 hours. Only the supervisor should launch this mode. It writes one JSON object to the private stdin pipe and closes it. The `config` field holds a World layout pinned to current deployment IDs. The `keys` field maps each scene slug to a distinct private Cast key. Keep this input out of files, command arguments, logs and environment variables. The worker verifies every key with Decentraland before joining rooms. With `-server -check`, verification ends before any room is joined.

At booking transitions, `-wait-clear` requires two seconds of quiet from the source before joining outputs. An ongoing broadcast leaves the relay paused. The worker emits newline-delimited JSON on stdout with a `state` of `paused`, `waiting`, `live`, `failed` or `ended`. Per-output events include a `part` slug and a state of `connected`, `live`, `busy` or `failed`. Live means media has been forwarded to at least one destination. A busy destination disconnects independently. The worker exits after a broadcast, at its time limit, on termination or if its parent process dies. The supervisor rechecks authorization before rearming. Exit code 1 signals failure.

## Manual local fallback

Use these steps only when the hosted relay is off. Keep the operator’s computer awake and online for the entire show.

### Prepare the World

1. In Virvi, choose the source and output scenes for the same Decentraland World. Enable native Decentraland live playback in each scene. Avoid an HTTPS playback override during a Cast rehearsal.
2. Export the World configuration. Place `virvi-world.json` beside the executable or specify its path with `-config FILE`. Export again after a scene is redeployed. The file can hold deployment IDs to verify that the correct private link was issued for each scene.
3. Run `./virvi-cast-relay -check` to inspect the routing offline. Verify the World, source, output names and parcel coordinates. If the output says “check room manually”, the deployment ID is missing. In that case the relay checks the World and distinct rooms but cannot tell which parcel owns each link.
4. As a Decentraland scene administrator, obtain one current **Speaker link** per scene. A Viewer link cannot authorize a relay. Keep all links private, including the output links. Never put them in the World configuration, scene code, terminal arguments, chat or a screenshot.

### Start a show

Open the executable from a private terminal, or double-click the Mac executable beside the configuration file. Enter one Speaker link at each hidden prompt, starting with the source. Press Enter at an output prompt to skip that room. The helper requires at least one output. Wait for each intended output to say **ready**, then start the normal broadcast once, in the source scene.

If an output is already broadcasting, its authorization fails, the room disconnects, or a competing broadcaster starts, that output is skipped or disconnected. Healthy outputs continue. Inspect the terminal for room status. Stop with Control-C and re-arm when you need to restore a failed room. Source loss, broadcaster departure or a second eligible source performer ends the show. The helper never follows a replacement performer into the next booking.

The default timeout is four hours, including the wait after link entry. For a shorter slot use `./virvi-cast-relay -duration 90m`. Stop at the end of the booking. The helper does not read booking state or change a preset.

## What gets sent

- Each Speaker key goes directly to [Decentraland Cast](https://docs.decentraland.org/apis/apis/comms-gatekeeper/cast-2.0) over HTTPS. The helper uses the resulting grants in memory. It may appear on the presenter list. [Decentraland's implementation](https://github.com/decentraland/comms-gatekeeper/blob/main/src/logic/cast/cast.ts) controls grant expiration and room mapping.
- The relay selects one matching Cast speaker or an OBS ingress. It prefers screen share and its audio, then camera and microphone. It does not subscribe to visitors, copy chat, record, mix several presenters or forward a slides bot. It refuses another Virvi relay as input. Use a single relay per group of scenes.
- Each output has an independent WebRTC connection and bounded packet queues. The helper passes media through without transcoding or synchronizing clocks. During rehearsal, test with a beat and a flash, move across each boundary, listen for skips or echo and verify the off-air artwork and booking restoration. The World clients control which player is audible.

## Build and test

Use Go 1.25 or newer in this directory. The version 1 JSON schema follows `packages/shared/src/multi-scene-world.ts`. Each of the 2–16 scenes has a unique `id`, `name` and `base`, plus an optional `sceneId` for its deployed Decentraland entity. The `source` is one of those IDs. All other entries are potential outputs. The layout has no fields for endpoints or credentials.

```sh
go build -trimpath -o virvi-cast-relay .
./virvi-cast-relay -check -config /path/to/virvi-world.json
go test -race ./...
go vet -tags integration ./...
```

To run the media tests, start an isolated LiveKit Server bound to loopback. The tested version is 1.14.1.

```sh
livekit-server --dev --bind 127.0.0.1 --node-ip 127.0.0.1 --config testdata/loopback.yaml
```

In another terminal, run `go test -race -tags integration -count=1 ./...` and stop the local server afterward. The tests use temporary local rooms, synthetic Opus and VP8 frames, and local development credentials. They verify one source connection, delivery to both listeners, visitor exclusion, waiting before the show, startup and mid-show output conflicts, refusal of a relay as source, and quiet outputs after the presenter leaves. They simulate an OBS ingress identity without running OBS. No microphone, live World, private Speaker link or production Virvi server is required.
