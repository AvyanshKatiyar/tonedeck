---
title: "Preset JSON Schema Reference"
summary: "Field-by-field contract for the Preset, Band, Provenance, and Artwork JSON shapes defined by the Zod PresetSchema, with the shipped mbdtf.json builtin as a worked example."
topics: [reference, schema, presets]
sources:
  - id: preset-ts
    type: file
    path: packages/shared/src/preset.ts
  - id: mbdtf-json
    type: file
    path: presets/builtin/mbdtf.json
---

`PresetSchema`, defined with Zod in `packages/shared/src/preset.ts`, is the schema every [preset](../concepts/preset) must satisfy before the daemon will store or apply it — both the CLI's `create`/`tweak` commands and the daemon's own `POST`/`PUT /api/presets*` routes call `parsePreset()`, which runs this schema and throws a formatted error listing every failing field on rejection [@preset-ts]. The bounds below are schema-level sanity limits, not the tighter per-device limits a [profile](profile-schema) enforces separately through `safety.ts` — a preset can pass this schema and still be clamped or rejected by a specific profile's `limits`.

## Top-level `Preset` fields

| Field | Type / bound | Notes |
|---|---|---|
| `schemaVersion` | literal `1` | Bumped only on a future format break, never on an ordinary edit |
| `slug` | string, regex `^[a-z0-9][a-z0-9-]*$`, max 64 chars | Lowercase alphanumeric with hyphens; used as the on-disk filename and the CLI/API addressing key |
| `kind` | enum `album` \| `track` \| `genre` \| `mood` | What the preset is scoped to |
| `title` | string, min length 1 | Required display title |
| `artist` | string, optional | |
| `album` | string, optional | |
| `profile` | string | Id reference to a [Profile](profile-schema), e.g. `"ft1pro"` |
| `preamp` | number, `-24..24` | Schema bound only — the store enforces a 0 dB floor and a profile's own `limits.preampDb` (e.g. `ft1pro`'s `[0, 4]`) supplies the tighter range |
| `bands` | array of `Band`, min 1 item, ids must be unique | See `Band` shape below |
| `intent` | string | Required human-readable rationale for the tuning, e.g. `"loud dense maximalism, heavy body, controlled upper mids"` for `mbdtf.json` [@mbdtf-json] |
| `notes` | string, optional | |
| `provenance` | `Provenance` object | Who/what created and changed the preset — see below |
| `artwork` | `Artwork` object, optional | See below |
| `version` | integer, `>= 1` | A plain incrementing snapshot number, not a diff chain |
| `createdAt` / `updatedAt` | ISO datetime strings | |

The `bandsHaveUniqueIds` refinement rejects a preset whose bands share an id, regardless of how many bands are present [@preset-ts].

## `Band`

| Field | Type / bound |
|---|---|
| `id` | string, min length 1 |
| `type` | enum `lowshelf` \| `peaking` \| `highshelf` |
| `freq` | number, `20..20000` Hz |
| `q` | number, `0.3..5` |
| `gain` | number, `-24..24` dB (schema bound; profile `limits.bandGainDb` is tighter in practice) |

`mbdtf.json` uses six bands named `Bass`, `KickBody`, `LowMidClean`, `UpperMidTame`, `PresenceTame`, and `Air` [@mbdtf-json] — this naming and count is a convention inherited from the `ft1pro` profile's `bandTemplate`, not a schema requirement. `PresetSchema` only requires at least one band with any `id`/`type`/`freq`/`q` combination [@preset-ts]. Claude-generated per-song presets instead use `kind: "track"` with band ids `"b1"`, `"b2"`, and so on, typically three to six bands, because the generation prompt behind [tone clustering](../concepts/tone-clustering) explicitly asks for genuinely different curves per song rather than reusing the album band template.

## `Provenance`

| Field | Type / bound |
|---|---|
| `createdBy` | enum `claude` \| `user` \| `builtin` |
| `model` | string, optional |
| `history` | array of `{ at, change, reason }`, defaults to `[]` |

Each `history` entry requires `at` as an ISO datetime string, plus free-text `change` and `reason` strings [@preset-ts]. The schema enforces the shape of this audit trail; bumping `version` and appending to `history` on every edit is the responsibility of the daemon's preset store, not something `PresetSchema` does on its own.

## `Artwork`

| Field | Type / bound |
|---|---|
| `itunesCollectionId` | number, optional |
| `url` | string, optional |
| `cachedFile` | string, optional |

All three fields are optional, and the object itself is optional on `Preset` — a preset with no `artwork` field at all is valid; artwork resolution then falls through the live-lookup path documented in [the daemon HTTP API](daemon-http-api).

## Worked example: `presets/builtin/mbdtf.json`

The shipped builtin for Kanye West's *My Beautiful Dark Twisted Fantasy* is a complete, minimal instance of the schema [@mbdtf-json]:

```json
{
  "schemaVersion": 1,
  "slug": "mbdtf",
  "kind": "album",
  "title": "My Beautiful Dark Twisted Fantasy",
  "artist": "Kanye West",
  "profile": "ft1pro",
  "preamp": 2,
  "bands": [
    { "id": "Bass", "type": "lowshelf", "freq": 60, "q": 0.7, "gain": 2 },
    { "id": "KickBody", "type": "peaking", "freq": 120, "q": 0.9, "gain": 1 },
    { "id": "LowMidClean", "type": "peaking", "freq": 250, "q": 1, "gain": -1.5 },
    { "id": "UpperMidTame", "type": "peaking", "freq": 3200, "q": 1.2, "gain": -1.6 },
    { "id": "PresenceTame", "type": "peaking", "freq": 5000, "q": 2, "gain": -2 },
    { "id": "Air", "type": "highshelf", "freq": 10000, "q": 0.7, "gain": 1 }
  ],
  "intent": "loud dense maximalism, heavy body, controlled upper mids",
  "provenance": { "createdBy": "builtin", "history": [] },
  "version": 1,
  "createdAt": "2026-06-12T00:00:00.000Z",
  "updatedAt": "2026-06-12T00:00:00.000Z",
  "artwork": {
    "itunesCollectionId": 1443160553,
    "url": "https://is1-ssl.mzstatic.com/image/thumb/Music124/v4/d1/74/da/d174dacf-5782-dfe2-19f7-ce037dcd0237/00602527584935.rgb.jpg/600x600bb.jpg"
  }
}
```

`preamp: 2` sits inside `ft1pro`'s house `preampDb` range of `[0, 4]`; `Bass` gets a `+2` dB lowshelf at 60 Hz for body, while `UpperMidTame` and `PresenceTame` cut 3200 Hz and 5000 Hz to control harshness — the two bands `ft1pro`'s `houseNotes` calls out as the primary harshness levers, described in [the profile schema reference](profile-schema) [@mbdtf-json]. `provenance.history` is empty and `version` is `1` because this preset has never been edited since it shipped [@mbdtf-json].

The generated JSON Schema for this Zod schema is available at runtime via `presetJsonSchema()`, exported for future MCP tool wiring [@preset-ts]; this page documents the same contract that function serializes, in prose form. The [preset store](../architecture/daemon/preset-store) is what actually calls `parsePreset()` on every write and turns a rejection into an HTTP `422`.
