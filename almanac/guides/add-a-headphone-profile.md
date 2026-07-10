---
title: "Add a Headphone Profile"
summary: "Support a new pair of headphones by copying profiles/ft1pro.json and adjusting its device names, band template, house limits, and notes, then pointing presets' profile field at the new id."
topics: [guides, profiles]
sources:
  - id: ft1pro-json
    type: file
    path: profiles/ft1pro.json
  - id: preset-ts
    type: file
    path: packages/shared/src/preset.ts
  - id: readme
    type: file
    path: README.md
  - id: corpus-build
    type: file
    path: scripts/corpus-build.ts
---

ToneDeck ships with exactly one headphone profile, `profiles/ft1pro.json` for
the bundled FiiO FT1 Pro, and the README states directly that supporting a
different pair of headphones is a matter of copying that file, adjusting it,
and repointing presets at it — there is no separate profile-creation tool or
wizard [@readme]. This guide walks through what each field in that file
actually controls so the copy is correct rather than just structurally valid.

## When to do this

Do this when you get a new pair of headphones and want ToneDeck's safety
limits, band template, and Claude's tuning notes to reflect that headphone's
actual behavior instead of the FT1 Pro's. Every [preset](../concepts/profile)
references a profile by id, and the daemon enforces that profile's limits on
every apply — reusing `ft1pro`'s limits for headphones with a different
sensitivity or driver would let too much or too little headroom through.

## Copy and rename

```sh
cp profiles/ft1pro.json profiles/<your-headphone-slug>.json
```

Read [Profile Schema](../reference/profile-schema) for the exact bounds each
field enforces before filling in real numbers — this guide covers what the
fields mean, the reference page covers what values are legal.

## Fields to change

A profile is validated against the `ProfileSchema` in
`packages/shared/src/preset.ts`, which requires: `id`, `name`,
`playbackDeviceName`, `captureDeviceName` (defaults to `'BlackHole 2ch'`),
`bandTemplate` (an array of `Band` objects), `limits`, and `houseNotes`
[@preset-ts]. [Profile Schema](../reference/profile-schema) lists every
field's exact type and bound with the full shipped `ft1pro.json` as a worked
example; this section only covers the judgment calls a copy-and-adjust pass
has to make correctly:

- **`id`** — the string every preset's own `profile` field must match. Pick
  something short and kebab-cased, since this becomes the join key between
  presets and this file.
- **`playbackDeviceName`** — the exact CoreAudio output device name macOS
  reports for these headphones (what `SwitchAudioSource -a -t output` lists),
  since this is the device the daemon and `tonedeck-panic` switch to. Get it
  right verbatim — a mismatch here is the kind of thing that produces the
  "BlackHole trap" described in
  [Recover from an Audio Failure](recover-from-audio-failure), where the
  system output never actually reaches a real device.
- **`bandTemplate`** — this is the six-band skeleton new presets for this
  profile start from and the set of band ids `tweak --band` is allowed to
  move without a new preset being created — see
  [Tune an Album with the Claude Code Skill](tune-an-album-with-the-skill)
  for why that constraint exists.
- **`limits`** — the "house" limits enforced on top of the schema's looser
  sanity bounds; they should reflect how much gain and headroom the new
  headphone can actually take before it distorts or feels harsh, not the FT1
  Pro's numbers left unchanged.
- **`houseNotes`** — free text fed into the auto-EQ prompt (`eqgen.ts`) for
  every automatically generated preset, so it should record real
  driver-specific observations, not boilerplate. The FT1 Pro's own notes are
  a useful model — see the worked example in
  [Profile Schema](../reference/profile-schema) — but write the equivalent for
  the new headphone: what it takes cleanly, where it gets harsh or muddy, and
  what its practical headroom is, since this text is the only "training"
  Claude gets about this specific headphone [@ft1pro-json].

## Point presets at the new profile

Any preset you want the daemon to enforce these new limits on must set its own
`"profile"` field to the new profile's `id`, matching the schema's
`profile: z.string()` field on `PresetSchema` [@preset-ts]. Existing presets
built against `ft1pro` keep using the FT1 Pro's limits until you edit their
`profile` field by hand, or regenerate them through the skill against the new
profile. `npm run corpus:build` cannot help here: it reads
`profiles/ft1pro.json` unconditionally and has no flag or environment variable
to point it at a different profile [@corpus-build], so batch-generating
presets for a new headphone currently means either editing that hardcoded
path in `scripts/corpus-build.ts` or generating each preset individually
through the skill. See [Build a Tone Corpus](build-a-tone-corpus) for how the
batch pipeline is structured.

## Verify

Create a preset against the new profile (through the skill or
`tonedeck create --from-json -`) and confirm the daemon's response reflects
the new limits — for example, that a gain outside the new `bandGainDb` range
gets clamped with a warning rather than silently accepted. If the `id` in the
preset's `profile` field doesn't match any file in `profiles/`, expect the
daemon to reject the preset rather than silently falling back to `ft1pro`.
