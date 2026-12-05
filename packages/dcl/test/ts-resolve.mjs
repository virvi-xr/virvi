// Lets node --test load src/*.ts files that import their siblings as './x.js' (the TypeScript/ESM convention):
// a relative .js specifier that doesn't exist resolves to the .ts file next to it.
import { register } from 'node:module'

register('data:text/javascript,' + encodeURIComponent(`
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
export async function resolve(specifier, context, next) {
  if (/^\\.\\.?\\//.test(specifier) && specifier.endsWith('.js') && context.parentURL?.startsWith('file:')) {
    const ts = new URL(specifier.replace(/\\.js$/, '.ts'), context.parentURL)
    if (!existsSync(fileURLToPath(new URL(specifier, context.parentURL))) && existsSync(fileURLToPath(ts))) return next(ts.href, context)
  }
  return next(specifier, context)
}`))
