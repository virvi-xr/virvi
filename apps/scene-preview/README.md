# Scene code preview

The image a scene code preview (LIV-256) runs in: one Fly app and machine per preview, started and deleted by Virvi's
server (`src/scene-code/preview.ts`). It fetches one version's already-built `bin/index.js` and `scene.json` from
`PREVIEW_SOURCE_URL` with the one-preview `PREVIEW_TOKEN` (spent on use), drops both from its environment, and runs
Decentraland's preview server with `--skip-build`. It never builds or runs a scene's code; that runs only in visitors'
explorers. Visitors open `https://decentraland.org/bevy-web/?preview=true&realm=https://<app>.fly.dev&position=0,0`.

## Build and push

```sh
cd apps/scene-preview
fly deploy --build-only --push --image-label v1 -a virvi-scene-preview
```

The server uses `SCENE_PREVIEW_IMAGE`, else `registry.fly.io/virvi-scene-preview:v1`.
