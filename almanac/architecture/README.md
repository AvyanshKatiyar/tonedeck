---
title: "Architecture"
summary: "Orientation hub for ToneDeck's system architecture: the audio signal chain, the daemon control plane, the CLI, the UI, install/launch tooling, and the corpus/clustering pipeline."
topics: [architecture]
sources: []
---

This section explains how ToneDeck's pieces fit together at runtime: a macOS
audio chain that must stay alive independently of any control software, a
Fastify daemon that owns that chain, a thin CLI that talks to the daemon over
HTTP, a React UI served by the same daemon, and an offline batch pipeline that
builds and classifies a corpus of per-song presets. Each subsystem has its own
page; this hub is only the map between them.

## Start here

[Audio signal chain](audio-signal-chain) is the flagship page. It describes
the full path from Mac system audio through BlackHole and CamillaDSP to the
headphones, and the central design rule that the daemon is a pure control
plane — it can restart, crash, or be redeployed without ever interrupting
audio that is already playing. Read this page first; almost everything else
in the architecture section either supports or depends on the invariants it
describes.

## The daemon (`packages/daemon`)

The daemon subfolder covers the control plane in detail, split by
responsibility:

- [Lifecycle](daemon/lifecycle) — the class that owns real audio
  state: engage, apply, preview, bypass, disengage, panic, the device
  watchdog that detects a stolen or vanished output device, and the
  exit-triggered handler that self-heals an unexpected CamillaDSP crash.
- [CamillaDSP client](daemon/camilladsp-client) — the websocket
  protocol used to drive the CamillaDSP process.
- [Preset store](daemon/preset-store) — the file-backed store
  behind every preset read, write, and revert.
- [Auto-EQ](daemon/auto-eq) — the module that follows Apple
  Music and generates or applies a preset per track.
- [Artwork resolution](daemon/artwork-resolution) — how album
  art is fetched, cached, and self-healed onto a preset.
- [Meters and websocket](daemon/meters-and-websocket) — the
  demand-gated meter broadcaster shared by the UI and CLI.

## The UI (`packages/ui`)

- [State and data flow](ui/state-and-data-flow) — the UI's
  store, its HTTP/websocket data flow, and the base/draft pattern behind live
  slider previews.
- [Library and tuning console](ui/library-and-tuning-console) —
  how the browsing components and the preset-tuning drawer collaborate.

## Cross-cutting system pages

- [Install and LaunchAgent design](install-and-launch-agent) —
  how `scripts/install.sh` wires the daemon into a macOS LaunchAgent and how
  the native Desktop launcher stays single-instance.
- [CLI client architecture](cli-client) — the `tonedeck`
  command line as a thin HTTP translator over the daemon, and the exit-code
  contract the Claude Code skill depends on.
- [Corpus and clustering pipeline](corpus-and-clustering) — the
  batch pipeline that ingests a song list, generates one preset per song, and
  groups the results by tone shape.
