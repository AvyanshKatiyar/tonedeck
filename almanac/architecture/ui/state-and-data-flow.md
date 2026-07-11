---
title: "UI State Management and Data Flow"
summary: "The UI keeps all its state in a hand-rolled Context+reducer store, reads and writes the daemon over HTTP and a /ws socket, and previews vibe or band edits locally before any network round trip reaches the audio chain."
topics: [architecture, ui, state-management]
sources:
  - id: store-tsx
    type: file
    path: packages/ui/src/store.tsx
  - id: store-shape
    type: file
    path: packages/ui/src/storeShape.ts
  - id: store-actions
    type: file
    path: packages/ui/src/storeActions.ts
  - id: ws-ts
    type: file
    path: packages/ui/src/ws.ts
  - id: vibedraft-ts
    type: file
    path: packages/ui/src/vibedraft.ts
  - id: vibedraft-test
    type: file
    path: packages/ui/test/vibedraft.test.ts
  - id: api-ts
    type: file
    path: packages/ui/src/api.ts
  - id: vite-config
    type: file
    path: packages/ui/vite.config.ts
---

ToneDeck's UI does not use a state library — no Redux, no Zustand, no
Jotai. It uses a hand-rolled `Context` plus `useReducer` store, split
across three files by responsibility: `storeShape.ts` defines the data
shape, the action union, and a pure reducer; `storeActions.ts` builds the
thunked action functions that actually talk to the daemon; and `store.tsx`
owns the `useReducer` call, the provider, and the two React hooks
(`useStore`, `useMeterFeed`) that expose all of this to components
[@store-shape] [@store-actions] [@store-tsx]. That three-way split matters
because it keeps synchronous state transitions (the reducer) untangled from
asynchronous daemon calls (the actions) and from React wiring (the
provider) — a change to how a fetch is retried never has to touch the
reducer's switch statement, and vice versa.

## The state shape and the reducer

`State` in `storeShape.ts` carries everything the UI needs to render: a
`phase` (`loading` / `ready` / `unreachable`), the daemon's `status` and
`presets`, the current headphone `profile`, Auto-EQ's `auto` mode, and a
cluster of fields specific to the preset-tuning console — `drawerSlug`,
`base`, `draft`, `vibes`, plus UI-only flags like `addOpen`,
`applyingSlug`, `optimizingPreamp`, `toasts`, and `clipAck` [@store-shape].
The reducer is a plain, side-effect-free `switch` over an `Action` union
(`ready`, `status`, `presets`, `auto`, `drawerOpen`, `draft`, `vibes`,
`revert`, and so on); every case returns a new object rather than mutating
state, which is what makes the store safe to reason about independently of
when or how often a component re-renders [@store-shape].

## Actions read live state through a ref, not a stale closure

`storeActions.ts` exports `createActions(dispatch, ref)`, a factory that
returns every action as an async function closing over `dispatch` and a
`MutableRefObject<State>` [@store-actions]. `store.tsx` creates that ref
once, keeps `ref.current = state` updated on every render, and memoizes
`createActions(dispatch, ref)` with an empty dependency array so the
actions object's identity never changes across renders [@store-tsx]. This
combination — stable identity, live state through a ref — is why an action
like `save`, which reads `ref.current.drawerSlug` and `ref.current.draft`
at call time, always sees the value at the moment it's invoked rather than
whatever `state` was closed over when the component last rendered
[@store-actions]. Passing `actions` as a prop or effect dependency
therefore never triggers spurious re-runs, since the object reference is
constant for the life of the app.

Each action follows the same pattern: call `api.*`, dispatch the result
into state, and on failure surface an error toast rather than throwing
into a component's render path [@store-actions]. `applyPreset`, `engage`,
`disengage`, and `bypass` all dispatch a fresh `status` object returned
directly by the corresponding daemon call. `panic` is deliberately
best-effort — it swallows any error from `api.panic()`, still calls
`refreshStatus()` afterward, and always shows a warning toast, matching the
daemon's own contract that panic must always report success even if
nothing was actually running (see [Panic independent of the daemon](../../decisions/panic-independent-of-daemon))
[@store-actions].

## Two channels to the daemon: HTTP and /ws

`api.ts` is a typed `fetch` wrapper: every daemon call goes through a single
`req<T>()` helper that normalizes non-2xx responses and network failures
into one `ApiError` shape carrying a message and any `warnings` array
[@api-ts]. All paths are same-origin (`/api/...`) — in production the
daemon serves the built UI directly, and in development `vite.config.ts`
proxies both `/api` and `/ws` to `http://127.0.0.1:5055`, so the UI code
never needs to know or configure the daemon's actual address
[@vite-config].

The second channel is the websocket. `ws.ts`'s `useMeters` hook opens a
`/ws` connection, auto-reconnecting on close with a 1.5-second backoff, and
turns incoming messages into one of three effects: a `meters` message
updates local RMS/peak/clip state for the level meters; a `state` or
`applied` message calls the `onInvalidate` callback (which `store.tsx`
wires to `actions.refreshStatus`); and an `auto` message calls `onAuto` with
the new Auto-EQ mode and generating flag [@ws-ts] [@store-tsx]. This is the
UI side of the single multiplexed channel documented from the daemon's
perspective in [The meter broadcaster and the /ws channel](../daemon/meters-and-websocket) —
one socket carries meters, lifecycle events, and Auto-EQ state together,
so the UI never needs three separate connections or three polling loops.

`store.tsx` also runs a 5-second fallback poll of `refreshStatus` whenever
`phase === 'ready'`, independent of the websocket [@store-tsx]. That poll
exists as a backstop: if the socket drops and hasn't reconnected yet, or if
something changes in daemon state (device, `lastEvent`, clip freshness)
that isn't covered by a `state`/`applied` event, the UI still self-corrects
within five seconds rather than showing stale status indefinitely.

## Boot sequence

On mount, `StoreProvider` fetches `status`, `presets`, and `profile('ft1pro')`
in parallel with `Promise.all`, and only dispatches `ready` once all three
resolve; any failure in that first batch dispatches `unreachable`, which is
what drives the UI's offline retry screen [@store-tsx]. Only after that
first batch succeeds does it separately fetch the initial Auto-EQ mode via
`api.getAuto()`, tolerating failure there since Auto-EQ state simply
defaults to `off` if the fetch fails [@store-tsx]. Splitting the boot into
these two stages means a daemon that is up but hasn't wired Auto-EQ
correctly still lets the rest of the app boot normally.

## The base/draft pattern: instant preview before any network call

The most consequential design in this store is how it handles editing a
preset. `base` holds the last-saved preset and is frozen — it changes only
on save or on loading a different preset into the drawer. `draft` is the
version currently being edited, and it is what the EQ curve canvas and the
band table actually render [@store-shape] [@store-tsx].

Moving a [vibe](../../concepts/vibes) slider calls `actions.setVibes(vibes)`,
which reads `base` and `profile` from the ref and calls
`applyVibesDraft(base, vibes, profile)` synchronously, dispatching the
result straight into `draft` [@store-actions]. `applyVibesDraft`, in
`vibedraft.ts`, is a pure, allocation-light reimplementation of the
daemon's own `applyVibes` band-accumulation math from `@tonedeck/shared`,
built specifically so the curve can redraw the instant a slider moves
without waiting on a network round trip [@vibedraft-ts]. Its header comment
states the requirement plainly: it must stay "byte-identical" to what the
daemon would compute, and `test/vibedraft.test.ts` asserts that parity
directly against the shared `applyVibes` function rather than trusting the
two implementations to drift in step by convention [@vibedraft-ts]
[@vibedraft-test].

That local recompute only updates what the UI draws. A second, independent
path makes the change audible: the slider and band-editing components
(covered in [UI library browsing and tuning console](library-and-tuning-console))
debounce a call to `actions.preview(draft)` by 300ms after the last input
event, so rapid slider drags don't flood the daemon with requests. `preview`
itself only fires the network call when `ref.current.status?.engaged` is
true — there is nothing to preview against if no preset is currently live —
and any failure there is swallowed, because, in the action's own comment,
"the curve already updated locally" [@store-actions]. The UI and the audio
chain can therefore be briefly out of sync (a preview POST failing
silently) without the visible curve ever looking wrong, which is the
deliberate trade-off of decoupling "what the UI shows" from "what
CamillaDSP is currently playing."

`Save` (`PUT /api/presets/:slug`) is the action that promotes an edited
`draft` into a new persisted `base`, and it's the point where a locally-drawn
curve becomes durable rather than a live preview [@store-actions]. `Revert` is
purely client-side — it resets `draft` back to `base` and the vibe sliders
back to zero with no network call at all, because there's nothing on the
daemon side to undo; the daemon was only ever previewing the draft, never
treating it as saved state [@store-shape]. `resetOriginal` (the drawer's
"Reset to original" action) is a second, separate way a change becomes
persistent: it calls the daemon's revert endpoint, and the reverted preset it
gets back is dispatched as a fresh `drawerOpen`, which replaces both `base`
and `draft` with the server's result — bypassing the local draft-editing path
entirely rather than promoting it [@store-actions] [@store-shape]. The daemon
side of that revert is a real new preset version, not an undo, as covered in
[Preset versioning snapshot model](../../decisions/preset-versioning-snapshot-model).

This whole pattern — instant local math, a debounced side channel to make
it audible, and a single explicit save step to make it permanent — is what
the tuning console described in
[UI library browsing and tuning console](library-and-tuning-console)
is built on top of.
