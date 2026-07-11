---
title: "Decision: Keep Heavy Corpus IO in Scripts, Not the Daemon"
summary: "Clustering math lives in packages/shared as a pure function behind the tonedeck clusters CLI verb, but Playwright scraping and multi-hour preset generation run only in standalone scripts/, so the always-on daemon never carries that dependency or workload."
topics: [decisions, corpus, clustering, architecture]
sources:
  - id: clustering-spec
    type: file
    path: docs/superpowers/specs/2026-06-16-eq-clustering-corpus-design.md
  - id: ingest-ytmusic
    type: file
    path: scripts/ingest-ytmusic.ts
  - id: cluster-ts
    type: file
    path: packages/shared/src/cluster.ts
---

Building a tone-clustering corpus needs two things ToneDeck's daemon was never
designed to carry: Playwright driving a real browser to scrape a user's
YouTube Music library, and a batch job that can call a local LLM hundreds of
times over several hours. This decision keeps the clustering math itself —
`clusterPresets` in `packages/shared/src/cluster.ts` — as a dependency-free
pure function reachable through the `tonedeck clusters` CLI verb, while the
Playwright scraping and the multi-hour preset generation run only in
standalone `scripts/`, so the always-on daemon never carries that dependency
or workload [@cluster-ts] [@ingest-ytmusic].

**Status:** Implemented, per the approved design in
`docs/superpowers/specs/2026-06-16-eq-clustering-corpus-design.md`
[@clustering-spec].

## Context

Building a tone-clustering corpus requires two things the ToneDeck daemon was
never designed to do. First, ingesting the user's YouTube Music liked songs
has no public API — the only path is Playwright driving a real, headed Brave
browser against `music.youtube.com` (`headless: false`, so the user can
complete an interactive Google login the first time it runs) [@ingest-ytmusic].
Second, turning a catalog of
hundreds of songs into individually-tuned EQ presets means calling the local
Claude CLI hundreds of times in a batch that can run for hours. The daemon,
by contrast, is an always-on `launchd` agent whose entire job is to keep
real-time audio control responsive — spawning `camilladsp`, switching output
devices, and answering the HTTP control API with low latency. Loading a
browser-automation dependency and a multi-hour batch job into that same
process risks destabilizing the one thing the daemon has to get right.

At the same time, the project's stated contract for its CLI is that "every
capability is a `tonedeck` verb the skill can drive" [@clustering-spec].
Clustering — unlike scraping or batch generation — is something a user
would plausibly want to run repeatedly and inspect the output of, so
quietly hiding it in a script with no CLI surface would break that
contract for the one part of this feature people actually interact with
directly.

## Decision

The design in `docs/superpowers/specs/2026-06-16-eq-clustering-corpus-design.md`
splits the corpus/clustering feature along exactly that line
[@clustering-spec]. The clustering math itself — rendering a preset's
magnitude response, normalizing out loudness, computing an RMS-dB distance
between curves, and cutting an agglomerative dendrogram at a threshold — is a
pure function, `clusterPresets` in `packages/shared/src/cluster.ts`
[@cluster-ts]. Living in `packages/shared` means it has no dependency on the
daemon's runtime and can be called from anywhere in the workspace.
`tonedeck clusters [--threshold N] [--json]` is a first-class CLI verb built
on top of it, keeping clustering inside the "every capability is a verb"
contract [@clustering-spec].

Everything with real IO weight or a browser dependency goes the other
direction, into standalone `scripts/`, run on demand by a person rather than
by the daemon: the three ingestors (`scripts/ingest-kanye.ts`,
`scripts/ingest-apple-liked.ts`, and `scripts/ingest-ytmusic.ts`, the last of
which is the only one that spawns Playwright [@ingest-ytmusic]) and the batch
generator `scripts/corpus-build.ts`, which walks the catalog and calls the
existing `generateTrackEq` — the same local-CLI generation function decided on
in [Generate EQ via the local claude CLI, not an API key](local-cli-eq-generation-no-api-key) —
for every song without a preset yet [@clustering-spec].

Two alternatives were named and rejected in the spec [@clustering-spec]:

- **Everything in the daemon** — running Playwright and multi-hour
  generation batches inside the always-on audio-control process was rejected
  because it bloats and risks destabilizing the real-time audio path the
  daemon exists to protect.
- **Everything in scripts, with no CLI verb** — the simplest option, but
  rejected because it breaks the "every capability is a `tonedeck` verb"
  contract for clustering specifically, which a user would want to run and
  re-run, unlike a one-shot ingest or a bulk generation batch.

## Consequences

Playwright never enters the daemon's runtime dependency graph, and a
multi-hour batch generation run never competes with the daemon for CPU or
risks crashing the process that owns real audio hardware. `tonedeck clusters`
stays reachable the same way every other capability is — through the CLI and
therefore through the Claude Code skill — because the math it depends on is
plain, dependency-free code in `packages/shared`.

The tradeoff is that building a corpus is a manual, script-driven workflow.
There is no single button in the UI or CLI that ingests, generates, and
clusters in one step; a person has to run the ingest scripts, then
`corpus-build.ts`, and only then get a clustering report. The architecture of
that pipeline — how the catalog, generation, and clustering stages connect —
is described in
[Corpus and clustering pipeline](../architecture/corpus-and-clustering), and
the concept it produces is explained in
[Tone clustering](../concepts/tone-clustering).
