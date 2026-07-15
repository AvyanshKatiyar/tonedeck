---
title: "Daemon HTTP/WS API Reference"
summary: "Exact routes, request bodies, and response codes for the Fastify daemon's control, preset, auto, artwork, and cluster endpoints, plus the /ws event stream — the one interface the CLI, UI, and skill all drive ToneDeck through."
topics: [reference, daemon, http-api]
sources:
  - id: control-routes
    type: file
    path: packages/daemon/src/routes/control.ts
  - id: presets-routes
    type: file
    path: packages/daemon/src/routes/presets.ts
  - id: auto-routes
    type: file
    path: packages/daemon/src/routes/auto.ts
  - id: artwork-routes
    type: file
    path: packages/daemon/src/routes/artwork.ts
  - id: clusters-routes
    type: file
    path: packages/daemon/src/routes/clusters.ts
  - id: daemon-index
    type: file
    path: packages/daemon/src/index.ts
  - id: meters-ts
    type: file
    path: packages/daemon/src/meters.ts
  - id: presets-store
    type: file
    path: packages/daemon/src/presets.ts
---

The tonedeck daemon is a single Fastify server, listening on `127.0.0.1:5055` by default, that exposes every route the [CLI](../reference/cli-commands) and the web UI use to drive audio state and preset data [@daemon-index]. Handlers are deliberately thin: the real logic lives in `Lifecycle`, `PresetStore`, `AutoDJ`, and `Artwork`, and each route file's job is only to translate a domain result or error into an HTTP status [@control-routes] [@presets-routes]. This page lists every route grouped the way the daemon itself groups them into plugin files, along with the exact status codes each one can return.

## Control — `packages/daemon/src/routes/control.ts`

The control routes drive the CamillaDSP lifecycle described in [Daemon lifecycle](../architecture/daemon/lifecycle) [@control-routes].

| Route | Body | Success | Failure |
|---|---|---|---|
| `POST /api/engage` | `{ preset? }` | `200` status | `422` on any engage failure (device resolution, `--check`, websocket) |
| `POST /api/disengage` | — | `200` status | — |
| `POST /api/panic` | — | `200` status, always | none — even an internal throw returns `200 { ok: true, error }` |
| `POST /api/presets/:slug/apply` | `{ engage?: boolean }` (default `true`) | `200 { status, warnings, verdict }` | `404 not_found` \| `409 not_engaged` \| `422` other |
| `POST /api/preview` | `{ preset }` | `200 { ok: true }` | `409 not_engaged` \| `422` invalid |
| `POST /api/bypass` | `{ on: boolean }` | `200` status | `409 not_engaged` \| `422` if `on` is missing or not a boolean |
| `GET /api/status` | — | `200` status | — |

`panic` is written so that even a thrown exception inside `lifecycle.panic()` is caught and answered with `200 { ok: true, error: <message> }` rather than propagated — the route comment states this is "contractually best-effort," reflecting the design goal covered in [Panic is independent of the daemon](../decisions/panic-independent-of-daemon) [@control-routes]. `POST /api/presets/:slug/apply` has a branch that never touches `applyPreset` at all: if the lifecycle is not currently engaged and the caller wants it engaged (the default), the route calls `lifecycle.engage(slug)` directly and returns `{ status, warnings: [], verdict: 'ok' }` without running the preset through the apply path [@control-routes]. Error mapping for `apply` goes through `mapLifecycleError`, which reads the `LifecycleError.code`: `not_found` → `404`, `not_engaged` → `409`, and every other code (`invalid`, `no_device`, `device_check`, `engage_failed`) → `422`; a `CdspError` thrown during apply is also mapped to `422`, not a generic `500` [@control-routes].

`status` returns a `LifecycleStatus` object with fields `engaged`, `bypass`, `activePreset`, `dspState`, `clippedSamples`, `devices: { current, saved, outputs }`, `dspVersion`, and `lastEvent` — the same shape used by `tonedeck status` and by `doctor`'s device and consistency checks [@control-routes].

## Presets — `packages/daemon/src/routes/presets.ts`

| Route | Body | Success | Failure |
|---|---|---|---|
| `GET /api/presets` | — | `200 { presets: PresetSummary[] }` | — |
| `GET /api/presets/:slug` | — | `200` Preset | `404` |
| `POST /api/presets` | `{ preset, clamp?, autoTrim? }` | `201 { preset, warnings, verdict }` | `409 exists` \| `422 invalid`/`rejected` |
| `PUT /api/presets/:slug` | `{ preset, change, reason, clamp?, autoTrim? }` | `200 { preset, warnings, verdict }` | `404` \| `422` |
| `DELETE /api/presets/:slug` | — | `204` | `404` |
| `GET /api/presets/:slug/versions` | — | `200 { versions }` | `404` |
| `POST /api/presets/:slug/revert` | `{ toVersion?, original?, reason? }` | `200 { preset, warnings, verdict, revertedTo }` | `404` \| `422` |
| `POST /api/optimize-preamp` | `{ preset, targetPreamp }` | `200 { preset }` | `422` |
| `GET /api/profiles` | — | `200 { profiles: Profile[] }` | — |
| `GET /api/profiles/:id` | — | `200` Profile | `404` |

Every create/update runs through `PresetStore`'s `_runSafety`, which clamps out-of-range values to the [profile](../concepts/profile)'s limits when `clamp` is not explicitly `false`, then auto-trims the preamp when `autoTrim` is not explicitly `false`, then computes a `headroomVerdict` of `'ok'`, `'warn'`, or `'reject'` [@presets-store]. A `'reject'` verdict is the one case that throws a `StoreError` with code `'rejected'`, which `mapStoreError` turns into `422` with the accumulated `warnings` array attached to the response body [@presets-routes] [@presets-store]. `'warn'` never blocks — the created or updated preset is still saved, and its warnings are returned alongside a `200`/`201`. Unlike `optimize-preamp` below, `POST`/`PUT /api/presets` do not validate that `preset.profile` resolves to a known profile — an unresolvable id silently skips clamp/autoTrim/headroom entirely rather than returning `422`, a gotcha detailed in [The Preset Store](../architecture/daemon/preset-store). The exact clamp and reject thresholds are documented in [Safety and headroom rules](safety-and-headroom-rules).

`revert` accepts three mutually distinguishing fields in its body: `toVersion` restores a specific numbered snapshot, `original` restores the v1/factory builtin values, and neither restores the most recently saved version; the response's `revertedTo` field reports which label was actually used (`"v3"`, `"v1"`, or `"factory original"`) [@presets-store]. `optimize-preamp` requires `targetPreamp` to be a number (else `422`) and a resolvable `preset.profile` (else `422 unknown profile`); on success it returns a clamped preset with its preamp retargeted, without writing anything to disk [@presets-routes].

## Auto — `packages/daemon/src/routes/auto.ts`

| Route | Body | Success | Failure |
|---|---|---|---|
| `GET /api/auto` | — | `200 { mode, following }` | — |
| `POST /api/auto` | `{ on: boolean }` | `200 { mode, following }` | `422` if `on` is not a boolean |
| `POST /api/auto/now` | — | `200 { mode, following }` | — |

`POST /api/auto` arms or disarms the in-daemon `AutoDJ` module (see [The in-daemon AutoDJ module](../decisions/in-daemon-autodj-module)) and persists the boolean to `auto.json` in the daemon's data directory via the injected `persist` function, so the setting survives a daemon restart [@auto-routes]. `following` in the response is derived, not stored — it is simply `autodj.mode === 'armed'` [@auto-routes]. `POST /api/auto/now` calls `autodj.tick(Number.MAX_SAFE_INTEGER)`; the comment in the route explains that passing a far-future timestamp defeats AutoDJ's normal debounce window, forcing an immediate re-resolve of whatever Apple Music is currently playing [@auto-routes].

## Artwork — `packages/daemon/src/routes/artwork.ts`

| Route | Query/params | Success | Failure |
|---|---|---|---|
| `GET /api/artwork/search` | `?term=&entity=` | `200 { results }` | `400` missing `term` \| `502` iTunes failure |
| `GET /api/artwork/:slug` | — | `image/jpeg` binary | `404` \| `502`* |

`GET /api/artwork/:slug` resolves a cover in a fixed order: an already-cached file on disk is served immediately; otherwise the preset's own `artwork.url` is used if set; otherwise the daemon performs a live iTunes lookup from the preset's artist and title [@artwork-routes]. Whichever URL is found is fetched and cached to disk, and — if the match came from a live iTunes lookup rather than an existing `artwork.url` — persisted back onto the preset via `store.attachArtwork`, so the resolution becomes permanent and does not repeat on the next request [@artwork-routes]. Concurrent requests for the same uncached slug share a single in-flight resolution via a `Map<string, Promise>` keyed by slug, so a burst of UI requests for one album cover triggers only one iTunes lookup [@artwork-routes]. `entity` defaults to `'album'` unless the query string is exactly `'song'` [@artwork-routes]. The full resolution and caching flow is covered in [Artwork resolution](../architecture/daemon/artwork-resolution).

\* The route's own `try/catch` still maps a thrown `ArtworkError` to `502`, but every failure inside `resolveArtwork` — a failed iTunes search or a failed download — is caught internally and turned into a `null` result instead of a re-thrown error, so in the current implementation this route can only ever answer `200`, `404`, or an uncaught `500` [@artwork-routes]. `502` is live code but currently unreachable through this route; see the `art` command note below for the CLI-visible consequence.

## Clusters — `packages/daemon/src/routes/clusters.ts`

| Route | Query | Success |
|---|---|---|
| `GET /api/clusters` | `?threshold=<db>` | `200` ClusterResult |

`GET /api/clusters` runs `clusterPresets` from `@tonedeck/shared` over every preset currently in the store, grouping by tone-only EQ shape (see [Tone clustering](../concepts/tone-clustering)); an invalid or missing `threshold` query parameter is ignored and the shared default is used instead [@clusters-routes].

## Health and the raw `/ws` route

`GET /api/health` is registered directly on the Fastify instance in `packages/daemon/src/index.ts`, ahead of every plugin, and returns `{ ok: true, version, presets: store.count }`; it is what `tonedeck doctor` and `tonedeck health` check first, and what the native launcher polls to decide whether a daemon is already running [@daemon-index].

`GET /ws` is a raw WebSocket route (registered only when the audio control plane is enabled) that adds every connecting socket to a shared [`MeterBroadcaster`](../architecture/daemon/meters-and-websocket) [@daemon-index]. Four message shapes are pushed over that socket, each with a `type` discriminant [@meters-ts]:

| `type` | Shape | Trigger |
|---|---|---|
| `meters` | `{ rms: number[], peak: number[], clippedSamples? }` | Polled at 100 ms while the lifecycle is engaged and CamillaDSP is connected; `clippedSamples` is only included every 10th tick |
| `state` | `{ ...lifecycle state payload }` | Relayed whenever the lifecycle emits a `'state'` event (engage/disengage/bypass changes) |
| `applied` | `{ ...apply result payload }` | Relayed whenever the lifecycle emits an `'applied'` event |
| `auto` | `{ ...AutoDJ payload }` | Relayed whenever the AutoDJ source emits an `'auto'` event |

Polling only runs while at least one socket is connected, and only queries CamillaDSP when the lifecycle reports `engaged` and its client is connected; poll errors are swallowed because the lifecycle's own watchdog owns failure handling, and the meter loop is explicitly documented as best-effort [@meters-ts]. This is the same socket `tonedeck meters` connects to, described from the client side in [the CLI command reference](cli-commands).
