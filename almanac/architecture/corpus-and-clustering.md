---
title: "Corpus and Clustering Pipeline"
summary: "Three standalone ingest scripts feed one shared song catalog, corpus-build.ts generates an independent EQ preset per catalog song by diffing against the daemon's live preset list, and tonedeck clusters groups the results by tone shape — an offline batch pipeline kept entirely outside the always-on daemon."
topics: [architecture, corpus, clustering]
sources:
  - id: corpus-build
    type: file
    path: scripts/corpus-build.ts
  - id: ingest-kanye
    type: file
    path: scripts/ingest-kanye.ts
  - id: ingest-apple
    type: file
    path: scripts/ingest-apple-liked.ts
  - id: ingest-ytmusic
    type: file
    path: scripts/ingest-ytmusic.ts
  - id: catalog-io
    type: file
    path: scripts/lib/catalog-io.ts
  - id: daemon-corpus
    type: file
    path: packages/daemon/src/corpus.ts
  - id: shared-catalog
    type: file
    path: packages/shared/src/catalog.ts
  - id: shared-cluster
    type: file
    path: packages/shared/src/cluster.ts
  - id: migrate-kanye
    type: file
    path: scripts/migrate-kanye.ts
  - id: clustering-spec
    type: file
    path: docs/superpowers/specs/2026-06-16-eq-clustering-corpus-design.md
---

Building a [tone-clustering](../concepts/tone-clustering) report starts long
before any clustering math runs: something has to decide which songs go into
the comparison, and something has to generate an independent EQ preset for
each of them. That work is a three-stage batch pipeline living entirely in
`scripts/` and one daemon module, deliberately separate from the always-on
control plane described in [Audio signal chain](audio-signal-chain) — the
reasoning for keeping it there is recorded in
[CLI-first corpus scripts](../decisions/cli-first-corpus-scripts). The stages
are: ingest a song list into a shared catalog, generate one preset per
catalog song, and cluster the resulting presets by curve shape. Each stage is
runnable on its own and resumable, because none of them assume the previous
stage finished in one sitting.

## Stage 1: three ingest scripts, one catalog

All three ingest scripts write into the same file, `~/.tonedeck/catalog.json`,
through `readCatalog`/`addToCatalog` in `scripts/lib/catalog-io.ts`
[@catalog-io]. A catalog entry is `{ title, artist, album?, source:
'itunes' | 'apple-liked' | 'ytmusic-liked', externalId? }`
[@shared-catalog]. Entries are deduplicated by `catalogKey`, which reuses the
same `slugify(artist, title)` normalization the preset store uses for slugs,
so "Kanye West / Black Skinhead" and a differently-capitalized duplicate from
another source collapse into one row; when two sources disagree, the first
one merged wins and later ingests do not overwrite it [@shared-catalog].

The three sources differ mainly in how much friction they carry:

- `scripts/ingest-kanye.ts` walks the iTunes lookup API for a hardcoded
  artist id (`2715720`, Kanye West), first listing every album
  (`entity=album`) and then every song on each album (`entity=song`)
  [@ingest-kanye]. `parseItunesSongs` in `packages/shared/src/catalog.ts`
  filters results to `wrapperType === 'track' && kind === 'song'` with a
  matching `artistId`, which drops guest-feature tracks credited to another
  primary artist [@shared-catalog]. No login is required.
- `scripts/ingest-apple-liked.ts` shells out to `osascript` against
  Music.app to read every track whose `favorited` property is true, emitting
  tab-separated `title/artist/album` lines that `parseAppleLoved` turns into
  catalog entries [@ingest-apple] [@shared-catalog]. The script's own comment
  notes that the property name was verified deliberately, and the design
  spec behind this pipeline records why: the older `loved` property throws
  AppleScript error `-2753` on current Music.app versions, so the script
  uses `favorited` instead [@ingest-apple] [@clustering-spec]. No login is
  required.
- `scripts/ingest-ytmusic.ts` is the one source that is both login-gated and
  brittle: it drives `playwright-core` against a real Brave browser instance
  with a persisted profile directory (`~/.tonedeck/ytmusic-profile`),
  requires a one-time interactive Google login in that browser window, then
  scrolls the virtualized "Liked songs" playlist and scrapes each row's title
  and artist/album byline with CSS selectors [@ingest-ytmusic]. Because it
  depends on YouTube Music's current DOM structure rather than a stable API,
  it is the ingest path most likely to need repair if the site's markup
  changes; the script saves screenshots to `/tmp/tonedeck-ytmusic-*.png` at
  each stage specifically to make that kind of breakage diagnosable
  [@ingest-ytmusic].

## Stage 2: corpus-build.ts — the daemon's own preset list is the resume state

`scripts/corpus-build.ts` is the stage that turns a catalog into presets.
Instead of tracking its own progress file, it asks the running daemon what
already exists — `GET /api/presets` — and filters the catalog down to songs
whose `slugify(artist, title)` slug is not already in that list
[@corpus-build]. This means the daemon's live preset store is the entire
resumability mechanism: killing the script mid-run and re-running it later
picks up exactly where it left off, because whatever presets already made it
into the store are the ones it will skip on the next pass. `savePreset()`
reinforces this by treating an HTTP `409` (preset already exists) from `POST
/api/presets` as success rather than an error, so a race where two runs
generate the same song is idempotent rather than a hard failure
[@corpus-build].

Because resumability is purely a slug-membership check, it is blind to
*which* naming convention produced an existing preset. Some hand-created or
skill-created presets predate `corpus-build.ts` and use an older
`track-{title}` slug convention (e.g. `track-all-of-the-lights`) rather than
the `slugify(artist, title)` form the resumability check looks for (e.g.
`kanye-west-all-of-the-lights`) [@corpus-build]. Neither `corpus-build.ts`
nor `runCorpusBuild` reconciles the two naming schemes, so a corpus run
treats a song that already has a legacy-slugged preset as not-yet-generated
and creates a second, independently-generated preset for the same recording
under the new slug. This is a live, verifiable gap, not a theoretical one:
[`tonedeck list --json`](../reference/cli-commands) on an installed catalog
can show a `track-*`-prefixed preset and a `slugify(artist, title)`-prefixed
preset both describing the same song. The duplication also reaches
[Tone clustering](../concepts/tone-clustering), since both presets for the
same song are ordinary entries to `clusterPresets` and can sort into
different clusters for what a listener would call one song.

The actual generation work is delegated to `runCorpusBuild` in
`packages/daemon/src/corpus.ts`, described in its own header as "pure
orchestration: all IO (generation, storage, 'what already exists') is
injected, so this is fully unit-tested without the daemon, claude, or the
network" [@daemon-corpus]. It runs a bounded worker pool — default
concurrency `3`, overridable with `TONEDECK_CORPUS_CONCURRENCY` — where each
worker pulls the next not-yet-generated item off a shared queue, calls the
injected `generate` function, saves the result, and reports progress
[@daemon-corpus] [@corpus-build]. `corpus-build.ts` wires `generate` to
`generateTrackEq` (`packages/daemon/src/eqgen.ts`, the same per-track EQ
generator [Auto-EQ](daemon/auto-eq) uses to tune whatever Apple Music is
currently playing) against the bundled FT1 Pro profile [@corpus-build]. An
optional `TONEDECK_CORPUS_LIMIT` caps a run to the first N still-pending
songs, useful for a small staged sample before committing to generating an
entire catalog [@corpus-build].

## Stage 3: clustering the result

Once enough per-song presets exist in the store, `tonedeck clusters` calls
`clusterPresets` from `packages/shared/src/cluster.ts`, which renders each
preset to a loudness-normalized frequency-response curve and groups presets
whose curves are close together in RMS dB [@shared-cluster]. The mechanics of
that comparison — why loudness is normalized out, why RMS dB rather than an
abstract score, why agglomerative clustering was chosen over k-means — are
covered in [Tone clustering](../concepts/tone-clustering); this page's role is
only to place that math at the end of a pipeline that starts with three
ingest scripts and a shared catalog file. The full walkthrough of running all
three stages in sequence is in
[Build a tone corpus](../guides/build-a-tone-corpus).

## Provenance: how the original 16 builtin presets were made

Before this pipeline existed, ToneDeck already shipped 16 album-level presets
in `presets/builtin/`. Those did not come from `corpus-build.ts` — they came
from `scripts/migrate-kanye.ts`, a one-time migration script that transcribed
16 Kanye West album EQ curves verbatim from a legacy zsh script
(`start-ft1pro-eq`) into canonical ToneDeck JSON, one preset per album, each
built from the same six-band FT1 Pro template (`Bass`, `KickBody`,
`LowMidClean`, `UpperMidTame`, `PresenceTame`, `Air`) with a fixed `+2.0 dB`
preamp [@migrate-kanye]. The script both writes the presets and
self-verifies them: for every album with a corresponding legacy CamillaDSP
YAML config still on disk, it parses that YAML and asserts the preamp and
every band's gain, frequency, and Q match the newly written preset exactly,
failing the whole migration if any value drifted in transcription
[@migrate-kanye]. This script is provenance history, not a repeatable
workflow — running it again would not discover new music, unlike the ingest
scripts and `corpus-build.ts` above, which are meant to be re-run as a
library grows.
