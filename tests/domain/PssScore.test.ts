import { describe, it, expect } from 'vitest'
import { compute, PSS_REVERSE_INDICES } from '@/domain/value-objects/PssScore'
import { bandFromScore } from '@/domain/value-objects/StressBand'

describe('PSS-10 scoring', () => {
  it('flips EACH reverse-scored item individually', () => {
    // Baseline all-zeros is 16 (each of the 4 reverse items contributes 4-0=4).
    const base = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0]
    for (const i of PSS_REVERSE_INDICES) {
      const answers = [...base]
      answers[i] = 4 // a 4 on a reverse item contributes 0 instead of 4 -> total drops to 12
      expect(compute(answers)).toBe(12)
      answers[i] = 1 // contributes 4-1=3 instead of 4 -> total drops by 1 to 15
      expect(compute(answers)).toBe(15)
    }
  })

  it('rejects wrong length and out-of-range answers', () => {
    expect(() => compute([0, 0, 0])).toThrow()
    expect(() => compute([5, 0, 0, 0, 0, 0, 0, 0, 0, 0])).toThrow()
    expect(() => compute([-1, 0, 0, 0, 0, 0, 0, 0, 0, 0])).toThrow()
    expect(() => compute([1.5, 0, 0, 0, 0, 0, 0, 0, 0, 0])).toThrow()
  })
})

describe('StressBand boundaries', () => {
  it('bands at the 13/14 and 26/27 edges', () => {
    expect(bandFromScore(0)).toBe('low')
    expect(bandFromScore(13)).toBe('low')
    expect(bandFromScore(14)).toBe('moderate')
    expect(bandFromScore(26)).toBe('moderate')
    expect(bandFromScore(27)).toBe('high')
    expect(bandFromScore(40)).toBe('high')
  })

  it('rejects out-of-range scores', () => {
    expect(() => bandFromScore(-1)).toThrow()
    expect(() => bandFromScore(41)).toThrow()
    expect(() => bandFromScore(1.5)).toThrow()
  })
})
