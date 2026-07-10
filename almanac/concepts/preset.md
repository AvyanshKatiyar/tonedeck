---
title: "Preset"
summary: "A ToneDeck preset is a versioned JSON EQ curve tuned for one profile, carrying its own provenance history and a kind describing what it applies to."
topics: [concepts, presets, eq-tuning]
sources:
  - id: preset-ts
    type: file
    path: packages/shared/src/preset.ts
  - id: mbdtf-json
    type: file
    path: presets/builtin/mbdtf.json
  - id: donda-json
    type: file
    path: presets/builtin/donda.json
---

A preset is the unit ToneDeck actually applies to audio: a versioned JSON
document holding a preamp value, a list of EQ bands, and enough metadata to
say what the curve is for, who or what created it, and how it has changed over
time. Presets are the source of truth on disk; the CamillaDSP YAML that
actually filters the audio is a generated artifact derived from a preset plus
a [profile](profile), never hand-edited (see
[the CamillaDSP client](../architecture/daemon/camilladsp-client)) [@preset-ts].
Everything else in ToneDeck — the [vibes](vibes) sliders, the CLI's
[`--band`/`--gain` flags](../reference/cli-commands), the
[safety clamps](safety-headroom), the [tone-clustering](tone-clustering)
engine — reads or writes this one document shape.

## Shape of a preset

`PresetSchema` in `packages/shared/src/preset.ts` is a Zod schema, so every
preset that reaches the daemon or CLI is validated, not merely typed
[@preset-ts]. Its fields:

- `schemaVersion` — currently the literal `1`; a future format break bumps
  this, not `version`.
- `slug` — a lowercase, hyphenated identifier (`^[a-z0-9][a-z0-9-]*$`) used as
  the filename and the CLI's addressing key.
- `kind` — one of `album`, `track`, `genre`, or `mood`, describing what the
  preset is scoped to. Built-in presets are all `kind: "album"`; per-song
  presets generated for [tone clustering](tone-clustering) are `kind:
  "track"` instead, deliberately independent of any album so the clusters
  reflect a song's own sound rather than inherited album tuning.
- `title`, `artist`, `album` — display metadata; only `title` is required.
- `profile` — the id of the [profile](profile) this preset was tuned against,
  e.g. `"ft1pro"`.
- `preamp` — a single dB value applied on top of every band.
- `bands` — a non-empty array of `Band` objects (`id`, `type` of `lowshelf` /
  `peaking` / `highshelf`, `freq`, `q`, `gain`), refined so band ids must be
  unique within the preset.
- `intent` — a short free-text description of the tuning goal, e.g. "loud
  dense maximalism, heavy body, controlled upper mids" for `mbdtf.json`
  [@mbdtf-json].
- `provenance` — who created it (`claude`, `user`, or `builtin`), optionally
  which model, and a `history` array of `{ at, change, reason }` entries.
- `version` — an integer starting at 1, and `createdAt` / `updatedAt`
  timestamps.

Two shipped examples make this concrete: `presets/builtin/mbdtf.json` tunes
Kanye West's *My Beautiful Dark Twisted Fantasy* with a +2 dB preamp, a +2 dB
60 Hz bass shelf, and cuts at 3200 Hz and 5000 Hz to tame upper mids and
presence [@mbdtf-json], while `presets/builtin/donda.json` uses the same six
band ids with different gains — a hotter +3 dB bass shelf, a deeper 3200 Hz
upper-mid cut, but a shallower 5000 Hz presence cut — to chase a "loud dark
spacious weight" intent instead [@donda-json]. Both declare
`"provenance": { "createdBy": "builtin", "history": [] }` and `"profile":
"ft1pro"` — they are tuned for the same physical headphones but express
different intents [@mbdtf-json] [@donda-json].

## Versioning is a snapshot model, not a diff log

`version` is a plain incrementing integer, and `provenance.history` is an
array of past changes with a reason string attached to each — this is a
snapshot-plus-audit-trail model, not a Git-style diff chain. Every edit that
goes through the daemon's [preset store](../architecture/daemon/preset-store) is
expected to bump `version`, refresh `updatedAt`, and append a `history` entry
recording what changed and why; the schema enforces the *shape* of that trail
(`ProvenanceHistoryEntrySchema` requires `at`, `change`, `reason`) but the
bumping itself is the store's responsibility, not something baked into
`preset.ts` [@preset-ts]. Notably, `applyVibes` in `vibes.ts` deliberately
does *not* touch `version` or `updatedAt` when it recomputes band gains — that
bookkeeping is left entirely to the daemon so a preview or draft computation
never quietly advances the persisted history (see [Vibes](vibes)). The
rationale for treating each edit as a full snapshot rather than a computed
diff is recorded in [Preset versioning: the snapshot model](../decisions/preset-versioning-snapshot-model).

## Kind, profile, and safety are the three axes a preset always carries

A preset's `kind` says what it is for (an album, a track, a genre, or a
mood), its `profile` says which headphones it was tuned against, and its
bands/preamp are meaningless in isolation — they only become "safe" or
"clipping" once checked against that profile's limits, which is what
[Safety and headroom](safety-headroom) covers. The exact field-by-field
contract, including the Zod bounds on every number, is in
[the preset schema reference](../reference/preset-schema).
