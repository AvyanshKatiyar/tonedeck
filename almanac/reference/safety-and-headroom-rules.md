---
title: "Safety Clamp and Headroom-Verdict Rules"
summary: "Exact rules for clampPreset, predictMaxBoostDb, headroomVerdict, and autoTrim in packages/shared/src/safety.ts, including the ok/warn/reject thresholds and the clip+6dB hard ceiling."
topics: [reference, safety, eq-tuning]
sources:
  - id: safety-ts
    type: file
    path: packages/shared/src/safety.ts
  - id: safety-test
    type: file
    path: packages/shared/test/safety.test.ts
  - id: fixtures-ts
    type: file
    path: packages/shared/test/fixtures.ts
  - id: builtins-test
    type: file
    path: packages/shared/test/builtins.test.ts
  - id: ft1pro-profile
    type: file
    path: profiles/ft1pro.json
---

`packages/shared/src/safety.ts` defines the four functions that keep a preset
from clipping the CamillaDSP output: `clampPreset`, `predictMaxBoostDb`,
`headroomVerdict`, and `autoTrim` [@safety-ts]. Clamping is unconditional and
silent-but-warned — every band and the preamp get pulled back inside the
profile's numeric limits whenever they are out of range. Headroom checking is
a separate, three-way verdict (`ok`, `warn`, `reject`) that predicts whether
the combined curve will clip the DSP output and, in the rescuable case,
proposes a preamp trim. Only `reject` blocks a preset; `clampPreset` never
rejects, and `warn` never blocks playback. These rules are the mechanical
core of [safety and headroom](../concepts/safety-headroom) and are what the
[preset store](../architecture/daemon/preset-store) calls before writing or
activating a preset.

## `clampPreset(preset, profile)`

`clampPreset` maps every band's `gain`, `q`, and `freq`, plus the preset's
top-level `preamp`, through `profile.limits` (`bandGainDb`, `q`, `freqHz`,
`preampDb`), clamping any out-of-range value with `Math.min(max, Math.max(min,
value))` [@safety-ts]. For the shipped `ft1pro` profile these limits are band
gain −8..+6 dB, Q 0.3..5, freq 20..20000 Hz, and preamp 0..+4 dB
[@ft1pro-profile]. Each clamp pushes a human-readable warning string, for
example `Band "Bass" gain 9 dB clamped to 6 dB (limit -8..6 dB)` — the exact
shape asserted by the test suite [@safety-test]. `clampPreset` returns a new
`{ preset, warnings }` object; it never mutates the input preset, which the
test suite verifies directly by re-reading the original object's band gain
after calling `clampPreset` [@safety-test]. Because clamping is schema-level
sanitization rather than a policy verdict, it has no reject state — there is
no gain, Q, or frequency value that `clampPreset` refuses to accept, only
values it silently rewrites.

## `predictMaxBoostDb(preset, sampleRate = 48000)`

`predictMaxBoostDb` estimates the loudest point of the combined EQ curve. It
calls `logSpacedFreqs(256, 20, 20000)` to generate 256 geometrically-spaced
frequencies covering the audible range, computes the summed
preamp-plus-bands response at each one with `responseDb`, and returns the
maximum value [@safety-ts]. This reuses the same `responseDb` and
`logSpacedFreqs` primitives documented in [RBJ biquad filter math](biquad-filter-math),
so the headroom prediction is only as good as the biquad model itself — it is
not a runtime measurement, it is a closed-form estimate evaluated once per
verdict call.

## `headroomVerdict(preset, profile)` — the three verdicts

`headroomVerdict` compares `maxBoostDb` (from `predictMaxBoostDb`) against the
profile's `clipHeadroomDb` (`clip`), using a tolerance `EPS = 1e-9` to absorb
floating-point noise [@safety-ts]. It also computes `availableTrim =
Math.max(0, preset.preamp - preampMin)`, the amount the preamp could still be
pulled down before hitting the profile's preamp floor. The verdict follows
this order:

| Condition | Verdict | `suggestedPreampTrimDb` |
|---|---|---|
| `maxBoostDb <= clip + EPS` | `ok` | `0` |
| `maxBoostDb - availableTrim > clip + 6 + EPS` | `reject` | `availableTrim` (full trim — still rejected) |
| otherwise | `warn` | `min(maxBoostDb - clip, availableTrim)` |

`ok` means the curve already fits inside the clip headroom with no trim
needed. `reject` is computed from `residualAfterMaxTrim = maxBoostDb -
availableTrim`: even if the preamp were trimmed all the way down to
`profile.limits.preampDb[0]`, the band boosts alone would still exceed `clip
+ 6` dB — a hard ceiling that, for `ft1pro` with `clipHeadroomDb: 3`, is 9 dB
[@safety-ts] [@ft1pro-profile]. This is the only condition in the entire
safety module that produces a hard block; everything else either passes
through untouched (`ok`) or passes through with an informational trim
suggestion (`warn`). The comment at the top of `safety.ts` states the policy
explicitly: "warnings inform, they don't block" [@safety-ts].

`warn` is the rescuable-but-not-always-fully-fixed middle case: the curve
exceeds the clip headroom but the residual after a full preamp trim still
stays within the `clip + 6 dB` ceiling. `suggestedPreampTrimDb` is
`maxBoostDb - clip`, capped at `availableTrim`. When `availableTrim` is large
enough, applying the suggested trim brings the predicted peak exactly down to
`clip`. When the preset's preamp is already close to the profile minimum,
`availableTrim` is the binding constraint instead: the suggested trim only
reduces the peak by `availableTrim`, leaving a residual peak above `clip` —
though always at or under `clip + 6 dB`, since exceeding that is exactly what
triggers `reject` instead. Either way the verdict still returns successfully
and playback is not blocked; the caller is only handed a suggested number and
a warning string.

### Worked examples from the test suite

The fixtures in `packages/shared/test/fixtures.ts` build presets against the
real `ft1pro` profile loaded from `profiles/ft1pro.json`, so `clip = 3` and
`preampDb = [0, 4]` in every example below [@fixtures-ts] [@ft1pro-profile].

- `make808Preset()` is an "808s"-style loud preset (preamp 2.0, six bands with
  a net-positive low end) whose predicted peak (`predictMaxBoostDb`) is
  asserted to land between 4.95 and 5.6 dB, close to 5.0 [@safety-test]
  [@fixtures-ts]. Its `headroomVerdict` is `warn`, with
  `suggestedPreampTrimDb` approximately `maxBoostDb - 3` (i.e. `maxBoostDb -
  clip`), and calling `autoTrim` on it brings the verdict to `ok`
  [@safety-test].
- `makeTemplatePreset({ preamp: 1.0 })` — a flat preset built straight from
  the profile's band template with all gains at 0 — is `ok` with a trim of
  `0`, and `autoTrim` on it is a no-op (`trimmedByDb === 0`) [@safety-test].
- Two stacked `+6 dB` peaking bands at the same frequency (1 kHz, Q 2) on a
  preset with `preamp: 4.0` produce a `reject` verdict: after trimming to the
  0 dB floor, the stacked band boost still exceeds the +9 dB hard ceiling
  [@safety-test].
- Four stacked `+6 dB` peaking bands at the same frequency, same preamp,
  produce a `reject` verdict: the band boosts alone are too large to fit even
  after trimming the preamp all the way to its minimum [@safety-test].

### The 16 shipped builtins never reject

`packages/shared/test/builtins.test.ts` loads every JSON file in
`presets/builtin/` (16 files, one per Kanye West album/era) and asserts that
each one's `headroomVerdict` against the `ft1pro` profile is `ok` or `warn`
but never `reject` [@builtins-test]. This is an enforced, repo-level
invariant: a shipped builtin that predicted a `reject` verdict against the
reference profile would fail the test suite. The `ft1pro` profile's own
`houseNotes` field states the same intent in prose — combined boosts around
+5 dB are tolerated with a warning rather than rejected, by design
[@ft1pro-profile].

## `autoTrim(preset, profile)`

`autoTrim` calls `headroomVerdict` internally and, if the verdict is already
`ok` or the suggested trim is `<= 0`, returns the preset unchanged (a shallow
copy) with `trimmedByDb: 0` — a true no-op [@safety-ts]. Otherwise it
subtracts `suggestedPreampTrimDb` from `preset.preamp` and reports the amount
trimmed. `autoTrim` never touches band gains, Q, or frequency; it only ever
adjusts the single preamp value, which is why it can rescue a `warn` verdict
(the preamp trim was, by construction, exactly what `headroomVerdict` had
already computed as sufficient) but cannot rescue a `reject` verdict (where
even full preamp trim was already accounted for and found insufficient).

## Contract summary

- `clampPreset` always clamps out-of-range values; it has no reject path.
- `reject` from `headroomVerdict` is the only case in this module that
  represents a hard block.
- `warn` always lets the preset through, accompanied by a suggested preamp
  trim the caller may apply via `autoTrim`.
- The hard reject ceiling is `profile.limits.clipHeadroomDb + 6` dB of
  residual peak after full preamp trim — 9 dB for the `ft1pro` profile.

These rules are enforced in two places: the [preset store](../architecture/daemon/preset-store)
runs `clampPreset`, `autoTrim`, and `headroomVerdict` on every create and
update, while [Lifecycle](../architecture/daemon/lifecycle) calls `clampPreset`
again in `preview` and computes a fresh `headroomVerdict` after every
`applyPreset`, since a preset can be edited, previewed, or applied at
different times and each path needs its own up-to-date verdict. The
underlying concept is explained in [safety and headroom](../concepts/safety-headroom).
