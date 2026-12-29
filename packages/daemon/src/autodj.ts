import { EventEmitter } from 'node:events'
import { slugify, type Preset, type Profile } from '@tonedeck/shared'
import type { NowPlaying } from './nowplaying.js'

export type AutoMode = 'off' | 'armed' | 'yielded'

/** What a tick did, for `auto --now`. */
export interface TickResult {
  action: 'applied' | 'generating' | 'nothing-playing' | 'skipped'
  preset?: string
  reason?: string
}

export interface AutoDJLifecycle extends EventEmitter {
  readonly engaged: boolean
  readonly activePreset: string | null
  readonly activeProfile: Profile | null
  applyPreset(slug: string, opts?: { keepBypass?: boolean }): Promise<{ warnings: string[]; verdict: string }>
}
type Candidate = Pick<Preset, 'slug' | 'kind' | 'title' | 'artist' | 'updatedAt' | 'provenance' | 'bands'>

/** Owner-made with a real curve (not a flat starter), or sound-edited since (artwork, migration and revert entries don't count). */
function handTuned({ provenance, bands }: Partial<Candidate>): boolean {
  if (!provenance) return false
  return (provenance.createdBy === 'user' && !!bands?.some((b) => b.gain !== 0)) ||
    provenance.history.some((h) => !/^(artwork|reverted)/.test(h.change) && !h.reason.startsWith('migrated'))
}

export interface AutoDJStore {
  getPreset(slug: string): Candidate | { slug: string } | undefined
  allPresets(): Candidate[]
  createPreset(input: unknown, opts?: { clamp?: boolean }): Promise<{ preset: Preset }>
}
export interface AutoDJOpts {
  lifecycle: AutoDJLifecycle
  store: AutoDJStore
  nowPlaying: () => Promise<NowPlaying>
  generate: (track: NowPlaying, profile: Profile, opts: { slug: string }) => Promise<Preset>
  debounceMs?: number
  maxGenPerHour?: number
  /** After a failed/timed-out generation, don't re-attempt that track for this long. */
  genCooldownMs?: number
  onAuto?: (e: { mode: AutoMode; generating?: boolean; track?: NowPlaying }) => void
}

export class AutoDJ extends EventEmitter {
  mode: AutoMode = 'off'
  private last: NowPlaying | null = null
  private lastAppliedTrackId: number | null = null
  private pendingTrackId: number | null = null
  private pendingSince = 0
  private initiatedSlug: string | null = null
  private inFlight = new Set<number>()
  private ticking = false
  private current: Promise<unknown> = Promise.resolve()
  /** Counts every lifecycle apply; a change during generation means someone else applied. */
  private applies = 0
  private genTimestamps: number[] = []
  /** trackId -> earliest timestamp at which generation may be re-attempted (post-failure backoff). */
  private genCooldownUntil = new Map<number, number>()
  private readonly o: AutoDJOpts & { debounceMs: number; maxGenPerHour: number; genCooldownMs: number }

  constructor(opts: AutoDJOpts) {
    super()
    this.o = { debounceMs: 4000, maxGenPerHour: 30, genCooldownMs: 60_000, ...opts }
    opts.lifecycle.on('applied', ({ slug }: { slug: string }) => {
      this.applies++
      if (this.mode === 'armed' && slug !== this.initiatedSlug) this.setMode('yielded')
    })
  }

  arm() { if (this.mode === 'off') this.setMode('armed') }
  disarm() {
    this.lastAppliedTrackId = null
    this.pendingTrackId = null
    this.initiatedSlug = null
    this.pendingSince = 0
    // in-flight generate self-cleans via its finally block; don't touch inFlight here
    this.setMode('off')
  }

  private setMode(m: AutoMode) {
    if (this.mode === m) return
    this.mode = m
    const e = { mode: m, track: this.last ?? undefined }
    this.o.onAuto?.(e); this.emit('auto', e)
  }

  private emitGenerating(generating: boolean) {
    const e = { mode: this.mode, generating, track: this.last ?? undefined }
    this.o.onAuto?.(e); this.emit('auto', e)
  }

  /** One poll cycle. Call on an interval (and from tests). Never throws.
   *  `force` tunes the current track at once, even with auto off. */
  async tick(now = Date.now(), force = false): Promise<TickResult | undefined> {
    if (!force && (this.mode === 'off' || this.ticking)) return
    if (this.ticking) {
      if (this.inFlight.size) return { action: 'generating' }
      await this.current
      return this.tick(now, force)
    }
    this.ticking = true
    const run = this.poll(now, force).finally(() => { this.ticking = false })
    this.current = run
    return run
  }

  /** `tick` with force, answering as soon as a generation starts rather than after it. */
  tickNow(): Promise<TickResult> {
    return new Promise((resolve) => {
      const onAuto = (e: { generating?: boolean }) => { if (e.generating) resolve({ action: 'generating' }) }
      this.on('auto', onAuto)
      void this.tick(Date.now(), true).then((r) => { this.off('auto', onAuto); resolve(r!) })
    })
  }

  private async poll(now: number, force: boolean): Promise<TickResult | undefined> {
    let np: NowPlaying
    try { np = await this.o.nowPlaying() } catch { return { action: 'nothing-playing' } }
    this.last = np
    if (np.state !== 'playing' || np.trackId == null) return { action: 'nothing-playing' }
    if (!force) {
      if (np.trackId === this.lastAppliedTrackId) return
      if (np.trackId !== this.pendingTrackId) { this.pendingTrackId = np.trackId; this.pendingSince = now; return }
      if (now - this.pendingSince < this.o.debounceMs) return
    }
    if (this.mode === 'yielded') this.setMode('armed')
    return this.resolveAndApply(np, now, force)
  }

  private async resolveAndApply(np: NowPlaying, now: number, force: boolean): Promise<TickResult> {
    const skipped = (reason: string): TickResult => ({ action: 'skipped', reason })
    if (!this.o.lifecycle.engaged) return skipped('not engaged') // never grabs audio
    const profile = this.o.lifecycle.activeProfile
    if (!profile) return skipped('no active profile')

    let slug = this.findTrack(np) ?? this.findAlbum(np)
    if (!slug) {
      // generation recently failed for this track — back off so we don't respawn claude every tick
      if (!force && (this.genCooldownUntil.get(np.trackId!) ?? 0) > now) return skipped('generation failed recently')
      const applies = this.applies
      slug = await this.generateAndStore(np, profile, slugify(np.artist ?? '', np.title ?? ''), now)
      // generation takes up to ~90 s: the preset is saved, but the world may have moved on
      if (this.applies !== applies) {
        this.lastAppliedTrackId = np.trackId // or the next tick would apply over the manual pick
        return skipped('another preset was applied meanwhile')
      }
      if (!force && this.mode !== 'armed') return skipped('auto was turned off')
      const after = await this.o.nowPlaying().catch(() => null)
      if (after?.state !== 'playing' || after.trackId !== np.trackId) return skipped('track changed or paused')
    }

    if (!slug) return skipped('no preset and generation unavailable')
    this.initiatedSlug = slug
    try {
      await this.o.lifecycle.applyPreset(slug, { keepBypass: true })
      this.lastAppliedTrackId = np.trackId
      return { action: 'applied', preset: slug }
    } catch {
      // apply failed — leave lastAppliedTrackId unset so the next tick retries this track
      return skipped(`could not apply "${slug}"`)
    }
  }

  private findTrack(np: NowPlaying): string | null {
    return this.find('track', slugify(np.artist ?? '', np.title ?? ''))
  }

  private findAlbum(np: NowPlaying): string | null {
    return np.album ? this.find('album', slugify(np.artist ?? '', np.album)) : null
  }

  /** Candidates: the exact slug, plus presets whose stored artist + title give it (older slug forms).
   *  Newest hand-tuned wins; with none, the exact slug, else the newest. */
  private find(kind: 'track' | 'album', key: string): string | null {
    const exact: Partial<Candidate> & { slug: string } | undefined = this.o.store.getPreset(key)
    const others = this.o.store.allPresets()
      .filter((p) => p.slug !== key && p.kind === kind && slugify(p.artist, p.title) === key)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    const tuned = [...(exact ? [exact] : []), ...others]
      .filter(handTuned)
      .sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''))
    return (tuned[0] ?? exact ?? others[0])?.slug ?? null
  }

  private async generateAndStore(np: NowPlaying, profile: Profile, slug: string, now: number): Promise<string | null> {
    if (np.trackId != null && this.inFlight.has(np.trackId)) return null
    this.genTimestamps = this.genTimestamps.filter((t) => now - t < 3_600_000)
    if (this.genTimestamps.length >= this.o.maxGenPerHour) return this.findAlbum(np)
    if (np.trackId != null) this.inFlight.add(np.trackId)
    this.emitGenerating(true)
    try {
      const preset = await this.o.generate(np, profile, { slug })
      await this.o.store.createPreset(preset, { clamp: true })
      // only count successful generates against the hourly budget
      this.genTimestamps.push(now)
      return slug
    } catch {
      // back off this track so a slow/failing generation can't respawn every poll tick
      if (np.trackId != null) this.genCooldownUntil.set(np.trackId, now + this.o.genCooldownMs)
      return this.findAlbum(np) // album preset, otherwise null (keep current EQ)
    } finally {
      if (np.trackId != null) this.inFlight.delete(np.trackId)
      this.emitGenerating(false)
    }
  }
}
