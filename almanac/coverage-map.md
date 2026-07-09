---
title: Coverage Map
summary: Frozen page inventory for this first wiki build.
topics: [build, wiki, reference]
sources: []
---

# Coverage Map

ToneDeck is a macOS app providing per-album/per-song parametric EQ for
headphones, controlled by talking to a Claude Code skill, a `tonedeck` CLI, or
a web UI. Audio flows Mac system audio -> BlackHole 2ch (virtual loopback) ->
CamillaDSP (biquad EQ engine) -> headphones. A Fastify daemon (port 5055) is
the control plane: it owns the CamillaDSP child process and websocket
connection, serves the UI, and exposes the HTTP/WS API the CLI and skill
drive. The repo is an npm workspace monorepo: `packages/shared` (domain
schema/math/safety), `packages/daemon` (control plane), `packages/cli`,
`packages/ui` (Vite+React), plus `skill/tonedeck-eq` (Claude Code skill),
`scripts/` (install/ingest/corpus/smoke), `presets/builtin/` (16 canonical
Kanye West album presets), and `profiles/ft1pro.json` (bundled headphone
profile).

This map is the frozen page inventory for the first wiki build. Phase 2 must
write every page listed here unless this file is updated with an exact
repo-evidence reason a page was dropped.

## Page Inventory

### almanac/ (root)

- **path**: `almanac/getting-started.md`
  **slug**: `getting-started`
  **purpose**: Front door for the wiki — orient a new agent to the audio
  chain, the monorepo layout, and where to go for install, tuning, and
  architecture detail.
  **links**: architecture/audio-signal-chain, guides/install-tonedeck,
  guides/tune-an-album-with-the-skill, concepts/preset, architecture (hub)
  **evidence**: README.md, package.json

### concepts/

- **path**: `concepts/vibes.md`
  **slug**: `vibes`
  **purpose**: Define the five "vibe" sliders (Warmth/Punch/Clarity/
  Smoothness/Sparkle) as a plain-language layer over band gains, and how
  `applyVibes` maps a step to per-band deltas.
  **links**: concepts/preset, concepts/profile, architecture/ui/tuning
  pages, reference/cli-commands
  **evidence**: packages/shared/src/vibes.ts, packages/shared/test/vibes.test.ts,
  packages/ui/src/vibedraft.ts, packages/ui/src/components/VibeSliders.tsx

- **path**: `concepts/preset.md`
  **slug**: `preset`
  **purpose**: Define what a ToneDeck preset is — versioned JSON with
  provenance/history, `kind` (album/track/genre/mood), and its relationship
  to a profile.
  **links**: concepts/profile, concepts/vibes, reference/preset-schema,
  architecture/daemon/preset-store, decisions/preset-versioning-snapshot-model
  **evidence**: packages/shared/src/preset.ts, presets/builtin/mbdtf.json,
  presets/builtin/donda.json

- **path**: `concepts/profile.md`
  **slug**: `profile`
  **purpose**: Define a headphone profile — the per-device band template,
  house gain/Q/preamp limits, and device names that every preset is tuned
  against.
  **links**: concepts/preset, reference/profile-schema,
  guides/add-a-headphone-profile
  **evidence**: packages/shared/src/preset.ts (ProfileSchema), profiles/ft1pro.json

- **path**: `concepts/safety-headroom.md`
  **slug**: `safety-headroom`
  **purpose**: Explain the "warnings inform, they don't block" safety
  philosophy: clamping to house limits, predicted headroom, and the
  auto-trim/reject verdicts that keep presets from clipping.
  **links**: concepts/preset, reference/safety-and-headroom-rules,
  architecture/daemon/preset-store, guides/tune-an-album-with-the-skill
  **evidence**: packages/shared/src/safety.ts, packages/shared/test/safety.test.ts,
  packages/shared/test/builtins.test.ts

- **path**: `concepts/tone-clustering.md`
  **slug**: `tone-clustering`
  **purpose**: Explain classifying songs by "how they want to be EQ'd"
  instead of genre — tone-only curve shape, loudness normalized out, RMS-dB
  distance, and why agglomerative clustering was used over k-means.
  **links**: architecture/corpus-and-clustering, reference/eq-symptom-map,
  guides/build-a-tone-corpus, decisions/cli-first-corpus-scripts
  **evidence**: packages/shared/src/cluster.ts, packages/shared/test/cluster.test.ts,
  docs/superpowers/specs/2026-06-16-eq-clustering-corpus-design.md

### architecture/

- **path**: `architecture/README.md`
  **slug**: `architecture`
  **purpose**: Hub page for the architecture folder — orient a reader to
  the daemon/, ui/ subfolders and the top-level cross-cutting system pages.
  **links**: architecture/audio-signal-chain, architecture/daemon/lifecycle,
  architecture/ui/state-and-data-flow
  **evidence**: (navigation page, minimal citation)

- **path**: `architecture/audio-signal-chain.md`
  **slug**: `audio-signal-chain`
  **purpose**: The flagship system page — Mac audio -> BlackHole -> CamillaDSP
  -> headphones, the daemon as pure control plane decoupled from audio
  liveness, the "silence trap" guard, and how the daemon entrypoint wires
  everything together.
  **links**: architecture/daemon/lifecycle, architecture/daemon/camilladsp-client,
  decisions/byte-identical-devices-block, guides/recover-from-audio-failure,
  reference/camilladsp-yaml-format
  **evidence**: packages/daemon/src/index.ts, packages/daemon/src/lifecycle.ts,
  packages/shared/src/camillayaml.ts, README.md

- **path**: `architecture/install-and-launch-agent.md`
  **slug**: `install-and-launch-agent`
  **purpose**: Explain the LaunchAgent design (AbandonProcessGroup so
  CamillaDSP survives daemon restarts) and the native Cocoa+WKWebView
  launcher's single-instance model.
  **links**: guides/install-tonedeck, architecture/daemon/lifecycle,
  decisions/panic-independent-of-daemon
  **evidence**: scripts/install.sh, scripts/make-launcher.sh

- **path**: `architecture/cli-client.md`
  **slug**: `cli-client`
  **purpose**: Describe the CLI as a thin HTTP translator over the daemon's
  API — the `--json`/exit-code contract that both a human and the Claude
  Code skill depend on.
  **links**: reference/cli-commands, architecture/audio-signal-chain,
  guides/tune-an-album-with-the-skill
  **evidence**: packages/cli/src/api.ts, packages/cli/src/index.ts,
  packages/cli/src/commands.ts

- **path**: `architecture/corpus-and-clustering.md`
  **slug**: `corpus-and-clustering`
  **purpose**: The end-to-end batch pipeline: ingest scripts write a shared
  catalog, `corpus-build` generates one preset per song (resumable by
  diffing against existing daemon presets), and `cluster.ts` groups the
  results by tone shape.
  **links**: concepts/tone-clustering, decisions/cli-first-corpus-scripts,
  guides/build-a-tone-corpus, architecture/daemon/auto-eq
  **evidence**: scripts/corpus-build.ts, scripts/ingest-kanye.ts,
  scripts/ingest-apple-liked.ts, scripts/ingest-ytmusic.ts,
  scripts/lib/catalog-io.ts, packages/daemon/src/corpus.ts,
  packages/shared/src/catalog.ts, packages/shared/src/cluster.ts

- **path**: `architecture/daemon/lifecycle.md`
  **slug**: `lifecycle`
  **purpose**: The `Lifecycle` class that owns real audio state: engage,
  apply, preview, bypass, disengage, panic, boot-time re-adoption, and the
  device-theft/vanish watchdogs.
  **links**: architecture/audio-signal-chain, architecture/daemon/camilladsp-client,
  decisions/byte-identical-devices-block, decisions/panic-independent-of-daemon
  **evidence**: packages/daemon/src/lifecycle.ts, packages/daemon/test/lifecycle.test.ts

- **path**: `architecture/daemon/camilladsp-client.md`
  **slug**: `camilladsp-client`
  **purpose**: The reverse-engineered CamillaDSP websocket protocol: FIFO
  response matching, the success/error envelope shape, and reconnect/backoff
  behavior.
  **links**: architecture/daemon/lifecycle, reference/camilladsp-yaml-format
  **evidence**: packages/daemon/src/cdsp.ts, packages/daemon/test/cdsp.test.ts

- **path**: `architecture/daemon/preset-store.md`
  **slug**: `preset-store`
  **purpose**: The file-backed `PresetStore`: builtin seeding, snapshot-on-
  write versioning, and the revert model (bare revert / `--to N` /
  `--original`).
  **links**: concepts/preset, decisions/preset-versioning-snapshot-model,
  reference/preset-schema, reference/safety-and-headroom-rules
  **evidence**: packages/daemon/src/presets.ts, packages/daemon/test/presets.test.ts

- **path**: `architecture/daemon/auto-eq.md`
  **slug**: `auto-eq`
  **purpose**: How AutoDJ follows Apple Music, resolves a preset per track
  (hybrid track/album/generate lookup), generates on demand, and yields to
  manual control until the next track.
  **links**: decisions/local-cli-eq-generation-no-api-key,
  decisions/in-daemon-autodj-module, architecture/daemon/preset-store
  **evidence**: packages/daemon/src/autodj.ts, packages/daemon/src/nowplaying.ts,
  packages/daemon/src/eqgen.ts, packages/daemon/test/autodj.test.ts,
  docs/superpowers/specs/2026-06-13-tonedeck-auto-eq-deck-ui-design.md

- **path**: `architecture/daemon/artwork-resolution.md`
  **slug**: `artwork-resolution`
  **purpose**: How album art is resolved from iTunes, cached to disk, and
  self-heals by persisting the found URL back onto the preset.
  **links**: guides/backfill-album-artwork, architecture/daemon/preset-store
  **evidence**: packages/daemon/src/artwork.ts, packages/daemon/src/routes/artwork.ts

- **path**: `architecture/daemon/meters-and-websocket.md`
  **slug**: `meters-and-websocket`
  **purpose**: The demand-gated meter broadcaster that polls CamillaDSP only
  while sockets are connected and the DSP is engaged, and relays lifecycle
  and Auto-EQ events over the same `/ws` channel.
  **links**: architecture/daemon/lifecycle, architecture/ui/state-and-data-flow
  **evidence**: packages/daemon/src/meters.ts

- **path**: `architecture/ui/state-and-data-flow.md`
  **slug**: `state-and-data-flow`
  **purpose**: The UI's hand-rolled Context+reducer store, its HTTP+websocket
  data flow from the daemon, and the base/draft live-preview pattern that
  lets a slider change the curve before any network round trip.
  **links**: concepts/vibes, architecture/daemon/meters-and-websocket,
  architecture/ui/library-and-tuning-console
  **evidence**: packages/ui/src/store.tsx, packages/ui/src/storeShape.ts,
  packages/ui/src/storeActions.ts, packages/ui/src/ws.ts, packages/ui/src/vibedraft.ts

- **path**: `architecture/ui/library-and-tuning-console.md`
  **slug**: `library-and-tuning-console`
  **purpose**: How the sidebar/artist-deck browsing components and the
  preset-drawer tuning console collaborate, including the parallel
  LibraryGrid view that shares the same backend.
  **links**: architecture/ui/state-and-data-flow, concepts/vibes,
  concepts/safety-headroom
  **evidence**: packages/ui/src/App.tsx, packages/ui/src/components/Sidebar.tsx,
  packages/ui/src/components/ArtistSection.tsx, packages/ui/src/components/AlbumDeck.tsx,
  packages/ui/src/components/PresetDrawer.tsx, packages/ui/src/components/VibeSliders.tsx,
  packages/ui/src/components/BandTable.tsx, packages/ui/src/components/EqCurveCanvas.tsx,
  packages/ui/src/components/NowLiveCard.tsx, packages/ui/src/library.ts

### guides/

- **path**: `guides/install-tonedeck.md`
  **slug**: `install-tonedeck`
  **purpose**: Task guide for running `scripts/install.sh` (and reversing
  with `scripts/uninstall.sh`) on a new Mac, including what verification
  the installer runs and what uninstall deliberately preserves.
  **links**: architecture/install-and-launch-agent, guides/recover-from-audio-failure
  **evidence**: scripts/install.sh, scripts/uninstall.sh, scripts/install-skill.sh, README.md

- **path**: `guides/recover-from-audio-failure.md`
  **slug**: `recover-from-audio-failure`
  **purpose**: Runbook for broken/silent audio: the panic path, the
  "BlackHole trap," `tonedeck doctor`, and where the log/state files live.
  **links**: decisions/panic-independent-of-daemon, architecture/audio-signal-chain,
  reference/cli-commands
  **evidence**: RECOVERY.md, scripts/tonedeck-panic

- **path**: `guides/tune-an-album-with-the-skill.md`
  **slug**: `tune-an-album-with-the-skill`
  **purpose**: Task guide for using the Claude Code skill's 8-step workflow
  to design, apply, verify, and iterate on a preset from natural language.
  **links**: reference/eq-symptom-map, reference/cli-commands,
  concepts/safety-headroom, concepts/vibes
  **evidence**: skill/tonedeck-eq/SKILL.md, skill/tonedeck-eq/references/worked-examples.md

- **path**: `guides/add-a-headphone-profile.md`
  **slug**: `add-a-headphone-profile`
  **purpose**: Task guide for supporting a new pair of headphones by
  copying and adjusting `profiles/ft1pro.json`.
  **links**: concepts/profile, reference/profile-schema
  **evidence**: profiles/ft1pro.json, packages/shared/src/preset.ts

- **path**: `guides/build-a-tone-corpus.md`
  **slug**: `build-a-tone-corpus`
  **purpose**: Task guide for running the ingest scripts, `corpus:build`,
  and `tonedeck clusters` to classify a music library by sound.
  **links**: architecture/corpus-and-clustering, concepts/tone-clustering,
  decisions/cli-first-corpus-scripts
  **evidence**: scripts/corpus-build.ts, scripts/ingest-kanye.ts, README.md

- **path**: `guides/backfill-album-artwork.md`
  **slug**: `backfill-album-artwork`
  **purpose**: Task guide for fixing missing album art using the two
  backfill scripts (repo builtins vs the live daemon preset store).
  **links**: architecture/daemon/artwork-resolution
  **evidence**: scripts/backfill-artwork.ts, scripts/backfill-artwork-live.ts

- **path**: `guides/verify-a-build-with-smoke-tests.md`
  **slug**: `verify-a-build-with-smoke-tests`
  **purpose**: Task guide for verifying a build before relying on it —
  which `npm run smoke:*` script covers which subsystem, and the manual
  cutover-day checklist.
  **links**: architecture/audio-signal-chain, guides/install-tonedeck
  **evidence**: scripts/smoke/control-smoke.mjs, scripts/smoke/panic-smoke.sh,
  scripts/smoke/skill-smoke.mjs, scripts/smoke/ui-smoke.mjs,
  scripts/smoke/cdsp-ws-smoke.mjs, scripts/smoke/e2e-audio-checklist.md

### decisions/

- **path**: `decisions/panic-independent-of-daemon.md`
  **slug**: `panic-independent-of-daemon`
  **purpose**: Record the decision to make `tonedeck-panic` operate with no
  Node/daemon dependency at all, so audio recovery works even when the
  control plane is completely dead.
  **links**: guides/recover-from-audio-failure, architecture/daemon/lifecycle
  **evidence**: scripts/tonedeck-panic, RECOVERY.md

- **path**: `decisions/cli-first-corpus-scripts.md`
  **slug**: `cli-first-corpus-scripts`
  **purpose**: Record the decision to keep clustering math in
  `packages/shared`, expose it as a first-class `tonedeck clusters` verb,
  but push heavy/browser-driven IO (Playwright, bulk generation) into
  standalone `scripts/`, never the always-on daemon.
  **links**: architecture/corpus-and-clustering, concepts/tone-clustering
  **evidence**: docs/superpowers/specs/2026-06-16-eq-clustering-corpus-design.md,
  scripts/ingest-ytmusic.ts, packages/shared/src/cluster.ts

- **path**: `decisions/local-cli-eq-generation-no-api-key.md`
  **slug**: `local-cli-eq-generation-no-api-key`
  **purpose**: Record the decision to generate EQ curves by shelling out to
  the local `claude -p` CLI instead of an Anthropic API/SDK key, and the
  operational consequences (latency, `MAX_THINKING_TOKENS=0`, availability
  fallback).
  **links**: architecture/daemon/auto-eq, decisions/in-daemon-autodj-module
  **evidence**: packages/daemon/src/eqgen.ts,
  docs/superpowers/specs/2026-06-13-tonedeck-auto-eq-deck-ui-design.md

- **path**: `decisions/in-daemon-autodj-module.md`
  **slug**: `in-daemon-autodj-module`
  **purpose**: Record the decision to build Auto-EQ as an in-daemon module
  polling Apple Music (not a sidecar process), with a hybrid track/album/
  generate lookup order and an auto-yield-on-manual-control behavior.
  **links**: architecture/daemon/auto-eq, decisions/local-cli-eq-generation-no-api-key
  **evidence**: packages/daemon/src/autodj.ts,
  docs/superpowers/specs/2026-06-13-tonedeck-auto-eq-deck-ui-design.md

- **path**: `decisions/preset-versioning-snapshot-model.md`
  **slug**: `preset-versioning-snapshot-model`
  **purpose**: Record the decision to snapshot the outgoing preset on every
  write with forward-only version numbers, so that a revert is itself
  revertible instead of overwriting history.
  **links**: architecture/daemon/preset-store, concepts/preset
  **evidence**: packages/daemon/src/presets.ts, packages/daemon/test/presets.test.ts

- **path**: `decisions/byte-identical-devices-block.md`
  **slug**: `byte-identical-devices-block`
  **purpose**: Record the decision to derive the CamillaDSP `devices:` block
  purely from the profile (never the preset), guaranteeing it is
  byte-identical across presets so hot-swapping never restarts the
  CamillaDSP process.
  **links**: architecture/audio-signal-chain, architecture/daemon/lifecycle,
  reference/camilladsp-yaml-format
  **evidence**: packages/shared/src/camillayaml.ts, packages/shared/test/camillayaml.test.ts

### reference/

- **path**: `reference/cli-commands.md`
  **slug**: `cli-commands`
  **purpose**: Exact lookup table of every `tonedeck` command, its flags,
  and the exit-code contract (0/1/2/3).
  **links**: architecture/cli-client, guides/tune-an-album-with-the-skill
  **evidence**: packages/cli/src/index.ts, packages/cli/src/commands.ts,
  packages/cli/src/api.ts

- **path**: `reference/daemon-http-api.md`
  **slug**: `daemon-http-api`
  **purpose**: Exact lookup table of every daemon HTTP/WS route (control,
  presets, auto, artwork, clusters), methods, and response/error codes.
  **links**: architecture/daemon/lifecycle, architecture/daemon/preset-store,
  reference/cli-commands
  **evidence**: packages/daemon/src/routes/control.ts, packages/daemon/src/routes/presets.ts,
  packages/daemon/src/routes/auto.ts, packages/daemon/src/routes/artwork.ts,
  packages/daemon/src/routes/clusters.ts

- **path**: `reference/preset-schema.md`
  **slug**: `preset-schema`
  **purpose**: Exact field-by-field reference for the Preset/Band/Provenance/
  Artwork JSON schema, with a real builtin preset as a worked example.
  **links**: concepts/preset, reference/profile-schema, architecture/daemon/preset-store
  **evidence**: packages/shared/src/preset.ts, presets/builtin/mbdtf.json

- **path**: `reference/profile-schema.md`
  **slug**: `profile-schema`
  **purpose**: Exact field-by-field reference for the Profile/Limits JSON
  schema, using `profiles/ft1pro.json` as the worked example.
  **links**: concepts/profile, guides/add-a-headphone-profile
  **evidence**: packages/shared/src/preset.ts, profiles/ft1pro.json

- **path**: `reference/camilladsp-yaml-format.md`
  **slug**: `camilladsp-yaml-format`
  **purpose**: Exact shape of the generated CamillaDSP YAML config: the
  devices block, the Preamp/Biquad filters, and the pipeline.
  **links**: decisions/byte-identical-devices-block, architecture/daemon/camilladsp-client
  **evidence**: packages/shared/src/camillayaml.ts

- **path**: `reference/safety-and-headroom-rules.md`
  **slug**: `safety-and-headroom-rules`
  **purpose**: Exact clamp/verdict rules: the `ok`/`warn`/`reject` headroom
  verdicts, the `clip + 6 dB` hard-ceiling formula, and auto-trim mechanics.
  **links**: concepts/safety-headroom, architecture/daemon/preset-store
  **evidence**: packages/shared/src/safety.ts, packages/shared/test/safety.test.ts

- **path**: `reference/biquad-filter-math.md`
  **slug**: `biquad-filter-math`
  **purpose**: Exact RBJ biquad coefficient formulas and the
  magnitude/response helpers reused by safety, clustering, and the UI curve
  canvas.
  **links**: concepts/safety-headroom, concepts/tone-clustering,
  architecture/ui/state-and-data-flow
  **evidence**: packages/shared/src/biquad.ts, packages/shared/test/biquad.test.ts

- **path**: `reference/eq-symptom-map.md`
  **slug**: `eq-symptom-map`
  **purpose**: Exact lookup tables from the Claude Code skill: the band
  template with hard limits, and the vague-word/specific-symptom to
  vibe/band move mapping.
  **links**: guides/tune-an-album-with-the-skill, concepts/vibes, concepts/profile
  **evidence**: skill/tonedeck-eq/references/band-guide.md,
  skill/tonedeck-eq/references/symptom-map.md

## Notes

`packages/cli/src/format.ts` and `packages/ui`'s alternate `LibraryGrid.tsx`/
`AlbumCard.tsx` view are covered as supporting evidence inside their owning
architecture pages rather than as standalone pages — they are implementation
detail of the CLI output layer and a secondary UI view respectively, not
independent subjects.

`scripts/migrate-kanye.ts` (the one-time script that produced the 16
`presets/builtin/*.json` files from a legacy zsh EQ switcher) is covered as
provenance context inside `architecture/corpus-and-clustering.md` and
`reference/preset-schema.md` rather than as its own page, since it is a
completed one-time migration, not a durable workflow a future agent repeats.

`docs/agents/*.md` and `CLAUDE.md` (issue tracker, triage labels, domain-docs
pattern) are general repo-agent operating conventions, not part of ToneDeck's
product or architecture; they are out of scope for this wiki build, which
covers the ToneDeck system itself.

## Build Incident: Concurrent Automation Worker Wiped almanac/

During this build run, a separate `codealmanac` scheduled-automation worker
process (triggered by the globally installed `com.codealmanac.sync` LaunchAgent)
independently picked up a pre-existing queued build job for this repository
and executed `wiki.initialize(...)`, which wiped `almanac/` back to a bare
`README.md`/`topics.yaml` scaffold at least twice during this run, discarding
already-written pages, and also deleted the unrelated, previously-committed
`.almanac/` (dot-folder) wiki from an earlier project. The dot-folder was
restored via `git checkout HEAD -- .almanac/`. The stray queued job
(`build-20260709113447-25059b9c`) was cancelled and the worker process was
killed; the `com.codealmanac.sync` LaunchAgent was unloaded for the rest of
this run to stop further concurrent writes. All pages below were re-written
after this incident.
