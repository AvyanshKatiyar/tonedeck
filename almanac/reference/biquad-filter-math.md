---
title: "RBJ Biquad Filter Math"
summary: "Exact coefficient formulas and response-measurement helpers in packages/shared/src/biquad.ts, the shared math reused by safety prediction, tone clustering, and the UI curve canvas."
topics: [reference, biquad]
sources:
  - id: biquad-ts
    type: file
    path: packages/shared/src/biquad.ts
  - id: biquad-test
    type: file
    path: packages/shared/test/biquad.test.ts
---

`packages/shared/src/biquad.ts` is a small set of pure functions implementing
the RBJ Audio-EQ-Cookbook biquad equations: `biquadCoeffs` computes filter
coefficients for one band, `magnitudeDb` evaluates the exact frequency
response of those coefficients at a single frequency, `logSpacedFreqs`
generates the frequency grid every curve is sampled on, and `responseDb` sums
a whole preset's bands plus preamp into one combined curve
[@biquad-ts]. Nothing in this file touches audio samples or runs a filter
over time; everything is closed-form trigonometry evaluated directly from a
band's `freq`, `q`, `gain`, and the target `sampleRate`. Three other parts of
the codebase depend on exactly this math producing the same numbers: the
headroom prediction in [safety and headroom-verdict rules](safety-and-headroom-rules),
the tone-shape comparison in [tone clustering](../concepts/tone-clustering),
and the EQ curve rendered in the [UI's state-and-data-flow](../architecture/ui/state-and-data-flow).
Because all three consume the same shared functions, a curve drawn on screen,
a curve compared during clustering, and a curve checked for clipping are
always the same curve.

## `biquadCoeffs(type, freqHz, q, gainDb, sampleRate)`

`biquadCoeffs` is a pure function that returns a `BiquadCoeffs` object
`{ b0, b1, b2, a1, a2}`, already normalized by `a0` so that `a0` is
implicitly `1` — the caller never sees or divides by `a0` [@biquad-ts]. It
supports three filter types, matching the three `Band['type']` values used
throughout the preset schema:

| Type | Shape |
|---|---|
| `peaking` | Boost/cut centered on `freqHz`, width set by `q` |
| `lowshelf` | Boost/cut of everything below `freqHz` |
| `highshelf` | Boost/cut of everything above `freqHz` |

For all three, `A = 10^(gainDb/40)`, `w0 = 2*pi*freqHz/sampleRate`, and
`alpha = sin(w0)/(2*q)` are computed once up front; the shelf forms
additionally use `sqrtA = sqrt(A)` in their coefficient expressions
[@biquad-ts]. The three cases are handled in a `switch` over `type`; the
`default` branch destructures the switch value into a `never`-typed variable
and throws `Unknown filter type: ...` — this is a TypeScript exhaustiveness
guard, not a case any caller can reach in practice, since `Band['type']` is a
closed union of the three supported strings [@biquad-ts].

## `magnitudeDb(coeffs, freqHz, sampleRate)`

`magnitudeDb` computes the analytic magnitude response `|H(e^jw)|` of a
normalized biquad at one frequency, converted to dB with `20 *
Math.log10(mag)` [@biquad-ts]. It evaluates the numerator and denominator of
the biquad transfer function directly as complex numbers at `w =
2*pi*freqHz/sampleRate` — real and imaginary parts built from `cos(w)`,
`cos(2w)`, `sin(w)`, and `sin(2w)` — rather than running any iterative or
time-domain simulation. This makes `magnitudeDb` exact and cheap: computing
the response at hundreds of frequencies is hundreds of independent
trigonometric evaluations, not a filtering pass over synthetic audio.

## `logSpacedFreqs(n, fminHz, fmaxHz)`

`logSpacedFreqs` generates `n` frequencies geometrically interpolated between
`fminHz` and `fmaxHz`, inclusive of both endpoints; when `n <= 1` it returns
just `[fminHz]` [@biquad-ts]. This is the frequency-sampling primitive reused
everywhere a "curve" needs to be represented as a finite set of points:
`safety.ts`'s `predictMaxBoostDb` samples 256 points from 20 Hz to 20000 Hz
to find the loudest point of a preset's combined response, the clustering
code in `cluster.ts` samples the same way to compare two presets' tone
shapes, and the UI's `EqCurveCanvas` draws the visible curve at points
generated the same way. The reason is that human hearing, and the controls
on an EQ, are logarithmic in frequency — equal-sounding steps are equal
ratios, not equal differences — so a linear frequency grid would waste
resolution in the treble and starve it in the bass. The test suite confirms
the spacing is genuinely geometric: consecutive frequency ratios `fs[1]/fs[0]`
and `fs[2]/fs[1]` are equal, and the 256-point grid from 20 to 20000 Hz starts
and ends exactly at those two endpoints [@biquad-test].

## `responseDb(bands, preampDb, freqs, sampleRate = 48000)`

`responseDb` is the shared "total curve" primitive: it converts every band to
`BiquadCoeffs` once via `biquadCoeffs`, then for each requested frequency sums
`preampDb` plus every band's `magnitudeDb` at that frequency [@biquad-ts].
The result is one number per input frequency, representing where the overall
EQ curve sits in dB at that point once every band and the preamp are
combined. `sampleRate` defaults to `48000`, matching the sample rate
CamillaDSP runs at in this system.

## Verified behavior

The test suite in `packages/shared/test/biquad.test.ts` pins down the
practical shape of each filter type and confirms the summing behavior of
`responseDb`:

- A `peaking` filter at 1 kHz, Q 1, gain +6 dB measures approximately +6 dB at
  its 1 kHz center and approximately 0 dB at the 20 Hz and 20 kHz edges of the
  audible range [@biquad-test].
- A `lowshelf` at 60 Hz, Q 0.7, gain +3 dB measures approximately +3 dB down
  in the sub-bass (20 Hz) and approximately 0 dB in the mids (2 kHz)
  [@biquad-test].
- A `highshelf` at 10 kHz, Q 0.7, gain +2 dB measures approximately +2 dB up
  in the air band (20 kHz) and approximately 0 dB in the mids (1 kHz)
  [@biquad-test].
- A gain of `0` produces `0` dB everywhere, for all three filter types, at
  every tested frequency [@biquad-test].
- `responseDb` correctly adds preamp and band gain: a single +6 dB peaking
  band at 1 kHz stacked on a +3 dB preamp measures approximately +3 dB at 20
  Hz (preamp only, since the band has decayed away) and approximately +9 dB
  at 1 kHz (preamp plus the full +6 dB peak) [@biquad-test].

These worked numbers are the reference points to check against if a change to
`biquad.ts` is suspected of altering filter shape — any regression in the
peaking, shelf, or summing behavior described here would also change the
predicted headroom in [safety and headroom-verdict rules](safety-and-headroom-rules)
and the rendered curve in the UI.
