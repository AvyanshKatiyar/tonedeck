---
title: "Decision: Derive the CamillaDSP Devices Block Purely from the Profile"
summary: "The CamillaDSP devices block is computed only from the headphone profile and playback device name, never from the preset, so it is byte-identical across every preset switch and CamillaDSP never needs to restart to change EQ."
topics: [decisions, audio, camilladsp]
sources:
  - id: camillayaml
    type: file
    path: packages/shared/src/camillayaml.ts
  - id: camillayaml-test
    type: file
    path: packages/shared/test/camillayaml.test.ts
  - id: lifecycle
    type: file
    path: packages/daemon/src/lifecycle.ts
  - id: control-smoke
    type: file
    path: scripts/smoke/control-smoke.mjs
---

CamillaDSP, the biquad EQ engine in the middle of ToneDeck's [audio signal chain](../architecture/audio-signal-chain), can swap its entire filter configuration live over its control websocket without restarting — but only if the `devices:` block of the config (sample rate, capture/playback device names, buffer settings) does not change between the old config and the new one. ToneDeck's shared YAML emitter, `emitDevicesBlock` in `packages/shared/src/camillayaml.ts`, is written so that block is a pure function of the headphone [profile](../concepts/profile) and a playback device name, and never reads anything from the preset being applied [@camillayaml].

**Status:** Implemented.

## Context

If a preset switch changed anything in the devices block, CamillaDSP would have to close and reopen its audio devices to pick up the change, which means a full process restart — an audible gap or click every time a song or album changes. That is the opposite of the glitch-free switching the product is built around. The file's own header comment records the concrete reason this matters beyond glitch-avoidance: a previously generated config with a null or absent playback device made CamillaDSP play its output back into BlackHole, the same virtual device it was capturing from — total silence, with no error to signal what went wrong [@camillayaml].

## Decision

`emitDevicesBlock(profile, playbackDeviceName)` takes only a `Profile` and a playback device name string as arguments; it never touches the `Preset` at all [@camillayaml]. Every value it returns except the two device names is a hardcoded constant: `samplerate: 48000`, `chunksize: 1024`, `target_level: 512`, `enable_rate_adjust: true`, and `CoreAudio` as the type for both capture and playback [@camillayaml]. The capture device name comes from `profile.captureDeviceName`; the playback device name is the one argument that can vary, and it varies with the physical output device the user has selected, not with which preset is active [@camillayaml]. Because of this, two different presets applied against the same profile and playback device produce a devices block that is byte-for-byte identical — a property the shared package's test suite asserts directly by comparing the `devices:` section of two configs rendered from different preset fixtures [@camillayaml-test].

A companion guard, `assertSafePlaybackDevice`, runs before any devices block is emitted and throws if the resolved playback device name is empty, is the literal string `"null"` (case-insensitive), matches the capture device name, or contains the substring `"blackhole"` (case-insensitive) [@camillayaml]. Each of these checks closes off a specific way the historical silence bug could recur — an empty device routes output nowhere, a device equal to the capture device loops output back into itself, and any BlackHole-named device routes output into the capture loopback rather than to real hardware.

`Lifecycle.applyPreset`, the daemon method every apply path — CLI, UI, and [Auto-EQ](../architecture/daemon/auto-eq) alike — ultimately calls, depends on this guarantee explicitly: it reuses `this.state.lastRealOutput`, the device saved from the current engage cycle, as the playback device for every subsequent apply, and its own header comment states that this byte-identity across presets on the same profile and device is "what makes SetConfig swaps glitch-free" [@lifecycle]. `applyPreset` calls `client.setConfig(yaml)` to push the new config over the existing websocket connection rather than restarting the CamillaDSP child process [@lifecycle].

## Consequences

Because the devices block never varies across presets, the daemon can swap an entire preset's filters through CamillaDSP's `SetConfig` call without ever restarting the CamillaDSP process, and its process ID stays stable across every apply. This is exactly what the project's control smoke test asserts as proof the switch was glitch-free: it records the CamillaDSP PID after engaging, applies all sixteen builtin presets in sequence, and asserts after each one that exactly one CamillaDSP process is running and its PID has not changed [@control-smoke].

The tradeoff is that a profile cannot express any per-preset device-level customization. A preset cannot ask for a different sample rate, buffer size, or exclusive-mode setting than whatever the active profile and playback device already dictate — device configuration is strictly a property of the [headphone profile](../concepts/profile), never of an individual EQ curve, and `emitDevicesBlock`'s signature enforces that by construction rather than by convention.
