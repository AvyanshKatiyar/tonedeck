---
title: "Profile JSON Schema Reference"
summary: "Field-by-field contract for the Profile and Limits JSON shapes defined by the Zod ProfileSchema, with profiles/ft1pro.json as the worked example every shipped preset is tuned against."
topics: [reference, schema, profiles]
sources:
  - id: preset-ts
    type: file
    path: packages/shared/src/preset.ts
  - id: ft1pro-json
    type: file
    path: profiles/ft1pro.json
---

`ProfileSchema`, defined alongside `PresetSchema` in `packages/shared/src/preset.ts`, describes one physical headphone/output setup: its CoreAudio device names, a template of EQ bands new presets start from, and the per-device numeric limits that [safety.ts](../concepts/safety-headroom) clamps and rejects against [@preset-ts]. A [preset](preset-schema) names a profile by id but carries no device or limit information itself — all of that lives here, one level up, so the same preset JSON can in principle be retargeted at a different profile without editing its bands.

## `Profile` fields

| Field | Type / bound | Notes |
|---|---|---|
| `id` | string, min length 1 | Referenced by `Preset.profile` |
| `name` | string, min length 1 | Human-readable device name, e.g. `"FiiO FT1 Pro"` |
| `playbackDeviceName` | string, min length 1 | CoreAudio output device name passed to the generated [CamillaDSP YAML](camilladsp-yaml-format) |
| `captureDeviceName` | string, defaults to `'BlackHole 2ch'` | CoreAudio input device CamillaDSP captures from |
| `bandTemplate` | array of `Band` | Same shape as a preset's bands; gain is conventionally `0` as a starting template |
| `limits` | `Limits` object | Per-device numeric ceilings — see below |
| `houseNotes` | string | Free-text notes fed directly into the [Auto-EQ](../architecture/daemon/auto-eq) generation prompt |

## `Limits`

| Field | Type | Meaning |
|---|---|---|
| `bandGainDb` | `[number, number]` tuple | Per-band gain range enforced by `clampPreset` |
| `preampDb` | `[number, number]` tuple | Preamp range enforced by `clampPreset` |
| `q` | `[number, number]` tuple | Per-band Q range |
| `freqHz` | `[number, number]` tuple | Per-band frequency range |
| `clipHeadroomDb` | number | Predicted peak-boost ceiling `headroomVerdict` checks against |

These are the tighter, per-device numbers referenced from [the preset schema reference](preset-schema) — a preset's own `Band.gain`/`preamp` schema bounds are wide (`-24..24`), but a specific profile's `limits` are what `clampPreset` and `headroomVerdict` actually enforce at creation and update time, as described in [Safety and headroom rules](safety-and-headroom-rules).

## Worked example: `profiles/ft1pro.json`

`ft1pro` is the profile every shipped builtin preset targets [@ft1pro-json]:

```json
{
  "id": "ft1pro",
  "name": "FiiO FT1 Pro",
  "playbackDeviceName": "External Headphones",
  "captureDeviceName": "BlackHole 2ch",
  "bandTemplate": [
    { "id": "Bass", "type": "lowshelf", "freq": 60, "q": 0.7, "gain": 0 },
    { "id": "KickBody", "type": "peaking", "freq": 120, "q": 0.9, "gain": 0 },
    { "id": "LowMidClean", "type": "peaking", "freq": 250, "q": 1.0, "gain": 0 },
    { "id": "UpperMidTame", "type": "peaking", "freq": 3200, "q": 1.2, "gain": 0 },
    { "id": "PresenceTame", "type": "peaking", "freq": 5000, "q": 2.0, "gain": 0 },
    { "id": "Air", "type": "highshelf", "freq": 10000, "q": 0.7, "gain": 0 }
  ],
  "limits": {
    "bandGainDb": [-8, 6],
    "preampDb": [0, 4],
    "q": [0.3, 5],
    "freqHz": [20, 20000],
    "clipHeadroomDb": 3
  },
  "houseNotes": "House default preamp is 0 dB and preamp must stay between 0 and +4 dB; combined boosts of roughly +5 dB are tolerated with a warning rather than a rejection. The FT1 Pro planar driver takes the 60 Hz bass shelf cleanly without flab. The 3.2 kHz and 5 kHz peaking cuts are the primary harshness levers — reach for those before touching anything else."
}
```

The six-band template — `Bass` (lowshelf, 60 Hz, Q 0.7), `KickBody` (peaking, 120 Hz, Q 0.9), `LowMidClean` (peaking, 250 Hz, Q 1.0), `UpperMidTame` (peaking, 3200 Hz, Q 1.2), `PresenceTame` (peaking, 5000 Hz, Q 2.0), and `Air` (highshelf, 10000 Hz, Q 0.7), all at gain `0` — is the shape `tonedeck tweak` copies a band from when a named band does not yet exist on a preset, as described in [the CLI command reference](cli-commands) [@ft1pro-json]. `limits.bandGainDb` is `[-8, 6]`, `preampDb` is `[0, 4]`, `q` is `[0.3, 5]`, `freqHz` is the full `[20, 20000]` audible range, and `clipHeadroomDb` is `3` [@ft1pro-json]. `houseNotes` is not decorative documentation — it is text passed directly into the generation prompt used by [Auto-EQ](../architecture/daemon/auto-eq), so it doubles as both a human-readable device note and part of the LLM-facing instructions for tuning new presets against this profile [@ft1pro-json].

Building a new profile means filling in this same shape for a different headphone or output device; the process, including how to choose `bandTemplate` starting points and `limits`, is covered in [Add a headphone profile](../guides/add-a-headphone-profile).
