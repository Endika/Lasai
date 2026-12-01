import { describe, it, expect } from 'vitest'
import {
  detrend,
  bandpass,
  estimateBpm,
  detectPeaks,
  peaksToIbisMs,
  rmssd,
  signalQuality,
  analyzeWindow,
  cleanIbis,
  rmssdRobust,
  assessReading,
  stressBandFromRmssd,
  median,
  percentile,
  scanWindows,
  qualityBand,
  clamp01,
  QUALITY_PASS_THRESHOLD,
} from '@/domain/ppg/dsp'

/** Build a clean sine at `bpm` over `seconds`, sampled at `fps`. */
function sine(bpm: number, fps: number, seconds: number, amplitude = 1): number[] {
  const freq = bpm / 60
  const n = Math.round(fps * seconds)
  const out: number[] = []
  for (let i = 0; i < n; i++) {
    out.push(amplitude * Math.sin(2 * Math.PI * freq * (i / fps)))
  }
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

/** Pure sine with `period` samples per cycle. */
function sineByPeriod(period: number, n: number, amplitude = 1): number[] {
  return Array.from({ length: n }, (_, i) => amplitude * Math.sin((2 * Math.PI * i) / period))
}

/** Beats as narrow bumps at 10 fps, `spacings` samples apart (14 ≈ 1.4 s is clean, 5 is an outlier). */
function beatTrain(spacings: number[], { amp = 10, dc = 130, pad = 0 } = {}): number[] {
  const positions = spacings.reduce((acc, gap) => [...acc, (acc.at(-1) ?? 0) + gap], [3])
  const out = new Array<number>((positions.at(-1) ?? 0) + 4 + pad).fill(dc)
  for (const p of positions) {
    out[p - 1] = dc + 0.5 * amp
    out[p] = dc + amp
    out[p + 1] = dc + 0.5 * amp
  }
  return out
}
const repeat = (unit: number[], times: number) => Array.from({ length: times }, () => unit).flat()

const X = [3, 1, 4, 1, 5, 9, 2, 6, 5, 3, 5, 8, 9, 7, 9]

describe('detrend', () => {
  it('removes a constant DC offset', () => {
    const samples = sine(72, 30, 10).map((v) => v + 128)
    const out = detrend(samples, 30)
    const avg = out.reduce((a, b) => a + b, 0) / out.length
    expect(Math.abs(avg)).toBeLessThan(0.05)
  })

  it('returns empty for empty input', () => {
    expect(detrend([], 30)).toEqual([])
  })

  it('matches hand-checked values, with shorter windows at the edges', () => {
    expect(detrend(X, 8)).toEqual([
      0.20000000000000018, -2.8333333333333335, 0.4285714285714284, -2.875, 1, 5,
      -2.4444444444444446, 1.1111111111111107, -0.7777777777777777, -3, -1, 1.5, 2.428571428571429,
      0.16666666666666696, 1.4000000000000004,
    ])
  })
})

describe('bandpass', () => {
  it('returns empty for empty input', () => {
    expect(bandpass([], 30)).toEqual([])
  })

  it('matches hand-checked values: box high-pass then box low-pass', () => {
    // fps 8: 8-sample high-pass window, 2-sample low-pass window
    expect(bandpass(X, 8)).toEqual([
      -1.3166666666666667, -0.734920634920635, -1.759920634920635, -0.4821428571428572,
      1.0416666666666667, 1.1851851851851851, 1.222222222222222, -0.7037037037037038,
      -0.888888888888889, -1.5925925925925926, -0.8333333333333334, 0.9761904761904763,
      1.3650793650793653, 1.3317460317460321, 0.7833333333333337,
    ])
    // fps 3: 3-sample high-pass window, no low-pass
    expect(bandpass(X, 3)).toEqual([
      1, -1.6666666666666665, 2, -2.3333333333333335, 0, 3.666666666666667, -3.666666666666667,
      1.666666666666667, 0.33333333333333304, -1.333333333333333, -0.33333333333333304,
      0.666666666666667, 1, -1.333333333333334, 1,
    ])
  })

  it('keeps a length equal to the input', () => {
    const samples = sine(72, 30, 5)
    expect(bandpass(samples, 30)).toHaveLength(samples.length)
  })

  it('attenuates a slow drift below the HR band', () => {
    const n = 30 * 10
    const drift: number[] = []
    for (let i = 0; i < n; i++) drift.push(i / n) // 0..1 ramp, ~0.1 Hz
    const out = bandpass(drift, 30)
    const swing = Math.max(...out) - Math.min(...out)
    expect(swing).toBeLessThan(0.2)
  })
})

describe('estimateBpm (autocorrelation)', () => {
  it('recovers 72 bpm from a clean sine at 30 fps within ±2', () => {
    const bpm = estimateBpm(sine(72, 30, 15), 30)
    expect(Math.abs(bpm - 72)).toBeLessThanOrEqual(2)
  })

  it('recovers 90 bpm within ±3', () => {
    const bpm = estimateBpm(sine(90, 30, 15), 30)
    expect(Math.abs(bpm - 90)).toBeLessThanOrEqual(3)
  })

  it('recovers 60 bpm within ±3 even with DC offset and mild noise', () => {
    const clean = sine(60, 30, 20, 10).map((v) => v + 128)
    const n = noise(clean.length).map((v) => v * 1.5)
    const mixed = clean.map((v, i) => v + (n[i] ?? 0))
    const bpm = estimateBpm(mixed, 30)
    expect(Math.abs(bpm - 60)).toBeLessThanOrEqual(3)
  })

  it('returns NaN for a window too short to span the slowest period', () => {
    expect(Number.isNaN(estimateBpm(sine(72, 30, 0.2), 30))).toBe(true)
  })

  it('refines the integer lag by parabolic interpolation', () => {
    expect(estimateBpm(sineByPeriod(25, 300), 30)).toBeCloseTo(71.9372516914797, 9)
  })

  it('needs strictly more samples than the longest searched lag (42 at 30 fps)', () => {
    expect(estimateBpm(sineByPeriod(25, 30), 30)).toBeNaN()
    expect(estimateBpm(sineByPeriod(25, 43), 30)).toBeNaN()
    expect(estimateBpm(sineByPeriod(25, 44), 30)).toBeCloseTo(75.74910106296491, 9)
  })

  it('does not interpolate at either end of the lag search band', () => {
    expect(estimateBpm(sineByPeriod(43, 300), 30)).toBeCloseTo((60 * 30) / 42, 9)
    expect(estimateBpm(sineByPeriod(7, 300), 30)).toBeCloseTo((60 * 30) / 7, 9)
  })

  it('is bit-exact on small integer inputs', () => {
    expect(estimateBpm([1, 8, 7, 0, 0, 9, 2, 5, 6], 3)).toBe(53.027309703660656)
  })

  it('keeps the earlier lag when two lags tie', () => {
    expect(estimateBpm([2, 3, 0, 0, 0, 1], 3)).toBe(84.59016393442622)
  })

  it('returns NaN for a constant signal (no positive autocorrelation)', () => {
    expect(estimateBpm(new Array<number>(100).fill(5), 30)).toBeNaN()
  })

  it('keeps the integer lag when the autocorrelation overflows', () => {
    expect(estimateBpm(sineByPeriod(25, 300, 1e160), 30)).toBe(72)
  })
})

describe('detectPeaks + IBIs', () => {
  it.each([
    ['fewer than three samples', [1, 2], 30, []],
    ['exactly three samples', [0, 10, 0], 3, [1]],
    ['a flat top is detected once', [2, 8, 8, 3], 2, [1]],
    ['a flat top that continues into the next sample', [5, 5, 5, 0], 4, [2]],
    ['a rising tail is not a peak', [130, 136, 138], 5, []],
    ['a short-lived rise inside the minimum distance', [9, 0, 7, 6, 4], 10, [1]],
    ['peaks exactly at the minimum distance', [130, 135, 122, 138, 125], 5, [1, 3]],
    ['a small bump below the adaptive threshold', [0, 5, 0, 1, 0, 5, 0], 3, [1, 5]],
    ['a sample exactly on the threshold', [3, 1, 2, 1, 3], 10, []],
    ['the threshold follows the spread of the signal', [0, 4, 0, 0, 3, 1, 2, 1, 2], 2, [1, 4, 6]],
    ['a rise at the very end of a quiet signal', [0, 0, 0, 10], 2, []],
  ])('%s', (_name, samples, fps, expected) => {
    expect(detectPeaks(samples, fps)).toEqual(expected)
  })

  it('finds the exact peaks of a clean 72 bpm sine', () => {
    expect(detectPeaks(sine(72, 30, 12), 30)).toEqual([
      7, 31, 56, 81, 106, 131, 156, 181, 206, 231, 256, 281, 306, 331, 358,
    ])
  })

  it('finds the exact peaks of a noisy 72 bpm sine', () => {
    const jitter = noise(300)
    const noisy = sine(72, 30, 10, 8).map((v, i) => v + 130 + 3 * (jitter[i] ?? 0))
    expect(detectPeaks(noisy, 30)).toEqual([6, 31, 56, 81, 107, 131, 156, 182, 206, 230, 256, 281])
  })

  it('finds roughly one peak per cycle for a clean 72 bpm sine', () => {
    const peaks = detectPeaks(sine(72, 30, 10), 30)
    // 72 bpm over 10 s ≈ 12 beats; allow detector slack.
    expect(peaks.length).toBeGreaterThanOrEqual(10)
    expect(peaks.length).toBeLessThanOrEqual(14)
  })

  it('produces IBIs near the expected 833 ms for 72 bpm', () => {
    const ibis = peaksToIbisMs(detectPeaks(sine(72, 30, 12), 30), 30)
    const avg = ibis.reduce((a, b) => a + b, 0) / ibis.length
    expect(Math.abs(avg - 833)).toBeLessThan(60)
  })
})

describe('rmssd', () => {
  it('needs at least two intervals', () => {
    expect(rmssd([])).toBeNaN()
    expect(rmssd([800, 820])).toBe(20)
  })

  it('matches a hand-computed value for a known IBI series', () => {
    // diffs: 20, -20, 40 -> squares 400, 400, 1600 -> mean 800 -> sqrt ≈ 28.284
    const ibis = [800, 820, 800, 840]
    expect(rmssd(ibis)).toBeCloseTo(Math.sqrt(800), 3)
  })

  it('is zero for perfectly regular intervals', () => {
    expect(rmssd([800, 800, 800, 800])).toBe(0)
  })

  it('returns NaN with fewer than two intervals', () => {
    expect(Number.isNaN(rmssd([800]))).toBe(true)
  })
})

describe('signalQuality (the rejection gate)', () => {
  it('passes a clean pulsatile signal', () => {
    const clean = sine(72, 30, 20, 8).map((v) => v + 130)
    expect(signalQuality(clean, 30)).toBeGreaterThanOrEqual(QUALITY_PASS_THRESHOLD)
  })

  it('rejects white noise (below threshold)', () => {
    const flatNoise = noise(30 * 20).map((v) => v + 130)
    expect(signalQuality(flatNoise, 30)).toBeLessThan(QUALITY_PASS_THRESHOLD)
  })

  it('rejects a flat dead signal', () => {
    const flat = new Array<number>(30 * 20).fill(130)
    expect(signalQuality(flat, 30)).toBeLessThan(QUALITY_PASS_THRESHOLD)
  })

  it('scores clean and noisy pulses with their exact blend of cues', () => {
    expect(
      signalQuality(
        sine(72, 30, 20, 8).map((v) => v + 130),
        30,
      ),
    ).toBeCloseTo(0.979748374105017, 9)
    const jitter = noise(300)
    const noisy = sine(72, 30, 10, 8).map((v, i) => v + 130 + 3 * (jitter[i] ?? 0))
    expect(signalQuality(noisy, 30)).toBeCloseTo(0.9510049337369173, 9)
  })

  it('measures the amplitude against a unit floor for signals near zero', () => {
    expect(
      signalQuality(
        sine(72, 30, 10, 0.05).map((v) => v + 0.4),
        30,
      ),
    ).toBeCloseTo(0.9603444395755409, 9)
  })

  it('takes the best autocorrelation up to the longest searched lag', () => {
    expect(signalQuality(sineByPeriod(43, 300), 30)).toBeCloseTo(0.9214064506832329, 9)
  })

  it('does not divide the amplitude by a signal level below one', () => {
    const faint = sineByPeriod(25, 300, 0.0005).map((v) => v + 0.4)
    expect(signalQuality(faint, 30)).toBeCloseTo(0.7734703421041251, 9)
  })

  it('is bit-exact on a small, uneven beat train', () => {
    expect(signalQuality(beatTrain([9, 14, 9, 11, 12, 12, 12]), 10)).toBe(0.6359918090287611)
  })

  it('needs at least one second of samples', () => {
    expect(signalQuality(sineByPeriod(20, 29, 5), 30)).toBe(0)
    expect(signalQuality(sineByPeriod(20, 30, 5), 30)).toBeCloseTo(0.2913305168404994, 9)
  })

  it('scores a non-finite sample as zero rather than NaN', () => {
    const poisoned = sineByPeriod(20, 60, 5)
    poisoned[3] = NaN
    expect(signalQuality(poisoned, 30)).toBe(0)
  })

  it('credits regularity only from two or more intervals', () => {
    const quiet = new Array<number>(30).fill(0)
    // one interval (two peaks), then two intervals (three peaks)
    expect(signalQuality([...sineByPeriod(12, 30, 5), ...quiet], 30)).toBeCloseTo(
      0.36684458981791057,
      9,
    )
    expect(signalQuality([...sineByPeriod(12, 40, 5), ...quiet], 30)).toBeCloseTo(
      0.7228902738368892,
      9,
    )
  })

  it('floors regularity at zero when the beats are wildly uneven', () => {
    const burst = [
      ...sineByPeriod(10, 70, 5),
      ...new Array<number>(150).fill(0),
      ...sineByPeriod(10, 20, 5),
    ]
    expect(signalQuality(burst, 30)).toBeCloseTo(0.294542332142381, 9)
  })
})

describe('clamp01', () => {
  it('clamps to [0, 1] and maps NaN to 0', () => {
    expect(clamp01(NaN)).toBe(0)
    expect(clamp01(-0.25)).toBe(0)
    expect(clamp01(0.4)).toBe(0.4)
    expect(clamp01(1.5)).toBe(1)
  })
})

describe('analyzeWindow', () => {
  it('composes bpm, rmssd, quality and peaks for a clean signal', () => {
    const clean = sine(72, 30, 20, 8).map((v) => v + 130)
    const a = analyzeWindow(clean, 30)
    expect(Math.abs(a.bpm - 72)).toBeLessThanOrEqual(3)
    expect(a.quality).toBeGreaterThanOrEqual(QUALITY_PASS_THRESHOLD)
    expect(a.peaks.length).toBeGreaterThan(0)
    expect(a.rmssd).not.toBeNull()
  })

  it('reports low quality and rejects noise', () => {
    const flatNoise = noise(30 * 20).map((v) => v + 130)
    const a = analyzeWindow(flatNoise, 30)
    expect(a.quality).toBeLessThan(QUALITY_PASS_THRESHOLD)
  })
})

describe('cleanIbis (artifact rejection)', () => {
  it('drops physiologically impossible intervals (too fast / too slow)', () => {
    // 250 ms (>200 bpm) and 1800 ms (<40 bpm) are impossible and removed; the
    // ~800 ms beats survive.
    const clean = cleanIbis([800, 250, 810, 1800, 790, 805])
    expect(clean).toEqual([800, 810, 790, 805])
  })

  it('drops a >25% outlier (motion / ectopic beat) against the running median', () => {
    // 1100 ms deviates ~37% from the ~800 ms median -> dropped as an artifact.
    const clean = cleanIbis([800, 810, 1100, 795, 805])
    expect(clean).toEqual([800, 810, 795, 805])
  })

  it('keeps intervals exactly on the physiological bounds', () => {
    expect(cleanIbis([300])).toEqual([300])
    expect(cleanIbis([1500])).toEqual([1500])
  })

  it('keeps an interval exactly 25% away from the running median', () => {
    expect(cleanIbis([800, 1000])).toEqual([800, 1000])
    expect(cleanIbis([800, 600])).toEqual([800, 600])
  })

  it('compares against the median of the kept beats, averaging the middle pair', () => {
    // median of [800, 900] is 850 -> 1070 is 25.9% away and dropped
    expect(cleanIbis([800, 900, 1070])).toEqual([800, 900])
    // median of the unsorted [1000, 800, 900] is 900 -> 1100 is within 25%
    expect(cleanIbis([1000, 800, 900, 1100])).toEqual([1000, 800, 900, 1100])
  })

  it('keeps a clean steady series untouched', () => {
    const series = [800, 820, 810, 790, 805]
    expect(cleanIbis(series)).toEqual(series)
  })

  it('returns empty when every interval is impossible', () => {
    expect(cleanIbis([100, 2000, 50])).toEqual([])
  })
})

describe('rmssdRobust', () => {
  it('matches a hand-computed value on a known clean series', () => {
    // diffs: 20, -20, 40 -> squares 400, 400, 1600 -> mean 800 -> sqrt(800)
    expect(rmssdRobust([800, 820, 800, 840])).toBeCloseTo(Math.sqrt(800), 3)
  })

  it('is zero for perfectly regular intervals', () => {
    expect(rmssdRobust([800, 800, 800, 800])).toBe(0)
  })

  it('needs exactly two intervals to produce a value', () => {
    expect(rmssdRobust([800, 820])).toBe(20)
  })

  it('returns null with fewer than two intervals', () => {
    expect(rmssdRobust([800])).toBeNull()
    expect(rmssdRobust([])).toBeNull()
  })
})

describe('assessReading (sustained-capture verdict)', () => {
  it('marks a short noisy capture hrvReliable=false but still reports bpm path', () => {
    // 10 s of noise: far below the 45 s HRV minimum and low quality.
    const flatNoise = noise(30 * 10).map((v) => v + 130)
    const a = assessReading(flatNoise, 30)
    expect(a.durationSec).toBeCloseTo(10, 1)
    expect(a.hrvReliable).toBe(false)
    expect(a.quality).toBe('poor')
  })

  it('marks a clean 60 s synthetic signal hrvReliable=true with a band-able rmssd', () => {
    const clean = sine(72, 30, 60, 8).map((v) => v + 130)
    const a = assessReading(clean, 30)
    expect(Math.abs(a.bpm - 72)).toBeLessThanOrEqual(3)
    expect(a.durationSec).toBeGreaterThanOrEqual(45)
    expect(a.cleanBeatRatio).toBeGreaterThanOrEqual(0.7)
    expect(a.rmssd).not.toBeNull()
    expect(a.hrvReliable).toBe(true)
  })

  it('reports a usable reading for a realistic capture with HR drift + baseline wander', () => {
    // Regression: a clearly pulsatile 50 s capture whose heart rate drifts (60→78)
    // with slow baseline wander. Judged over the WHOLE window it scored below the
    // quality floor ('poor' → "couldn't get a clean reading") even though the pulse
    // is obvious; the per-window aggregate must accept it.
    const fps = 30
    const secs = 50
    let phase = 0
    const out: number[] = []
    for (let i = 0; i < fps * secs; i++) {
      const t = i / fps
      const bpm = 60 + (18 * t) / secs // drift 60 -> 78
      phase += (2 * Math.PI * bpm) / 60 / fps
      out.push(130 + 8 * Math.sin(phase) + 6 * Math.sin(2 * Math.PI * 0.05 * t))
    }
    const a = assessReading(out, fps)
    expect(a.quality).not.toBe('poor')
    expect(Number.isFinite(a.bpm)).toBe(true)
    expect(a.bpm).toBe(69)
  })

  it('matches the exact verdict for a clean capture of exactly the 45 s minimum', () => {
    const a = assessReading(
      sine(72, 30, 45, 8).map((v) => v + 130),
      30,
    )
    expect(a).toEqual({
      bpm: 72,
      rmssd: expect.closeTo(4.622501635210248, 9),
      quality: 'good',
      hrvReliable: true,
      cleanBeatRatio: 1,
      durationSec: 45,
    })
    expect(
      assessReading(
        sine(72, 30, 44.9, 8).map((v) => v + 130),
        30,
      ).hrvReliable,
    ).toBe(false)
  })

  it('reads a capture shorter than one scan window as a single window', () => {
    const a = assessReading(
      sine(72, 30, 5, 8).map((v) => v + 130),
      30,
    )
    expect(a.bpm).toBe(72)
    expect(a.quality).toBe('good')
  })

  it('averages the per-window rates, including the window that ends at the last sample', () => {
    let phase = 0
    const chirp: number[] = []
    for (let i = 0; i < 300; i++) {
      phase += (2 * Math.PI * (60 + (6 * i) / 30)) / 60 / 30
      chirp.push(130 + 8 * Math.sin(phase))
    }
    expect(assessReading(chirp, 30).bpm).toBe(88)
  })

  it('falls back to the whole-capture rate when no window passes the quality gate', () => {
    const flatNoise = noise(300).map((v) => v + 130)
    const a = assessReading(flatNoise, 30)
    expect(a.bpm).toBe(Math.round(estimateBpm(flatNoise, 30)))
    expect(a.bpm).toBe(83)
  })

  it('reports no beats at all for a dead signal', () => {
    const a = assessReading(new Array<number>(600).fill(130), 30)
    expect(a.cleanBeatRatio).toBe(0)
    expect(a.rmssd).toBeNull()
    expect(a.bpm).toBeNaN()
    expect(a.quality).toBe('poor')
  })

  it('does not mark a clean but too-short (30 s) capture reliable', () => {
    const clean = sine(72, 30, 30, 8).map((v) => v + 130)
    const a = assessReading(clean, 30)
    expect(a.durationSec).toBeLessThan(45)
    expect(a.hrvReliable).toBe(false)
  })
})

describe('scanWindows', () => {
  it('scores a capture shorter than 8 s as one window', () => {
    const { qualities, goodBpms } = scanWindows(sineByPeriod(25, 40, 5), 30)
    expect(qualities).toHaveLength(1)
    expect(qualities[0]).toBeCloseTo(0.3055459346680915, 9)
    expect(goodBpms).toEqual([])
  })

  it('slides an 8 s window with a 2 s hop, including a window ending on the last sample', () => {
    const { qualities, goodBpms } = scanWindows(sine(72, 30, 10, 8), 30)
    expect(qualities).toHaveLength(2)
    expect(goodBpms).toHaveLength(2)
    expect(goodBpms[0]).toBeCloseTo(72.05057258969434, 9)
    expect(goodBpms[1]).toBeCloseTo(72.11121225229735, 9)
    expect(scanWindows(sine(72, 30, 9.9, 8), 30).qualities).toHaveLength(1)
  })

  it('keeps the rate of a good window only when it is a number', () => {
    const shortPulse = sineByPeriod(14, 40, 8).map((v) => v + 130)
    const { qualities, goodBpms } = scanWindows(shortPulse, 30)
    expect(qualities[0]).toBeGreaterThanOrEqual(QUALITY_PASS_THRESHOLD)
    expect(goodBpms).toEqual([])
  })
})

describe('qualityBand', () => {
  it('splits the score at 0.7 and at the pass threshold', () => {
    expect(qualityBand(0.7)).toBe('good')
    expect(qualityBand(0.69)).toBe('fair')
    expect(qualityBand(QUALITY_PASS_THRESHOLD)).toBe('fair')
    expect(qualityBand(0.49)).toBe('poor')
  })
})

describe('median and percentile', () => {
  it('takes the middle value of an unsorted series', () => {
    expect(median([5, 1, 3])).toBe(3)
    expect(median([4, 1, 3, 2])).toBe(2.5)
    expect(median([])).toBeNaN()
  })

  it('picks the value at the rank, clamped to the last one', () => {
    expect(percentile([0.9, 0.1, 0.5, 0.7], 0.75)).toBe(0.9)
    expect(percentile([0.9, 0.1, 0.5, 0.7], 0.5)).toBe(0.7)
    expect(percentile([0.9, 0.1, 0.5, 0.7], 1)).toBe(0.9)
    expect(percentile([], 0.75)).toBeNaN()
  })
})

describe('assessReading HRV gate', () => {
  it('accepts exactly 30 clean beats', () => {
    const a = assessReading(beatTrain(repeat([14, 14, 14, 5], 10)), 10)
    expect(a.cleanBeatRatio).toBe(0.75)
    expect(a.hrvReliable).toBe(true)
  })

  it('rejects 27 clean beats even when everything else passes', () => {
    const a = assessReading(beatTrain(repeat([14, 14, 14, 5], 9), { pad: 30 }), 10)
    expect(a.durationSec).toBeGreaterThanOrEqual(45)
    expect(a.cleanBeatRatio).toBe(0.75)
    expect(a.quality).toBe('good')
    expect(a.hrvReliable).toBe(false)
  })

  it('accepts a clean-beat ratio of exactly 0.7', () => {
    const a = assessReading(beatTrain(repeat([14, 14, 14, 14, 14, 14, 14, 5, 5, 5], 5)), 10)
    expect(a.cleanBeatRatio).toBe(0.7)
    expect(a.hrvReliable).toBe(true)
  })

  it('rejects a poor-quality capture even when beats and duration pass', () => {
    const a = assessReading(beatTrain(repeat([15, 15, 15, 5], 10), { amp: 1, dc: 10000 }), 10)
    expect(a.durationSec).toBeGreaterThanOrEqual(45)
    expect(a.cleanBeatRatio).toBe(0.75)
    expect(a.quality).toBe('poor')
    expect(a.hrvReliable).toBe(false)
  })
})

describe('stressBandFromRmssd', () => {
  it('uses coarse absolute bands without enough history', () => {
    expect(stressBandFromRmssd(10)).toBe('high') // low HRV -> more stress
    expect(stressBandFromRmssd(35)).toBe('moderate')
    expect(stressBandFromRmssd(70)).toBe('low') // high HRV -> calmer
  })

  it('bands relative to the user own distribution with >=5 prior values', () => {
    const history = [20, 30, 40, 50, 60, 70]
    // 22 ms sits in the bottom tertile of this person's own readings -> high.
    expect(stressBandFromRmssd(22, history)).toBe('high')
    // 68 ms sits in the top tertile -> low, even though 68 < absolute 70 split.
    expect(stressBandFromRmssd(68, history)).toBe('low')
    // A mid value lands moderate.
    expect(stressBandFromRmssd(45, history)).toBe('moderate')
  })

  it('sorts the history before taking tertiles and treats the tertiles as inclusive', () => {
    const shuffled = [70, 20, 50, 30, 60, 40]
    expect(stressBandFromRmssd(40, shuffled)).toBe('high')
    expect(stressBandFromRmssd(60, shuffled)).toBe('low')
    expect(stressBandFromRmssd(50, shuffled)).toBe('moderate')
  })

  it('ignores non-positive and non-finite history values', () => {
    // only four valid values remain, so the absolute bands apply
    expect(stressBandFromRmssd(35, [20, 30, 40, 50, 0])).toBe('moderate')
    expect(stressBandFromRmssd(35, [20, 30, 40, 50, -5])).toBe('moderate')
    expect(stressBandFromRmssd(25, [20, 30, 40, 50, Infinity])).toBe('moderate')
    expect(stressBandFromRmssd(35, [20, 30, 40, 50, NaN])).toBe('moderate')
    expect(stressBandFromRmssd(10, [5, 6, 7, 8, 0])).toBe('high')
  })

  it('treats the absolute cut-offs as inclusive of the moderate band', () => {
    expect(stressBandFromRmssd(20)).toBe('moderate')
    expect(stressBandFromRmssd(50)).toBe('moderate')
  })
})
