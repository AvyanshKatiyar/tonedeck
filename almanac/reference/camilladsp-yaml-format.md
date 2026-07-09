---
title: "Generated CamillaDSP YAML Format Reference"
summary: "Exact shape of the CamillaDSP config ToneDeck generates from a preset and profile: the devices block, the Preamp/Biquad filter objects, the pipeline, and the playback-device safety guard, all emitted through the yaml package rather than string templates."
topics: [reference, camilladsp]
sources:
  - id: camillayaml
    type: file
    path: packages/shared/src/camillayaml.ts
---

CamillaDSP never sees a [preset](preset-schema) or [profile](profile-schema) directly — `packages/shared/src/camillayaml.ts` renders both into a single CamillaDSP 4.x YAML document, and that document is the only thing the daemon's [CamillaDSP client](../architecture/daemon/camilladsp-client) sends over the control websocket [@camillayaml]. The whole config object is built as a plain JavaScript object and passed through the `yaml` package's `YAML.stringify`, never assembled with string templates — the file's header comment states this is what guarantees stable key order and formatting across every preset, which in turn is what makes the `devices:` block byte-identical across presets that share a profile and playback device (see [Byte-identical devices block](../decisions/byte-identical-devices-block)) [@camillayaml].

## `devices:` block

`emitDevicesBlock(profile, playbackDeviceName)` returns:

| Key | Value |
|---|---|
| `samplerate` | `48000` |
| `chunksize` | `1024` |
| `target_level` | `512` |
| `enable_rate_adjust` | `true` |
| `capture` | `{ type: 'CoreAudio', channels: 2, device: profile.captureDeviceName, format: 'F32' }` |
| `playback` | `{ type: 'CoreAudio', channels: 2, device: playbackDeviceName, format: 'F32', exclusive: false }` |

Every field except the two device names is a hardcoded constant — the function takes only a `Profile` and a playback device name, and never reads the preset being applied [@camillayaml].

## Filter type mapping

`TYPE_MAP` translates ToneDeck's lowercase `Band.type` values to CamillaDSP's capitalized filter type names [@camillayaml]:

| ToneDeck `Band.type` | CamillaDSP filter type |
|---|---|
| `lowshelf` | `Lowshelf` |
| `peaking` | `Peaking` |
| `highshelf` | `Highshelf` |

## `filters:` and `pipeline:`

`emitCamillaYaml(preset, profile, playbackDeviceName)` builds a `filters` object with exactly one `Preamp` entry plus one entry per band, keyed by the band's own `id` [@camillayaml]:

```yaml
filters:
  Preamp:
    type: Gain
    parameters:
      gain: <preset.preamp>
      inverted: false
      mute: false
      scale: dB
  <band.id>:
    type: Biquad
    parameters:
      type: <TYPE_MAP[band.type]>
      freq: <band.freq>
      gain: <band.gain>
      q: <band.q>
```

The `pipeline` is a single-entry array applying every filter to both channels, in preset order, with `Preamp` always first:

```yaml
pipeline:
  - type: Filter
    channels: [0, 1]
    names: [Preamp, <band.id>, <band.id>, ...]
```

## Top-level metadata

The full config also carries `title: "${profile.name} - ${preset.title}"` and `description: preset.intent` at the document root, alongside `devices`, `filters`, and `pipeline` [@camillayaml]. These two fields are purely descriptive — CamillaDSP does not act on them — but they make a raw config file identifiable by device and album/track name when inspected directly, for example during the recovery steps in [Recover from audio failure](../guides/recover-from-audio-failure).

## The playback-device safety guard

Before any devices block is emitted, `assertSafePlaybackDevice(name, captureDeviceName)` throws on four conditions [@camillayaml]:

| Condition | Why it throws |
|---|---|
| `name` is empty or falsy | An empty playback device routes output nowhere — silence |
| `name.toLowerCase() === 'null'` | This exact literal string previously routed output to a null device — silence |
| `name` equals `captureDeviceName` (case-insensitive) | Output would loop back into the capture device — silence |
| `name` contains `"blackhole"` (case-insensitive) | Routes output into the BlackHole capture loopback rather than real hardware — silence |

Every one of these guards defends the same historical failure mode the file's header comment describes: a generated config with `device: null` made CamillaDSP play back into BlackHole, the same virtual device it was capturing from, producing total silence with no error to explain why [@camillayaml]. Because `emitDevicesBlock` calls this guard internally, `emitCamillaYaml` inherits the same protection — neither function can emit a config with an unsafe playback device. The full context for why this guard exists and what depends on the devices block staying byte-identical is in [Byte-identical devices block](../decisions/byte-identical-devices-block).
