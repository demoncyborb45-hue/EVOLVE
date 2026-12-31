import assert from 'node:assert/strict'
import test from 'node:test'

import {
  createScoringService,
  DEFAULT_SCORING_CONFIG,
  MAX_RECALCULATION_DAYS,
  ScoringSourceError,
  ScoringStorageError,
  ScoringValidationError,
} from '../src/features/scoring/index.js'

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

function task(id, date, completed, options = {}) {
  return {
    id,
    dueDate: date,
    createdAt: timestamp(options.createdDate ?? date),
    completed,
    completedAt: completed
      ? timestamp(options.completedDate ?? date, options.completedTime ?? '13:00:00')
      : null,
  }
}

function focusSession(id, date, actualDurationMs, options = {}) {
  return {
    id,
    phase: options.phase ?? 'focus',
    startedAtWallMs: timestamp(date, '09:00:00'),
    completedAtWallMs: timestamp(options.completedDate ?? date, '10:00:00'),
    durationMs: options.durationMs ?? Math.max(25 * 60 * 1000, actualDurationMs),
    actualDurationMs,
    ...(options.status === undefined ? {} : { status: options.status }),
  }
}

function goal(id, date, progress, targetValue = 10, options = {}) {
  return {
    id,
    startDate: options.startDate ?? `${date.slice(0, 7)}-01`,
    endDate: options.endDate ?? `${date.slice(0, 7)}-28`,
    createdAt: timestamp(options.createdDate ?? `${date.slice(0, 7)}-01`),
    targetValue,
    progress,
  }
}

function createHarness({
  date = '2026-01-15',
  tasks = [],
  focusSessions = [],
  goals = [],
  consistency = false,
  providers = {},
  config,
  timeZone = 'UTC',
  storage,
} = {}) {
  let now = timestamp(date)
  const memoryStorage = storage ?? new MemoryStorage()
  const sourceProviders = {
    tasks: () => tasks,
    focusSessions: () => focusSessions,
    goals: () => goals,
    consistency: () => consistency,
    ...providers,
  }
  const service = createScoringService({
    storage: memoryStorage,
    clock: () => now,
    timeZone,
    sourceProviders,
    config,
  })
  return {
    service,
    storage: memoryStorage,
    setTime(value) {
      now = value
    },
  }
}

test('exposes the default weights and calculates each component transparently', () => {
  const date = '2026-01-15'
  const { service } = createHarness({
    date,
    tasks: [
      task('task-done', date, true),
      task('task-open', date, false),
    ],
    focusSessions: [focusSession('session-1', date, 45 * 60 * 1000)],
    goals: [goal('goal-1', date, 5)],
    consistency: { active: true, currentStreak: 90 },
  })

  assert.deepEqual(DEFAULT_SCORING_CONFIG.weights, {
    tasks: 40,
    focusSessions: 30,
    monthlyGoals: 20,
    consistency: 10,
  })
  const score = service.calculateDailyScore(date)
  assert.deepEqual(
    Object.fromEntries(
      Object.entries(score.components).map(([name, value]) => [name, value.points]),
    ),
    { tasks: 20, focusSessions: 15, monthlyGoals: 2, consistency: 10 },
  )
  assert.equal(score.score, 47)
  assert.equal(score.percentage, 47)
  assert.equal(score.maxScore, 100)
  assert.deepEqual(score.missingData, [])
})

test('supports custom weights and configurable focus and goal targets', () => {
  const date = '2026-01-15'
  const { service } = createHarness({
    date,
    tasks: [task('task-1', date, true)],
    focusSessions: [focusSession('session-1', date, 10 * 60 * 1000)],
    goals: [goal('goal-1', date, 5)],
    consistency: true,
    config: {
      weights: {
        tasks: 20,
        focusSessions: 40,
        monthlyGoals: 30,
        consistency: 10,
      },
      focusTargetMs: 20 * 60 * 1000,
      maxTasksPerDay: 3,
      maxGoalsPerMonth: 2,
    },
  })
  const score = service.calculateDailyScore(date)

  assert.deepEqual(score.config.weights, {
    tasks: 20,
    focusSessions: 40,
    monthlyGoals: 30,
    consistency: 10,
  })
  assert.equal(score.components.tasks.points, 20)
  assert.equal(score.components.focusSessions.points, 20)
  assert.equal(score.components.monthlyGoals.points, 7.5)
  assert.equal(score.score, 57.5)
})

test('caps task count, focus duration, goal count, and all component points', () => {
  const date = '2026-01-15'
  const { service } = createHarness({
    date,
    tasks: [
      task('task-1', date, true),
      task('task-2', date, true),
      task('task-3', date, false),
    ],
    focusSessions: [
      focusSession('session-1', date, 90 * 60 * 1000),
      focusSession('session-2', date, 90 * 60 * 1000),
    ],
    goals: [
      goal('goal-1', date, 10),
      goal('goal-2', date, 10),
      goal('goal-3', date, 10),
    ],
    consistency: true,
    config: { maxTasksPerDay: 2, maxGoalsPerMonth: 2 },
  })
  const score = service.calculateDailyScore(date)

  assert.equal(score.components.tasks.details.dueTaskCount, 3)
  assert.equal(score.components.tasks.details.scoredTaskCount, 2)
  assert.equal(score.components.tasks.points, 40)
  assert.equal(score.components.focusSessions.points, 30)
  assert.equal(score.components.monthlyGoals.details.scoredGoalCount, 2)
  assert.equal(score.components.monthlyGoals.points, 20)
  assert.equal(score.components.consistency.points, 10)
  assert.equal(score.score, 100)
})

test('fractional scoring weights cap rounded points and remain valid in persisted history', () => {
  const date = '2026-01-15'
  const cases = [
    { taskWeight: 0.009, completedTaskCount: 1, expectedPoints: 0.009 },
    { taskWeight: 0.015, completedTaskCount: 1, expectedPoints: 0.01, dueTaskCount: 2 },
    { taskWeight: 0.005, completedTaskCount: 1, expectedPoints: 0.005 },
  ]

  for (const [index, scenario] of cases.entries()) {
    const tasks = [
      ...Array.from({ length: scenario.completedTaskCount }, (_, taskIndex) =>
        task(`task-complete-${index}-${taskIndex}`, date, true),
      ),
      ...Array.from(
        { length: (scenario.dueTaskCount ?? scenario.completedTaskCount) - scenario.completedTaskCount },
        (_, taskIndex) => task(`task-open-${index}-${taskIndex}`, date, false),
      ),
    ]
    const config = {
      weights: {
        tasks: scenario.taskWeight,
        focusSessions: 100 - scenario.taskWeight,
        monthlyGoals: 0,
        consistency: 0,
      },
    }
    const storage = new MemoryStorage()
    const { service } = createHarness({ date, tasks, config, storage })
    const score = service.calculateDailyScore(date)
    const taskComponent = score.components.tasks

    assert.equal(taskComponent.points, scenario.expectedPoints)
    assert.ok(taskComponent.points <= taskComponent.maxPoints)
    assert.equal(taskComponent.maxPoints, scenario.taskWeight)
    assert.equal(
      createHarness({ date, tasks, config, storage }).service.getDailyScore(date)
        .components.tasks.points,
      scenario.expectedPoints,
    )
  }
})

test('does not award free task points on a day with no due tasks', () => {
  const date = '2026-01-15'
  const { service } = createHarness({
    date,
    tasks: [task('task-another-day', '2026-01-14', true)],
  })
  const score = service.calculateDailyScore(date)

  assert.equal(score.components.tasks.points, 0)
  assert.equal(score.components.tasks.available, true)
  assert.equal(score.components.tasks.details.noTasksDue, true)
  assert.equal(score.score, 0)

  const dueButIncomplete = createHarness({
    date,
    tasks: [task('created-not-completed', date, false)],
  }).service.calculateDailyScore(date)
  assert.equal(dueButIncomplete.components.tasks.details.completedTaskCount, 0)
  assert.equal(dueButIncomplete.components.tasks.points, 0)
})

test('marks missing providers explicitly and does not renormalize the score', () => {
  const service = createScoringService({
    storage: new MemoryStorage(),
    clock: () => timestamp('2026-01-15'),
    timeZone: 'UTC',
  })
  const score = service.calculateDailyScore('2026-01-15')

  assert.equal(score.score, 0)
  assert.equal(score.maxScore, 100)
  assert.equal(score.components.tasks.available, false)
  assert.deepEqual(score.missingData, [
    'tasks',
    'focusSessions',
    'monthlyGoals',
    'consistency',
  ])
})

test('deduplicates task, focus-session, and goal records', () => {
  const date = '2026-01-15'
  const completedTask = task('task-1', date, true)
  const session = focusSession('session-1', date, 45 * 60 * 1000)
  const monthlyGoal = goal('goal-1', date, 5)
  const { service } = createHarness({
    date,
    tasks: [completedTask, { ...completedTask }],
    focusSessions: [session, { ...session }],
    goals: [monthlyGoal, { ...monthlyGoal }],
    consistency: false,
  })

  const score = service.calculateDailyScore(date)
  assert.equal(score.components.tasks.details.dueTaskCount, 1)
  assert.equal(score.components.tasks.details.completedTaskCount, 1)
  assert.equal(score.components.focusSessions.details.completedSessionCount, 1)
  assert.equal(score.components.monthlyGoals.details.scoredGoalCount, 1)
  assert.equal(score.score, 57)
})

test('ignores incomplete focus sessions and sessions completed on another date', () => {
  const date = '2026-01-15'
  const { service } = createHarness({
    date,
    focusSessions: [
      focusSession('completed', date, 30 * 60 * 1000),
      focusSession('running', date, 90 * 60 * 1000, { status: 'running' }),
      focusSession('completed-later', date, 90 * 60 * 1000, {
        completedDate: '2026-01-16',
      }),
    ],
  })
  const score = service.calculateDailyScore(date)

  assert.equal(score.components.focusSessions.details.completedSessionCount, 1)
  assert.equal(score.components.focusSessions.details.creditedDurationMs, 30 * 60 * 1000)
  assert.equal(score.components.focusSessions.points, 10)
})

test('uses active-day status for fixed consistency points, not streak length', () => {
  const date = '2026-01-15'
  const active = createHarness({
    date,
    consistency: { active: true, streakLength: 1 },
  }).service.calculateDailyScore(date)
  const alsoActive = createHarness({
    date,
    consistency: { active: true, streakLength: 300 },
  }).service.calculateDailyScore(date)
  const inactive = createHarness({ date, consistency: false }).service.calculateDailyScore(date)

  assert.equal(active.components.consistency.points, 10)
  assert.equal(alsoActive.components.consistency.points, 10)
  assert.equal(inactive.components.consistency.points, 0)
})

test('excludes goals created on the scoring date and caps the eligible goal set', () => {
  const date = '2026-01-15'
  const goals = [
    goal('older-1', date, 10, 10, { createdDate: '2026-01-01' }),
    goal('older-2', date, 5, 10, { createdDate: '2026-01-02' }),
    goal('new-same-day', date, 10, 10, { createdDate: date }),
  ]
  const { service } = createHarness({
    date,
    goals,
    config: { maxGoalsPerMonth: 1 },
  })
  const score = service.calculateDailyScore(date)

  assert.equal(score.components.monthlyGoals.details.eligibleGoalCount, 2)
  assert.equal(score.components.monthlyGoals.details.scoredGoalCount, 1)
  assert.equal(score.components.monthlyGoals.points, 20)
})

test('validates custom weights, targets, caps, and duplicate IDs', () => {
  assert.throws(() => createScoringService(null), ScoringValidationError)
  assert.throws(
    () => createScoringService({ storage: new MemoryStorage(), unexpected: true }),
    ScoringValidationError,
  )
  assert.throws(
    () => createScoringService({
      storage: new MemoryStorage(),
      config: { weights: { tasks: 50 } },
    }),
    ScoringValidationError,
  )
  assert.throws(
    () => createScoringService({
      storage: new MemoryStorage(),
      config: { focusTargetMs: 0 },
    }),
    ScoringValidationError,
  )
  assert.throws(
    () => createScoringService({
      storage: new MemoryStorage(),
      config: { maxTasksPerDay: 0 },
    }),
    ScoringValidationError,
  )

  const date = '2026-01-15'
  const duplicateTasks = [task('same', date, true), task('same', date, false)]
  const { service } = createHarness({ date, tasks: duplicateTasks })
  assert.throws(() => service.calculateDailyScore(date), ScoringValidationError)

  const mutableProviders = { tasks: () => [] }
  const stableProvidersService = createScoringService({
    storage: new MemoryStorage(),
    sourceProviders: mutableProviders,
    timeZone: 'UTC',
  })
  mutableProviders.tasks = () => [task('late-provider-change', date, true)]
  assert.equal(
    stableProvidersService.calculateDailyScore(date).components.tasks.details.dueTaskCount,
    0,
  )
})

test('rejects invalid source values and propagates provider failures explicitly', () => {
  const date = '2026-01-15'
  const invalidProviders = createHarness({
    date,
    focusSessions: [
      focusSession('bad-duration', date, 30 * 60 * 1000, {
        durationMs: 10 * 60 * 1000,
      }),
    ],
  }).service
  assert.throws(() => invalidProviders.calculateDailyScore(date), ScoringValidationError)

  const failingProvider = createScoringService({
    storage: new MemoryStorage(),
    timeZone: 'UTC',
    sourceProviders: {
      tasks: () => {
        throw new Error('offline')
      },
    },
  })
  assert.throws(() => failingProvider.calculateDailyScore(date), ScoringSourceError)
})

test('rejects invalid dates, time zones, timestamps, and provider contracts', () => {
  assert.throws(
    () => createScoringService({
      storage: new MemoryStorage(),
      timeZone: 'Mars/Olympus',
    }),
    ScoringValidationError,
  )
  assert.throws(
    () => createScoringService({
      storage: new MemoryStorage(),
      sourceProviders: { tasks: [] },
    }),
    ScoringValidationError,
  )
  const { service } = createHarness()
  assert.throws(() => service.calculateDailyScore('2026-02-30'), ScoringValidationError)
  assert.throws(() => service.getDailyScore('not-a-date'), ScoringValidationError)
  assert.throws(
    () => service.recalculateScores({ startDate: '2026-01-02', endDate: '2026-01-01' }),
    ScoringValidationError,
  )
  assert.throws(
    () => service.recalculateScores({ startDate: '2026-01-01', endDate: '2026-01-02', extra: true }),
    ScoringValidationError,
  )
})

test('calculates tasks by selected-day due date and timezone-adjusted completion date', () => {
  const { service } = createHarness({
    date: '2026-01-01',
    timeZone: 'America/Los_Angeles',
    tasks: [
      task('due-jan1', '2026-01-01', true, {
        createdDate: '2025-12-31',
        completedDate: '2026-01-01',
        completedTime: '01:00:00',
      }),
      task('completed-next-day', '2026-01-01', true, {
        completedDate: '2026-01-02',
      }),
      task('created-later', '2026-01-01', true, {
        createdDate: '2026-01-02',
        completedDate: '2026-01-02',
      }),
    ],
  })
  const score = service.calculateDailyScore('2026-01-01')

  assert.equal(score.components.tasks.details.dueTaskCount, 2)
  assert.equal(score.components.tasks.details.completedTaskCount, 1)
  assert.equal(score.components.tasks.points, 20)
})

test('normalizes focus completion boundaries in the configured timezone', () => {
  const instant = timestamp('2026-01-01', '00:30:00')
  const session = {
    id: 'session-1',
    phase: 'focus',
    startedAtWallMs: Date.parse('2025-12-31T23:00:00.000Z'),
    completedAtWallMs: instant,
    durationMs: 90 * 60 * 1000,
    actualDurationMs: 90 * 60 * 1000,
  }
  const { service } = createHarness({
    date: '2026-01-01',
    timeZone: 'Asia/Tokyo',
    focusSessions: [session],
  })

  assert.equal(service.calculateDailyScore('2026-01-01').components.focusSessions.points, 30)
})

test('scores events on the correct local dates across the daylight-saving jump', () => {
  const preJump = {
    id: 'pre-jump',
    phase: 'focus',
    startedAtWallMs: Date.parse('2024-03-10T03:45:00.000Z'),
    completedAtWallMs: Date.parse('2024-03-10T04:30:00.000Z'),
    durationMs: 30 * 60 * 1000,
    actualDurationMs: 30 * 60 * 1000,
  }
  const postJump = {
    id: 'post-jump',
    phase: 'focus',
    startedAtWallMs: Date.parse('2024-03-10T06:45:00.000Z'),
    completedAtWallMs: Date.parse('2024-03-10T07:30:00.000Z'),
    durationMs: 30 * 60 * 1000,
    actualDurationMs: 30 * 60 * 1000,
  }
  const { service } = createHarness({
    date: '2024-03-10',
    timeZone: 'America/New_York',
    focusSessions: [preJump, postJump],
    config: { focusTargetMs: 30 * 60 * 1000 },
  })

  assert.equal(
    service.calculateDailyScore('2024-03-09').components.focusSessions.points,
    30,
  )
  assert.equal(
    service.calculateDailyScore('2024-03-10').components.focusSessions.points,
    30,
  )
})

test('recalculates across leap-day and year boundaries in calendar order', () => {
  const service = createScoringService({
    storage: new MemoryStorage(),
    timeZone: 'UTC',
    sourceProviders: {
      tasks: () => [],
      focusSessions: () => [],
      goals: () => [],
      consistency: () => false,
    },
  })

  const leapRange = service.recalculateScores({
    startDate: '2024-02-28',
    endDate: '2024-03-01',
  })
  assert.deepEqual(leapRange.map(({ date }) => date), [
    '2024-02-28',
    '2024-02-29',
    '2024-03-01',
  ])
  const yearRange = service.recalculateScores({
    startDate: '2025-12-31',
    endDate: '2026-01-01',
  })
  assert.deepEqual(yearRange.map(({ date }) => date), [
    '2025-12-31',
    '2026-01-01',
  ])
})

test('persists historical scores and recalculates them after source changes', () => {
  const date = '2026-01-15'
  const tasks = [task('task-1', date, false)]
  const { service } = createHarness({ date, tasks })

  const initial = service.calculateDailyScore(date)
  assert.equal(initial.score, 0)
  assert.equal(service.getDailyScore(date).score, 0)

  tasks[0] = task('task-1', date, true)
  const recalculated = service.recalculateDailyScore(date)
  assert.equal(recalculated.components.tasks.points, 40)
  assert.equal(service.getScoreHistory({ startDate: date, endDate: date })[0].score, 40)
  assert.equal(service.getScoreHistory().length, 1)
})

test('recalculates a date range atomically and persists scores across service instances', () => {
  const storage = new MemoryStorage()
  const activeDate = '2026-01-02'
  const first = createScoringService({
    storage,
    timeZone: 'UTC',
    clock: () => timestamp(activeDate),
    sourceProviders: {
      tasks: ({ date }) => [task(`task-${date}`, date, date === activeDate)],
      focusSessions: () => [],
      goals: () => [],
      consistency: ({ date }) => date === activeDate,
    },
  })
  const scores = first.recalculateScores({
    startDate: '2026-01-01',
    endDate: '2026-01-03',
  })
  assert.equal(scores.length, 3)
  assert.deepEqual(scores.map(({ date }) => date), [
    '2026-01-01',
    '2026-01-02',
    '2026-01-03',
  ])

  const restored = createScoringService({ storage, timeZone: 'UTC' })
  assert.equal(restored.getScoreHistory().length, 3)
  assert.equal(restored.getDailyScore(activeDate).score, 50)
  assert.throws(
    () => restored.recalculateScores({
      startDate: '2010-01-01',
      endDate: '2025-01-01',
    }),
    ScoringValidationError,
  )
  assert.equal(MAX_RECALCULATION_DAYS, 3660)
})

test('leaves malformed and semantically invalid score storage untouched', () => {
  const storage = new MemoryStorage()
  storage.setRaw('evolve.scoring.v1', '{bad json')
  assert.throws(() => createScoringService({ storage }), ScoringStorageError)
  assert.equal(storage.getItem('evolve.scoring.v1'), '{bad json')

  const service = createScoringService({
    storage: new MemoryStorage(),
    timeZone: 'UTC',
    sourceProviders: {
      tasks: () => [],
      focusSessions: () => [],
      goals: () => [],
      consistency: () => false,
    },
  })
  const invalidScore = {
    ...service.calculateDailyScore('2026-01-01'),
    score: 10,
    percentage: 10,
  }
  const corrupted = JSON.stringify({ schemaVersion: 1, scores: [invalidScore] })
  storage.setRaw('evolve.scoring.v1', corrupted)
  assert.throws(() => createScoringService({ storage }), ScoringStorageError)
  assert.equal(storage.getItem('evolve.scoring.v1'), corrupted)
})

test('surfaces storage failures without returning an unpersisted success', () => {
  const failingRead = new MemoryStorage()
  failingRead.failReads = true
  assert.throws(() => createScoringService({ storage: failingRead }), ScoringStorageError)

  const storage = new MemoryStorage()
  const { service } = createHarness({ storage })
  storage.failWrites = true
  assert.throws(() => service.calculateDailyScore('2026-01-15'), ScoringStorageError)
  storage.failWrites = false
  assert.equal(service.getDailyScore('2026-01-15'), null)
})
