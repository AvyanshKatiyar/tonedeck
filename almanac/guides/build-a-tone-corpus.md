---
title: "Build a Tone Corpus"
summary: "Ingest a music library from iTunes, Apple Music, or YouTube Music, generate an independent EQ preset per song with corpus:build, then use tonedeck clusters to group songs by tonal curve shape instead of genre or artist."
topics: [guides, corpus, clustering]
sources:
  - id: corpus-build-ts
    type: file
    path: scripts/corpus-build.ts
  - id: ingest-kanye-ts
    type: file
    path: scripts/ingest-kanye.ts
  - id: ingest-apple-ts
    type: file
    path: scripts/ingest-apple-liked.ts
  - id: ingest-ytmusic-ts
    type: file
    path: scripts/ingest-ytmusic.ts
  - id: catalog-io-ts
    type: file
    path: scripts/lib/catalog-io.ts
  - id: readme
    type: file
    path: README.md
  - id: cluster-ts
    type: file
    path: packages/shared/src/cluster.ts
---

Building a tone corpus means generating an independent EQ preset for every
song in a music library and then grouping those presets by the actual shape of
their frequency curve, which sorts songs by how they want to be equalized
rather than by genre or artist tag. This is a three-stage pipeline: ingest song
metadata into a local catalog, generate a preset for each catalog entry with
`corpus:build`, then inspect the result with `tonedeck clusters`
[@readme][@corpus-build-ts]. It is deliberately built as standalone CLI
scripts rather than daemon endpoints or UI features — see
[CLI-First Corpus Scripts](../decisions/cli-first-corpus-scripts) for why —
and the clustering math itself is described in
[Corpus and Clustering](../architecture/corpus-and-clustering) and
[Tone Clustering](../concepts/tone-clustering).

## Step 1 — ingest song metadata

Pick any or all of three ingest scripts. Each merges its results into the same
catalog file at `~/.tonedeck/catalog.json`, so running more than one just adds
to it [@catalog-io-ts]:

| Command | Source | Login required |
|---|---|---|
| `npm run ingest:kanye` | iTunes lookup API, walking every album for artist id 2715720 (Kanye West) | No |
| `npm run ingest:apple` | Apple Music's Loved songs, read via `osascript` against the Music app | No |
| `npm run ingest:ytmusic` | YouTube Music's Liked-songs playlist, scraped with Playwright against Brave | One-time Google login |

`ingest:kanye` calls the iTunes `lookup` endpoint first for `entity=album` to
get every collection id, then `entity=song` per album, keeping only rows where
Kanye is the primary artist, with a 200ms pause between album lookups to stay
polite to the API [@ingest-kanye-ts]. `ingest:apple` runs an AppleScript
snippet that walks the Music app's library playlist for tracks whose
`favorited` property is true (the older `loved` property no longer works) and
emits tab-separated `title / artist / album` lines with no login involved,
since it talks to a local, already-signed-in app rather than a web API
[@ingest-apple-ts]. `ingest:ytmusic` is the one script here that needs
interactive login: it opens a headed Brave window against a persisted user
profile at `~/.tonedeck/ytmusic-profile`, navigates to the Liked-songs
playlist, and — on first run only — waits for you to log into Google in that
window and press Enter in the terminal before it starts scrolling and
scraping the virtualized song list [@ingest-ytmusic-ts].

All three write through the same `addToCatalog` helper, which reads the
existing `~/.tonedeck/catalog.json`, merges in the new entries, and writes the
result back atomically via a temp file and rename [@catalog-io-ts].

## Step 2 — generate a preset per song

Start the ToneDeck daemon first — `corpus:build` reads the daemon's own
`GET /api/presets` to find out which catalog songs already have a generated
preset, so it needs the daemon reachable at `http://127.0.0.1:5055` (or
whatever `TONEDECK_PORT`/`TONEDECK_URL` points at) [@corpus-build-ts]. Then
run:

```sh
npm run corpus:build
```

This loads the FT1 Pro profile from `profiles/ft1pro.json`, computes which
catalog slugs don't have a preset yet, and generates one for each remaining
song with concurrency 3 by default, saving each through
`POST /api/presets` [@corpus-build-ts]. Two environment variables control a
staged run without editing the script:

- `TONEDECK_CORPUS_CONCURRENCY` — how many songs to generate in parallel
  (default 3).
- `TONEDECK_CORPUS_LIMIT` — caps the run to the first N songs that still lack
  a preset, useful for a quick sample before committing to the full library
  [@corpus-build-ts].

The run prints per-song progress as it goes (`[done/total] slug — ok` or
`FAIL (reason)`) and a final summary of how many were generated, skipped
(already existed), or failed [@corpus-build-ts]. Because it always re-diffs
against `GET /api/presets` before generating anything, the same command is
also the retry mechanism: if a run fails partway through — a rate limit, a
daemon restart, a bad title match — just re-run `npm run corpus:build` and
it picks up only the songs still missing a preset [@corpus-build-ts].

## Step 3 — inspect the clusters

```sh
tonedeck clusters
tonedeck clusters --threshold 2.0
```

`clusters` groups every generated preset by the shape of its EQ curve with
loudness normalized out, so two songs that want the same tonal balance land
together regardless of how loud either one's preamp is, and reports the dB
distance that separates the resulting groups [@readme]. `--threshold` sets
the RMS dB distance used to decide whether two presets belong to the same
cluster or split into separate ones, and defaults to 1.5 dB RMS when omitted
[@cluster-ts]. A higher threshold merges more songs into broader clusters; a
lower one splits hairs and produces more, smaller clusters [@readme].

## Where things live and what to check

- Catalog: `~/.tonedeck/catalog.json` — every ingested song, deduplicated and
  merged across ingest runs [@catalog-io-ts].
- Generated presets: `~/.tonedeck/presets/` — one preset per song, saved by
  `corpus:build` through the daemon's preset API.

If `corpus:build` exits immediately with "catalog is empty," no ingest script
has populated `~/.tonedeck/catalog.json` yet — run one of the three ingest
commands first [@corpus-build-ts]. If it fails immediately with a fetch error
against `/api/presets`, the daemon isn't reachable yet; check it the same way
described in [Recover from an Audio Failure](recover-from-audio-failure)
before re-running the build.
