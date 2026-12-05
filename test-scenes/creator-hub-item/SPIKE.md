# Spike: a self-contained Virvi Manager item (2026-12-04)

**Result: works.** A Creator Hub-style scene whose only dependencies are `@dcl/sdk` 7.35.2, `@dcl/asset-packs` 2.32.0 and `@dcl/js-runtime` builds and runs the item without `@virvixr/dcl` installed.

- **How scripts load:** `sdk-commands build` resolves the virtual module `~sdk/script-utils` by reading every `asset-packs::Script` in the scene's composites. It then `import * as`es each script path from the scene folder with esbuild. So relative imports inside the item folder resolve normally.
  - `runScripts` instantiates the **first exported function** of the script module as the class: `new Class(src, entity, ...Object.values(layout.params))`.
  - `src` is the item's folder, such as `assets/asset-packs/virvi_manager`, or `assets/custom/<name>` for a Custom Item.
- **Bundle:** `virvi.bundle.js` (esbuild ESM, `@dcl/sdk/*`, `@dcl/ecs/*` and `~system/*` external), plus `virvi.bundle.d.ts` (the package's rolled-up types), so the scene's type check passes. About 0.95 MB on disk. The scene's production `bin/index.js` was 0.98 MB.
- **Composite:** a `main.composite` needs the `asset-packs::Script` `jsonSchema` (Creator Hub writes it). The catalog item's own `composite.json` doesn't (catalog items omit schemas).
- **Run check:** the built scene was run in the repo's Decentraland sandbox harness (abgen-style, from `packages/adapter-dcl/test/lod-sandbox.test.ts`):
  - The script started with the expected `src`.
  - Virvi connected through its normal path and called `https://api.staging.virvi.io/api/analytics/consent` and `/api/setup/status` (env staging).
  - No evaluation errors.
- **Admin Tools:** Virvi adds its HUD with `ReactEcsRenderer.addUiRenderer` (never `setUiRenderer`), so it doesn't replace a scene's or Admin Tools' UI.
- **Not tested:** a live run inside the Creator Hub app or a desktop explorer. That's the owner's check before submission.

## Using this scene

`node add-item.mjs [env]` copies the real item from `packages/dcl/creator-hub-item/virvi_manager/` into
`assets/asset-packs/virvi_manager/` and writes `main.composite` the way Creator Hub does when the item is dragged in.
The env defaults to `staging`. Then run `npm install` and `npx sdk-commands build`, or `start` to preview it.
