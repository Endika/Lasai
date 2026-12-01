import { describe, it, expect } from 'vitest'
import { createHeartReading } from '@/domain/entities/HeartReading'

describe('createHeartReading', () => {
  it('rounds bpm and keeps rmssd with its band', () => {
    const r = createHeartReading({
      bpm: 71.6,
      rmssd: 38,
      stressBand: 'moderate',
      quality: 'good',
      id: 'fixed',
      now: '2026-06-09T10:00:00.000Z',
    })
    expect(r).toEqual({
      id: 'fixed',
      createdAt: '2026-06-09T10:00:00.000Z',
      bpm: 72,
      rmssd: 38,
      stressBand: 'moderate',
      quality: 'good',
    })
  })

  it('accepts 30 and 240 bpm and rejects anything outside or non-finite', () => {
    expect(createHeartReading({ bpm: 30, quality: 'good' }).bpm).toBe(30)
    expect(createHeartReading({ bpm: 240, quality: 'good' }).bpm).toBe(240)
    for (const bpm of [29, 241, NaN, Infinity, -Infinity]) {
      expect(() => createHeartReading({ bpm, quality: 'good' })).toThrow(/bpm must be/)
    }
  })

  it('stores null rmssd and band when rmssd is missing or not finite', () => {
    for (const rmssd of [undefined, null, NaN, Infinity]) {
      const r = createHeartReading({ bpm: 70, rmssd, stressBand: 'high', quality: 'fair' })
      expect(r.rmssd).toBeNull()
      expect(r.stressBand).toBeNull()
    }
  })

  it('keeps a zero rmssd and defaults a missing band to null', () => {
    const r = createHeartReading({ bpm: 70, rmssd: 0, quality: 'fair' })
    expect(r.rmssd).toBe(0)
    expect(r.stressBand).toBeNull()
  })
})
