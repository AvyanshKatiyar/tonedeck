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
[@preset-ts]. In the shipped FT1 Pro profile these look like:

```json
{
  "id": "ft1pro",
  "name": "FiiO FT1 Pro",
  "playbackDeviceName": "External Headphones",
  "captureDeviceName": "BlackHole 2ch",
  "bandTemplate": [ ... ],
  "limits": { "bandGainDb": [-8, 6], "preampDb": [-6, 4], "q": [0.3, 5], "freqHz": [20, 20000], "clipHeadroomDb": 3 },
  "houseNotes": "..."
}
```

[@ft1pro-json]

- **`id`** — the string every preset's own `profile` field must match. Pick
  something short and kebab-cased, since this becomes the join key between
  presets and this file.
- **`name`** — a human-readable label for display; it doesn't have to match
  `id`.
- **`playbackDeviceName`** — the exact CoreAudio output device name macOS
  reports for these headphones (what `SwitchAudioSource -a -t output` lists),
  since this is the device the daemon and `tonedeck-panic` switch to. Get it
  right verbatim — a mismatch here is the kind of thing that produces the
  "BlackHole trap" described in
  [Recover from an Audio Failure](recover-from-audio-failure), where the
  system output never actually reaches a real device.
- **`captureDeviceName`** — normally left as `'BlackHole 2ch'`, the virtual
  loopback device every profile shares regardless of which headphones are on
  the output side [@preset-ts].
- **`bandTemplate`** — an array of `Band` objects (`id`, `type`, `freq`, `q`,
  `gain`), each with `gain` typically left at `0` as a template default. This
  is the six-band skeleton new presets for this profile start from and the
  set of band ids `tweak --band` is allowed to move without a new preset
  being created — see
  [Tune an Album with the Claude Code Skill](tune-an-album-with-the-skill)
  for why that constraint exists.
- **`limits`** — `bandGainDb`, `preampDb`, `q`, and `freqHz` are `[min, max]`
  tuples, and `clipHeadroomDb` is the predicted-peak margin the daemon holds
  before it auto-trims the preamp. These are the "house" limits enforced on
  top of the schema's looser sanity bounds, and they should reflect how much
  gain and headroom the new headphone can actually take before it
  distorts or feels harsh.
- **`houseNotes`** — free text fed into the auto-EQ prompt (`eqgen.ts`) for
  every automatically generated preset, so it should record real
  driver-specific observations, not boilerplate. The FT1 Pro's own notes are
  a useful model: they state that the house default preamp runs at +2 dB and
  combined boosts around +5 dB are tolerated with a warning rather than
  rejected, that its planar driver takes a 60 Hz bass shelf cleanly without
  getting flabby, and that the 3.2 kHz and 5 kHz peaking cuts are the primary
  levers for harshness [@ft1pro-json]. Write the equivalent for the new
  headphone — what it takes cleanly, where it gets harsh or muddy, and what
  its practical headroom is — since this text is the only "training" Claude
  gets about this specific headphone.

## Point presets at the new profile

Any preset you want the daemon to enforce these new limits on must set its own
`"profile"` field to the new profile's `id`, matching the schema's
`profile: z.string()` field on `PresetSchema` [@preset-ts]. Existing presets
built against `ft1pro` keep using the FT1 Pro's limits until you either edit
their `profile` field or generate new presets — via the skill or
`corpus:build` — with the new profile passed in, as described in
[Build a Tone Corpus](build-a-tone-corpus).

## Verify

Create a preset against the new profile (through the skill or
`tonedeck create --from-json -`) and confirm the daemon's response reflects
the new limits — for example, that a gain outside the new `bandGainDb` range
gets clamped with a warning rather than silently accepted. If the `id` in the
preset's `profile` field doesn't match any file in `profiles/`, expect the
daemon to reject the preset rather than silently falling back to `ft1pro`.
