---
title: "Decision: Snapshot-on-Write Preset Versioning"
summary: "Every preset update snapshots the outgoing version to disk before writing, and version numbers only move forward, so reverting a preset is itself a revertable, logged change instead of a destructive rewrite."
topics: [decisions, presets, daemon]
sources:
  - id: presets-store
    type: file
    path: packages/daemon/src/presets.ts
---

Presets in ToneDeck get tuned iteratively — through [vibes](../concepts/vibes), manual band tweaks, or requests like "optimize for loudness" — and the store needs a way to undo the last change or restore a preset's factory original without any risk of silently losing what was there before. The `PresetStore` (`packages/daemon/src/presets.ts`) answers this by snapshotting every outgoing version to disk before overwriting it, and by only ever moving a preset's version number forward, even when the "change" being made is itself a revert.

**Status:** Implemented.

## Context

A [preset](../concepts/preset) is a JSON file with a `version` integer and a `provenance.history` list. The simplest possible store would just overwrite that file in place on every save. That design would make "undo my last change" impossible once a save has already happened — the previous values would be gone the moment the new ones were written. Both the tuning skill's workflow and the UI's save/revert pair need something better than that: a way to step back to what a preset looked like before the last edit, or all the way back to how it shipped.

## Decision

Before `updatePreset` writes a new version of a preset, `PresetStore` snapshots the outgoing version to `<presetsDir>/.history/<slug>/v<N>.json`, then bumps `version` forward and appends a `provenance.history` entry — nothing ever rewrites a version number that has already been assigned [@presets-store]. `revertPreset` is built on that same snapshot directory and, deliberately, the same write path as any other edit: reverting is not a rewind. It snapshots the *current* preset before overwriting it, restores only the sound-affecting fields (`preamp`, `bands`, `intent`, `notes`) from an old snapshot or the factory builtin, and lands the result at a *new*, higher version number with a `reverted to v<N>` history entry [@presets-store]. The three revert modes, the exact snapshot file format, and the deliberate `autoTrim`-skip on revert (so restored values come back exactly as they were originally saved, even into headroom "warn" territory) are documented in [The Preset Store](../architecture/daemon/preset-store); this page records only why that shape was chosen over a simpler rewind-in-place design.

## Consequences

History is append-only: nothing is ever destructively overwritten, and any given revert can itself be reverted, because it is written through the same snapshot-then-write path as every other change. This means the integer `version` field on a preset tells you how many saves and reverts it has been through in total, not how many genuinely distinct EQ curves it has had — two reverts in a row can leave a preset at version 5 while its actual sound is identical to version 3.

The tradeoff is that every edit, however small — a single vibe nudge, a one-band gain tweak — permanently adds one more snapshot file under `<presetsDir>/.history/<slug>/`. Nothing in `presets.ts` prunes old snapshots, so a heavily iterated preset accumulates a full, unbounded history on disk. This is the same tradeoff the [preset store's other write paths](../architecture/daemon/preset-store) accept in exchange for making every past state recoverable.
