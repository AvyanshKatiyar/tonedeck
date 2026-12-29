import { describe, expect, it } from 'vitest'
import { initial, reducer } from '../src/storeShape.js'
import type { Status } from '../src/types.js'

describe('clipAck', () => {
  it('drops with the engine counter, so clips after an apply light up again', () => {
    const status = (clippedSamples: number | null) =>
      ({ t: 'status', status: { clippedSamples } as Status }) as const
    let s = reducer({ ...initial, clipAck: 40 }, status(null)) // unreadable ≠ reset
    expect(s.clipAck).toBe(40)
    s = reducer(s, status(0))
    expect(s.clipAck).toBe(0)
    s = reducer(s, status(5))
    expect(s.clipAck).toBe(0)
  })
})
