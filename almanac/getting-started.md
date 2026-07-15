---
title: "Getting Started"
summary: "ToneDeck is a per-album, per-song parametric EQ system for macOS headphones, controlled by voice through a Claude Code skill, a CLI, or a web UI; this page is the map from that one-paragraph description into the rest of the wiki."
topics: [architecture]
sources:
  - id: readme
    type: file
    path: README.md
  - id: package-json
    type: file
    path: package.json
---

ToneDeck lets you tune the EQ of a macOS headphone rig per album and per
song, and it lets you do that by describing what you hear rather than by
dragging band sliders — "tune Madvillainy for my headphones" or "vocals are
buried" are valid inputs, handled by a Claude Code skill, a `tonedeck` CLI, or
a web UI that all drive the same control plane [@readme]. The audio itself
never touches any of that software: Mac system audio is routed into
`BlackHole 2ch`, a virtual loopback device, which CamillaDSP reads as its
capture input, applies a biquad parametric EQ, and writes back out to real
headphones, while a Fastify daemon on port 5055 talks to CamillaDSP over a
websocket to swap presets and stream meters [@readme]. The repository is an
npm workspace monorepo: `packages/shared` holds the domain schema, RBJ biquad
math, and safety rules used everywhere else; `packages/daemon` is the control
plane; `packages/cli` and `packages/ui` (Vite + React) are the two
"remotes" that drive it over HTTP; and `skill/tonedeck-eq` is the Claude Code
skill that turns natural language into CLI calls [@readme] [@package-json].
Outside the workspace, `scripts/` holds install, ingest, corpus, and smoke
tooling, `presets/builtin/` ships sixteen canonical Kanye West album presets,
and `profiles/ft1pro.json` is the bundled headphone profile for the FiiO FT1
Pro [@readme].

## Read this first

Before anything else, read
[Audio signal chain](architecture/audio-signal-chain). It states the one
design rule the rest of the system is built around: the daemon is a pure
control plane, decoupled from whether audio is actually playing. The daemon
can crash, restart, or be redeployed mid-song without interrupting whatever
album is live, because nothing in its shutdown path touches the CamillaDSP
process or the routed audio device, and it re-adopts a running DSP process on
the next boot instead of spawning a new one. Every other architecture page
either supports or depends on that invariant, so it is the fastest way to
build a correct mental model of the whole repository before diving into any
one piece.

## The four dense clusters

Most of the wiki falls into four clusters, each answering a different
question about the system.

**EQ-tuning domain.** [Vibes](concepts/vibes),
[Preset](concepts/preset), [Profile](concepts/profile),
[Safety and headroom](concepts/safety-headroom), and
[Tone clustering](concepts/tone-clustering) define the vocabulary everything
else is built on: what a preset is, how a profile bounds it per headphone,
how the five plain-language vibe sliders map onto band gains, how the safety
layer clamps and headroom-trims a curve before it is ever applied, and how
tone clustering groups presets by curve shape instead of genre. Read these
when you need to understand a term used elsewhere in the wiki, not when you
need to know how a specific route or class works.

**The daemon control plane.** The `architecture/daemon/` pages —
[Lifecycle](architecture/daemon/lifecycle),
[CamillaDSP client](architecture/daemon/camilladsp-client),
[Preset store](architecture/daemon/preset-store),
[Auto-EQ](architecture/daemon/auto-eq),
[Artwork resolution](architecture/daemon/artwork-resolution), and
[Meters and websocket](architecture/daemon/meters-and-websocket) — cover
`packages/daemon` by responsibility: the state machine that owns engage,
apply, bypass, and panic; the websocket protocol used to drive CamillaDSP;
the file-backed store behind every preset read and write; the module that
follows Apple Music and auto-tunes each track; how album art is fetched and
self-healed; and the demand-gated broadcaster the UI and CLI both read
meters from. This is the cluster to read when a change touches the daemon
process itself rather than a client of it.

**The UI.** [State and data flow](architecture/ui/state-and-data-flow) and
[Library and tuning console](architecture/ui/library-and-tuning-console)
cover `packages/ui`: the hand-rolled store and its HTTP/websocket data flow,
the base/draft pattern behind live slider previews, and how the library
sidebar and the tuning drawer components work together. Read this cluster
for anything touching the React app rather than the daemon it talks to.

**The corpus and clustering pipeline.** 
[Corpus and clustering](architecture/corpus-and-clustering) and
[Tone clustering](concepts/tone-clustering) cover the offline batch side of
the project: ingesting a song catalog, generating an independent preset per
song, and grouping the results by tone-only curve shape so that songs which
want the same tonal balance land together regardless of loudness or genre.
This cluster is largely separate from the live daemon/UI/CLI path — it
produces presets, it does not apply them.

The `architecture` folder itself is the hub for all of the above; its
[Install and LaunchAgent design](architecture/install-and-launch-agent) and
[CLI client architecture](architecture/cli-client) pages are the two
cross-cutting pages that do not belong to any single cluster: the former
covers how `scripts/install.sh` wires the daemon into a macOS LaunchAgent and
builds the single-instance Desktop launcher, and the latter covers the
`tonedeck` command line as a thin HTTP translator over the daemon.

## What do you want to do

If you landed here to get something done rather than to understand the
system in the abstract, start from the task:

- **Install ToneDeck on a new Mac** — [Install ToneDeck](guides/install-tonedeck).
- **Audio is broken, silent, or stuck** — [Recover from an audio failure](guides/recover-from-audio-failure).
- **Tune an album by talking to Claude Code** — [Tune an album with the skill](guides/tune-an-album-with-the-skill).
- **Add support for a different pair of headphones** — [Add a headphone profile](guides/add-a-headphone-profile).
- **Build or extend a tone corpus** — [Build a tone corpus](guides/build-a-tone-corpus).
- **Fix missing or wrong album art** — [Backfill album artwork](guides/backfill-album-artwork).
- **Verify a build before trusting it** — [Verify a build with smoke tests](guides/verify-a-build-with-smoke-tests).

## Decisions and reference

The `decisions/` pages record why the system is shaped the way it is rather
than how it works — for example why
[panic is independent of the daemon](decisions/panic-independent-of-daemon)
or why the corpus tooling is
[CLI-first rather than daemon-driven](decisions/cli-first-corpus-scripts).
Read a decision page when you need the reasoning behind a constraint you
have already run into elsewhere in the wiki.

The `reference/` pages are exact lookup material rather than explanation:
[CLI commands](reference/cli-commands), the
[daemon HTTP API](reference/daemon-http-api), the
[preset](reference/preset-schema) and [profile](reference/profile-schema)
schemas, the [CamillaDSP YAML format](reference/camilladsp-yaml-format), the
[safety and headroom rules](reference/safety-and-headroom-rules), the
[biquad filter math](reference/biquad-filter-math), and the
[EQ symptom map](reference/eq-symptom-map). Use these once you already know
which system area you are working in and need the precise field names,
routes, or formulas rather than the narrative around them.
