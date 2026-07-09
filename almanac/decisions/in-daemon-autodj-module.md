---
title: "Decision: Build Auto-EQ as an In-Daemon Module"
summary: "Auto-EQ watches Apple Music and switches presets from inside the daemon process itself, sharing the same locked Lifecycle as manual control, rather than running as a separate sidecar or foreground loop."
topics: [decisions, auto-eq, daemon]
sources:
  - id: autodj
    type: file
    path: packages/daemon/src/autodj.ts
  - id: design-spec
    type: file
    path: docs/superpowers/specs/2026-06-13-tonedeck-auto-eq-deck-ui-design.md
---

Auto-EQ is the feature that watches what is playing in Apple Music and automatically switches the active EQ preset as tracks change. The project built it as `AutoDJ`, a class that lives inside the daemon process alongside the audio-control code it drives, rather than as a separate watcher process. This decision was locked during the feature's design brainstorming and is recorded explicitly as a rejected-alternatives choice: the design spec lists "in-daemon `AutoDJ` module" against the alternative of a sidecar process or a foreground CLI loop [@design-spec].

**Status:** Implemented.

## Context

Auto-EQ has to do three things every couple of seconds: ask Apple Music what track is playing, decide whether the currently active preset is still the right one, and, if not, apply a new one. That last step — actually swapping the EQ — has to go through the same code path that a human running `tonedeck apply` or clicking a preset in the UI would use, because that path is also what enforces engagement state, headroom safety, and the CamillaDSP hot-swap contract (see [Lifecycle](../architecture/daemon/lifecycle)). If Auto-EQ ran as an independent process, it would need its own way to reach that shared state, and nothing would stop it from issuing a `SetConfig` call at the same moment a manual apply was in flight.

The design spec frames this as one of two tightly coupled deliverables built together: Auto-EQ itself, and a UI overhaul to cope with the preset clutter Auto-EQ creates [@design-spec]. The non-goals section is explicit that auto-mode must never force-engage audio on its own — it only switches presets when the chain is already engaged by the user [@design-spec].

## Decision

`AutoDJ` (`packages/daemon/src/autodj.ts`) is constructed with direct references to the daemon's own `Lifecycle` object, the `PresetStore`, and an injected `readNowPlaying` function, and it runs on the daemon's own poll timer rather than as a separate process [@autodj]. Its constructor takes an `AutoDJLifecycle` interface exposing `engaged`, `activeProfile`, and `applyPreset`, so every preset switch it makes goes through the exact same `applyPreset` call a human would trigger through the CLI or UI [@autodj]. The poll loop runs on a `tick()` method meant to be called on an interval, debounced by default at 4000ms after a track change is first observed, so track skips in a queue don't each trigger a switch [@autodj].

Its preset-resolution order in `resolveAndApply` is a deliberate hybrid, checked in this sequence: an exact track-slug preset first, then an album-slug preset, then — if this same track recently failed to generate and is still inside its cooldown window — the album fallback again, and only as a last resort does it call out to generate a brand-new preset [@autodj]. This ordering means a hand-tuned or previously generated preset always wins over generating a fresh one, keeping the CLI-driven generation step (see [Local CLI EQ Generation](local-cli-eq-generation-no-api-key)) as the expensive last option rather than the default path.

`AutoDJ`'s yield behavior is built around the same `applied` event that the rest of the daemon already emits on every preset switch. Its constructor subscribes to `lifecycle.on('applied', ...)`; if `AutoDJ` is in `armed` mode and the slug that was just applied is not the one it itself initiated (tracked as `this.initiatedSlug`), it transitions to `yielded` instead of fighting the user's manual choice [@autodj]. The `yielded` state only reverts to `armed` the next time `tick()` observes a genuinely new, debounced track change [@autodj] — so a manual override during the current song sticks until the next song starts, not permanently.

## Consequences

Because `AutoDJ` lives inside the daemon process and calls the same `Lifecycle.applyPreset`, a manual `tonedeck apply` and an Auto-EQ-triggered switch can never race each other into an inconsistent CamillaDSP state — `Lifecycle` already serializes all of its mutating methods through a single mutex, and `AutoDJ` is just another caller of that same locked interface. This is the direct benefit of not building Auto-EQ as a separate process: there is no second entry point into audio control that would need its own locking story.

The tradeoff is that `AutoDJ`'s poll loop, its debounce timers, and its calls out to generate new presets (see [Auto-EQ architecture](../architecture/daemon/auto-eq) for the exact generation budget) all run inside the same always-on process that must stay responsive for real-time audio control. `AutoDJ` guards against this in its own code: it tracks in-flight generations per track ID so a track is never generated twice concurrently, enforces a default cap of 30 generations per hour, and backs off a track for 60 seconds after a failed generation so a slow or misbehaving CLI call cannot be retried every poll tick [@autodj]. These guards exist specifically because a runaway generation loop would degrade the one process the whole audio chain depends on, not because generation itself is expensive to call occasionally.
