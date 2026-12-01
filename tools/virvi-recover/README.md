# virvi-recover

Check and read a Virvi export without Virvi: no account, no sign-in, no internet. One file, no dependencies.

You need [Node.js](https://nodejs.org) 18 or later.

## Get it

- From GitHub releases: https://github.com/virvi-xr/virvi/releases (look for `virvi-recover-v…`). Each release has the file's SHA-256 beside it. Check your download with `shasum -a 256 virvi-recover.mjs`.
- Or from the source: `tools/virvi-recover/virvi-recover.mjs` in https://github.com/virvi-xr/virvi.

## Use it

Get your export from **Settings → Export your data** on virvi.io (or your own Virvi server). Then:

```sh
node virvi-recover.mjs verify  virvi-export.zip          # check every file against its SHA-256
node virvi-recover.mjs summary virvi-export.zip          # the account, scenes, events and BEATs in it
node virvi-recover.mjs events  virvi-export.zip          # each event with its times
node virvi-recover.mjs attendance virvi-export.zip       # each BEAT's claimants and mint transactions
node virvi-recover.mjs attendance virvi-export.zip "Opening night"   # one BEAT, by name or id
node virvi-recover.mjs extract virvi-export.zip my-export            # unpack it, once it checks out
```

`verify` exits with 0 when the export is whole and 1 when anything was changed, damaged, missing or added. The other commands refuse to go on with an export that fails its checks.

## Limits

- It reads exports, it doesn't change them or send them anywhere.
- It reads zips as Virvi writes them, and zips made again by your computer's archive tool. It can't read ZIP64 or password-protected zips.
- It reads export format version 1. From 1.1.0 it shows when BEAT attendance tracking was interrupted. A newer export asks for a newer tool.
- Your uploaded files aren't in the export; `assets.csv` lists their addresses.
- To run your scenes and events again, import the export into a [self-hosted Virvi server](https://virvi.io/docs/self-hosting/overview/) (**Settings → Import a Virvi export**).

GPL-3.0. Copyright Livication LLC.
