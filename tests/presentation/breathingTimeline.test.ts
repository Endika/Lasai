import { describe, it, expect } from 'vitest'
import { cycleSlices, pacerAt } from '@/presentation/components/features/calm/breathingTimeline'

describe('breathingTimeline', () => {
  it('drops zero-length phases (4-7-8 has no rest)', () => {
    const slices = cycleSlices('four-seven-eight')
    expect(slices.map((s) => s.phase)).toEqual(['inhale', 'hold', 'exhale'])
    expect(slices.map((s) => s.durationSec)).toEqual([4, 7, 8])
  })

  it('keeps all four phases for box breathing', () => {
    const slices = cycleSlices('box')
    expect(slices.map((s) => s.phase)).toEqual(['inhale', 'hold', 'exhale', 'rest'])
  })

  it('counts down inside a phase that does not start the cycle and switches exactly at its end', () => {
    expect(pacerAt('box', 6)).toEqual({ phase: 'hold', countdown: 2, phaseProgress: 0.5 })
    expect(pacerAt('box', 4)).toEqual({ phase: 'hold', countdown: 4, phaseProgress: 0 })
    expect(pacerAt('box', 3.5).phase).toBe('inhale')
  })
})
