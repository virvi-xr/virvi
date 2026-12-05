// Puts the Virvi Manager item into this test scene the way Creator Hub does when you drag it in: its files go to
// assets/asset-packs/virvi_manager/ and its entity (with {assetPath} filled in) goes into assets/scene/main.composite.
// Run from this folder: node add-item.mjs
import fs from 'node:fs'
import path from 'node:path'

const item = path.join(import.meta.dirname, '..', '..', 'packages', 'dcl', 'creator-hub-item', 'virvi_manager')
const dest = path.join(import.meta.dirname, 'assets', 'asset-packs', 'virvi_manager')
fs.rmSync(dest, { recursive: true, force: true })
fs.cpSync(item, dest, { recursive: true })

const assetPath = 'assets/asset-packs/virvi_manager'
const composite = JSON.parse(fs.readFileSync(path.join(item, 'composite.json'), 'utf8').replaceAll('{assetPath}', assetPath))
const scriptSchema = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'script-schema.json'), 'utf8'))
const ENTITY = '512'
const components = [
  { name: 'core::Transform', data: { [ENTITY]: { json: { position: { x: 8, y: 0, z: 8 }, scale: { x: 1, y: 1, z: 1 }, rotation: { x: 0, y: 0, z: 0, w: 1 }, parent: 0 } } } },
  // Creator Hub writes core-schema components with their schema; this scene only needs the item's own
  ...composite.components.filter((c) => !c.name.startsWith('core-schema::')).map((c) => ({
    name: c.name,
    ...(c.name === 'asset-packs::Script' ? { jsonSchema: scriptSchema } : {}),
    data: { [ENTITY]: c.data['0'] },
  })),
]
const env = process.argv[2] ?? 'staging'
const script = components.find((c) => c.name === 'asset-packs::Script').data[ENTITY].json.value[0]
const layout = JSON.parse(script.layout)
layout.params.env.value = env
script.layout = JSON.stringify(layout)
fs.writeFileSync(path.join(import.meta.dirname, 'assets', 'scene', 'main.composite'), JSON.stringify({ version: 1, components }, null, 2) + '\n')
console.log(`Virvi Manager added (env ${env})`)
