import { describe, it, expect, vi } from 'vitest'
import { InMemoryEntryRepository } from '@/infrastructure/persistence/InMemoryEntryRepository'
import { SubmitCheckInHandler } from '@/application/handlers/SubmitCheckInHandler'
import { LogCalmSessionHandler } from '@/application/handlers/LogCalmSessionHandler'
import type { CheckIn } from '@/domain/entities/CheckIn'
import type { JournalEntry } from '@/domain/entities/JournalEntry'
import { SaveHeartReadingHandler } from '@/application/handlers/SaveHeartReadingHandler'
import { SaveMotionReadingHandler } from '@/application/handlers/SaveMotionReadingHandler'
import { GetHistoryHandler } from '@/application/handlers/GetHistoryHandler'
import { DeleteAllDataHandler } from '@/application/handlers/DeleteAllDataHandler'

const ANSWERS = [4, 4, 4, 4, 4, 4, 4, 4, 4, 4] // -> score 24, moderate

describe('SubmitCheckInHandler', () => {
  it('persists a dated check-in with correct score/band', async () => {
    const repo = new InMemoryEntryRepository()
    const checkIn = await new SubmitCheckInHandler(repo).execute({
      answers: ANSWERS,
      now: '2026-06-08T09:00:00.000Z',
    })
    expect(checkIn.score).toBe(24)
    expect(checkIn.band).toBe('moderate')
    expect(checkIn.createdAt).toBe('2026-06-08T09:00:00.000Z')

    const stored = await repo.listCheckIns()
    expect(stored).toHaveLength(1)
    expect(stored[0]?.id).toBe(checkIn.id)
    // No journal note supplied -> none stored.
    expect(await repo.listJournal()).toEqual([])
  })

  it('links a journal note to the check-in when text is supplied', async () => {
    const repo = new InMemoryEntryRepository()
    const checkIn = await new SubmitCheckInHandler(repo).execute({
      answers: ANSWERS,
      journalText: '  rough week  ',
    })
    const journal = await repo.listJournal()
    expect(journal).toHaveLength(1)
    expect(journal[0]?.text).toBe('rough week')
    expect(journal[0]?.checkInId).toBe(checkIn.id)
  })

  it('treats a whitespace-only note as no note', async () => {
    const repo = new InMemoryEntryRepository()
    await new SubmitCheckInHandler(repo).execute({ answers: ANSWERS, journalText: '   ' })
    expect(await repo.listJournal()).toEqual([])
  })

  it('rejects an invalid answer vector', async () => {
    const repo = new InMemoryEntryRepository()
    await expect(
      new SubmitCheckInHandler(repo).execute({ answers: [0, 1, 2] }),
    ).rejects.toBeTruthy()
  })

  it('a failed atomic write stores nothing, and a retry stores exactly one check-in + note', async () => {
    /** Fails the check-in+journal write exactly once, then behaves normally. */
    class FlakyOnceRepository extends InMemoryEntryRepository {
      private failNext = true
      override async addCheckInWithJournal(checkIn: CheckIn, journal: JournalEntry | null) {
        if (this.failNext) {
          this.failNext = false
          throw new Error('write failed')
        }
        return super.addCheckInWithJournal(checkIn, journal)
      }
    }
    const repo = new FlakyOnceRepository()
    const handler = new SubmitCheckInHandler(repo)

    await expect(handler.execute({ answers: ANSWERS, journalText: 'rough week' })).rejects.toThrow()
    expect(await repo.listCheckIns()).toEqual([])
    expect(await repo.listJournal()).toEqual([])

    const checkIn = await handler.execute({ answers: ANSWERS, journalText: 'rough week' })
    expect(await repo.listCheckIns()).toHaveLength(1)
    const journal = await repo.listJournal()
    expect(journal).toHaveLength(1)
    expect(journal[0]?.checkInId).toBe(checkIn.id)
  })
})

describe('LogCalmSessionHandler', () => {
  it('stores a calm session', async () => {
    const repo = new InMemoryEntryRepository()
    const s = await new LogCalmSessionHandler(repo).execute({
      pattern: 'four-seven-eight',
      durationSec: 180,
    })
    expect(s.pattern).toBe('four-seven-eight')
    expect((await repo.listSessions())[0]?.id).toBe(s.id)
  })

  it('rejects an unknown pattern', async () => {
    const repo = new InMemoryEntryRepository()
    await expect(
      // @ts-expect-error invalid pattern id at runtime
      new LogCalmSessionHandler(repo).execute({ pattern: 'nope', durationSec: 60 }),
    ).rejects.toBeTruthy()
  })
})

describe('SaveHeartReadingHandler', () => {
  it('stores heart rate only when no reliable rmssd is supplied (no faked band)', async () => {
    const repo = new InMemoryEntryRepository()
    const reading = await new SaveHeartReadingHandler(repo).execute({
      bpm: 72,
      rmssd: null,
      quality: 'fair',
    })
    expect(reading.bpm).toBe(72)
    expect(reading.rmssd).toBeNull()
    expect(reading.stressBand).toBeNull()
    expect((await repo.listReadings())[0]?.id).toBe(reading.id)
  })

  it('does not read the stored history when there is no rmssd to band', async () => {
    const repo = new InMemoryEntryRepository()
    const listReadings = vi.spyOn(repo, 'listReadings')
    await new SaveHeartReadingHandler(repo).execute({ bpm: 72, rmssd: null, quality: 'fair' })
    expect(listReadings).not.toHaveBeenCalled()
  })

  it('derives a stress band from rmssd via coarse absolute bands for a new user', async () => {
    const repo = new InMemoryEntryRepository()
    const reading = await new SaveHeartReadingHandler(repo).execute({
      bpm: 64,
      rmssd: 12, // low HRV -> high stress, no history yet
      quality: 'good',
    })
    expect(reading.stressBand).toBe('high')
  })

  it('bands relative to the user own rmssd history once enough readings exist', async () => {
    const repo = new InMemoryEntryRepository()
    const handler = new SaveHeartReadingHandler(repo)
    for (const r of [20, 30, 40, 50, 60]) {
      await handler.execute({ bpm: 65, rmssd: r, quality: 'good' })
    }
    // 22 ms is in this user's bottom tertile -> high, even though 22 > absolute 20.
    const reading = await handler.execute({ bpm: 66, rmssd: 22, quality: 'good' })
    expect(reading.stressBand).toBe('high')
  })

  it('rejects an implausible bpm', async () => {
    const repo = new InMemoryEntryRepository()
    await expect(
      new SaveHeartReadingHandler(repo).execute({ bpm: 5, quality: 'good' }),
    ).rejects.toBeTruthy()
  })
})

describe('SaveMotionReadingHandler', () => {
  it('stores a breathing reading with breaths/min only (no faked heart rate)', async () => {
    const repo = new InMemoryEntryRepository()
    const reading = await new SaveMotionReadingHandler(repo).execute({
      breathsPerMin: 12,
      bcgBpm: null,
      quality: 0.7,
    })
    expect(reading.breathsPerMin).toBe(12)
    expect(reading.bcgBpm).toBeNull()
    expect((await repo.listMotionReadings())[0]?.id).toBe(reading.id)
  })

  it('keeps a supplied experimental bcg bpm', async () => {
    const repo = new InMemoryEntryRepository()
    const reading = await new SaveMotionReadingHandler(repo).execute({
      breathsPerMin: 10,
      bcgBpm: 64,
      quality: 0.8,
    })
    expect(reading.bcgBpm).toBe(64)
  })

  it('rejects an implausible breathing rate', async () => {
    const repo = new InMemoryEntryRepository()
    await expect(
      new SaveMotionReadingHandler(repo).execute({ breathsPerMin: 0, quality: 0.5 }),
    ).rejects.toBeTruthy()
  })
})

describe('GetHistoryHandler', () => {
  it('returns every list newest-first and a chronological trend whatever the stored order', async () => {
    const repo = new InMemoryEntryRepository()
    // Stored middle, newest, oldest: neither ascending nor descending.
    const days = ['2026-06-02', '2026-06-03', '2026-06-01']
    const stamp = (day: string): string => `${day}T08:00:00.000Z`
    const submit = new SubmitCheckInHandler(repo)
    for (const day of days) {
      const answers = day === '2026-06-03' ? new Array(10).fill(0) : ANSWERS
      await submit.execute({ answers, now: stamp(day) }) // score 24, or 16 on the 3rd
      await new LogCalmSessionHandler(repo).execute({
        pattern: 'box',
        durationSec: 60,
        now: stamp(day),
      })
      await new SaveHeartReadingHandler(repo).execute({
        bpm: 70,
        rmssd: 45,
        quality: 'good',
        now: stamp(day),
      })
      await new SaveMotionReadingHandler(repo).execute({
        breathsPerMin: 12,
        bcgBpm: 62,
        quality: 0.7,
        now: stamp(day),
      })
    }

    const history = await new GetHistoryHandler(repo).execute()

    const newestFirst = ['2026-06-03', '2026-06-02', '2026-06-01'].map(stamp)
    expect(history.checkIns.map((c) => c.createdAt)).toEqual(newestFirst)
    expect(history.sessions.map((c) => c.createdAt)).toEqual(newestFirst)
    expect(history.readings.map((c) => c.createdAt)).toEqual(newestFirst)
    expect(history.motionReadings.map((c) => c.createdAt)).toEqual(newestFirst)
    // Trend is oldest -> newest, one point per check-in, with the date only.
    expect(history.trend).toEqual([
      { date: '2026-06-01', score: 24 },
      { date: '2026-06-02', score: 24 },
      { date: '2026-06-03', score: 16 },
    ])
  })

  it('returns empty structures when nothing is stored', async () => {
    const history = await new GetHistoryHandler(new InMemoryEntryRepository()).execute()
    expect(history).toEqual({
      checkIns: [],
      sessions: [],
      readings: [],
      motionReadings: [],
      trend: [],
    })
  })
})

describe('DeleteAllDataHandler', () => {
  it('wipes everything', async () => {
    const repo = new InMemoryEntryRepository()
    await new SubmitCheckInHandler(repo).execute({ answers: ANSWERS, journalText: 'note' })
    await new LogCalmSessionHandler(repo).execute({ pattern: 'box', durationSec: 60 })
    await new SaveHeartReadingHandler(repo).execute({ bpm: 70, rmssd: 40, quality: 'good' })
    await new SaveMotionReadingHandler(repo).execute({ breathsPerMin: 12, quality: 0.6 })

    await new DeleteAllDataHandler(repo).execute()

    expect(await repo.listCheckIns()).toEqual([])
    expect(await repo.listJournal()).toEqual([])
    expect(await repo.listSessions()).toEqual([])
    expect(await repo.listReadings()).toEqual([])
    expect(await repo.listMotionReadings()).toEqual([])
  })
})
