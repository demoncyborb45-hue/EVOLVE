import assert from 'node:assert/strict'
import test from 'node:test'

import {
  createTaskService,
  TASKS_STORAGE_KEY,
  TaskIdentifierError,
  TaskNotFoundError,
  TaskServiceDisposedError,
  TaskStorageError,
  TaskValidationError,
} from '../src/features/tasks/index.js'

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

function createHarness({ ids = ['task-1'], initialTime = 1_000, storage } = {}) {
  let time = initialTime
  let nextId = 0
  const idFactory = () => ids[nextId++] ?? `task-${nextId}`
  const memoryStorage = storage ?? new MemoryStorage()
  const service = createTaskService({
    storage: memoryStorage,
    clock: () => time,
    idFactory,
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

test('creates tasks with normalized defaults and unique IDs', () => {
  const { service } = createHarness()
  const task = service.createTask({
    title: '  Plan the week  ',
  })

  assert.deepEqual(task, {
    id: 'task-1',
    title: 'Plan the week',
    description: '',
    priority: 'medium',
    dueDate: null,
    createdAt: 1_000,
    updatedAt: 1_000,
    completed: false,
    completedAt: null,
  })
  assert.equal(Object.isFrozen(task), true)
  assert.deepEqual(service.getTasks(), [task])
})

test('edits task details, preserves completion state, and avoids no-op writes', () => {
  const { service, storage, setTime } = createHarness({ ids: ['task-1'] })
  const created = service.createTask({ title: 'Initial' })
  const completed = service.completeTask(created.id)

  setTime(1_100)
  const updated = service.updateTask(created.id, {
    title: ' Revised ',
    description: 'Details',
    priority: 'high',
    dueDate: '2025-06-30',
  })
  assert.equal(updated.title, 'Revised')
  assert.equal(updated.description, 'Details')
  assert.equal(updated.priority, 'high')
  assert.equal(updated.dueDate, '2025-06-30')
  assert.equal(updated.completed, true)
  assert.equal(updated.completedAt, completed.completedAt)
  assert.equal(updated.updatedAt, 1_100)

  const writeCount = storage.writes
  const unchanged = service.updateTask(created.id, { title: 'Revised' })
  assert.deepEqual(unchanged, updated)
  assert.equal(storage.writes, writeCount)
})

test('completion and reopening set and clear completion timestamps idempotently', () => {
  const { service, storage, setTime } = createHarness({ ids: ['task-1'] })
  const task = service.createTask({ title: 'Practice' })

  setTime(1_200)
  const completed = service.completeTask(task.id)
  assert.equal(completed.completed, true)
  assert.equal(completed.completedAt, 1_200)
  assert.equal(completed.updatedAt, 1_200)

  const writesAfterComplete = storage.writes
  assert.deepEqual(service.completeTask(task.id), completed)
  assert.equal(storage.writes, writesAfterComplete)

  setTime(1_300)
  const reopened = service.reopenTask(task.id)
  assert.equal(reopened.completed, false)
  assert.equal(reopened.completedAt, null)
  assert.equal(reopened.updatedAt, 1_300)
  assert.deepEqual(service.reopenTask(task.id), reopened)
})

test('updated and completion timestamps do not move backward with the wall clock', () => {
  const { service, setTime } = createHarness({ ids: ['task-1'] })
  const task = service.createTask({ title: 'Clock safe' })

  setTime(900)
  const completed = service.completeTask(task.id)
  assert.equal(completed.completedAt, 1_000)
  assert.equal(completed.updatedAt, 1_000)

  setTime(800)
  const edited = service.updateTask(task.id, { description: 'changed' })
  assert.equal(edited.updatedAt, 1_000)
  assert.equal(edited.completedAt, 1_000)
})

test('deletes tasks and reports missing or malformed identifiers consistently', () => {
  const { service } = createHarness()
  const task = service.createTask({ title: 'Remove me' })

  assert.deepEqual(service.deleteTask(task.id), task)
  assert.equal(service.getTask(task.id), null)
  assert.deepEqual(service.getTasks(), [])
  assert.throws(() => service.deleteTask(task.id), TaskNotFoundError)
  assert.throws(() => service.updateTask('missing', { title: 'x' }), TaskNotFoundError)
  assert.throws(() => service.getTask(' bad id '), TaskValidationError)
  assert.throws(() => service.completeTask(''), TaskValidationError)
})

test('rejects invalid task fields, unknown fields, and invalid filters', () => {
  const { service } = createHarness()
  const invalidTasks = [
    {},
    { title: '   ' },
    { title: 42 },
    { title: 'Valid', priority: 'urgent' },
    { title: 'Valid', dueDate: '2025-02-29' },
    { title: 'Valid', dueDate: '2024-02-29', extra: true },
  ]
  for (const input of invalidTasks) {
    assert.throws(() => service.createTask(input), TaskValidationError)
  }
  assert.throws(() => service.updateTask('task-1', { completed: true }), TaskValidationError)
  assert.throws(() => service.getTasks({ priority: 'urgent' }), TaskValidationError)
  assert.throws(() => service.getTasks({ dueAfter: '2025-12-31', dueBefore: '2025-01-01' }), TaskValidationError)
  assert.throws(() => service.getTasks({ sortBy: 'title' }), TaskValidationError)
  assert.throws(() => service.getTasks({ status: null }), TaskValidationError)
  assert.throws(() => service.getPendingTasks(null), TaskValidationError)
  assert.deepEqual(service.getTasks(), [])
})

test('rejects duplicate and invalid IDs returned by the injected factory', () => {
  let idIndex = 0
  const storage = new MemoryStorage()
  const service = createTaskService({
    storage,
    clock: () => 10,
    idFactory: () => ['same', 'same'][idIndex++],
  })

  service.createTask({ title: 'First' })
  assert.throws(() => service.createTask({ title: 'Second' }), TaskIdentifierError)
  assert.equal(service.getTasks().length, 1)

  const invalidIdService = createTaskService({
    storage: new MemoryStorage(),
    clock: () => 10,
    idFactory: () => 'contains space',
  })
  assert.throws(() => invalidIdService.createTask({ title: 'No ID' }), TaskIdentifierError)
})

test('filters status, priority, and inclusive due-date ranges', () => {
  const { service, setTime } = createHarness({
    ids: ['task-a', 'task-b', 'task-c', 'task-d'],
  })
  const a = service.createTask({ title: 'A', priority: 'high', dueDate: '2025-05-01' })
  setTime(1_100)
  const b = service.createTask({ title: 'B', priority: 'low', dueDate: '2025-05-15' })
  setTime(1_200)
  const c = service.createTask({ title: 'C', priority: 'high' })
  setTime(1_300)
  const d = service.createTask({ title: 'D', priority: 'medium', dueDate: '2025-05-31' })
  service.completeTask(b.id)

  assert.deepEqual(service.getPendingTasks().map(({ id }) => id), [a.id, c.id, d.id])
  assert.deepEqual(service.getCompletedTasks().map(({ id }) => id), [b.id])
  assert.deepEqual(service.getTasks({ priority: 'high' }).map(({ id }) => id), [a.id, c.id])
  assert.deepEqual(
    service.getTasks({ dueAfter: '2025-05-01', dueBefore: '2025-05-31' }).map(({ id }) => id),
    [a.id, b.id, d.id],
  )
  assert.deepEqual(service.getTasks({ dueDate: '2025-05-15' }).map(({ id }) => id), [b.id])
})

test('sorts by creation date, due date, and priority with stable tie breakers', () => {
  const { service, setTime } = createHarness({
    ids: ['task-z', 'task-a', 'task-m', 'task-b'],
  })
  const first = service.createTask({ title: 'First', priority: 'medium', dueDate: '2025-04-02' })
  setTime(1_100)
  const second = service.createTask({ title: 'Second', priority: 'high', dueDate: '2025-04-01' })
  setTime(1_200)
  const third = service.createTask({ title: 'Third', priority: 'low' })
  setTime(1_300)
  const fourth = service.createTask({ title: 'Fourth', priority: 'medium', dueDate: '2025-04-02' })

  assert.deepEqual(service.getTasks({ sortBy: 'createdAt' }).map(({ id }) => id), [
    first.id,
    second.id,
    third.id,
    fourth.id,
  ])
  assert.deepEqual(service.getTasks({ sortBy: 'createdAt', sortOrder: 'desc' }).map(({ id }) => id), [
    fourth.id,
    third.id,
    second.id,
    first.id,
  ])
  assert.deepEqual(service.getTasks({ sortBy: 'dueDate' }).map(({ id }) => id), [
    second.id,
    first.id,
    fourth.id,
    third.id,
  ])
  assert.deepEqual(service.getTasks({ sortBy: 'dueDate', sortOrder: 'desc' }).map(({ id }) => id), [
    first.id,
    fourth.id,
    second.id,
    third.id,
  ])
  assert.deepEqual(service.getTasks({ sortBy: 'priority' }).map(({ id }) => id), [
    third.id,
    first.id,
    fourth.id,
    second.id,
  ])
  assert.deepEqual(service.getTasks({ sortBy: 'priority', sortOrder: 'desc' }).map(({ id }) => id), [
    second.id,
    first.id,
    fourth.id,
    third.id,
  ])
})

test('recovers tasks from storage in a new service instance', () => {
  const storage = new MemoryStorage()
  const first = createTaskService({
    storage,
    clock: () => 1_500,
    idFactory: () => 'persistent-task',
  })
  first.createTask({
    title: 'Persisted',
    description: 'Survives restart',
    priority: 'low',
    dueDate: '2025-07-01',
  })

  const second = createTaskService({
    storage,
    clock: () => 1_600,
    idFactory: () => 'another-task',
  })
  assert.equal(second.getTask('persistent-task').description, 'Survives restart')
  assert.equal(second.getTasks()[0].priority, 'low')
})

test('leaves corrupted or semantically inconsistent stored data untouched', () => {
  const storage = new MemoryStorage()
  storage.setRaw('evolve.tasks.v1', '{bad json')
  assert.throws(() => createTaskService({ storage }), TaskStorageError)
  assert.equal(storage.getItem('evolve.tasks.v1'), '{bad json')

  const invalidEnvelope = JSON.stringify({
    schemaVersion: 1,
    tasks: [{
      id: 'task-1',
      title: 'Invalid completion',
      description: '',
      priority: 'medium',
      dueDate: null,
      createdAt: 100,
      updatedAt: 100,
      completed: true,
      completedAt: null,
    }],
  })
  storage.setRaw('evolve.tasks.v1', invalidEnvelope)
  assert.throws(() => createTaskService({ storage }), TaskStorageError)
  assert.equal(storage.getItem('evolve.tasks.v1'), invalidEnvelope)
})

test('rejects duplicate persisted IDs and unsupported schema versions', () => {
  const storage = new MemoryStorage()
  const task = {
    id: 'task-1',
    title: 'Duplicate',
    description: '',
    priority: 'medium',
    dueDate: null,
    createdAt: 100,
    updatedAt: 100,
    completed: false,
    completedAt: null,
  }
  storage.setRaw('evolve.tasks.v1', JSON.stringify({ schemaVersion: 1, tasks: [task, task] }))
  assert.throws(() => createTaskService({ storage }), TaskStorageError)

  storage.setRaw('evolve.tasks.v1', JSON.stringify({ schemaVersion: 2, tasks: [] }))
  assert.throws(() => createTaskService({ storage }), TaskStorageError)
})

test('surfaces storage read and write errors without changing in-memory tasks', () => {
  const readFailingStorage = new MemoryStorage()
  readFailingStorage.failReads = true
  assert.throws(() => createTaskService({ storage: readFailingStorage }), TaskStorageError)

  const storage = new MemoryStorage()
  const service = createTaskService({
    storage,
    clock: () => 1_000,
    idFactory: () => 'task-1',
  })
  storage.failWrites = true
  assert.throws(() => service.createTask({ title: 'Cannot persist' }), TaskStorageError)
  storage.failWrites = false
  assert.deepEqual(service.getTasks(), [])
})

test('failed deletion does not remove the task from memory or persisted storage', () => {
  const storage = new MemoryStorage()
  const service = createTaskService({
    storage,
    clock: () => 1_000,
    idFactory: () => 'task-1',
  })
  const task = service.createTask({ title: 'Keep me' })

  storage.failWrites = true
  assert.throws(() => service.deleteTask(task.id), TaskStorageError)
  storage.failWrites = false

  assert.deepEqual(service.getTask(task.id), task)
})

test('refreshes from external storage changes before queries and mutations', () => {
  const storage = new MemoryStorage()
  const service = createTaskService({
    storage,
    clock: () => 1_000,
    idFactory: () => 'task-local',
  })
  const externalTask = {
    id: 'task-external',
    title: 'External',
    description: '',
    priority: 'medium',
    dueDate: null,
    createdAt: 900,
    updatedAt: 900,
    completed: false,
    completedAt: null,
  }
  storage.setRaw('evolve.tasks.v1', JSON.stringify({ schemaVersion: 1, tasks: [externalTask] }))

  assert.equal(service.getTask(externalTask.id).title, 'External')
  const created = service.createTask({ title: 'Local' })
  assert.deepEqual(service.getTasks().map(({ id }) => id), [externalTask.id, created.id])
})

test('subscriptions receive snapshots and mutation events, and can be removed or disposed', () => {
  const { service } = createHarness({ ids: ['task-1'] })
  const events = []
  const unsubscribe = service.subscribe((event) => events.push(event))
  const task = service.createTask({ title: 'Eventful' })
  service.updateTask(task.id, { title: 'Updated' })
  service.completeTask(task.id)
  service.reopenTask(task.id)
  service.deleteTask(task.id)

  assert.deepEqual(events.map(({ type }) => type), [
    'snapshot',
    'taskcreated',
    'taskupdated',
    'taskcompleted',
    'taskreopened',
    'taskdeleted',
  ])
  assert.equal(events[1].task.id, task.id)
  assert.equal(events[4].task.completed, false)
  assert.equal(events[5].taskId, task.id)
  assert.equal(Object.isFrozen(events[1].tasks), true)

  unsubscribe()
  service.createTask({ title: 'After unsubscribe' })
  assert.equal(events.length, 6)

  service.dispose()
  service.dispose()
  assert.throws(() => service.getTasks(), TaskServiceDisposedError)
  assert.throws(() => service.subscribe(() => {}), TaskServiceDisposedError)
})

test('subscription listener failures are reported without undoing persisted work', () => {
  const reported = []
  const service = createTaskService({
    storage: new MemoryStorage(),
    clock: () => 1_000,
    idFactory: () => 'task-1',
    onListenerError: (error, event) => reported.push([error.message, event.type]),
  })
  service.subscribe(() => {
    throw new Error('listener failure')
  })
  const task = service.createTask({ title: 'Still saved' })

  assert.equal(service.getTask(task.id).title, 'Still saved')
  assert.deepEqual(reported, [
    ['listener failure', 'snapshot'],
    ['listener failure', 'taskcreated'],
  ])
})

test('a failing listener error reporter cannot fail subscription or task persistence', () => {
  const loggedErrors = []
  const originalConsoleError = console.error
  console.error = (...args) => loggedErrors.push(args)

  const service = createTaskService({
    storage: new MemoryStorage(),
    clock: () => 1_000,
    idFactory: () => 'task-1',
    onListenerError: () => {
      throw new Error('reporter failure')
    },
  })
  try {
    const unsubscribe = service.subscribe(() => {
      throw new Error('listener failure')
    })

    assert.doesNotThrow(() => service.createTask({ title: 'Saved despite reporters' }))
    unsubscribe()
  } finally {
    console.error = originalConsoleError
  }

  assert.equal(loggedErrors.length, 2)
})

test('a throwing fallback logger cannot interrupt task persistence or later subscribers', () => {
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

    const created = service.createTask({ title: 'Persist despite reporting failures' })
    const savedTasks = JSON.parse(storage.getItem(TASKS_STORAGE_KEY)).tasks

    assert.equal(savedTasks[0].id, created.id)
    assert.equal(savedTasks[0].title, 'Persist despite reporting failures')
    assert.deepEqual(receivedEvents, ['snapshot', 'taskcreated'])
    assert.equal(service.getTask(created.id).title, savedTasks[0].title)
  } finally {
    service.dispose()
    console.error = originalConsoleError
  }
})
