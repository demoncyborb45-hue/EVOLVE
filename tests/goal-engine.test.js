import assert from 'node:assert/strict'
import test from 'node:test'

import {
  calculateCompletionPercentage,
  createGoalService,
  GOALS_STORAGE_KEY,
  GoalIdentifierError,
  GoalNotFoundError,
  GoalServiceDisposedError,
  GoalStorageError,
  GoalValidationError,
} from '../src/features/goals/index.js'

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

function createHarness({
  ids = ['goal-1'],
  initialTime = Date.UTC(2026, 0, 15),
  storage,
} = {}) {
  let time = initialTime
  let nextId = 0
  const memoryStorage = storage ?? new MemoryStorage()
  const service = createGoalService({
    storage: memoryStorage,
    clock: () => time,
    idFactory: () => ids[nextId++] ?? `goal-${nextId}`,
    onListenerError: (error) => {
      throw error
    },
  })

  return {
    service,
    storage: memoryStorage,
    setTime(value) {
      time = value
    },
  }
}

function goalInput(overrides = {}) {
  return {
    title: 'Read books',
    targetValue: 4,
    unit: 'books',
    startDate: '2026-01-01',
    endDate: '2026-01-31',
    ...overrides,
  }
}

test('creates a normalized goal with defaults and a derived percentage', () => {
  const { service } = createHarness()
  const goal = service.createGoal(goalInput({
    title: '  Read books  ',
    category: ' Learning ',
    progress: 1,
  }))

  assert.deepEqual(goal, {
    id: 'goal-1',
    title: 'Read books',
    description: '',
    category: 'Learning',
    targetValue: 4,
    progress: 1,
    unit: 'books',
    startDate: '2026-01-01',
    endDate: '2026-01-31',
    createdAt: Date.UTC(2026, 0, 15),
    updatedAt: Date.UTC(2026, 0, 15),
    completed: false,
    completedAt: null,
    archived: false,
    archivedAt: null,
    completionPercentage: 25,
  })
  assert.equal(Object.isFrozen(goal), true)
  assert.equal(Object.isFrozen(service.getGoals()), true)
  assert.equal(service.getGoal(goal.id).completionPercentage, 25)
})

test('automatically completes a goal created at or above its target and caps progress', () => {
  const { service } = createHarness()
  const goal = service.createGoal(goalInput({ progress: 8 }))

  assert.equal(goal.progress, goal.targetValue)
  assert.equal(goal.completionPercentage, 100)
  assert.equal(goal.completed, true)
  assert.equal(goal.completedAt, goal.createdAt)
})

test('edits goal details and adjusts completion when the target changes', () => {
  const { service, setTime } = createHarness()
  const initial = service.createGoal(goalInput({ progress: 3 }))

  setTime(Date.UTC(2026, 0, 16))
  const completed = service.updateGoal(initial.id, {
    title: 'Read more',
    description: 'A monthly reading target',
    category: 'Growth',
    targetValue: 3,
    unit: 'pages',
    startDate: '2026-01-02',
    endDate: '2026-02-02',
  })
  assert.equal(completed.completed, true)
  assert.equal(completed.progress, 3)
  assert.equal(completed.completedAt, Date.UTC(2026, 0, 16))
  assert.equal(completed.endDate, '2026-02-02')
  assert.equal(completed.category, 'Growth')
  assert.equal(completed.updatedAt, Date.UTC(2026, 0, 16))

  setTime(Date.UTC(2026, 0, 17))
  const pending = service.updateGoal(initial.id, { targetValue: 10 })
  assert.equal(pending.progress, 3)
  assert.equal(pending.completed, false)
  assert.equal(pending.completedAt, null)
})

test('unchanged edits are no-ops and category can be cleared', () => {
  const { service, storage } = createHarness()
  const goal = service.createGoal(goalInput({ category: 'Health' }))
  const writeCount = storage.writes

  assert.deepEqual(service.updateGoal(goal.id, { category: ' Health ' }), goal)
  assert.equal(storage.writes, writeCount)
  assert.equal(service.updateGoal(goal.id, { category: null }).category, null)
})

test('sets, increments, and decrements progress with caps and automatic state changes', () => {
  const { service, setTime } = createHarness()
  const goal = service.createGoal(goalInput({ targetValue: 5 }))

  assert.equal(service.setGoalProgress(goal.id, 2).completionPercentage, 40)
  assert.equal(service.incrementGoalProgress(goal.id, 2).progress, 4)

  setTime(Date.UTC(2026, 0, 16))
  const completed = service.incrementGoalProgress(goal.id, 10)
  assert.equal(completed.progress, 5)
  assert.equal(completed.completed, true)
  assert.equal(completed.completionPercentage, 100)
  assert.equal(completed.completedAt, Date.UTC(2026, 0, 16))

  setTime(Date.UTC(2026, 0, 17))
  const pending = service.decrementGoalProgress(goal.id, 2)
  assert.equal(pending.progress, 3)
  assert.equal(pending.completed, false)
  assert.equal(pending.completedAt, null)

  assert.equal(service.decrementGoalProgress(goal.id, 50).progress, 0)
  assert.equal(service.getGoal(goal.id).completionPercentage, 0)
})

test('setting progress above the target caps it and automatically completes or reopens', () => {
  const { service } = createHarness()
  const goal = service.createGoal(goalInput({ targetValue: 3 }))

  const completed = service.setGoalProgress(goal.id, 12)
  assert.equal(completed.progress, 3)
  assert.equal(completed.completed, true)
  assert.equal(completed.completionPercentage, 100)

  const pending = service.setGoalProgress(goal.id, 1)
  assert.equal(pending.progress, 1)
  assert.equal(pending.completed, false)
  assert.equal(pending.completedAt, null)
})

test('manual completion and reopening use the same progress invariants', () => {
  const { service } = createHarness()
  const goal = service.createGoal(goalInput({ targetValue: 10, progress: 4 }))

  const completed = service.completeGoal(goal.id)
  assert.equal(completed.progress, 10)
  assert.equal(completed.completed, true)
  assert.equal(completed.completionPercentage, 100)

  const reopened = service.reopenGoal(goal.id, 6)
  assert.equal(reopened.progress, 6)
  assert.equal(reopened.completed, false)
  assert.equal(reopened.completedAt, null)
  assert.throws(() => service.reopenGoal(goal.id, 10), GoalValidationError)
  assert.equal(service.reopenGoal(goal.id).progress, 0)
})

test('completion percentage is capped, rounded, and validates its arguments', () => {
  assert.equal(calculateCompletionPercentage(5, 3), 100)
  assert.equal(calculateCompletionPercentage(1, 3), 33.33)
  assert.equal(calculateCompletionPercentage(0, 3), 0)
  assert.throws(() => calculateCompletionPercentage(-1, 3), GoalValidationError)
  assert.throws(() => calculateCompletionPercentage(1, 0), GoalValidationError)
})

test('deletes goals and reports missing or malformed IDs', () => {
  const { service } = createHarness()
  const goal = service.createGoal(goalInput())

  assert.deepEqual(service.deleteGoal(goal.id), goal)
  assert.equal(service.getGoal(goal.id), null)
  assert.deepEqual(service.getGoals(), [])
  assert.throws(() => service.deleteGoal(goal.id), GoalNotFoundError)
  assert.throws(() => service.updateGoal('missing', { title: 'x' }), GoalNotFoundError)
  assert.throws(() => service.getGoal('bad id'), GoalValidationError)
})

test('rejects invalid goal fields, progress values, dates, and unsupported fields', () => {
  const { service } = createHarness()
  const invalidGoals = [
    goalInput({ title: '  ' }),
    goalInput({ targetValue: 0 }),
    goalInput({ targetValue: Infinity }),
    goalInput({ unit: '' }),
    goalInput({ startDate: '2026-02-30' }),
    goalInput({ startDate: '2025-02-29' }),
    goalInput({ startDate: '2026-02-01', endDate: '2026-01-31' }),
    goalInput({ progress: -1 }),
    goalInput({ progress: NaN }),
    goalInput({ completed: true }),
  ]
  for (const input of invalidGoals) {
    assert.throws(() => service.createGoal(input), GoalValidationError)
  }
  assert.throws(() => service.setGoalProgress('goal-1', -1), GoalValidationError)
  assert.throws(() => service.incrementGoalProgress('goal-1', 0), GoalValidationError)
  assert.throws(() => service.decrementGoalProgress('goal-1', -1), GoalValidationError)
  assert.throws(() => service.updateGoal('goal-1', { progress: 2 }), GoalValidationError)
  assert.throws(() => service.getGoals({ status: 'archived' }), GoalValidationError)
  assert.throws(() => service.getGoals({ includeArchived: 'yes' }), GoalValidationError)
  assert.throws(() => service.getGoalsForMonth('2026-13'), GoalValidationError)
  assert.deepEqual(service.getGoals(), [])
})

test('rejects duplicate and invalid IDs from the injected factory', () => {
  let idIndex = 0
  const service = createGoalService({
    storage: new MemoryStorage(),
    clock: () => Date.UTC(2026, 0, 15),
    idFactory: () => ['duplicate', 'duplicate'][idIndex++],
  })
  service.createGoal(goalInput())
  assert.throws(() => service.createGoal(goalInput({ title: 'Second' })), GoalIdentifierError)

  const invalidIdService = createGoalService({
    storage: new MemoryStorage(),
    clock: () => Date.UTC(2026, 0, 15),
    idFactory: () => 'invalid id',
  })
  assert.throws(() => invalidIdService.createGoal(goalInput()), GoalIdentifierError)
})

test('queries month boundaries by inclusive date-range overlap', () => {
  const { service } = createHarness({
    ids: ['goal-jan', 'goal-boundary', 'goal-feb', 'goal-march', 'goal-leap'],
  })
  const january = service.createGoal(goalInput({
    title: 'January',
    startDate: '2026-01-01',
    endDate: '2026-01-31',
  }))
  const boundary = service.createGoal(goalInput({
    title: 'Boundary',
    startDate: '2026-01-31',
    endDate: '2026-02-01',
  }))
  const february = service.createGoal(goalInput({
    title: 'February',
    startDate: '2026-02-01',
    endDate: '2026-02-28',
  }))
  const march = service.createGoal(goalInput({
    title: 'March',
    startDate: '2026-03-01',
    endDate: '2026-03-31',
  }))
  const leapDay = service.createGoal(goalInput({
    title: 'Leap day',
    startDate: '2024-02-29',
    endDate: '2024-02-29',
  }))

  assert.deepEqual(service.getGoalsForMonth('2026-01').map(({ id }) => id), [
    boundary.id,
    january.id,
  ])
  assert.deepEqual(service.getGoalsForMonth('2026-02').map(({ id }) => id), [
    boundary.id,
    february.id,
  ])
  assert.deepEqual(service.getGoalsForMonth('2026-03').map(({ id }) => id), [
    march.id,
  ])
  assert.deepEqual(service.getGoalsForMonth('2024-02').map(({ id }) => id), [leapDay.id])
})

test('finds the current UTC month from the injected clock', () => {
  const { service } = createHarness({
    initialTime: Date.UTC(2026, 1, 1, 0, 30),
    ids: ['goal-jan', 'goal-feb'],
  })
  const january = service.createGoal(goalInput({
    title: 'January ending',
    startDate: '2026-01-31',
    endDate: '2026-01-31',
  }))
  const february = service.createGoal(goalInput({
    title: 'February',
    startDate: '2026-02-01',
    endDate: '2026-02-28',
  }))
  assert.deepEqual(service.getCurrentMonthGoals().map(({ id }) => id), [february.id])
  assert.notEqual(january.id, february.id)
})

test('filters by status and category and sorts by completion, creation, or deadline', () => {
  const { service, setTime } = createHarness({
    ids: ['goal-a', 'goal-b', 'goal-c', 'goal-d'],
  })
  const a = service.createGoal(goalInput({
    title: 'A',
    category: 'Health',
    progress: 2,
    targetValue: 4,
    endDate: '2026-01-20',
  }))
  setTime(Date.UTC(2026, 0, 16))
  const b = service.createGoal(goalInput({
    title: 'B',
    category: 'Learning',
    progress: 3,
    targetValue: 4,
    endDate: '2026-01-18',
  }))
  setTime(Date.UTC(2026, 0, 17))
  const c = service.createGoal(goalInput({
    title: 'C',
    category: 'Health',
    progress: 4,
    targetValue: 4,
    endDate: '2026-01-25',
  }))
  setTime(Date.UTC(2026, 0, 18))
  const d = service.createGoal(goalInput({
    title: 'D',
    category: null,
    progress: 1,
    targetValue: 4,
    endDate: '2026-01-19',
  }))

  assert.deepEqual(service.getPendingGoals().map(({ id }) => id), [a.id, b.id, d.id])
  assert.deepEqual(service.getCompletedGoals().map(({ id }) => id), [c.id])
  assert.deepEqual(service.getGoals({ category: 'Health' }).map(({ id }) => id), [
    a.id,
    c.id,
  ])
  assert.deepEqual(service.getGoals({ category: null }).map(({ id }) => id), [d.id])
  assert.deepEqual(service.getGoals({ sortBy: 'progress' }).map(({ id }) => id), [
    d.id,
    a.id,
    b.id,
    c.id,
  ])
  assert.deepEqual(
    service.getGoals({ sortBy: 'progress', sortOrder: 'desc' }).map(({ id }) => id),
    [c.id, b.id, a.id, d.id],
  )
  assert.deepEqual(service.getGoals({ sortBy: 'createdAt', sortOrder: 'desc' }).map(({ id }) => id), [
    d.id,
    c.id,
    b.id,
    a.id,
  ])
  assert.deepEqual(service.getGoals({ sortBy: 'endDate' }).map(({ id }) => id), [
    b.id,
    d.id,
    a.id,
    c.id,
  ])
})

test('persists goals and recovers them in a new service instance', () => {
  const storage = new MemoryStorage()
  const first = createGoalService({
    storage,
    clock: () => Date.UTC(2026, 0, 15),
    idFactory: () => 'recover-me',
  })
  first.createGoal(goalInput({ progress: 2, category: 'Health' }))

  const restored = createGoalService({
    storage,
    clock: () => Date.UTC(2026, 0, 16),
    idFactory: () => 'another',
  })
  assert.equal(restored.getGoal('recover-me').completionPercentage, 50)
  assert.equal(restored.getGoalsForMonth('2026-01')[0].category, 'Health')
})

test('leaves malformed JSON and semantically invalid goals untouched', () => {
  const storage = new MemoryStorage()
  storage.setRaw('evolve.goals.v1', '{bad json')
  assert.throws(() => createGoalService({ storage }), GoalStorageError)
  assert.equal(storage.getItem('evolve.goals.v1'), '{bad json')

  const invalid = {
    id: 'goal-invalid',
    title: 'Inconsistent',
    description: '',
    category: null,
    targetValue: 5,
    progress: 5,
    unit: 'pages',
    startDate: '2026-01-01',
    endDate: '2026-01-31',
    createdAt: 100,
    updatedAt: 100,
    completed: false,
    completedAt: null,
    archived: false,
    archivedAt: null,
  }
  const invalidJson = JSON.stringify({ schemaVersion: 1, goals: [invalid] })
  storage.setRaw('evolve.goals.v1', invalidJson)
  assert.throws(() => createGoalService({ storage }), GoalStorageError)
  assert.equal(storage.getItem('evolve.goals.v1'), invalidJson)
})

test('does not overwrite data corrupted after service initialization', () => {
  const storage = new MemoryStorage()
  const service = createGoalService({
    storage,
    clock: () => Date.UTC(2026, 0, 15),
    idFactory: () => 'goal-1',
  })
  storage.setRaw('evolve.goals.v1', 'corrupted after startup')

  assert.throws(() => service.createGoal(goalInput()), GoalStorageError)
  assert.equal(storage.getItem('evolve.goals.v1'), 'corrupted after startup')
})

test('rejects duplicate IDs and unsupported persistence schema versions', () => {
  const storage = new MemoryStorage()
  const goal = {
    id: 'goal-1',
    title: 'Duplicate',
    description: '',
    category: null,
    targetValue: 1,
    progress: 0,
    unit: 'sessions',
    startDate: '2026-01-01',
    endDate: '2026-01-31',
    createdAt: 100,
    updatedAt: 100,
    completed: false,
    completedAt: null,
    archived: false,
    archivedAt: null,
  }
  storage.setRaw('evolve.goals.v1', JSON.stringify({ schemaVersion: 1, goals: [goal, goal] }))
  assert.throws(() => createGoalService({ storage }), GoalStorageError)
  storage.setRaw('evolve.goals.v1', JSON.stringify({ schemaVersion: 2, goals: [] }))
  assert.throws(() => createGoalService({ storage }), GoalStorageError)
})

test('surfaces storage failures and does not mutate goals when persistence fails', () => {
  const failingRead = new MemoryStorage()
  failingRead.failReads = true
  assert.throws(() => createGoalService({ storage: failingRead }), GoalStorageError)

  const storage = new MemoryStorage()
  const { service } = createHarness({ storage })
  const goal = service.createGoal(goalInput())
  storage.failWrites = true
  assert.throws(() => service.incrementGoalProgress(goal.id), GoalStorageError)
  assert.throws(() => service.deleteGoal(goal.id), GoalStorageError)
  storage.failWrites = false
  assert.equal(service.getGoal(goal.id).progress, 0)
  assert.equal(service.getGoals().length, 1)
})

test('archives old goals explicitly and restores them without deleting history', () => {
  const { service, setTime } = createHarness({ ids: ['goal-old', 'goal-new'] })
  const oldGoal = service.createGoal(goalInput({
    title: 'Old',
    startDate: '2025-12-01',
    endDate: '2025-12-31',
  }))
  const newGoal = service.createGoal(goalInput({
    title: 'New',
    startDate: '2026-01-01',
    endDate: '2026-01-31',
  }))

  setTime(Date.UTC(2026, 1, 1))
  assert.deepEqual(service.archiveGoalsBefore('2026-02').map(({ id }) => id), [
    oldGoal.id,
    newGoal.id,
  ])
  assert.deepEqual(service.getGoals().map(({ id }) => id), [])
  assert.equal(service.getGoals({ includeArchived: true }).length, 2)
  assert.equal(service.getGoalsForMonth('2025-12', { includeArchived: true })[0].archived, true)
  assert.equal(service.archiveGoalsBefore('2026-02').length, 0)

  const restored = service.restoreGoal(oldGoal.id)
  assert.equal(restored.archived, false)
  assert.equal(restored.archivedAt, null)
  assert.deepEqual(service.getGoals().map(({ id }) => id), [oldGoal.id])
})

test('subscriptions receive immutable snapshots and lifecycle events', () => {
  const { service } = createHarness()
  const events = []
  const unsubscribe = service.subscribe((event) => events.push(event))
  const goal = service.createGoal(goalInput())
  service.incrementGoalProgress(goal.id, 4)
  service.decrementGoalProgress(goal.id)
  service.archiveGoal(goal.id)
  service.restoreGoal(goal.id)
  service.deleteGoal(goal.id)

  assert.deepEqual(events.map(({ type }) => type), [
    'snapshot',
    'goalcreated',
    'goalcompleted',
    'goalreopened',
    'goalarchived',
    'goalrestored',
    'goaldeleted',
  ])
  assert.equal(events[2].goal.completionPercentage, 100)
  assert.equal(events[6].goalIds[0], goal.id)
  assert.equal(Object.isFrozen(events[1].goals), true)

  unsubscribe()
  service.createGoal(goalInput({ title: 'After unsubscribe' }))
  assert.equal(events.length, 7)
  service.dispose()
  service.dispose()
  assert.throws(() => service.getGoals(), GoalServiceDisposedError)
  assert.throws(() => service.subscribe(() => {}), GoalServiceDisposedError)
})

test('a throwing fallback logger cannot interrupt goal persistence or later subscribers', () => {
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

    const created = service.createGoal(goalInput({ title: 'Persist despite reporting failures' }))
    const savedGoals = JSON.parse(storage.getItem(GOALS_STORAGE_KEY)).goals

    assert.equal(savedGoals[0].id, created.id)
    assert.equal(savedGoals[0].title, 'Persist despite reporting failures')
    assert.deepEqual(receivedEvents, ['snapshot', 'goalcreated'])
    assert.equal(service.getGoal(created.id).title, savedGoals[0].title)
  } finally {
    service.dispose()
    console.error = originalConsoleError
  }
})
