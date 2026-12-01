import { describe, it, expect } from 'vitest'
import { emptyStore, parseEntryStore } from '@/infrastructure/persistence/EntrySnapshotSchema'

describe('parseEntryStore', () => {
  it('reads null and primitives as the empty store', () => {
    for (const raw of [null, undefined, 'text', 42]) {
      expect(parseEntryStore(raw)).toEqual(emptyStore())
    }
  })

  it('reads an object without lists as the empty store', () => {
    expect(parseEntryStore({})).toEqual(emptyStore())
  })

  it('keeps a stored numeric schema version and defaults a missing or non-numeric one', () => {
    expect(parseEntryStore({ _schemaVersion: 2 })._schemaVersion).toBe(2)
    expect(parseEntryStore({ _schemaVersion: '2' })._schemaVersion).toBe(
      emptyStore()._schemaVersion,
    )
    expect(parseEntryStore({})._schemaVersion).toBe(emptyStore()._schemaVersion)
  })

  it('fills the optional fields of old records with null', () => {
    const base = { id: 'x', createdAt: '2026-01-01T00:00:00.000Z' }
    const store = parseEntryStore({
      journal: [{ ...base, text: 'note' }],
      readings: [{ ...base, bpm: 70, quality: 'good' }],
      motionReadings: [{ ...base, breathsPerMin: 12, quality: 0.5 }],
    })
    expect(store.journal[0]?.checkInId).toBeNull()
    expect(store.readings[0]).toMatchObject({ rmssd: null, stressBand: null })
    expect(store.motionReadings[0]?.bcgBpm).toBeNull()
  })
})
