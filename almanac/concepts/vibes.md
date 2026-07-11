---
title: "Vibes"
summary: "The five plain-language EQ sliders (Warmth, Punch, Clarity, Smoothness, Sparkle) that translate layman words into per-band gain deltas on a preset."
topics: [concepts, vibes, eq-tuning]
sources:
  - id: vibes-ts
    type: file
    path: packages/shared/src/vibes.ts
  - id: vibes-test
    type: file
    path: packages/shared/test/vibes.test.ts
  - id: vibedraft-ts
    type: file
    path: packages/ui/src/vibedraft.ts
  - id: vibe-sliders-tsx
    type: file
    path: packages/ui/src/components/VibeSliders.tsx
  - id: cli-commands
    type: file
    path: packages/cli/src/commands.ts
---

A vibe is one of five named EQ adjustments — Warmth, Punch, Clarity, Smoothness,
Sparkle — that stands in for a set of band gain changes a listener would
otherwise have to dial in by frequency and decibel. Nobody tuning an album by
ear thinks in terms of "boost the 60 Hz lowshelf 0.6 dB per step"; they think
"make it warmer." Vibes exist so that vocabulary can drive a [preset](preset)
directly, while every other part of ToneDeck — the safety clamps, the
[CamillaDSP renderer](../reference/camilladsp-yaml-format), the
[preset store](../architecture/daemon/preset-store) — still only ever sees
band gains, not vibe words.

## The table: one vibe, several bands

`VIBES` in `packages/shared/src/vibes.ts` is a fixed table mapping each vibe
name to a list of `{ band, delta }` pairs, where `delta` is the gain change in
dB contributed by one "+1" step on that vibe [@vibes-ts]:

- **warmth**: Bass +0.6, KickBody +0.4, LowMidClean +0.3, Air −0.3
- **punch**: KickBody +0.8, Bass +0.4, LowMidClean −0.3
- **clarity**: UpperMidTame +0.6, PresenceTame +0.3, LowMidClean −0.4
- **smoothness**: UpperMidTame −0.6, PresenceTame −0.8, Air −0.2
- **sparkle**: Air +0.8, PresenceTame +0.3

No vibe touches only one band. Warmth, for instance, is not "turn up the bass
shelf" — it also nudges KickBody and LowMidClean up and pulls Air down, because
a single band move reads as an EQ trick, while the coordinated move reads as a
mood. The band ids referenced here (`Bass`, `KickBody`, `LowMidClean`,
`UpperMidTame`, `PresenceTame`, `Air`) are exactly the ids in the FT1 Pro
[profile](profile)'s band template, which is why the vibe table is
profile-agnostic in code but only meaningful for profiles that define those
six bands [@vibes-ts].

## Steps, not absolute gain

A vibe is dialed with a "step," clamped to −3..+3 per call, and the deltas
above are multiplied by that step and added to whatever gain the band already
has [@vibes-ts]. A warmth step of +1 on a flat preset produces exactly `Bass:
0 → 0.6`, `KickBody: 0 → 0.4`, and so on; the accompanying test asserts this
band-for-band [@vibes-test]. A step of +5 is silently clamped to +3 (logged in
the result's `changes` array), so a caller cannot push a vibe further than the
table was designed for even by passing a large number [@vibes-test].

If a vibe references a band the preset does not currently have — for example
a preset that dropped its `Air` band — `applyVibes` copies that band from the
profile's `bandTemplate` at gain 0 before applying the delta, rather than
failing or silently skipping it [@vibes-ts]. If even the profile template
lacks the band, the vibe step for that band is skipped with a warning
[@vibes-ts]. This means a vibe is defined relative to a profile: applying
"sparkle" against a profile with no `Air`-equivalent band does nothing useful
for that band.

## Composing with safety, not replacing it

After all requested vibe deltas are folded into the working band list,
`applyVibes` calls `clampPreset` (the same clamp used everywhere else) before
returning, so a vibe step that pushes a band past the profile's house limits
is clamped and reported as a warning exactly like a manual edit would be
[@vibes-ts]. See [Safety and headroom](safety-headroom) for what that clamp
and the accompanying headroom verdict actually enforce. Applying vibes never
advances the preset's `version` or `updatedAt` fields — that bookkeeping
belongs to the daemon's [preset store](../architecture/daemon/preset-store),
not to the pure math in `vibes.ts` [@vibes-ts] [@vibes-test].

## Two implementations, one behavior

The vibe math is intentionally duplicated once: `packages/shared/src/vibes.ts`
is the canonical implementation used by the daemon and the `tonedeck` CLI
(`--vibe name=delta`, see [CLI commands](../reference/cli-commands)) [@cli-commands],
while `packages/ui/src/vibedraft.ts` reimplements the same accumulation loop
client-side so the [tuning console](../architecture/ui/library-and-tuning-console)
can redraw the EQ curve on every slider movement without waiting on a network
round trip [@vibedraft-ts]. The UI file's own comment states the constraint
plainly: it must stay "byte-identical to what the daemon would compute," and
it reuses the same `VIBES` table and the same `clampPreset` from the shared
package rather than hand-rolling the clamp again [@vibedraft-ts]. The five
sliders themselves render in `VibeSliders.tsx`, each ranging −3..+3 in 0.5-dB
steps with a tick at zero; moving a slider updates the local draft instantly
and, after a 300 ms debounce, pushes the same draft to the live CamillaDSP
chain as a preview [@vibe-sliders-tsx].
