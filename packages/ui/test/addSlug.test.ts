import { describe, expect, it } from 'vitest'
import { slugify } from '@tonedeck/shared'
import { slugFor } from '../src/components/AddAlbumModal.js'

describe('add modal slug', () => {
  it('is the slug Auto-EQ looks up', () => {
    const r = { artistName: 'Kanye West', collectionName: 'Graduation', trackName: 'I Wonder' }
    expect(slugFor(r as any, 'song')).toBe(slugify('Kanye West', 'I Wonder'))
    expect(slugFor(r as any, 'album')).toBe(slugify('Kanye West', 'Graduation'))
  })
})
