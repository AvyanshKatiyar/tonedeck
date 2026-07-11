---
title: "UI Library Browsing and Tuning Console"
summary: "App.tsx composes a Spotify-style three-pane shell -- a Sidebar and artist/album browsing grid on the left and center, and a toggleable PresetDrawer tuning console on the right that follows whatever preset is currently live."
topics: [architecture, ui]
sources:
  - id: app-tsx
    type: file
    path: packages/ui/src/App.tsx
  - id: topbar-tsx
    type: file
    path: packages/ui/src/components/TopBar.tsx
  - id: sidebar-tsx
    type: file
    path: packages/ui/src/components/Sidebar.tsx
  - id: artist-section-tsx
    type: file
    path: packages/ui/src/components/ArtistSection.tsx
  - id: album-deck-tsx
    type: file
    path: packages/ui/src/components/AlbumDeck.tsx
  - id: preset-drawer-tsx
    type: file
    path: packages/ui/src/components/PresetDrawer.tsx
  - id: vibe-sliders-tsx
    type: file
    path: packages/ui/src/components/VibeSliders.tsx
  - id: band-table-tsx
    type: file
    path: packages/ui/src/components/BandTable.tsx
  - id: eq-curve-canvas-tsx
    type: file
    path: packages/ui/src/components/EqCurveCanvas.tsx
  - id: now-live-card-tsx
    type: file
    path: packages/ui/src/components/NowLiveCard.tsx
  - id: library-ts
    type: file
    path: packages/ui/src/library.ts
  - id: library-grid-tsx
    type: file
    path: packages/ui/src/components/LibraryGrid.tsx
  - id: album-card-tsx
    type: file
    path: packages/ui/src/components/AlbumCard.tsx
  - id: library-test
    type: file
    path: packages/ui/test/library.test.ts
  - id: api-ts
    type: file
    path: packages/ui/src/api.ts
---

`App.tsx`'s `Shell` component lays out ToneDeck's main screen as three
panes plus a footer: a `Sidebar` on the left, a scrollable center column
that stacks a `TopBar`, the `NowLiveCard` hero, and an `ArtistSection` grid,
and a `PresetDrawer` tuning console on the right, with a full-width
`NowPlayingBar` spanning the bottom [@app-tsx]. Browsing and tuning are two
separate concerns built on the same [store](state-and-data-flow) and the
same daemon: the left/center panes let a listener find and play a preset,
and the right pane is the console for editing whichever preset the
listener is currently looking at. The connective piece between them is
"follow-live" — the console defaults to always showing whatever is
actually playing, and only detaches from that when the listener explicitly
starts editing something else.

The right pane itself is toggleable, not permanent: `Shell` holds a
`nowPlayingOpen` boolean (default `true`), flipped by a button in
`TopBar`, and the whole `<aside className="rightpanel">` — placeholder or
`PresetDrawer` alike — is only rendered while it's `true` [@app-tsx]
[@topbar-tsx]. Closing it collapses the app to a two-pane layout
(`app--no-right`) rather than hiding the console behind an empty state;
reopening it does not lose `state.drawerSlug` or `draft`, since those live
in the [store](state-and-data-flow) independent of whether the pane is
currently mounted.

## Follow-live: the console tracks or detaches from what's playing

`Shell` keeps a `followingLive` boolean (initially `true`) and an effect
that watches `state.status?.activePreset` [@app-tsx]. Whenever the active
preset changes while `followingLive` is true, and it differs from whatever
is currently open in the drawer, the effect calls `actions.openDrawer` for
the new active slug — the guard against calling `openDrawer` when the slugs
already match is what prevents the effect from looping on its own dispatch
[@app-tsx]. Editing interacts with this state deliberately: clicking a
card's edit pencil on the album or song that is *already* playing keeps
`followingLive` true, but clicking edit on anything else sets it false, so
the console locks onto that preset instead of snapping back to whatever is
live [@app-tsx]. A "↩ Live" button rendered inside `PresetDrawer` — visible
only while `followingLive` is false — calls back into `Shell`'s
`handleReturnToLive`, which re-enables following and reloads the active
preset into the drawer [@app-tsx] [@preset-drawer-tsx].

## Browsing: Sidebar, ArtistSection, AlbumDeck

`Sidebar` is the persistent left rail. It groups every preset by artist
using `library.ts`'s `groupByArtist`, and offers three filter chips —
Albums, Artists, Songs — that reshape which rows it renders from the same
grouped data rather than re-fetching anything [@sidebar-tsx]. `groupByArtist`
is deliberately UI-framework-free so it unit-tests without a DOM: it turns
a flat `PresetSummary[]` into artist groups, each holding one `AlbumDeck`
per album, where an album-kind preset defines the deck (`albumSlug`,
`albumPreset`) and track-kind presets slot into that deck by their `album`
field, falling back to a deck named after the track's own title when there
is no containing album [@library-ts] [@library-test]. Clicking a sidebar
row calls `onApply`, which plays that preset immediately; double-clicking
calls `onEdit`, opening it in the console [@sidebar-tsx].

The center column's `ArtistSection` renders one artist's header and a
responsive grid of `AlbumDeck` cards, and — only when one of that artist's
albums is expanded — a full-width track list rendered as a sibling of the
grid rather than nested inside a card, so it can span the section the way
a Spotify album view does [@artist-section-tsx]. `AlbumDeck` itself is the
album tile: artwork, a hover play button that applies the album (or its
first song, via the same `primarySlug` fallback used by `Sidebar`) and puts
it live, a hover edit pencil that opens the drawer, and a click on the
cover that calls `onToggle(deck.album)` [@album-deck-tsx]. `ArtistSection`
itself holds no state — it receives `expandedAlbum` and `onToggle` as props
and only compares `expandedAlbum` against each deck's album to decide which
one is open [@artist-section-tsx]; the actual `expandedAlbum` state and its
setter live two levels up, in `Shell` [@app-tsx]. The edit pencil only renders when the
deck has an album-kind preset (`deck.albumSlug`) — a deck built entirely
from track-kind presets with no containing album has nothing at the
album level to edit, so it shows only the play button [@album-deck-tsx].

## The console: PresetDrawer and its editing surfaces

`PresetDrawer` is the tuning console proper. Its header shows the preset's
artwork, title, artist, kind and version tags, an EQ On/Off toggle that
calls `actions.bypass` for an A/B compare against the unprocessed signal,
and the "↩ Live" button described above [@preset-drawer-tsx]. Its body
composes several editing surfaces around the same `draft` preset from the
[store](state-and-data-flow):

- `EqCurveCanvas` draws `state.draft`'s combined frequency response — log-x
  20 Hz to 20 kHz, linear-y ±9 dB, gridlines, a dotted zero line, and a dot
  at every band's `(freq, gain)` — redrawing on every draft change and on
  resize via a `ResizeObserver` [@eq-curve-canvas-tsx].
- `VibeSliders` renders the five [vibes](../../concepts/vibes) —
  Warmth, Punch, Clarity, Smoothness, Sparkle — each a −3..+3 range input in
  0.5 steps. Moving one dispatches `actions.setVibes` immediately for the
  instant local redraw, then starts its own 300ms debounce timer that calls
  `actions.preview` with the recomputed draft, so the live audio catches up
  shortly after the curve does [@vibe-sliders-tsx].
- `BandTable` is the advanced per-band editor: read-only id/type/freq/Q
  columns next to an editable gain input per band, plus a preamp input,
  following the identical instant-dispatch-then-debounced-preview pattern
  as the vibe sliders [@band-table-tsx].
- A preamp/loudness slider sits between the vibes and the band table, with
  an "Optimize for loudness" button that calls `actions.optimizeForPreamp`,
  which rebalances band gains for a target preamp value against the
  [safety headroom](../../concepts/safety-headroom) limits before pushing
  the result back into `draft` [@preset-drawer-tsx]. The daemon side of that
  call is `eqgen.ts`'s `optimizeForPreamp`, the same local-`claude`-CLI
  mechanism described in [Auto-EQ (AutoDJ)](../daemon/auto-eq).
- A reason input plus Save/Revert buttons: Save is disabled unless
  `composeChange(base, draft)` finds an actual difference in gains or
  preamp, and calls `actions.save(change, reason)`, the only path that
  turns `draft` into the new saved `base`; Revert simply discards the draft
  [@preset-drawer-tsx].
- Below a divider, a "Reset to original" button (hidden at version 1, since
  there is nothing to reset to yet), a two-step delete button that is
  disabled outright while the preset is the one currently active — guarding
  against deleting what's playing — and a provenance list showing the last
  five history entries (`change`, `reason`, date) [@preset-drawer-tsx].

## NowLiveCard: the hero that mirrors the console while it's being edited

`NowLiveCard` is the hero panel above the browsing grid, showing whatever
preset is actually engaged. It independently fetches the full `Preset` for
`status.activePreset` via `api.preset(slug)` [@api-ts] whenever that slug changes,
guarding against a slow, stale response overwriting a newer one with a
`pendingSlug` ref check [@now-live-card-tsx]. But if the console
(`state.drawerSlug`) happens to be editing that same slug, `NowLiveCard`
mirrors `state.draft` instead of its own independently-fetched preset
[@now-live-card-tsx]. That one conditional is what makes the hero's curve,
band chips, and preamp value update live while a listener is dragging vibe
sliders, rather than showing the last-saved version until the edit is
actually saved.

## A second library view exists but isn't mounted

`packages/ui/src/components/LibraryGrid.tsx` and `AlbumCard.tsx` implement
a second, different way of browsing the same preset library: a toolbar with
a text search and kind-filter chips (All/Albums/Songs/Moods) over a flat,
sectioned grid, using `library.ts`'s `organizeLibrary` and `kindCounts`
rather than `groupByArtist` [@library-grid-tsx] [@album-card-tsx]
[@library-ts]. It is fully wired to the same store and the same
`api.ts` backend as the Sidebar/ArtistSection view, and `library.test.ts`
unit-tests the `organizeLibrary`/`kindCounts` logic it depends on
[@library-test]. `App.tsx`'s `Shell`, however, does not import or render
either component — it uses `Sidebar` plus `ArtistSection`/`AlbumDeck`/
`SongCard` for browsing instead [@app-tsx]. `LibraryGrid` is not dead code
in the sense of being unreachable or untested; it is a second, currently
unmounted library UI sharing the exact same backend as the one that ships,
which is worth knowing before assuming there is only one way presets get
listed in this codebase.
