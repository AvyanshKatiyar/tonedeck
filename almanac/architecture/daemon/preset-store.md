---
title: "The Preset Store"
summary: "PresetStore is the file-backed CRUD layer behind every preset: it seeds the user's preset directory from builtins on first run, snapshots the outgoing version before every save so any change can be undone, and implements revert as a forward-moving, itself-revertible operation rather than a rollback."
topics: [architecture, daemon]
sources:
  - id: presets-src
    type: file
    path: packages/daemon/src/presets.ts
  - id: presets-test
    type: file
    path: packages/daemon/test/presets.test.ts
---

`PresetStore` is where every [preset](../../concepts/preset) in ToneDeck
actually lives on disk. It holds an in-memory `Map` of parsed presets and
profiles for fast reads, but every write goes through an atomic
tmp-file-then-rename sequence to `~/.tonedeck/presets/<slug>.json`, so a crash
mid-write never leaves a half-written preset file behind [@presets-src]. The
interesting design in this module isn't the CRUD surface itself — it's the
versioning model layered on top: every save snapshots what it's about to
overwrite, and "revert" is not a rollback but a forward move that restores
old sound values while keeping the version counter climbing.

## Seeding from builtins on first run

`init()` creates the presets directory if it doesn't exist, then checks
whether it's empty of `.json` files; only if it is does it copy every builtin
preset from `presets/builtin/` into it [@presets-src]. This copy only ever
happens once, on a genuinely fresh install — once the user directory has any
preset in it, `init()` never touches the builtins directory again, so builtin
presets a user has since edited or deleted are never silently restored.

After presets and profiles load, `init()` migrates every legacy `track` preset
whose preamp is below 0 dB to the new 0 dB floor. Each migrated track snapshots
its outgoing version, increments its version, and records
`migrated to non-negative preamp policy` in provenance history. Tracks already
at 0 dB or above are untouched, so the migration is idempotent [@presets-src]
[@presets-test].

## Creating and updating: the safety gate

Both `createPreset` and `updatePreset` run every candidate preset through a
shared private helper, `_runSafety`, before it is ever written to disk
[@presets-src]. That helper runs, in order: `clampPreset` (forces values back
inside the [profile](../../concepts/profile)'s declared limits, when
`clamp` is enabled), `autoTrim` (lowers the preamp automatically if the
combination of preamp and band gains would clip, when `autoTrim` is
enabled), and `headroomVerdict` (a final safety-margin check). Only a
`verdict === 'reject'` from `headroomVerdict` actually blocks the write, as a
`StoreError` with code `rejected`; anything less severe becomes a warning
returned alongside the saved preset rather than a hard failure
[@presets-src]. The exact rules `clampPreset`, `autoTrim`, and
`headroomVerdict` enforce are covered in
[Safety and headroom rules](../../reference/safety-and-headroom-rules); this
module's job is only to decide *when* those rules run and what to do with
their verdict.

Before the optional profile clamp, `_runSafety` unconditionally raises any
negative preamp to 0 dB and emits a warning. This floor still applies when a
caller passes `clamp: false` or uses an unknown profile id; `autoTrim` may
reduce positive preamp toward the FT1 Pro profile's 0 dB minimum but cannot
persist a negative value [@presets-src] [@presets-test].

All three checks are gated on `this.profiles.get(preset.profile)` actually
resolving to a known profile — each one runs only `if (... && profile)`
[@presets-src]. A preset whose `profile` field doesn't match any loaded
profile id therefore skips profile clamping, auto-trim, and the headroom verdict
but still receives the unconditional 0 dB preamp floor. It otherwise saves
successfully with `verdict: 'ok'`, rather than
erroring. This is different from how [Lifecycle](lifecycle) handles the same
situation — `engage` and `applyPreset` throw a `LifecycleError('invalid',
...)` for an unresolved profile instead of silently proceeding. A typo'd or
stale profile id on `POST`/`PUT /api/presets` is the one way to get a preset
past `_runSafety` with no profile-specific enforcement beyond that floor.

`createPreset` sets `version: 1` on every new preset [@presets-src].
`updatePreset` is where the versioning model actually begins.

## Snapshot-on-write: every save is undoable

Before `updatePreset` writes the new preset, it calls `_writeSnapshot(old)`
on the *outgoing* version — the version being replaced — writing it to
`<presetsDir>/.history/<slug>/v<N>.json` [@presets-src]. Only after that
snapshot exists does it bump the version number, append a
`{at, change, reason}` entry to `provenance.history`, and write the new
preset over the live file [@presets-src]. `presets.test.ts` verifies this
directly: after one `updatePreset` call, a `v1.json` snapshot exists on disk
even though the live preset is now version 2 [@presets-test]. The practical
consequence is that no preset can be silently lost by an edit — every prior
version is one snapshot file away, indexed by version number, for as long as
the preset has been edited since snapshots shipped.

`listVersions(slug)` reads every snapshot file for a slug plus the live
current version and returns them sorted ascending, each annotated with the
`change` string that produced it and whether it is the current version
[@presets-src] — this is what backs the CLI's and UI's version history views.

## Revert: forward, not backward

`revertPreset(slug, opts)` is the CLI's `revert --to N` and `revert
--original`. It is deliberately not implemented as "restore file contents
from N versions ago and pretend nothing happened since" — the design choice
and its consequences are recorded in
[Preset versioning snapshot model](../../decisions/preset-versioning-snapshot-model).
Concretely:

- A bare `revertPreset(slug)` restores the **latest** available snapshot —
  the most recent version before the current one — or, if no snapshot exists
  at all (the preset has never been edited since snapshots were introduced),
  falls back to the factory builtin JSON for that slug if one exists
  [@presets-src].
- `revertPreset(slug, { original: true })` looks specifically for the `v1`
  snapshot; if none exists, it also falls back to the factory builtin
  [@presets-src]. This fallback covers presets that were tweaked *before*
  snapshotting shipped and therefore have no `v1` snapshot on disk even
  though they were logically created at version 1.
- `revertPreset(slug, { toVersion: N })` restores that exact snapshot, or
  throws a `not_found` `StoreError` if no snapshot at that version exists
  [@presets-src].

Only the sound-affecting fields — `preamp`, `bands`, `intent`, and `notes` —
are copied from the restored source onto the *current* preset object.
Identity fields (`slug`, `title`, `artist`, `artwork`, `createdBy`,
`createdAt`) are left exactly as they are on the current preset, not
reverted to whatever they happened to be at the source version
[@presets-src]. The restored values are still run through `_runSafety`, but
with `autoTrim` disabled — the comment in the source is explicit that "a
revert must restore values exactly," and treats builtin presets as
"grandfathered into 'warn' territory by design," meaning a builtin that would
trip a warning if freshly created is still allowed to be restored unchanged
[@presets-src].

Crucially, the revert operation snapshots the *current* preset before
overwriting it, bumps the version number forward (never backward), and logs
a history entry like `"reverted to v2"` [@presets-src]. `presets.test.ts`
demonstrates the consequence directly: after two edits bring a preset to
version 3, a bare revert restores its v2 snapshot but produces a *new*
version 4 (not version 2), and that new version 4 can itself be reverted
again via `{ toVersion: 3 }` to produce version 5 — a revert is exactly as
undoable as any other edit [@presets-test]. Version numbers in ToneDeck only
ever increase; "going back" in the UI or CLI is really "creating a new
version whose content matches an old one."

`PresetStore` is what [Lifecycle](lifecycle) reads presets and profiles from
to build a CamillaDSP config, what [Auto-EQ](auto-eq) writes freshly
generated per-track presets into via `createPreset`, and what the artwork
route calls back into via `attachArtwork` to make a
[self-healed cover](artwork-resolution) permanent. The on-disk schema these
methods read and write is defined in
[Preset schema](../../reference/preset-schema).
