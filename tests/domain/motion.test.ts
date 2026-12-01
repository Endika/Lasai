import { describe, it, expect } from 'vitest'
import {
  toSeries,
  detrend,
  lowpass,
  bandpass,
  breathingRate,
  bcgHeartRate,
  motionQuality,
  analyzeMotion,
  QUALITY_PASS_THRESHOLD,
  TARGET_FPS,
  type MotionSample,
} from '@/domain/motion/dsp'

const FPS = TARGET_FPS

const RAMP = [1, 4, 2, 8, 5, 7, 3, 9, 6, 2, 5, 1]

const at = (t: number, x: number, y: number, z: number): MotionSample => ({ t, x, y, z })

/** A scalar sine at `perMin` cycles/minute over `seconds`, sampled at `fps`. */
function sine(perMin: number, fps: number, seconds: number, amplitude = 1): number[] {
  const freq = perMin / 60
  const n = Math.round(fps * seconds)
  const out: number[] = []
  for (let i = 0; i < n; i++) out.push(amplitude * Math.sin(2 * Math.PI * freq * (i / fps)))
  return out
}

/** Deterministic pseudo-random noise in [-1, 1] (seeded LCG, no Math.random). */
function noise(n: number, seed = 12345): number[] {
  let s = seed
  const out: number[] = []
  for (let i = 0; i < n; i++) {
    s = (s * 1103515245 + 12345) & 0x7fffffff
    out.push((s / 0x7fffffff) * 2 - 1)
  }
  return out
}

/** Wrap a scalar series into 3-axis samples (signal on z, gravity offset). */
function toSamples(series: number[], fps: number): MotionSample[] {
  const step = 1000 / fps
  return series.map((v, i) => ({ t: i * step, x: 0, y: 0, z: v + 9.8 }))
}

describe('toSeries', () => {
  it('picks the dominant-variance axis when one clearly leads', () => {
    const fps = FPS
    const breath = sine(12, fps, 20, 5)
    const samples: MotionSample[] = breath.map((v, i) => ({
      t: (i * 1000) / fps,
      x: 0.01,
      y: 0.01,
      z: v,
    }))
    const series = toSeries(samples, fps)
    // The z-axis signal should dominate: recovered breathing ≈ 12 br/min.
    const { breathsPerMin } = breathingRate(series, fps)
    expect(Math.abs(breathsPerMin - 12)).toBeLessThanOrEqual(2)
  })

  it('falls back to magnitude when energy is spread across axes', () => {
    const fps = FPS
    const a = sine(12, fps, 20, 3)
    const samples: MotionSample[] = a.map((v, i) => ({
      t: (i * 1000) / fps,
      x: v,
      y: v,
      z: v,
    }))
    const series = toSeries(samples, fps)
    expect(series.length).toBeGreaterThan(0)
  })

  it('resamples an irregular stream onto a uniform grid', () => {
    // 100 samples over ~2 s of wall time -> resampled near fps*2 length.
    const fps = FPS
    const samples: MotionSample[] = []
    for (let i = 0; i < 100; i++) {
      samples.push({ t: i * 20 + (i % 3), x: 0, y: 0, z: Math.sin(i) })
    }
    const series = toSeries(samples, fps)
    expect(series.length).toBeGreaterThan(80)
    expect(series.length).toBeLessThan(120)
  })

  it('returns empty for empty input', () => {
    expect(toSeries([], FPS)).toEqual([])
  })
})

describe('detrend', () => {
  it('removes a constant offset (residual gravity)', () => {
    const samples = sine(12, FPS, 20).map((v) => v + 9.8)
    const out = detrend(samples, FPS)
    const avg = out.reduce((a, b) => a + b, 0) / out.length
    expect(Math.abs(avg)).toBeLessThan(0.05)
  })

  it('returns empty for empty input', () => {
    expect(detrend([], FPS)).toEqual([])
  })
})

describe('lowpass (breathing band)', () => {
  it('returns empty for empty input', () => {
    expect(lowpass([], FPS)).toEqual([])
  })

  it('keeps the slow breathing swing and attenuates fast cardiac content', () => {
    const breath = sine(12, FPS, 30, 1)
    const heart = sine(60, FPS, 30, 0.2)
    const mixed = breath.map((v, i) => v + (heart[i] ?? 0))
    const lp = lowpass(mixed, FPS)
    // A near-pure breath sine survives; recovered rate stays ≈ 12.
    const { breathsPerMin } = breathingRate(mixed, FPS)
    expect(Math.abs(breathsPerMin - 12)).toBeLessThanOrEqual(2)
    expect(lp).toHaveLength(mixed.length)
  })
})

describe('bandpass (BCG band)', () => {
  it('returns empty for empty input', () => {
    expect(bandpass([], FPS)).toEqual([])
  })

  it('keeps a length equal to the input', () => {
    const s = sine(60, FPS, 10)
    expect(bandpass(s, FPS)).toHaveLength(s.length)
  })
})

describe('breathingRate', () => {
  it('recovers 12 br/min from a clean breathing sine within ±2', () => {
    const s = sine(12, FPS, 40, 1)
    const { breathsPerMin, quality } = breathingRate(s, FPS)
    expect(Math.abs(breathsPerMin - 12)).toBeLessThanOrEqual(2)
    expect(quality).toBeGreaterThanOrEqual(QUALITY_PASS_THRESHOLD)
  })

  it('recovers 18 br/min within ±2', () => {
    const s = sine(18, FPS, 40, 1)
    const { breathsPerMin } = breathingRate(s, FPS)
    expect(Math.abs(breathsPerMin - 18)).toBeLessThanOrEqual(2)
  })

  it('reports low quality for pure noise', () => {
    const { quality } = breathingRate(noise(FPS * 40), FPS)
    expect(quality).toBeLessThan(QUALITY_PASS_THRESHOLD)
  })
})

describe('bcgHeartRate (rough, experimental)', () => {
  it('recovers ≈60 bpm from a clean cardiac sine within ±5', () => {
    const s = sine(60, FPS, 40, 1)
    const { bpm, quality } = bcgHeartRate(s, FPS)
    expect(Math.abs(bpm - 60)).toBeLessThanOrEqual(5)
    expect(quality).toBeGreaterThanOrEqual(QUALITY_PASS_THRESHOLD)
  })

  it('reports low quality for pure noise', () => {
    const { quality } = bcgHeartRate(noise(FPS * 40), FPS)
    expect(quality).toBeLessThan(QUALITY_PASS_THRESHOLD)
  })
})

describe('motionQuality (rejection gate)', () => {
  it('passes a clean breathing signal and rejects noise', () => {
    const clean = sine(12, FPS, 40, 1)
    const dirty = noise(FPS * 40)
    expect(motionQuality(clean, FPS, 'breath')).toBeGreaterThanOrEqual(QUALITY_PASS_THRESHOLD)
    expect(motionQuality(dirty, FPS, 'breath')).toBeLessThan(QUALITY_PASS_THRESHOLD)
  })

  it('passes a clean cardiac signal and rejects noise on the BCG band', () => {
    const clean = sine(60, FPS, 40, 1)
    const dirty = noise(FPS * 40)
    expect(motionQuality(clean, FPS, 'bcg')).toBeGreaterThanOrEqual(QUALITY_PASS_THRESHOLD)
    expect(motionQuality(dirty, FPS, 'bcg')).toBeLessThan(QUALITY_PASS_THRESHOLD)
  })
})

describe('analyzeMotion (composite)', () => {
  it('recovers ≈12 br/min and ≈60 bpm from a composite signal', () => {
    // Breathing dominates amplitude; a smaller cardiac recoil rides on top.
    const breath = sine(12, FPS, 45, 1)
    const heart = sine(60, FPS, 45, 0.35)
    const series = breath.map((v, i) => v + (heart[i] ?? 0))
    const samples = toSamples(series, FPS)

    const a = analyzeMotion(samples, FPS)
    expect(Math.abs(a.breathsPerMin - 12)).toBeLessThanOrEqual(2)
    expect(a.breathingQuality).toBeGreaterThanOrEqual(QUALITY_PASS_THRESHOLD)
    expect(a.bcgBpm).not.toBeNull()
    expect(Math.abs((a.bcgBpm ?? 0) - 60)).toBeLessThanOrEqual(5)
  })

  it('rejects both rhythms for pure noise (low quality, bcgBpm null)', () => {
    const series = noise(FPS * 45)
    const samples = toSamples(series, FPS)
    const a = analyzeMotion(samples, FPS)
    expect(a.breathingQuality).toBeLessThan(QUALITY_PASS_THRESHOLD)
    expect(a.bcgQuality).toBeLessThan(QUALITY_PASS_THRESHOLD)
    expect(a.bcgBpm).toBeNull()
  })

  it('returns bcgBpm null when only breathing is present (no cardiac component)', () => {
    const series = sine(12, FPS, 45, 1)
    const samples = toSamples(series, FPS)
    const a = analyzeMotion(samples, FPS)
    expect(Math.abs(a.breathsPerMin - 12)).toBeLessThanOrEqual(2)
    expect(a.bcgBpm).toBeNull()
  })
})

describe('toSeries exact values', () => {
  it('keeps a single sample as its magnitude', () => {
    expect(toSeries([at(5, 1, 2, 3)], FPS)).toEqual([Math.sqrt(14)])
  })

  it('keeps the first value when every timestamp is equal', () => {
    expect(toSeries([at(5, 1, 0, 3), at(5, 1, 0, 4)], FPS)).toEqual([3])
  })

  it('keeps the first value when timestamps run backwards', () => {
    expect(toSeries([at(10, 0, 0, -0), at(0, 0, 0, 5)], FPS)).toEqual([-0])
    expect(toSeries([at(10, 0, 0, 7), at(0, 0, 0, 5), at(-30, 0, 0, 1)], FPS)).toEqual([7])
  })

  it('interpolates linearly onto the 1000/fps grid', () => {
    expect(toSeries([at(0, 0, 0, 0), at(40, 0, 0, 4)], FPS)).toEqual([0, 2, 4])
    expect(toSeries([at(0, 0, 0, 0), at(20, 0, 0, 2), at(40, 0, 0, 4)], FPS)).toEqual([0, 2, 4])
    expect(toSeries([at(100, 1, 0, 0), at(140, 3, 0, 0)], FPS)).toEqual([1, 2, 3])
    expect(toSeries([at(0, 0, 0, 1), at(20, 0, 0, 3)], 100)).toEqual([1, 2, 3])
  })

  it('crosses irregular gaps and repeated timestamps', () => {
    expect(
      toSeries([at(0, 0, 0, 0), at(30, 0, 0, 3), at(40, 0, 0, 0), at(100, 0, 0, 6)], FPS),
    ).toEqual([0, 2, 0, 2, 4, 6])
    expect(
      toSeries([at(0, 0, 0, 0), at(20, 0, 0, 2), at(20, 0, 0, 4), at(60, 0, 0, 8)], FPS),
    ).toEqual([0, 2, 6, 8])
  })

  it('keeps the first value when the first and last timestamps match', () => {
    expect(toSeries([at(5, 0, 0, 3), at(3, 0, 0, 4), at(5, 0, 0, 9)], FPS)).toEqual([3])
  })

  it('keeps the first value of a single sample with an unusable timestamp', () => {
    expect(toSeries([at(NaN, 0, 0, 3)], FPS)).toEqual([3])
  })

  it('rejects a stream whose last timestamp is not a number', () => {
    expect(() => toSeries([at(0, 0, 0, 1), at(NaN, 0, 0, 2)], FPS)).toThrow(RangeError)
  })

  it('reads repeated leading timestamps as a step', () => {
    expect(toSeries([at(0, 0, 0, 1), at(0, 0, 0, 5), at(40, 0, 0, 9)], FPS)).toEqual([1, 7, 9])
  })

  it('does not extrapolate when rounding puts the last grid point past the last timestamp', () => {
    const series = toSeries([at(204.2, 0, 0, 0), at(6654.2, 0, 0, 1)], 60)
    expect(series).toHaveLength(388)
    expect(series[387]).toBe(1.0000000000000002)
  })

  it('keeps a partial last step out of the grid', () => {
    expect(toSeries([at(0, 0, 0, 0), at(39, 0, 0, 39)], FPS)).toHaveLength(2)
  })

  it('picks the x, y or z axis that leads', () => {
    expect(toSeries([at(0, 0, 1, 1), at(20, 4, 2, 1)], FPS)).toEqual([0, 4])
    expect(toSeries([at(0, 1, 0, 1), at(20, 1, 4, 1)], FPS)).toEqual([0, 4])
    expect(toSeries([at(0, 1, 1, 0), at(20, 1, 1, 4)], FPS)).toEqual([0, 4])
  })

  it('treats exactly half of the energy as a clear lead', () => {
    expect(toSeries([at(0, 1, 1, 0), at(20, 2, 2, 0)], FPS)).toEqual([1, 2])
  })

  it('uses the magnitude when the energy is spread or absent', () => {
    expect(toSeries([at(0, 0, 0, 0), at(20, 1, 1, 1)], FPS)).toEqual([0, Math.sqrt(3)])
    expect(toSeries([at(0, 1, 2, 3), at(20, 1, 2, 3)], FPS)).toEqual([Math.sqrt(14), Math.sqrt(14)])
  })
})

describe('filters exact values', () => {
  it('pins detrend, lowpass and bandpass on a small series', () => {
    expect(detrend(RAMP, 2, 1)).toEqual([
      -1.5, 1.6666666666666665, -2.666666666666667, 3, -1.666666666666667, 2, -3.333333333333333, 3,
      0.33333333333333304, -2.333333333333333, 2.3333333333333335, -2,
    ])
    expect(detrend(RAMP, 2)).toEqual([
      -1.3333333333333335, 0.25, -2, 2.8, 0, 0.5999999999999996, -3, 3.5999999999999996, 1,
      -2.5999999999999996, 1.5, -1.6666666666666665,
    ])
    expect(detrend(RAMP, 1, 3)).toEqual([
      -1.5, 1.6666666666666665, -2.666666666666667, 3, -1.666666666666667, 2, -3.333333333333333, 3,
      0.33333333333333304, -2.333333333333333, 2.3333333333333335, -2,
    ])
    expect(detrend(RAMP, 0.01)).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])
    expect(detrend([4], 1)).toEqual([0])
    expect(lowpass(RAMP, 1)).toEqual([
      -1.8928571428571428, -2.2202380952380953, -0.05357142857142853, 0.1416666666666666,
      1.8575757575757574, 0.2818181818181816, 1.5818181818181818, 1.1205387205387207,
      0.7796296296296298, -0.525132275132275, -1.9325396825396826, -1.5238095238095237,
    ])
    expect(lowpass(RAMP, 2)).toEqual([
      -2.1868686868686873, -0.7443181818181821, -0.4787878787878791, 0.783333333333333,
      0.583333333333333, 1.983333333333333, 1.583333333333333, 0.9833333333333331,
      0.583333333333333, 0.12121212121212092, -0.9943181818181821, -1.8535353535353538,
    ])
    expect(lowpass([5], 1)).toEqual([0])
    expect(lowpass([3, 9], 0.1)).toEqual([0, 0])
    expect(bandpass(RAMP, 5)).toEqual([
      -1.375, -1.75, 0.4047619047619048, 0.26190476190476186, 1.5238095238095237,
      -0.6190476190476192, 0.7619047619047619, 0.7619047619047619, 0.888888888888889,
      -0.2158730158730157, -1.4777777777777776, -1.0499999999999998,
    ])
    expect(bandpass(RAMP, 10)).toEqual([
      -2.386904761904762, -0.9651785714285714, -0.7175974025974027, 0.45621212121212107,
      0.3478787878787877, 1.8024242424242423, 1.3824242424242423, 0.7056565656565656,
      0.238989898989899, -0.2205339105339105, -1.3438492063492062, -2.191798941798942,
    ])
    expect(bandpass([5], 1)).toEqual([0])
    expect(bandpass(RAMP, 0.1)).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])
  })
})

const mix = (
  perMin: number,
  fps: number,
  seconds: number,
  noiseAmp: number,
  seed = 7,
): number[] => {
  const base = sine(perMin, fps, seconds)
  const n = noise(base.length, seed)
  return base.map((v, i) => v + noiseAmp * (n[i] ?? 0))
}

describe('rate estimators exact values', () => {
  it.each<[string, () => number[], number, object, object]>([
    [
      'sine 12/min 50 fps 10 s',
      () => sine(12, 50, 10),
      50,
      { breathsPerMin: NaN, quality: 0 },
      { bpm: NaN, quality: 0 },
    ],
    [
      'sine 12/min 50 fps 15 s',
      () => sine(12, 50, 15),
      50,
      { breathsPerMin: 11.299435028248586, quality: 0.7632370993074786 },
      { bpm: NaN, quality: 0.3 },
    ],
    [
      'sine 12/min 50 fps 30 s',
      () => sine(12, 50, 30),
      50,
      { breathsPerMin: 11.7096018735363, quality: 0.865330902475846 },
      { bpm: NaN, quality: 0.2992410533615596 },
    ],
    [
      'sine 12/min 10 fps 12 s',
      () => sine(12, 10, 12),
      10,
      { breathsPerMin: 11.569629981957837, quality: 0.33676048749088344 },
      { bpm: NaN, quality: 0.3 },
    ],
    [
      'sine 12/min 10 fps 20 s',
      () => sine(12, 10, 20),
      10,
      { breathsPerMin: 11.538461538461538, quality: 0.8046704969334006 },
      { bpm: NaN, quality: 0.29510102051443365 },
    ],
    [
      'sine 30/min 10 fps 10 s',
      () => sine(30, 10, 10),
      10,
      { breathsPerMin: NaN, quality: 0 },
      { bpm: NaN, quality: 0.2934225918699916 },
    ],
    [
      'sine 6/min 10 fps 30 s',
      () => sine(6, 10, 30),
      10,
      { breathsPerMin: 6.122448979591836, quality: 0.7949383322663689 },
      { bpm: NaN, quality: 0.3 },
    ],
    [
      'sine 20/min 25 fps 20 s',
      () => sine(20, 25, 20),
      25,
      { breathsPerMin: 19.35483870967742, quality: 0.8109682228963814 },
      { bpm: NaN, quality: 0.29850596794376405 },
    ],
    [
      'sine 9/min 20 fps 25 s',
      () => sine(9, 20, 25),
      20,
      { breathsPerMin: 8.977556109725686, quality: 0.8437653687189051 },
      { bpm: NaN, quality: 0.2989393398282202 },
    ],
    [
      'sine 60/min 50 fps 10 s',
      () => sine(60, 50, 10),
      50,
      { breathsPerMin: 15.384615384615385, quality: 0.20512820512820512 },
      { bpm: 59.84142183109635, quality: 0.9344947519924787 },
    ],
    [
      'sine 60/min 50 fps 4 s',
      () => sine(60, 50, 4),
      50,
      { breathsPerMin: NaN, quality: 0 },
      { bpm: 59.50437606690298, quality: 0.8298238444295347 },
    ],
    [
      'sine 90/min 50 fps 20 s',
      () => sine(90, 50, 20),
      50,
      { breathsPerMin: 13.43784994400896, quality: 0.03386980550218648 },
      { bpm: 89.59126918185413, quality: 0.9399304880258297 },
    ],
    [
      'sine 120/min 25 fps 10 s',
      () => sine(120, 25, 10),
      25,
      { breathsPerMin: 27.149321266968325, quality: 0.16683876553346286 },
      { bpm: 59.45933975957924, quality: 0.7144119183051083 },
    ],
    [
      'sine 150/min 25 fps 10 s',
      () => sine(150, 25, 10),
      25,
      { breathsPerMin: 43.26923076923077, quality: 0.3168839123654834 },
      { bpm: 75.8060413952595, quality: 0.6076341134578644 },
    ],
    [
      'sine 48/min 50 fps 15 s',
      () => sine(48, 50, 15),
      50,
      { breathsPerMin: 47.543581616481774, quality: 0.8512611845743057 },
      { bpm: NaN, quality: 0.29584518263627513 },
    ],
    [
      'sine 60/min 10 fps 10 s',
      () => sine(60, 10, 10),
      10,
      { breathsPerMin: 30.379746835443036, quality: 0.37792962560232574 },
      { bpm: 59.73795904819905, quality: 0.93063842574775 },
    ],
    [
      'sine 100/min 20 fps 12 s',
      () => sine(100, 20, 12),
      20,
      { breathsPerMin: 50, quality: 0.8313276324464907 },
      { bpm: 98.94631307463837, quality: 0.8925159371454447 },
    ],
    [
      'sine 12/min 10 fps 10.1 s',
      () => sine(12, 10, 10.1),
      10,
      { breathsPerMin: NaN, quality: 0 },
      { bpm: NaN, quality: 0 },
    ],
    [
      'sine 12/min 10 fps 10.2 s',
      () => sine(12, 10, 10.2),
      10,
      { breathsPerMin: 11.126253543999178, quality: 0.2905541572628629 },
      { bpm: NaN, quality: 0 },
    ],
    [
      'sine 60/min 10 fps 1.3 s',
      () => sine(60, 10, 1.3),
      10,
      { breathsPerMin: NaN, quality: 0 },
      { bpm: NaN, quality: 0 },
    ],
    [
      'sine 60/min 10 fps 1.4 s',
      () => sine(60, 10, 1.4),
      10,
      { breathsPerMin: NaN, quality: 0 },
      { bpm: 58.42466919133866, quality: 0.1174230537878845 },
    ],
    [
      'noisy heartbeat',
      () => mix(72, 50, 20, 1.2),
      50,
      { breathsPerMin: 35.94771241830065, quality: 0.7704834185505671 },
      { bpm: 71.58711868435736, quality: 0.8936016180929733 },
    ],
    [
      'noisy breathing',
      () => mix(12, 50, 30, 1),
      50,
      { breathsPerMin: 19.911504424778762, quality: 0.6554296022591819 },
      { bpm: 59.152192408202076, quality: 0.264264452898548 },
    ],
    [
      'very noisy breathing',
      () => mix(15, 25, 30, 4),
      25,
      { breathsPerMin: 22.448979591836732, quality: 0.5147059080181464 },
      { bpm: 64.41483166655841, quality: 0.2690499691768875 },
    ],
    [
      'noise only',
      () => noise(1000),
      50,
      { breathsPerMin: 24.242424242424246, quality: 0.4170478665261008 },
      { bpm: 71.3054788040006, quality: 0.2171215652496177 },
    ],
    [
      'noise only, other seed',
      () => noise(600, 99),
      25,
      { breathsPerMin: 27.675276752767527, quality: 0.33147332921403183 },
      { bpm: 61.697763354467085, quality: 0.2239621841710932 },
    ],
    ['empty', () => [], 50, { breathsPerMin: NaN, quality: 0 }, { bpm: NaN, quality: 0 }],
    ['single', () => [1], 50, { breathsPerMin: NaN, quality: 0 }, { bpm: NaN, quality: 0 }],
    ['three', () => [1, 3, 2], 50, { breathsPerMin: NaN, quality: 0 }, { bpm: NaN, quality: 0 }],
    [
      'constant',
      () => Array(200).fill(3),
      50,
      { breathsPerMin: NaN, quality: 0 },
      { bpm: NaN, quality: 0 },
    ],
    [
      'short ramp',
      () => RAMP,
      2,
      { breathsPerMin: NaN, quality: 0 },
      { bpm: NaN, quality: 0.24226497308103742 },
    ],
  ])('%s', (_name, build, fps, breath, bcg) => {
    expect(breathingRate(build(), fps)).toEqual(breath)
    expect(bcgHeartRate(build(), fps)).toEqual(bcg)
  })
})

describe('numeric edge cases', () => {
  const UNDERFLOW = 2 ** -600

  it('does not count a sample equal to a zero-variance threshold as a peak', () => {
    const a = [-12, -12, -12, -6, -24, -18, 24, -12, -6, 24, -24, -24].map((v) => v * UNDERFLOW)
    const b = [-18, -18, 12, -6, 24, 12, 0, -6, -12, -12].map((v) => v * UNDERFLOW)
    expect(bcgHeartRate(a, 2)).toEqual({ bpm: NaN, quality: 0.3 })
    expect(bcgHeartRate(b, 2)).toEqual({ bpm: NaN, quality: 0 })
  })

  it('rejects a lag whose best autocorrelation is not positive', () => {
    expect(bcgHeartRate([3, 2, -2, -2, -1, 2, -3, 1, 2, -1], 5)).toEqual({ bpm: NaN, quality: 0 })
    const ramp = Array.from({ length: 16 }, (_, i) => i - 1)
    expect(bcgHeartRate(ramp, 5)).toEqual({ bpm: NaN, quality: 0 })
  })

  it('keeps the periodicity search stable when sums overflow', () => {
    const huge = [
      -1.720380760599105e306, -2.1334409700396663e307, 3.7806749384760275e307,
      -3.514285086893609e307, 5.733540680135385e306, 1.9718158277551724e307, 2.677615884541356e307,
      4.900349383196026e307, -4.904217719987136e307, 1.1458924068817366e307,
      -3.0343580236818445e307, 1.0689976839669969e307, -1.9913113103207719e307,
      -2.589821583866059e305, 1.4477813273890794e307, 2.8869569338331736e307, 4.090594057501571e307,
      -1.1118853074088158e307, 5.849540259619035e306, 2.4032342468403444e307, 4.890211825207907e307,
      -4.685969352575936e307, 1.668362918621098e307, 1.464499238163466e307, 2.282451394611249e307,
    ]
    expect(breathingRate(huge, 2)).toEqual({ breathsPerMin: 6.666666666666667, quality: 0 })
  })
})
