---
title: "Tone Clustering"
summary: "Tone clustering groups songs by the shape of the EQ curve they need, not by genre or artist, using loudness-normalized frequency response and an RMS-dB distance instead of guessed categories."
topics: [concepts, clustering, eq-tuning]
sources:
  - id: cluster-ts
    type: file
    path: packages/shared/src/cluster.ts
  - id: cluster-test
    type: file
    path: packages/shared/test/cluster.test.ts
  - id: clustering-spec
    type: file
    path: docs/superpowers/specs/2026-06-16-eq-clustering-corpus-design.md
---

Tone clustering is ToneDeck's answer to a question genre metadata cannot
answer: which songs actually want the same EQ curve? The design spec that
introduced it states the hypothesis directly — "songs that need the same EQ
should fall in the same cluster, and when they don't, the distance between
clusters is itself the useful signal — a new way to classify music by how it
must be tuned, not by genre/artist metadata" [@clustering-spec]. Two Kanye
West tracks from different albums, different eras, different credited
producers, can still call for the same bass shelf and the same presence cut;
tone clustering is built to notice that even though nothing about the song's
title, artist, or genre tag says so.

## Tone-only: stripping loudness out of the comparison

The engine, in `packages/shared/src/cluster.ts`, never compares presets
directly. It first renders every [preset](preset)'s bands to a magnitude
response curve at 48 log-spaced frequencies between 20 Hz and 20 kHz, using
the same biquad math CamillaDSP itself is configured from [@cluster-ts]. Two
choices in that rendering step are what make the comparison "tone-only"
rather than "loudness-only":

- The preamp is forced to 0 before rendering, so two presets with identical
  band shapes but different overall level are not driven apart by that level
  difference [@cluster-ts].
- Each resulting curve is mean-subtracted — its average dB across all 48
  points is subtracted from every point — so what remains describes *shape*
  (which frequencies are boosted or cut relative to the rest of the curve),
  not how loud the whole curve sits [@cluster-ts].

A unit test confirms this precisely: the same band list rendered with preamp
`0` and preamp `-6` produces curves whose distance is effectively zero
[@cluster-test]. Without this normalization, clustering would mostly rediscover
which presets happen to be tuned to similar overall loudness — a fact about
mixing conventions, not about how a song wants to be shaped.

## Distance is RMS dB, not an abstract score

Once two presets are reduced to normalized curves, `curveDistance` computes
the root-mean-square difference between them, point by point across the 48
frequencies [@cluster-ts]. The result is a number in decibels, with a
concrete physical meaning: it is (roughly) how many dB apart the two curves
are, averaged across the audible spectrum. This is deliberate — the spec's
stated goal is that "a new class is justified by a number rather than a vibe"
[@clustering-spec], and an RMS-dB distance is a number a person tuning
headphones already has intuition for, unlike an arbitrary similarity score.

## Agglomerative clustering, cut at a dB threshold — and why not k-means

`clusterPresets` builds clusters with average-linkage agglomerative
clustering: it starts with every preset in its own group, repeatedly merges
whichever pair of groups has the smallest average pairwise `curveDistance`
between their members, and stops merging once the closest remaining pair
exceeds a threshold (1.5 dB RMS by default) [@cluster-ts]. Each finished
cluster is also annotated with the id of its nearest other cluster and the
exact dB gap to it (`nearestDistanceDb`) — that gap is the merge-height number
the spec calls "the variance" that "forced a separate class" [@cluster-ts]
[@clustering-spec]. A test constructs two near-identical bass curves and one
unrelated treble curve and confirms they resolve into a two-member bass
cluster and a one-member treble cluster, with the reported gap to the nearest
neighbor exceeding the 1.5 dB threshold that kept them apart [@cluster-test].

The design spec explicitly considered and rejected k-means for this job: "you'd
have to guess `k`, and the distances wouldn't be in dB" [@clustering-spec].
That single sentence captures the whole reason agglomerative-with-threshold
was chosen instead — k-means requires deciding in advance how many clusters
exist, which defeats the point of letting the corpus tell you how many
distinct "sounds" it actually contains, and k-means' internal distances (based
on squared Euclidean centroid distance in an arbitrary-dimensional space)
don't carry the interpretable "these two sounds are 2.1 dB apart" meaning that
agglomerative clustering with an RMS-dB linkage naturally provides.

## Reading a cluster: the character label

Each cluster also gets a short human-readable label from `describeCurve`,
which averages the (already mean-normalized) curve over three bands — 20–250
Hz, 250–4000 Hz, and 4000–20000 Hz — and turns each average into a phrase
(`bass-forward` / `lean bass` / `neutral bass`, and similarly for mids and
highs, using a ±0.5 dB threshold) [@cluster-ts]. A test confirms a curve with
a strong low-frequency lowshelf boost is labeled `bass-forward` [@cluster-test].
This is what turns a cluster of song slugs into something readable, e.g.
"bass-forward, flat mids, tamed top" — the same phrase style the spec expects
`tonedeck clusters` to print for each group, alongside its dB gap to the
nearest neighboring cluster [@clustering-spec].

## Scope: this module versus the corpus pipeline

`cluster.ts` is pure math over presets that already exist on disk — it does
not fetch songs, generate presets, or manage a catalog. Building the input
corpus (ingesting a song list, generating one independent per-track preset for
each with `kind: "track"`) is a separate concern covered in
[Corpus and clustering](../architecture/corpus-and-clustering) and
[Build a tone corpus](../guides/build-a-tone-corpus); the choice to script that
ingestion as standalone CLI tools rather than daemon code is recorded in
[CLI-first corpus scripts](../decisions/cli-first-corpus-scripts). Once a
cluster report names, say, a "tamed presence" cluster, matching that
character back to concrete EQ moves is the same vocabulary covered in
[the EQ symptom map](../reference/eq-symptom-map).

`clusterPresets` has no way to know that two presets describe the same
underlying song — it clusters whatever `kind: "track"` presets exist in the
store, and a song that has accumulated two independently-generated presets
under two different slug conventions contributes two entries, possibly to
two different clusters. [Corpus and clustering](../architecture/corpus-and-clustering)
covers why that duplication can occur upstream, in `corpus-build.ts`'s
slug-based resumability check.
