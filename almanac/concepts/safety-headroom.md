---
title: "Safety and Headroom"
summary: "ToneDeck's safety module clamps every preset to its profile's house limits and predicts clipping headroom, but treats every violation as a warning to trim, never a reason to block playback."
topics: [concepts, safety, eq-tuning]
sources:
  - id: safety-ts
    type: file
    path: packages/shared/src/safety.ts
  - id: safety-test
    type: file
    path: packages/shared/test/safety.test.ts
  - id: builtins-test
    type: file
    path: packages/shared/test/builtins.test.ts
  - id: ft1pro-json
    type: file
    path: profiles/ft1pro.json
---

ToneDeck's safety philosophy, stated directly in the header comment of
`packages/shared/src/safety.ts`, is that "warnings inform, they don't block"
[@safety-ts]. A [preset](preset) that pushes a band past its
[profile](profile)'s house limit, or that would clip when all its boosts add
up, is never silently rejected outright — it is clamped or flagged with a
specific, human-readable warning, and the caller decides what to do next. This
matters because ToneDeck's shipped house style is deliberately loud: the FT1
Pro profile's own `houseNotes` say a +2 dB default preamp and combined boosts
around +5 dB are expected and "tolerated with a warning rather than a
rejection" [@ft1pro-json]. A safety module that hard-rejected anything over
theoretical headroom would reject the house sound it is supposed to protect.

## Two separate mechanisms: clamping and headroom prediction

`safety.ts` implements two distinct checks that are easy to conflate but solve
different problems [@safety-ts]:

**`clampPreset`** enforces the profile's `limits` — `bandGainDb`, `q`,
`freqHz`, and `preampDb` — band by band and on the overall preamp. Any value
outside its range is clamped to the nearest bound and a warning string is
pushed describing exactly what moved and why (e.g. `Band "Bass" gain 9 dB
clamped to 6 dB (limit -8..6 dB)`) [@safety-ts]. It never mutates its input;
it returns a new preset plus a `warnings` array [@safety-test]. This is a
per-value sanity check: it stops a single band or the preamp from being
configured outside what the hardware and the house style consider reasonable,
regardless of how the other bands are set.

**`headroomVerdict`** asks a different question: even if every individual
band is within limits, does the *combined* response clip? It renders the
preset's full frequency response across 256 log-spaced points from 20 Hz to
20 kHz via `predictMaxBoostDb`, takes the peak, and compares that peak against
the profile's `clipHeadroomDb` [@safety-ts]. Where `clampPreset` looks at each
number in isolation, `headroomVerdict` looks at what those numbers do once
several boosted bands stack on top of each other in the same frequency
neighborhood — which is exactly the failure mode the FT1 Pro's loud house
tuning risks.

## Three verdicts, one hard ceiling

`headroomVerdict` returns one of three verdicts [@safety-ts]:

- **`ok`** — the predicted peak is at or under `clipHeadroomDb`; no trim
  needed.
- **`warn`** — the peak exceeds `clipHeadroomDb` but stays within the hard
  ceiling below. The function computes the trim needed to reach
  `clipHeadroomDb` (`maxBoostDb - clipHeadroomDb`), capped by how much preamp
  room is actually available before the profile minimum, and reports it as
  `suggestedPreampTrimDb` [@safety-ts]. When enough preamp room exists, that
  trim brings the peak exactly back to `clipHeadroomDb`; when the preset's
  preamp is already close to the profile minimum, the cap binds instead, and
  the suggested trim only reduces the peak partway — it still exceeds
  `clipHeadroomDb` afterward, just not by more than the 6 dB the `reject`
  ceiling allows. Either way the warning explicitly says the suggestion is
  "informational — playback is not blocked" [@safety-ts]. The exact cases are
  worked out in
  [the safety and headroom rules reference](../reference/safety-and-headroom-rules).
- **`reject`** — reserved for the one case trimming cannot fix: even after
  trimming the preamp all the way to the profile's minimum, the residual peak
  would still sit more than 6 dB above `clipHeadroomDb`. This is the module's
  one hard ceiling, and it exists because trimming the preamp lowers the
  *whole* curve by the same amount — it cannot selectively flatten one
  overloaded band, so if the band boosts alone are enormous, no amount of
  preamp trim rescues the preset [@safety-ts].

A test suite pins this boundary with stacked same-frequency bands at
increasing counts, confirming exactly where `warn` turns into `reject`; the
exact thresholds and worked numbers are in
[the safety and headroom rules reference](../reference/safety-and-headroom-rules)
[@safety-test]. `autoTrim` is the mechanical counterpart — it calls
`headroomVerdict` and, if the verdict isn't already `ok`, applies the
suggested preamp reduction and reports how much it trimmed; on an already-ok
preset it is a no-op [@safety-ts].

## Why the shipped presets prove the philosophy works

Every one of the 16 built-in Kanye West album presets is tested against the
FT1 Pro profile and asserted to resolve to `ok` or `warn`, never `reject`
[@builtins-test]. That test exists precisely because these presets are tuned
loud on purpose, close enough to the clip headroom that `autoTrim` regularly
has real work to do bringing a `warn` back to `ok` [@safety-test]. If
`headroomVerdict`'s hard ceiling were tighter, the house style itself would
start failing its own smoke tests. Schema-level nonsense (values outside the
sanity bounds in `PresetSchema`, like a Q under 0.3) is rejected earlier, at
parse time in `preset.ts` — by the time a preset reaches `safety.ts` it is
already well-formed, and everything this module does is a judgment call about
loudness and taste, not validity [@safety-ts].

The [preset store](../architecture/daemon/preset-store) is what actually calls
these functions when a preset is written or previewed, and the
[tune-an-album guide](../guides/tune-an-album-with-the-skill) is where a user
sees these warnings in practice. The exact numeric contract — the limits
tuple shapes, the 6 dB ceiling, the trim formula, and the worked test-suite
examples — is written out in
[the safety and headroom rules reference](../reference/safety-and-headroom-rules).
