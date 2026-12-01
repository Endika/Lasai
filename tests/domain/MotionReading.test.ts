import { describe, it, expect } from 'vitest'
import { createMotionReading } from '@/domain/entities/MotionReading'

describe('createMotionReading', () => {
  it('rounds breaths/min and keeps a plausible bcg bpm', () => {
    const r = createMotionReading({ breathsPerMin: 12.4, bcgBpm: 61.6, quality: 0.7 })
    expect(r.breathsPerMin).toBe(12)
    expect(r.bcgBpm).toBe(62)
    expect(r.quality).toBeCloseTo(0.7, 5)
    expect(r.id).toBeTruthy()
    expect(r.createdAt).toBeTruthy()
  })

  it('stores null bcg when none is supplied (never faked)', () => {
    const r = createMotionReading({ breathsPerMin: 10, quality: 0.6 })
    expect(r.bcgBpm).toBeNull()
  })

  it('drops an implausible bcg bpm rather than storing it', () => {
    expect(createMotionReading({ breathsPerMin: 10, bcgBpm: 5, quality: 0.6 }).bcgBpm).toBeNull()
    expect(createMotionReading({ breathsPerMin: 10, bcgBpm: 999, quality: 0.6 }).bcgBpm).toBeNull()
  })

  it('keeps a bcg bpm at the 30 and 240 limits and drops one just outside', () => {
    const bcg = (bcgBpm: number | null | undefined) =>
      createMotionReading({ breathsPerMin: 10, bcgBpm, quality: 0.6 }).bcgBpm
    expect([bcg(30), bcg(240)]).toEqual([30, 240])
    expect([bcg(29), bcg(241), bcg(NaN), bcg(Infinity), bcg(null), bcg(undefined)]).toEqual([
      null,
      null,
      null,
      null,
      null,
      null,
    ])
  })

  it('clamps quality into 0..1', () => {
    expect(createMotionReading({ breathsPerMin: 10, quality: 1.5 }).quality).toBe(1)
    expect(createMotionReading({ breathsPerMin: 10, quality: -2 }).quality).toBe(0)
  })

  it('rejects an implausible breathing rate', () => {
    expect(() => createMotionReading({ breathsPerMin: 0, quality: 0.5 })).toThrow()
    expect(() => createMotionReading({ breathsPerMin: 99, quality: 0.5 })).toThrow()
  })

  it('accepts 1 and 60 breaths/min and rejects 61', () => {
    expect(createMotionReading({ breathsPerMin: 1, quality: 0.5 }).breathsPerMin).toBe(1)
    expect(createMotionReading({ breathsPerMin: 60, quality: 0.5 }).breathsPerMin).toBe(60)
    expect(() => createMotionReading({ breathsPerMin: 61, quality: 0.5 })).toThrow()
  })

  it('honours an explicit id and timestamp', () => {
    const r = createMotionReading({
      breathsPerMin: 12,
      quality: 0.6,
      id: 'fixed',
      now: '2026-06-09T10:00:00.000Z',
    })
    expect(r.id).toBe('fixed')
    expect(r.createdAt).toBe('2026-06-09T10:00:00.000Z')
  })
})
