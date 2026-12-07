// Lets node --test load src/*.ts files (including on Node 20 without native TS stripping)
// that import their siblings as './x.js' (the TypeScript/ESM convention).
import { register } from 'node:module'

register('./ts-hooks.mjs', import.meta.url)
