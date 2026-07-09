---
title: "Decision: Snapshot-on-Write Preset Versioning"
summary: "Every preset update snapshots the outgoing version to disk before writing, and version numbers only move forward, so reverting a preset is itself a revertable, logged change instead of a destructive rewrite."
topics: [decisions, presets, daemon]
sources:
  - id: presets-store
    type: file
    path: packages/daemon/src/presets.ts
  - id: presets-test
    type: file
    path: packages/daemon/test/presets.test.ts
---

Presets in ToneDeck get tuned iteratively — through [vibes](../concepts/vibes), manual band tweaks, or requests like "optimize for loudness" — and the store needs a way to undo the last change or restore a preset's factory original without any risk of silently losing what was there before. The `PresetStore` (`packages/daemon/src/presets.ts`) answers this by snapshotting every outgoing version to disk before overwriting it, and by only ever moving a preset's version number forward, even when the "change" being made is itself a revert.

**Status:** Implemented.

## Context

A [preset](../concepts/preset) is a JSON file with a `version` integer and a `provenance.history` list. The simplest possible store would just overwrite that file in place on every save. That design would make "undo my last change" impossible once a save has already happened — the previous values would be gone the moment the new ones were written. Both the tuning skill's workflow and the UI's save/revert pair need something better than that: a way to step back to what a preset looked like before the last edit, or all the way back to how it shipped.

## Decision

Before `updatePreset` writes a new version of a preset, it calls `_writeSnapshot(old)`, which serializes the preset being replaced to `<presetsDir>/.history/<slug>/v<N>.json`, where `N` is the version number the preset had *before* this update [@presets-store]. Only after that snapshot is written does the store bump `version` to `old.version + 1`, update `updatedAt`, and append a `{ at, change, reason }` entry to `provenance.history` [@presets-store]. Version numbers only ever move forward: nothing in `PresetStore` rewrites a version number that has already been assigned, and a fresh `createPreset` always starts a preset at `version: 1` [@presets-store].

`revertPreset` supports three modes built on top of the same snapshot directory: a bare call restores the latest snapshot (undoing the last change), `{ toVersion: N }` restores a specific historical version by reading `v<N>.json` from the snapshot directory, and `{ original: true }` restores the `v1` snapshot or, if no `v1` snapshot exists — which happens for presets edited before snapshotting shipped — falls back to the factory JSON in the builtin presets directory [@presets-store]. Critically, a revert is not a rewind: it goes through the exact same write path as any other update. It snapshots the *current* preset (the one about to be replaced by the reverted values) via `_writeSnapshot(cur)`, then writes a new preset with `version: cur.version + 1` and a history entry reading `reverted to v<N>` (or `reverted to factory original`) [@presets-store]. A revert restores only the sound-affecting fields — `preamp`, `bands`, `intent`, and `notes` — while identity fields (`slug`, `title`, `artist`, `artwork`, `createdBy`, `createdAt`) are carried over unchanged from the preset currently on disk [@presets-store]. Reverting twice in a row therefore does not try to "undo the undo" by rewinding two versions; it moves forward through two more version numbers, each one snapshotted and logged in turn [@presets-store]. The test suite exercises exactly this contract, including reverting a version-1 preset with no history to its builtin factory JSON and reverting `--to` an arbitrary historical version [@presets-test].

One asymmetry is deliberate: a revert runs safety clamping but skips `autoTrim`, so the restored values come back exactly as they were originally saved, even if that means a builtin preset lands back in headroom "warn" territory rather than being silently trimmed on the way back in [@presets-store].

## Consequences

History is append-only: nothing is ever destructively overwritten, and any given revert can itself be reverted, because it is written through the same snapshot-then-write path as every other change. This means the integer `version` field on a preset tells you how many saves and reverts it has been through in total, not how many genuinely distinct EQ curves it has had — two reverts in a row can leave a preset at version 5 while its actual sound is identical to version 3.

The tradeoff is that every edit, however small — a single vibe nudge, a one-band gain tweak — permanently adds one more snapshot file under `<presetsDir>/.history/<slug>/`. Nothing in `presets.ts` prunes old snapshots, so a heavily iterated preset accumulates a full, unbounded history on disk. This is the same tradeoff the [preset store's other write paths](../architecture/daemon/preset-store) accept in exchange for making every past state recoverable.
