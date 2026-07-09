---
title: "Profile"
summary: "A profile describes one physical pair of headphones: its band template and the house limits every preset for that device is clamped against."
topics: [concepts, profiles, eq-tuning]
sources:
  - id: preset-ts-profile
    type: file
    path: packages/shared/src/preset.ts
  - id: ft1pro-json
    type: file
    path: profiles/ft1pro.json
  - id: safety-ts
    type: file
    path: packages/shared/src/safety.ts
---

A profile is the JSON description of one specific pair of headphones plugged
into the Mac: which macOS audio devices carry sound to and from it, which EQ
bands its house tuning uses, and the hard limits ToneDeck will not let any
[preset](preset) exceed for that device. Where a preset says "this album
should sound like this," a profile says "this is the hardware, and here is how
far you are allowed to push it." Every preset names the profile it was tuned
against (`preset.profile`), and both the [daemon's preset store](../architecture/daemon/preset-store)
and the CLI load that profile before doing anything with the preset's bands.

## Fields: identity, devices, template, limits

`ProfileSchema` in `packages/shared/src/preset.ts` defines a profile as
[@preset-ts-profile]:

- `id` / `name` — a stable slug and a display name for the headphones.
- `playbackDeviceName` — the macOS output device the headphones show up as.
- `captureDeviceName` — the loopback input CamillaDSP reads from, defaulting to
  `'BlackHole 2ch'` (see [the audio signal chain](../architecture/audio-signal-chain)
  for why a virtual loopback device sits in between).
- `bandTemplate` — an array of `Band` objects (id, filter type, frequency, Q,
  gain) that defines the house EQ shape for this pair of headphones at gain 0.
- `limits` — the house ceiling: `bandGainDb`, `preampDb`, and `q` as `[min,
  max]` tuples, `freqHz` as a tuple bounding where bands may sit, and a single
  `clipHeadroomDb` number.
- `houseNotes` — free-text tuning guidance for whoever (or whichever model) is
  adjusting presets for this device.

The repository currently ships exactly one profile, `profiles/ft1pro.json`,
for the FiiO FT1 Pro. Its `bandTemplate` defines six bands: `Bass` (60 Hz
lowshelf), `KickBody` (120 Hz peaking), `LowMidClean` (250 Hz peaking),
`UpperMidTame` (3200 Hz peaking), `PresenceTame` (5000 Hz peaking), and `Air`
(10000 Hz highshelf), all at gain 0 [@ft1pro-json]. These six band ids are not
arbitrary — they are the same ids the [vibes](vibes) table targets, so a vibe
step only does something meaningful against a profile whose template defines
those bands.

## The band template is a scaffold, not a preset

The band template's gains are always 0; it exists to answer "what band ids,
filter types, frequencies, and Qs exist for this device" rather than "what
should this device sound like right now." The [vibes](vibes) mechanism leans
on this distinction directly: applying a vibe copies a missing band from
`bandTemplate` at gain 0 the first time that vibe needs it, and any preset for
this profile is expected to reuse the same band ids so that presets stay
comparable across [tone clustering](tone-clustering) even when they were
tuned independently.

## Limits are enforced, not advisory metadata

The `limits` object is not documentation — it is read directly by
`clampPreset` and `headroomVerdict` in `packages/shared/src/safety.ts` on
every preset touch. FT1 Pro's limits are `bandGainDb: [-8, 6]`, `preampDb:
[-6, 4]`, `q: [0.3, 5]`, `freqHz: [20, 20000]`, and `clipHeadroomDb: 3`
[@ft1pro-json]. `clampPreset` clamps every band's gain, Q, and frequency, and
the overall preamp, to these ranges, emitting a warning for each value it has
to move [@safety-ts]. `clipHeadroomDb` feeds a different check —
`headroomVerdict` predicts the combined peak boost across all bands and
compares it to `clipHeadroomDb` to decide whether the preset is safe to play
as-is (see [Safety and headroom](safety-headroom) for the full verdict logic).
`ft1pro.json`'s own `houseNotes` documents that its default preamp of +2 dB
and combined boosts of roughly +5 dB are intentional and tolerated with a
warning, not a rejection — the profile itself records the house style that the
safety module is built to accommodate [@ft1pro-json].

Because the schema-level bounds on `Band.gain` (±24 dB) and `preset.preamp`
(±24 dB) in `PresetSchema` are only sanity limits that reject nonsense values,
not house taste, a profile's `limits` block is the actual per-device ceiling
that matters day to day [@preset-ts-profile]. Adding support for a second pair
of headphones means writing a new profile JSON file with its own device names,
band template, and limits — see [Add a headphone profile](../guides/add-a-headphone-profile)
and the exact field contract in [the profile schema reference](../reference/profile-schema).
