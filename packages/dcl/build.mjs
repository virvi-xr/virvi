import { build } from 'esbuild'
import { rollup } from 'rollup'
import { dts } from 'rollup-plugin-dts'

/**
 * Replaces `httpie` (used internally by colyseus.js's XHR transport) with a pure `fetch`-backed
 * implementation at bundle time so `XMLHttpRequest` never appears in the Decentraland scene bundle.
 */
const fetchHttpiePlugin = {
  name: 'virvi-fetch-httpie',
  setup(b) {
    b.onResolve({ filter: /^httpie$/ }, () => ({ path: 'httpie', namespace: 'virvi-fetch-httpie' }))
    b.onLoad({ filter: /.*/, namespace: 'virvi-fetch-httpie' }, () => ({
      loader: 'js',
      contents: `
        async function send(method, uri, opts) {
          opts = opts || {};
          const fn = typeof fetch === 'function' ? fetch : globalThis.fetch;
          if (typeof fn !== 'function') throw new Error('fetch is not available');
          const url = typeof uri === 'string' ? uri : uri.href;
          const headers = Object.assign({}, opts.headers);
          let body = opts.body;
          if (body && typeof body === 'object') {
            body = JSON.stringify(body);
            if (!headers['Content-Type'] && !headers['content-type']) headers['Content-Type'] = 'application/json';
          }
          const res = await fn(url, { method, headers, body });
          const text = typeof res.text === 'function' ? await res.text() : '';
          let data = text;
          if (text) { try { data = JSON.parse(text); } catch {} }
          const outHeaders = {};
          res.headers?.forEach?.((v, k) => { outHeaders[k.toLowerCase()] = v; });
          const out = { statusCode: res.status, statusMessage: res.statusText || '', headers: outHeaders, data };
          if (res.status >= 400) throw out;
          return out;
        }
        export const get = (u, o) => send('GET', u, o);
        export const post = (u, o) => send('POST', u, o);
        export const put = (u, o) => send('PUT', u, o);
        export const patch = (u, o) => send('PATCH', u, o);
        export const del = (u, o) => send('DELETE', u, o);
        export { send };
      `,
    }))
  },
}

await build({
  entryPoints: ['src/index.ts'],
  bundle: true,
  outfile: 'dist/index.js',
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
  plugins: [fetchHttpiePlugin],
  // ~system/* modules are provided by the Decentraland runtime
  external: ['@dcl/sdk', '@dcl/sdk/*', '@dcl/ecs', '@dcl/ecs/*', '~system/*'],
  minify: false,
  sourcemap: true,
})

console.log('Built dist/index.js')

// The types get the same treatment as the code: Virvi's workspace packages are inlined, because none of them is on npm
// and a scene's build type-checks this file (test/published-types.test.mjs). Only Decentraland's own modules stay imports.
const types = await rollup({
  input: 'dist/index.d.ts',
  plugins: [dts({ respectExternal: true })],
  external: (id) => /^(@dcl\/|~system\/)/.test(id),
})
await types.write({ file: 'dist/index.d.ts', format: 'es' })
await types.close()

console.log('Built dist/index.d.ts')
