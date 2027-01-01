---
title: Use Virvi with your AI agent
description: Point Claude Code, Cursor, Codex or any coding agent at these docs to set up your own Virvi server or build advanced features on Virvi.
sidebar:
  order: 1
---

These docs are written so an AI agent can read them as well as you. Give your agent one link and it can find the rest.

## The links to give your agent

| What | URL |
|---|---|
| Index of every page, with Markdown links | `https://virvi.io/docs/llms.txt` |
| All the docs in one file | `https://virvi.io/docs/llms-full.txt` |
| Any single page as Markdown | add `.md` to its path, e.g. `https://virvi.io/docs/self-hosting/overview.md` |
| The MCP server, for agents that use tools | `https://api.virvi.io/mcp` (see [Connect with MCP](#connect-with-mcp)) |

The site also answers `https://virvi.io/llms.txt`, the conventional place agents look first.

If your agent can't browse, download `llms-full.txt` and add it to the conversation or your project.

## Connect with MCP

Agents that support the Model Context Protocol (MCP), such as Claude, Cursor and others, can connect to Virvi directly and work on your scenes with tools, without writing requests themselves.

**Sign in through the agent (OAuth).** In an agent that connects with OAuth, such as Claude's custom connectors, add `https://api.virvi.io/mcp` as a remote MCP server and choose to connect. Your browser opens virvi.io, where you sign in and choose what the agent can do: **Read only** or **Full access**, and optionally **Only some scenes**. Choose **Allow**, and you're sent back to the agent. The connection lasts 90 days and shows in **Settings → API Keys** as a **Connected app**, with its activity; delete it there to cut the agent off.

**Or use an API key.** For agents that take a header instead:

1. In the dashboard, open **Settings → API Keys** and create a key. Choose **Read only** if the agent should only look, or **Full access** to let it change things. Tick **Only some scenes** and pick them to keep the agent to those scenes: it then can't see or change anything else, including your other scenes, media, events and the Design Studio.
2. Add a remote MCP server to your agent, with the URL `https://api.virvi.io/mcp` (on a self-hosted install, your server's address followed by `/mcp`) and the header `Authorization: Bearer <your key>`.

The key acts as your account: the agent can do exactly what you can, through the same checks as the dashboard and the REST API, and its changes show in a scene's activity log as **API**. A read-only key gets only the read tools. **Activity** next to the key in Settings lists what agents did with it: each tool, the scene it named, and whether it worked (the last 100 calls, kept 90 days). Delete the key in Settings to cut the agent off; its activity goes with it.

The tools are the same ones the dashboard's [Assistant](/docs/dashboard/assistant/) uses, so they behave the same way:

| Area | Read | Change (full-access keys) |
|------|------|---------------------------|
| Scenes | `list_scenes`, `get_scene`, `get_scene_publishing`, `get_scene_performance`, `get_scene_activity`, `get_scene_errors` | `create_scene`, `update_scene`, `shift_scene_layout` |
| Presets and schedules | `get_preset_schedules` | `create_preset`, `rename_preset`, `activate_preset`, `delete_preset`, `create_preset_schedule`, `update_preset_schedule` |
| Items and placements | `list_scene_library`, `list_scene_streams` | `create_element`, `update_element`, `duplicate_element`, `delete_element`, `set_element_live`, `add_instance`, `update_instance`, `duplicate_instance`, `remove_instance`, `add_to_library`, `batch_link_scene_models`, `rename_library_item` |
| Venues and bookings | `list_public_venues`, `get_venue_availability`, `get_scene_venue`, `list_my_venue_bookings`, `list_booking_grants` | `create_venue`, `update_venue`, `book_venue`, `cancel_venue_booking`, `add_booking_grant`, `update_booking_grant`, `revoke_booking_grant` |
| Virvi City buildings and zoning | `list_city_buildings`, `list_scene_city_buildings`, `list_my_city_leases` | `create_city_building`, `update_city_building`, `delete_city_building`, `lease_city_building`, `renew_city_lease`, `release_city_lease`, `restore_city_archive` |
| Open Mic stages | `list_scene_open_mic`, `get_open_mic_console` | `create_open_mic_series`, `update_open_mic_session_status`, `control_open_mic_timer`, `delete_open_mic_series` |
| Scene rules (widgets, timed and click) | `list_rules` | `create_rule`, `update_rule` |
| Scene code (being tried out by Virvi first) | `read_scene_code` | `write_scene_code` |
| Events and shows | `list_events`, `get_event`, `list_showings`, `list_shows`, `get_show` | `create_event`, `update_event`, `link_event_scene`, `create_showing`, `start_show`, `attach_to_show`, `close_show` |
| Media, folders and Design Studio | `list_media`, `list_library_folders`, `list_designs`, `get_design`, `get_studio_usage`, `get_finalize_quote` | `upload_model`, `upload_media`, `upload_scene_file`, `create_library_folder`, `update_library_folder`, `delete_library_folder`, `move_library_items`, `create_design` |
| Rewards | `list_scene_raffles`, `get_beat` | `create_beat_draft`, `create_giveaway` |
| Ad campaigns | `get_ad_inventory`, `list_ad_campaigns` | `create_ad_campaign_checkout`, `pause_ad_campaign`, `resume_ad_campaign` |
| Analytics and account | `list_analytics_locations`, `get_analytics_summary`, `get_plan`, `list_orgs`, `list_scene_collaborators`, `get_deploy_status`, `explain_deploy_failure`, `search_help` | |

What costs money or shows something publicly isn't offered through MCP: sending Studio prompts, finalizing, paying for a BEAT, creating or changing raffles, redeploying, and inviting collaborators. Do those in the dashboard, where you confirm them. Paid checkout tools (`create_ad_campaign_checkout`, paid `lease_city_building` and `renew_city_lease`) only create an unpaid checkout link and return a Stripe Checkout URL for you to review and pay in your browser (they never charge automatically). Destructive tools (`remove_instance`, `delete_element`, `delete_preset`, `delete_city_building`, `cancel_venue_booking`, `revoke_booking_grant`, `release_city_lease`, `delete_library_folder`, `delete_open_mic_series`) are marked destructive so the agent checks with you first. Other people's emails and wallets are hidden in results, as they are for the Assistant.

The server also offers:

- **Resources:** each of your scenes as `virvi://scene/<id>`, its current presets, elements and placements, which an agent can attach as context, and `virvi://guide`, a short note on how Virvi's scenes work.
- **Prompts:** starter workflows your agent may show in its prompt menu: **Set up an event**, **Build a gallery from my media**, **Weekly report for a scene**, **Set up city buildings and zoning areas**, and **Book a venue and set up a show**.

### Upload files from an agent

Use a write key. Choose one destination per file to avoid duplicate uploads.

- `upload_model` takes `filename`, a display `name` and `fileData`. A GLB 2.0 model goes into your private model library. The result includes `assetItemId`.
- `upload_media` takes `filename`, `contentType` and `data`. The result includes `mediaAssetId`. Either account tool accepts an optional `folderId`. To reuse a file, pass its ID to `add_to_library`.
- `upload_scene_file` takes `sceneId`, `filename`, `contentType` and `data`. It uploads and links the file in one operation and returns `libraryItemId`. Scene permissions and booking rules still apply. Use `list_scene_library` to check the result before placing anything.

Send file bytes as standard padded base64 without whitespace or a data URL prefix. Use a bare filename and the MIME type, such as `model/gltf-binary` or `image/png`. The server accepts GLB up to 50 MiB, images up to 10 MiB, audio up to 25 MiB and video up to 70 MiB. Smaller client, proxy or account limits can apply. Uploading uses storage and can produce a CDN URL. Placement and publishing are separate steps.

For local files, run the Node 22 helper in the Virvi repository. It reads the file directly so the bytes stay out of your chat. The dry run works offline. For a live upload, provide `VIRVI_API_KEY` through your environment. The helper targets `https://api.virvi.io/mcp`.

```sh
node scripts/mcp-upload.mjs --dry-run ./store.glb
node scripts/mcp-upload.mjs --name "Store" ./store.glb
node scripts/mcp-upload.mjs --scene "$SCENE_ID" ./poster.png
```

If a write times out, check the destination library before retrying.

## Prompts that work

**Run your own server**

> Read https://virvi.io/docs/llms.txt, then the Self-Hosting pages. Set up Virvi on this machine with Docker Compose. Ask me before choosing a domain, and list every environment variable you set and why.

**Add Virvi to a Decentraland scene**

> Read https://virvi.io/docs/sdk/decentraland/install.md and install Virvi (`@virvixr/dcl`) in this SDK7 project. Keep my existing code; show me the diff before writing.

**Build a custom feature**

> Read the SDK and Custom Features pages from https://virvi.io/docs/llms.txt. I want a scoreboard that every visitor sees update live in my Decentraland scene. Plan it with `@virvixr/dcl` and Virvi's multiplayer messages before coding, and only use functions the docs list.

**Use the API from a script**

> Read https://virvi.io/docs/api/authentication.md and https://virvi.io/docs/api/rest-reference.md. Write a script that lists my scenes and switches one to its "Evening" preset, using an API key from an environment variable.

## Tips

- **Tell the agent which Virvi it's talking to.** Hosted (`https://virvi.io`) or your own server's URL. Self-hosted installs serve the same docs at `<your server>/docs`, matching your version.
- **Keep keys out of prompts.** Create an API key in the dashboard and put it in an environment variable; tell the agent the variable's name, not the key.
- **Ask for a plan first** on anything that deploys or changes a live scene. Virvi applies changes to visitors in real time.
- **Versions matter.** These docs match `@virvixr/dcl` 2.26.2 and `@virvixr/sdk` 0.1.0, Virvi's packages on npm. Virvi used to be called VLM, and an agent that remembers the old `vlm-dcl` package may install it. It no longer works: have the agent use `@virvixr/dcl`, or [switch an existing scene](/docs/sdk/decentraland/install/#moving-from-vlm-dcl). The API is described by each server at `/api/docs/json`. If something in the docs doesn't match what your agent sees, check the package version and tell us with *Report a bug* in the dashboard.
