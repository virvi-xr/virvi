#!/usr/bin/env bash
# Check that a Virvi site runs the code in the public repo (LIV-165). Needs git, docker, curl, node and the GitHub CLI.
#   bash scripts/verify-release.sh                       # virvi.io
#   WEB=https://my.host API=https://my.host bash scripts/verify-release.sh   # a self-hosted install built by its own CI
#
# 1. Asks the server which commit it runs (/api/transparency).
# 2. Checks GitHub's signed build record: the image was built by this repo's CI from that commit.
# 3. Rebuilds the website from that commit in Docker, with the same public build settings, and compares every file's
#    SHA-256 with the manifest the site serves and with the files the site actually serves.
set -euo pipefail

WEB="${WEB:-https://virvi.io}"
API="${API:-https://api.virvi.io}"
REPO="${REPO:-virvi-xr/virvi}"
for tool in git docker curl node gh; do command -v "$tool" >/dev/null || { echo "Needs $tool"; exit 2; }; done
node -e 'process.exit(typeof fetch === "function" ? 0 : 1)' || { echo "Needs Node 18 or newer (this is $(node -v))"; exit 2; }
gh attestation --help >/dev/null 2>&1 || { echo "Needs GitHub CLI 2.49 or newer for '\''gh attestation'\'' (this is $(gh --version | head -1))"; exit 2; }

if [[ ! "$REPO" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]]; then
  echo "FAIL: invalid REPO (${REPO})"
  exit 2
fi
node -e '
for (const [label, raw] of [["WEB", process.argv[1]], ["API", process.argv[2]]]) {
  if (/[\x00-\x1f\x7f]/.test(raw)) { console.error(`FAIL: invalid ${label} URL`); process.exit(2) }
  let u
  try { u = new URL(raw) } catch { console.error(`FAIL: invalid ${label} URL`); process.exit(2) }
  if ((u.protocol !== "https:" && u.protocol !== "http:") || u.username || u.password) {
    console.error(`FAIL: unsafe ${label} URL`)
    process.exit(2)
  }
}
' "$WEB" "$API"

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
fail=0

echo "1. What ${API} says it runs"
curl -fsS --max-time 30 "${API}/api/transparency" > "$work/info.json"
field() {
  node -e '
const fs = require("node:fs")
const info = JSON.parse(fs.readFileSync(process.argv[1], "utf8"))
const key = process.argv[2]
const v = info && typeof info === "object" && Object.hasOwn(info, key) ? info[key] : null
process.stdout.write(v == null ? "" : String(v))
' "$work/info.json" "$1"
}
commit="$(field commit)"
image="$(field image)"
if [ -z "$commit" ] || [ "$(field verified)" != "true" ]; then
  echo "   FAIL: the server wasn't built by public CI (release $(field release)), so there's nothing to check it against"
  exit 1
fi
if [[ ! "$commit" =~ ^[0-9a-f]{40}$ ]]; then
  echo "   FAIL: server reported an invalid commit SHA"
  exit 1
fi
if [[ ! "$image" =~ ^[a-z0-9][a-z0-9._/-]*(:[0-9a-f]{40}|@sha256:[0-9a-f]{64})$ ]]; then
  echo "   FAIL: server reported an invalid OCI image reference"
  exit 1
fi
if [[ "$image" == *:* && "$image" != *@* && "${image##*:}" != "$commit" ]]; then
  echo "   FAIL: image tag (${image##*:}) does not match reported commit (${commit})"
  exit 1
fi
echo "   commit ${commit}"

echo "2. GitHub's signed build record for ${image}"
if gh attestation verify "oci://${image}" --repo "$REPO" >/dev/null 2>"$work/attest.err"; then
  echo "   PASS: built by ${REPO}'s CI"
else
  echo "   FAIL: no valid attestation"; sed 's/^/   /' "$work/attest.err"; fail=1
fi

echo "3. Rebuilding the website from that commit"
build_args_lines="$(node -e '
const fs = require("node:fs")
const info = JSON.parse(fs.readFileSync(process.argv[1], "utf8"))
const a = info && typeof info === "object" && info.buildArgs ? info.buildArgs : {}
if (typeof a !== "object" || Array.isArray(a)) { console.error("FAIL: invalid buildArgs"); process.exit(1) }
for (const [k, v] of Object.entries(a)) {
  if (!/^NEXT_PUBLIC_[A-Z0-9_]+$/.test(k)) {
    console.error(`FAIL: disallowed buildArg key ${k}`)
    process.exit(1)
  }
  if (typeof v !== "string" || /[\x00-\x1f\x7f]/.test(v) || v.length > 2048) {
    console.error(`FAIL: invalid buildArg value for ${k}`)
    process.exit(1)
  }
  console.log(`${k}=${v}`)
}
' "$work/info.json")"
args=()
while IFS= read -r kv; do [ -n "$kv" ] && args+=(--build-arg "$kv"); done <<< "$build_args_lines"
git clone -q "https://github.com/${REPO}.git" "$work/src"
git -C "$work/src" checkout -q -- "$commit"
docker build -q --target builder ${args[@]+"${args[@]}"} --build-arg "VIRVI_COMMIT=${commit}" -t "virvi-verify:${commit:0:12}" "$work/src" >/dev/null
cid="$(docker create "virvi-verify:${commit:0:12}")"
docker cp "$cid:/app/apps/web/out/release-manifest.json" "$work/rebuilt.json" >/dev/null
docker rm "$cid" >/dev/null

curl -fsS --max-time 30 "${WEB}/release-manifest.json" > "$work/live.json"
cat > "$work/compare.js" <<'EOF'
const [rebuiltPath, livePath, web] = process.argv.slice(2)
const { createHash } = require('node:crypto')
const fs = require('node:fs')
const loadFiles = (p) => {
  const parsed = JSON.parse(fs.readFileSync(p, 'utf8'))
  if (!parsed || typeof parsed !== 'object' || !parsed.files || typeof parsed.files !== 'object' || Array.isArray(parsed.files)) {
    throw new Error(`Invalid manifest structure in ${p}`)
  }
  return parsed.files
}
const rebuilt = loadFiles(rebuiltPath)
const live = loadFiles(livePath)
const names = [...new Set([...Object.keys(rebuilt), ...Object.keys(live)])].sort()
const unsafeName = (n) => !n || n.startsWith('/') || n.includes('\\') || /[\x00-\x1f\x7f]/.test(n) || n.split('/').some((seg) => seg === '' || seg === '.' || seg === '..')
const badNames = names.filter(unsafeName)
if (badNames.length) {
  console.log(`   FAIL: manifest contains unsafe file path(s): ${badNames.slice(0, 10).join(', ')}`)
  process.exit(1)
}
const differ = names.filter((n) => !Object.hasOwn(rebuilt, n) || !Object.hasOwn(live, n) || rebuilt[n] !== live[n])
if (differ.length) {
  console.log(`   FAIL: the site's manifest differs from the rebuild in ${differ.length} file(s):`)
  for (const n of differ.slice(0, 50)) console.log(`     ${n}`)
  process.exit(1)
}
console.log(`   PASS: the site's manifest matches the rebuild (${names.length} files)`)
;(async () => {
  console.log('4. Checking the files the site actually serves')
  const base = web.replace(/\/+$/, '')
  const bad = []
  for (const n of names) {
    const res = await fetch(`${base}/${n}`, { signal: AbortSignal.timeout(30_000) })
    const hash = res.ok ? createHash('sha256').update(Buffer.from(await res.arrayBuffer())).digest('hex') : `HTTP ${res.status}`
    if (hash !== rebuilt[n]) bad.push(`${n} (${hash.startsWith('HTTP') ? hash : 'different bytes'})`)
  }
  if (bad.length) { console.log(`   FAIL: ${bad.length} served file(s) differ:`); for (const b of bad.slice(0, 50)) console.log(`     ${b}`); process.exit(1) }
  console.log(`   PASS: every served file matches (${names.length})`)
})().catch((err) => { console.error(`   FAIL: ${err.message}`); process.exit(1) })
EOF
node "$work/compare.js" "$work/rebuilt.json" "$work/live.json" "$WEB" || fail=1

[ "$fail" -eq 0 ] && echo "PASS: ${WEB} runs commit ${commit} of github.com/${REPO}" || { echo "FAIL: see above"; exit 1; }
