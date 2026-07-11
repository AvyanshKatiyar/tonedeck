---
title: "Artwork Resolution and the Self-Healing Cache"
summary: "Album art is resolved through a cascade — a local JPEG cache, then the preset's own stored URL, then a live iTunes lookup — and a cover found through that last step is written back onto the preset itself, so the cache can be wiped at any time without losing anything."
topics: [architecture, daemon, artwork]
sources:
  - id: artwork-src
    type: file
    path: packages/daemon/src/artwork.ts
  - id: artwork-route
    type: file
    path: packages/daemon/src/routes/artwork.ts
---

Album art in ToneDeck is never something a person uploads or manages
directly. `GET /api/artwork/:slug` resolves a cover for a
[preset](../../concepts/preset) on demand, and if it has to go looking for
one on iTunes, it saves what it finds back onto the preset so the lookup
never has to happen again — even if the on-disk image cache is deleted
[@artwork-route]. That write-back is the "self-healing" behavior: the cache
can be wiped, a preset file can be moved between machines, and the next
request for that slug's artwork silently repairs itself instead of coming up
blank.

## Two collaborators: the `Artwork` class and the route

`Artwork` (`artwork.ts`) is the low-level half: it knows how to query
iTunes's public search API and how to cache a JPEG to disk. It carries no
knowledge of presets at all. `search(term, entity)` hits
`itunes.apple.com/search` with `entity=album` or `entity=song`, a limit of 8
results, and a 5-second abort timeout, and upgrades each result's
`artworkUrl100` field to a 600px version by replacing the `100x100` substring
with `600x600` in the URL — iTunes doesn't return the larger size directly,
but its URL scheme is exposed by string substitution [@artwork-src].
`ensureCached(slug, artworkUrl)` downloads that URL with the same 5-second
timeout and writes it to `<cacheDir>/<slug>.jpg` using an atomic
tmp-file-then-rename write, and is a no-op if the file is already cached
[@artwork-src].

`routes/artwork.ts` is the higher-level half: it owns the resolution
*order*, the fuzzy matching logic that decides whether an iTunes search
result is actually a credible match, and the write-back onto the
[preset store](preset-store) [@artwork-route].

## The resolution cascade

`GET /api/artwork/:slug` tries, in order [@artwork-route]:

1. **The local cache.** If `<cacheDir>/<slug>.jpg` already exists, it is
   streamed back immediately — no network call at all.
2. **The preset's own `artwork.url`.** If the preset record already has a
   stored artwork URL (set by a previous resolution, or supplied directly
   when the preset was created), that URL is downloaded and cached.
3. **A live iTunes lookup by artist and title**, via
   `lookupItunesMatch`. This is the path that makes artwork "just work" for
   presets that were never given an artwork URL at all — for example, a
   preset [generated automatically by Auto-EQ](auto-eq), which has no reason
   to have looked up a cover at creation time.

If step 3 finds a credible match, the resulting URL is both cached to disk
*and* persisted back onto the preset via `store.attachArtwork(slug, {
itunesCollectionId, url })` [@artwork-route]. `attachArtwork` on
[PresetStore](preset-store) is a no-op if the preset already has an
`artwork.url`, so this write-back only ever fills in artwork that was
missing — it never overwrites an artwork choice that was already set
[@artwork-route].

## Matching conservatively

`lookupItunesMatch` searches iTunes as `entity=song` for track presets and
`entity=album` otherwise, using `artist + title` as the search term
[@artwork-route]. Before comparing, both the query and the candidate results
are normalized: `fold` strips combining diacritics via Unicode NFD
normalization so, for example, "Måneskin" matches "Maneskin" and "Beyoncé"
matches "Beyonce," and `clean` additionally strips `(feat. ...)` parentheticals
and trailing `- EP`/`- Single`/`- Remix`/`- Mixed`/`- Version`/`- Edit`
suffixes so title variants compare cleanly [@artwork-route]. Album matches require the cleaned iTunes
collection name to equal or contain the cleaned preset title, with artist
name checked for a substring match in either direction; track matches accept
an exact or containing title match, or — as a last resort — every word longer
than three characters from the title appearing somewhere in the candidate's
track name [@artwork-route]. This conservatism is intentional: the code
comment notes that a wrong match is worse than no match, since it would
attach the wrong cover permanently via the write-back path described above.

## Concurrency: one lookup per slug, not one per request

A module-level `Map<string, Promise<string | null>>` named `inflight` keys
in-progress resolutions by slug. If a second request for the same uncached
slug arrives while the first is still resolving, it is handed the same
in-flight promise rather than starting a second iTunes search and a second
download [@artwork-route]. This matters because the UI can easily issue a
burst of near-simultaneous requests for the same newly created preset's
artwork — for example, several `<img>` tags in different views all loading
at once — and without this de-duplication each of those would independently
hit iTunes and independently attempt to write the same cache file.

Artwork resolution sits downstream of preset creation in general: it is
exercised heavily by
[Backfill album artwork](../../guides/backfill-album-artwork), which relies
on exactly this self-healing behavior to attach covers to presets that were
authored — by a person, by the [corpus pipeline](../corpus-and-clustering),
or by [Auto-EQ](auto-eq) — without any artwork at all.
