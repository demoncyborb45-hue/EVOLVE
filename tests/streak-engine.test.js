import assert from 'node:assert/strict'
import test from 'node:test'

import {
  createStreakService,
  DEFAULT_ACTIVITY_SOURCES,
  StreakIdentifierError,
  StreakServiceDisposedError,
  StreakStorageError,
  StreakValidationError,
} from '../src/features/streaks/index.js'

class MemoryStorage {
  #values = new Map()
  writes = 0
  failReads = false
  failWrites = false

  getItem(key) {
    if (this.failReads) {
      throw new Error('read failed')
    }
    return this.#values.get(key) ?? null
  }

  setItem(key, value) {
    if (this.failWrites) {
      throw new Error('write failed')
    }
    this.writes += 1
    this.#values.set(key, value)
  }

  setRaw(key, value) {
    this.#values.set(key, value)
  }
}

function timestamp(date, time = '12:00:00') {
  return Date.parse(`${date}T${time}.000Z`)
}

function createHarness({
  ids = ['activity-1'],
  now = timestamp('2026-01-03'),
  timeZone = 'UTC',
  additionalActivitySources,
  storage,
} = {}) {
  let currentTime = now
  let nextId = 0
  const memoryStorage = storage ?? new MemoryStorage()
  const service = createStreakService({
    storage: memoryStorage,
    clock: () => currentTime,
    timeZone,
    additionalActivitySources,
    idFactory: () => ids[nextId++] ?? `activity-${nextId}`,
    onListenerError: (error) => {
      throw error
    },
  })

  return {
    service,
    storage: memoryStorage,
    setTime(value) {
      currentTime = value
    },
  }
}

function record(service, sourceId, timestampMs, sourceType = 'task.completed') {
  return service.recordActivity({
    sourceType,
    sourceId,
    timestamp: timestampMs,
  })
}

test('records the first active day and reports a one-day current and longest streak', () => {
  const today = timestamp('2026-01-03')
  const { service } = createHarness({ now: today })
  record(service, 'task-1', today)

  assert.deepEqual(service.getStreakSummary(), {
    todayDate: '2026-01-03',
    todayActive: true,
    yesterdayActive: false,
    currentStreak: 1,
    longestStreak: 1,
    totalActiveDays: 1,
    previousActiveDay: null,
    streakHistory: [{ startDate: '2026-01-03', endDate: '2026-01-03', length: 1 }],
  })
  assert.equal(service.getCurrentStreak(), 1)
  assert.equal(service.getLongestStreak(), 1)
  assert.equal(service.getTotalActiveDays(), 1)
  assert.equal(service.getTodayActivityStatus().active, true)
})

test('counts consecutive calendar dates and tracks the longest run', () => {
  const { service } = createHarness({ now: timestamp('2026-01-04') })
  record(service, 'one', timestamp('2026-01-01'))
  record(service, 'two', timestamp('2026-01-02'))
  record(service, 'three', timestamp('2026-01-03'))
  record(service, 'five', timestamp('2026-01-05'))

  const summary = service.getStreakSummary()
  assert.equal(summary.todayActive, false)
  assert.equal(summary.yesterdayActive, true)
  assert.equal(summary.currentStreak, 3)
  assert.equal(summary.longestStreak, 3)
  assert.equal(summary.totalActiveDays, 4)
  assert.equal(summary.previousActiveDay, '2026-01-03')
  assert.deepEqual(summary.streakHistory, [
    { startDate: '2026-01-01', endDate: '2026-01-03', length: 3 },
    { startDate: '2026-01-05', endDate: '2026-01-05', length: 1 },
  ])
})

test('breaks a streak at a missing date and retains only a run ending yesterday', () => {
  const { service, setTime } = createHarness({ now: timestamp('2026-01-04') })
  record(service, 'jan-1', timestamp('2026-01-01'))
  record(service, 'jan-3', timestamp('2026-01-03'))

  let summary = service.getStreakSummary()
  assert.equal(summary.currentStreak, 1)
  assert.equal(summary.longestStreak, 1)
  assert.equal(summary.previousActiveDay, '2026-01-03')

  setTime(timestamp('2026-01-05'))
  summary = service.getStreakSummary()
  assert.equal(summary.todayActive, false)
  assert.equal(summary.yesterdayActive, false)
  assert.equal(summary.currentStreak, 0)
  assert.equal(summary.longestStreak, 1)
  assert.equal(summary.previousActiveDay, '2026-01-03')
})

test('a streak starts at one when today is active after a gap', () => {
  const { service } = createHarness({ now: timestamp('2026-01-05') })
  record(service, 'jan-1', timestamp('2026-01-01'))
  record(service, 'jan-5', timestamp('2026-01-05'))
  assert.equal(service.getStreakSummary().currentStreak, 1)
})

test('multiple activities on one day count as one active day', () => {
  const day = timestamp('2026-01-03')
  const { service } = createHarness({ now: day, ids: ['activity-a', 'activity-b'] })
  record(service, 'task-1', day, 'task.completed')
  record(service, 'session-1', day + 1_000, 'focusSession.completed')

  const summary = service.getStreakSummary()
  assert.equal(summary.totalActiveDays, 1)
  assert.equal(summary.currentStreak, 1)
  assert.equal(service.getDailyActivityStatus('2026-01-03').activityCount, 2)
})

test('deduplicates source events and does not write or emit for duplicates', () => {
  const day = timestamp('2026-01-03')
  const { service, storage } = createHarness({ now: day, ids: ['activity-first'] })
  const events = []
  service.subscribe((event) => events.push(event))

  const first = record(service, 'task-1', day)
  const writesAfterFirst = storage.writes
  const eventCountAfterFirst = events.length
  const duplicate = record(service, 'task-1', day + 10_000)

  assert.equal(first.inserted, true)
  assert.equal(duplicate.inserted, false)
  assert.equal(duplicate.activity.id, first.activity.id)
  assert.equal(duplicate.activity.timestamp, day)
  assert.equal(storage.writes, writesAfterFirst)
  assert.equal(events.length, eventCountAfterFirst)
  assert.equal(service.getTotalActiveDays(), 1)
})

test('supports additional qualifying activity sources without accepting unconfigured ones', () => {
  const { service } = createHarness({
    additionalActivitySources: ['journal.entry.completed'],
  })
  assert.deepEqual(DEFAULT_ACTIVITY_SOURCES, [
    'task.completed',
    'focusSession.completed',
    'goal.progress',
  ])
  assert.equal(
    record(service, 'journal-event-1', timestamp('2026-01-03'), 'journal.entry.completed')
      .inserted,
    true,
  )
  assert.throws(
    () => record(service, 'timer-start-1', timestamp('2026-01-03'), 'timer.started'),
    StreakValidationError,
  )
  assert.throws(
    () => createStreakService({
      storage: new MemoryStorage(),
      additionalActivitySources: ['goal.progress'],
    }),
    StreakValidationError,
  )
})

test('normalizes calendar dates using the configured time zone', () => {
  const instant = timestamp('2026-01-01', '00:30:00')
  const newYork = createHarness({ now: instant, timeZone: 'America/New_York' }).service
  const tokyo = createHarness({ now: instant, timeZone: 'Asia/Tokyo' }).service

  record(newYork, 'new-york-event', instant)
  record(tokyo, 'tokyo-event', instant)

  assert.equal(newYork.getTimeZone(), 'America/New_York')
  assert.equal(newYork.getTodayActivityStatus().date, '2025-12-31')
  assert.equal(tokyo.getTodayActivityStatus().date, '2026-01-01')
})

test('calculates consecutive days across daylight-saving transitions', () => {
  const springDates = [
    Date.parse('2024-03-10T04:30:00.000Z'), // Mar 9, 23:30 in New York
    Date.parse('2024-03-10T07:30:00.000Z'), // Mar 10, 03:30 after the jump
    Date.parse('2024-03-11T04:30:00.000Z'), // Mar 11, 00:30
  ]
  const { service } = createHarness({
    now: Date.parse('2024-03-11T05:00:00.000Z'),
    timeZone: 'America/New_York',
    ids: ['activity-1', 'activity-2', 'activity-3'],
  })
  springDates.forEach((instant, index) => record(service, `spring-${index}`, instant))

  assert.deepEqual(service.getActiveDaysForMonth('2024-03'), [
    '2024-03-09',
    '2024-03-10',
    '2024-03-11',
  ])
  assert.equal(service.getCurrentStreak(), 3)
})

test('repeated local times during the fall clock change remain one calendar day', () => {
  const { service } = createHarness({
    now: Date.parse('2024-11-04T12:00:00.000Z'),
    timeZone: 'America/New_York',
    ids: ['activity-1', 'activity-2', 'activity-3'],
  })
  record(service, 'before-fallback', Date.parse('2024-11-03T05:30:00.000Z'))
  record(service, 'after-fallback', Date.parse('2024-11-03T06:30:00.000Z'))
  record(service, 'next-day', Date.parse('2024-11-04T06:00:00.000Z'))

  assert.equal(service.getDailyActivityStatus('2024-11-03').activityCount, 2)
  assert.deepEqual(service.getActiveDaysForMonth('2024-11'), [
    '2024-11-03',
    '2024-11-04',
  ])
  assert.equal(service.getCurrentStreak(), 2)
})

test('handles leap day and month/year boundaries in streak arithmetic', () => {
  const leap = createHarness({
    now: timestamp('2024-03-01'),
    ids: ['activity-1', 'activity-2', 'activity-3'],
  }).service
  record(leap, 'feb-28', timestamp('2024-02-28'))
  record(leap, 'feb-29', timestamp('2024-02-29'))
  record(leap, 'mar-1', timestamp('2024-03-01'))
  assert.equal(leap.getCurrentStreak(), 3)
  assert.equal(leap.getCalendarSummary('2024-02').length, 29)
  assert.equal(leap.getDailyActivityStatus('2024-02-29').active, true)

  const yearEnd = createHarness({
    now: timestamp('2026-01-01'),
    ids: ['activity-1', 'activity-2'],
  }).service
  record(yearEnd, 'dec-31', timestamp('2025-12-31'))
  record(yearEnd, 'jan-1', timestamp('2026-01-01'))
  assert.equal(yearEnd.getCurrentStreak(), 2)
})

test('retrieves activity history, monthly active days, and calendar summaries', () => {
  const { service } = createHarness({ ids: ['activity-1', 'activity-2', 'activity-3'] })
  record(service, 'task-1', timestamp('2026-01-01'), 'task.completed')
  record(service, 'session-1', timestamp('2026-01-02'), 'focusSession.completed')
  record(service, 'goal-update-1', timestamp('2026-01-02'), 'goal.progress')
  record(service, 'task-2', timestamp('2026-02-01'), 'task.completed')

  const january = service.getActivityHistory({
    startDate: '2026-01-01',
    endDate: '2026-01-31',
  })
  assert.equal(january.length, 3)
  assert.deepEqual(
    service.getActivityHistory({
      startDate: '2026-01-01',
      endDate: '2026-01-31',
      sourceType: 'goal.progress',
    }).map(({ sourceId }) => sourceId),
    ['goal-update-1'],
  )
  assert.deepEqual(service.getActiveDaysForMonth('2026-01'), [
    '2026-01-01',
    '2026-01-02',
  ])
  const calendar = service.getCalendarSummary('2026-01')
  assert.equal(calendar.length, 31)
  assert.equal(calendar[0].activityCount, 1)
  assert.equal(calendar[1].activityCount, 2)
  assert.equal(calendar[2].active, false)
})

test('persists and recovers activity records with date derivation', () => {
  const storage = new MemoryStorage()
  const first = createStreakService({
    storage,
    clock: () => timestamp('2026-01-03'),
    timeZone: 'UTC',
    idFactory: () => 'activity-saved',
  })
  record(first, 'task-saved', timestamp('2026-01-02'))

  const restored = createStreakService({
    storage,
    clock: () => timestamp('2026-01-03'),
    timeZone: 'UTC',
    idFactory: () => 'activity-new',
  })
  assert.equal(restored.getActivityHistory({
    startDate: '2026-01-02',
    endDate: '2026-01-02',
  })[0].id, 'activity-saved')
  assert.equal(restored.getStreakSummary().currentStreak, 1)
})

test('leaves malformed or semantically invalid persisted activity untouched', () => {
  const storage = new MemoryStorage()
  storage.setRaw('evolve.streaks.v1', '{invalid')
  assert.throws(() => createStreakService({ storage }), StreakStorageError)
  assert.equal(storage.getItem('evolve.streaks.v1'), '{invalid')

  const activity = {
    id: 'activity-1',
    sourceType: 'task.completed',
    sourceId: 'task-1',
    timestamp: timestamp('2026-01-01'),
  }
  const duplicateSourceData = JSON.stringify({
    schemaVersion: 1,
    activities: [
      activity,
      { ...activity, id: 'activity-2', timestamp: timestamp('2026-01-02') },
    ],
  })
  storage.setRaw('evolve.streaks.v1', duplicateSourceData)
  assert.throws(() => createStreakService({ storage }), StreakStorageError)
  assert.equal(storage.getItem('evolve.streaks.v1'), duplicateSourceData)
})

test('surfaces storage failures without applying an unpersisted activity', () => {
  const failingRead = new MemoryStorage()
  failingRead.failReads = true
  assert.throws(() => createStreakService({ storage: failingRead }), StreakStorageError)

  const storage = new MemoryStorage()
  const { service } = createHarness({ storage })
  storage.failWrites = true
  assert.throws(
    () => record(service, 'unpersisted', timestamp('2026-01-03')),
    StreakStorageError,
  )
  storage.failWrites = false
  assert.equal(service.getTotalActiveDays(), 0)
  assert.equal(service.getActivityHistory({
    startDate: '2026-01-01',
    endDate: '2026-01-31',
  }).length, 0)
})

test('rejects invalid time zones, timestamps, activity shapes, and query dates', () => {
  assert.throws(
    () => createStreakService({ storage: new MemoryStorage(), timeZone: 'Mars/Olympus' }),
    StreakValidationError,
  )

  const { service } = createHarness()
  for (const invalidTimestamp of [-1, NaN, 1.5, Infinity, null]) {
    assert.throws(
      () => service.recordActivity({
        sourceType: 'task.completed',
        sourceId: `bad-${String(invalidTimestamp)}`,
        timestamp: invalidTimestamp,
      }),
      StreakValidationError,
    )
  }
  assert.throws(() => service.recordActivity({ sourceType: 'timer.started', sourceId: 't1' }), StreakValidationError)
  assert.throws(() => service.recordActivity({
    sourceType: 'task.completed',
    sourceId: 'task-1',
    unexpected: true,
  }), StreakValidationError)
  assert.throws(() => service.getActivityHistory({
    startDate: '2026-02-30',
    endDate: '2026-03-01',
  }), StreakValidationError)
  assert.throws(() => service.getActivityHistory({
    startDate: '2026-02-02',
    endDate: '2026-02-01',
  }), StreakValidationError)
  assert.throws(() => service.getActiveDaysForMonth('2026-13'), StreakValidationError)
})

test('validates injected clock and unique activity identifiers', () => {
  const invalidClockService = createStreakService({
    storage: new MemoryStorage(),
    clock: () => -1,
    timeZone: 'UTC',
    idFactory: () => 'activity-1',
  })
  assert.throws(
    () => invalidClockService.recordActivity({
      sourceType: 'task.completed',
      sourceId: 'task-1',
    }),
    StreakValidationError,
  )

  const storage = new MemoryStorage()
  const duplicateIdService = createStreakService({
    storage,
    clock: () => timestamp('2026-01-03'),
    timeZone: 'UTC',
    idFactory: () => 'activity-1',
  })
  duplicateIdService.recordActivity({ sourceType: 'task.completed', sourceId: 'task-1' })
  assert.throws(
    () => duplicateIdService.recordActivity({
      sourceType: 'task.completed',
      sourceId: 'task-2',
    }),
    StreakIdentifierError,
  )
  assert.equal(duplicateIdService.getTotalActiveDays(), 1)
})

test('subscribers receive snapshots and inserted activity events, and disposal cleans them up', () => {
  const { service } = createHarness()
  const events = []
  const unsubscribe = service.subscribe((event) => events.push(event))
  record(service, 'task-1', timestamp('2026-01-03'))
  record(service, 'task-1', timestamp('2026-01-03'))

  assert.deepEqual(events.map(({ type }) => type), ['snapshot', 'activityrecorded'])
  assert.equal(events[0].summary.currentStreak, 0)
  assert.equal(events[1].activity.sourceId, 'task-1')
  assert.equal(Object.isFrozen(events[0]), true)

  unsubscribe()
  record(service, 'task-2', timestamp('2026-01-03'))
  assert.equal(events.length, 2)
  service.dispose()
  service.dispose()
  assert.throws(() => service.getStreakSummary(), StreakServiceDisposedError)
  assert.throws(() => service.subscribe(() => {}), StreakServiceDisposedError)
})

test('a throwing fallback logger cannot interrupt activity persistence or later subscribers', () => {
  const { service, storage } = createHarness()
  const originalConsoleError = console.error
  console.error = () => {
    throw new Error('fallback logger failure')
  }

  try {
    service.subscribe(() => {
      throw new Error('subscriber failure')
    })
    const receivedEvents = []
    service.subscribe((event) => receivedEvents.push(event.type))

    record(service, 'task-1', timestamp('2026-01-03'))
    const savedActivities = JSON.parse(storage.getItem('evolve.streaks.v1')).activities

    assert.equal(savedActivities[0].id, 'activity-1')
    assert.equal(savedActivities[0].sourceId, 'task-1')
    assert.deepEqual(receivedEvents, ['snapshot', 'activityrecorded'])
    assert.equal(service.getTotalActiveDays(), 1)
  } finally {
    service.dispose()
    console.error = originalConsoleError
  }
})
