import {
  TaskIdentifierError,
  TaskNotFoundError,
  TaskServiceDisposedError,
  TaskValidationError,
} from './task-errors.js'
import { TaskStorage } from './task-storage.js'
import {
  normalizeNewTask,
  normalizeTaskChanges,
  normalizeTaskFilters,
  validateTaskActivityEventId,
  validateTaskId,
  validateTaskRecord,
} from './task-validation.js'

const priorityRank = Object.freeze({ low: 0, medium: 1, high: 2 })

function createRandomTaskId() {
  const cryptoProvider = globalThis.crypto
  if (typeof cryptoProvider?.randomUUID === 'function') {
    return `task-${cryptoProvider.randomUUID()}`
  }
  if (typeof cryptoProvider?.getRandomValues === 'function') {
    const bytes = cryptoProvider.getRandomValues(new Uint8Array(16))
    const randomPart = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
    return `task-${randomPart}`
  }

  throw new TaskIdentifierError(
    'A secure random ID generator is unavailable; inject an idFactory to create tasks.',
  )
}

function createRandomTaskActivityEventId() {
  const cryptoProvider = globalThis.crypto
  if (typeof cryptoProvider?.randomUUID === 'function') {
    return `task-completion-${cryptoProvider.randomUUID()}`
  }
  if (typeof cryptoProvider?.getRandomValues === 'function') {
    const bytes = cryptoProvider.getRandomValues(new Uint8Array(16))
    const randomPart = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
    return `task-completion-${randomPart}`
  }

  throw new TaskIdentifierError(
    'A secure random ID generator is unavailable; inject an activityEventIdFactory to complete tasks.',
  )
}

function snapshotTask(task) {
  return task === null ? null : Object.freeze({ ...task })
}

function snapshotTasks(tasks) {
  return Object.freeze(tasks.map((task) => Object.freeze({ ...task })))
}

function compareTasks(left, right, sortBy, sortOrder) {
  const direction = sortOrder === 'asc' ? 1 : -1
  let comparison = 0

  if (sortBy === 'createdAt') {
    comparison = left.createdAt - right.createdAt
  } else if (sortBy === 'dueDate') {
    if (left.dueDate === null || right.dueDate === null) {
      if (left.dueDate !== right.dueDate) {
        return left.dueDate === null ? 1 : -1
      }
    } else {
      comparison = left.dueDate.localeCompare(right.dueDate)
    }
  } else {
    comparison = priorityRank[left.priority] - priorityRank[right.priority]
  }

  if (comparison !== 0) {
    return comparison * direction
  }

  return left.createdAt - right.createdAt || left.id.localeCompare(right.id)
}

function matchesFilters(task, filters) {
  if (filters.status === 'pending' && task.completed) {
    return false
  }
  if (filters.status === 'completed' && !task.completed) {
    return false
  }
  if (filters.priority !== undefined && task.priority !== filters.priority) {
    return false
  }
  if (
    filters.dueDate !== undefined &&
    task.dueDate !== filters.dueDate
  ) {
    return false
  }
  if (
    (filters.dueAfter !== undefined || filters.dueBefore !== undefined) &&
    task.dueDate === null
  ) {
    return false
  }
  if (filters.dueAfter !== undefined && task.dueDate < filters.dueAfter) {
    return false
  }
  if (filters.dueBefore !== undefined && task.dueDate > filters.dueBefore) {
    return false
  }

  return true
}

export class TaskService {
  #storage
  #clock
  #idFactory
  #activityEventIdFactory
  #onListenerError
  #tasks
  #activityEvents
  #listeners = new Set()
  #disposed = false

  constructor({
    storage,
    key,
    clock = () => Date.now(),
    idFactory = createRandomTaskId,
    activityEventIdFactory = createRandomTaskActivityEventId,
    onListenerError = (error) => console.error('Task service listener failed.', error),
  } = {}) {
    if (typeof clock !== 'function') {
      throw new TaskValidationError('clock must be a function returning a timestamp.')
    }
    if (typeof idFactory !== 'function') {
      throw new TaskValidationError('idFactory must be a function returning a task ID.')
    }
    if (typeof activityEventIdFactory !== 'function') {
      throw new TaskValidationError(
        'activityEventIdFactory must be a function returning an activity event ID.',
      )
    }
    if (typeof onListenerError !== 'function') {
      throw new TaskValidationError('onListenerError must be a function.')
    }

    this.#storage = new TaskStorage({ storage, key })
    this.#clock = clock
    this.#idFactory = idFactory
    this.#activityEventIdFactory = activityEventIdFactory
    this.#onListenerError = onListenerError
    const state = this.#storage.load()
    this.#tasks = state.tasks
    this.#activityEvents = state.activityEvents
  }

  getTasks(options = {}) {
    this.#assertActive()
    const filters = normalizeTaskFilters(options)
    const tasks = this.#refresh()
      .filter((task) => matchesFilters(task, filters))
      .sort((left, right) =>
        compareTasks(left, right, filters.sortBy, filters.sortOrder),
      )
    return snapshotTasks(tasks)
  }

  getPendingTasks(options = {}) {
    this.#assertActive()
    const filters = normalizeTaskFilters(options)
    return this.getTasks({ ...filters, status: 'pending' })
  }

  getCompletedTasks(options = {}) {
    this.#assertActive()
    const filters = normalizeTaskFilters(options)
    return this.getTasks({ ...filters, status: 'completed' })
  }

  getTask(id) {
    this.#assertActive()
    validateTaskId(id)
    const task = this.#refresh().find((candidate) => candidate.id === id)
    return snapshotTask(task ?? null)
  }

  getPendingActivityEvents() {
    this.#assertActive()
    this.#refresh()
    return Object.freeze(
      this.#activityEvents.map((event) => Object.freeze({ ...event })),
    )
  }

  acknowledgeActivityEvent(eventId) {
    this.#assertActive()
    validateTaskActivityEventId(eventId)
    this.#refresh()

    if (!this.#activityEvents.some((event) => event.eventId === eventId)) {
      return false
    }

    const activityEvents = this.#activityEvents.filter(
      (event) => event.eventId !== eventId,
    )
    this.#storage.save(this.#tasks, activityEvents)
    this.#activityEvents = activityEvents
    return true
  }

  createTask(input) {
    this.#assertActive()
    const details = normalizeNewTask(input)
    const current = this.#refresh()

    let id
    try {
      id = this.#idFactory()
    } catch (error) {
      throw new TaskIdentifierError('Unable to generate a task ID.', { cause: error })
    }
    try {
      validateTaskId(id)
    } catch (error) {
      throw new TaskIdentifierError('The ID factory returned an invalid task ID.', {
        cause: error,
      })
    }
    if (current.some((task) => task.id === id)) {
      throw new TaskIdentifierError(`The generated task ID "${id}" already exists.`)
    }

    const timestamp = this.#readTimestamp()
    const task = {
      id,
      ...details,
      createdAt: timestamp,
      updatedAt: timestamp,
      completed: false,
      completedAt: null,
    }
    validateTaskRecord(task)
    this.#commit([...current, task], 'taskcreated', task)
    return snapshotTask(task)
  }

  updateTask(id, changes) {
    this.#assertActive()
    validateTaskId(id)
    const normalized = normalizeTaskChanges(changes)
    const current = this.#refresh()
    const index = current.findIndex((task) => task.id === id)
    if (index === -1) {
      throw new TaskNotFoundError(id)
    }

    const existing = current[index]
    const changed = Object.entries(normalized).some(
      ([field, value]) => existing[field] !== value,
    )
    if (!changed) {
      return snapshotTask(existing)
    }

    const task = {
      ...existing,
      ...normalized,
      updatedAt: Math.max(this.#readTimestamp(), existing.updatedAt),
    }
    validateTaskRecord(task)
    const next = [...current]
    next[index] = task
    this.#commit(next, 'taskupdated', task)
    return snapshotTask(task)
  }

  completeTask(id) {
    this.#assertActive()
    return this.#setCompletion(id, true)
  }

  reopenTask(id) {
    this.#assertActive()
    return this.#setCompletion(id, false)
  }

  deleteTask(id) {
    this.#assertActive()
    validateTaskId(id)
    const current = this.#refresh()
    const index = current.findIndex((task) => task.id === id)
    if (index === -1) {
      throw new TaskNotFoundError(id)
    }

    const deletedTask = current[index]
    const next = current.filter((task) => task.id !== id)
    this.#commit(next, 'taskdeleted', null, id)
    return snapshotTask(deletedTask)
  }

  subscribe(listener) {
    this.#assertActive()
    if (typeof listener !== 'function') {
      throw new TaskValidationError('Task subscription listener must be a function.')
    }

    this.#refresh()
    this.#listeners.add(listener)
    this.#notifyListener(listener, {
      type: 'snapshot',
      tasks: snapshotTasks(this.#tasks),
    })

    let subscribed = true
    return () => {
      if (subscribed) {
        this.#listeners.delete(listener)
        subscribed = false
      }
    }
  }

  dispose() {
    if (this.#disposed) {
      return
    }
    this.#listeners.clear()
    this.#disposed = true
  }

  #setCompletion(id, completed) {
    validateTaskId(id)
    const current = this.#refresh()
    const index = current.findIndex((task) => task.id === id)
    if (index === -1) {
      throw new TaskNotFoundError(id)
    }

    const existing = current[index]
    if (existing.completed === completed) {
      return snapshotTask(existing)
    }

    const timestamp = Math.max(
      this.#readTimestamp(),
      existing.createdAt,
      existing.updatedAt,
    )
    const task = {
      ...existing,
      updatedAt: timestamp,
      completed,
      completedAt: completed ? timestamp : null,
    }
    validateTaskRecord(task)
    const next = [...current]
    next[index] = task
    let activityEvents = this.#activityEvents
    if (completed) {
      const eventId = this.#createActivityEventId()
      activityEvents = [
        ...activityEvents,
        Object.freeze({
          eventId,
          sourceType: 'task.completed',
          entityId: task.id,
          occurredAt: timestamp,
        }),
      ]
    }
    this.#commit(
      next,
      completed ? 'taskcompleted' : 'taskreopened',
      task,
      undefined,
      activityEvents,
    )
    return snapshotTask(task)
  }

  #refresh() {
    const state = this.#storage.load()
    this.#tasks = state.tasks
    this.#activityEvents = state.activityEvents
    return state.tasks
  }

  #commit(tasks, type, task, taskId, activityEvents = this.#activityEvents) {
    this.#storage.save(tasks, activityEvents)
    this.#tasks = tasks
    this.#activityEvents = activityEvents
    const event = {
      type,
      tasks: snapshotTasks(tasks),
    }
    if (task !== null) {
      event.task = snapshotTask(task)
    }
    if (taskId !== undefined) {
      event.taskId = taskId
    }
    this.#emit(Object.freeze(event))
  }

  #createActivityEventId() {
    let eventId
    try {
      eventId = this.#activityEventIdFactory()
    } catch (error) {
      throw new TaskIdentifierError(
        'Unable to generate a task completion activity event ID.',
        { cause: error },
      )
    }

    try {
      validateTaskActivityEventId(eventId)
    } catch (error) {
      throw new TaskIdentifierError(
        'The activityEventIdFactory returned an invalid event ID.',
        { cause: error },
      )
    }
    if (this.#activityEvents.some((event) => event.eventId === eventId)) {
      throw new TaskIdentifierError(
        `The activityEventIdFactory returned a pending event ID "${eventId}" again.`,
      )
    }
    return eventId
  }

  #emit(event) {
    for (const listener of this.#listeners) {
      this.#notifyListener(listener, event)
    }
  }

  #notifyListener(listener, event) {
    try {
      listener(event)
    } catch (error) {
      try {
        this.#onListenerError(error, event)
      } catch (reportingError) {
        try {
          console.error('Task service listener error handler failed.', reportingError, error)
        } catch {
          // Keep listener reporting failures isolated from persisted mutations and dispatch.
        }
      }
    }
  }

  #readTimestamp() {
    const timestamp = this.#clock()
    if (!Number.isSafeInteger(timestamp) || timestamp < 0) {
      throw new TaskValidationError(
        'clock must return a non-negative safe integer timestamp in milliseconds.',
      )
    }
    return timestamp
  }

  #assertActive() {
    if (this.#disposed) {
      throw new TaskServiceDisposedError()
    }
  }
}

export function createTaskService(options) {
  return new TaskService(options)
}
