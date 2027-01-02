import {
  GoalIdentifierError,
  GoalNotFoundError,
  GoalServiceDisposedError,
  GoalValidationError,
} from './goal-errors.js'
import { GoalStorage } from './goal-storage.js'
import {
  calculateCompletionPercentage,
  normalizeGoalChanges,
  normalizeGoalFilters,
  normalizeGoalProgress,
  normalizeNewGoal,
  validateGoalDate,
  validateGoalActivityEventId,
  validateGoalId,
  validateGoalMonth,
  validateGoalRecord,
} from './goal-validation.js'

const MAX_DATE_TIMESTAMP = Date.UTC(9999, 11, 31, 23, 59, 59, 999)

function createRandomGoalId() {
  const cryptoProvider = globalThis.crypto
  if (typeof cryptoProvider?.randomUUID === 'function') {
    return `goal-${cryptoProvider.randomUUID()}`
  }
  if (typeof cryptoProvider?.getRandomValues === 'function') {
    const bytes = cryptoProvider.getRandomValues(new Uint8Array(16))
    const randomPart = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
    return `goal-${randomPart}`
  }

  throw new GoalIdentifierError(
    'A secure random ID generator is unavailable; inject an idFactory to create goals.',
  )
}

function createRandomGoalActivityEventId() {
  const cryptoProvider = globalThis.crypto
  if (typeof cryptoProvider?.randomUUID === 'function') {
    return `goal-progress-${cryptoProvider.randomUUID()}`
  }
  if (typeof cryptoProvider?.getRandomValues === 'function') {
    const bytes = cryptoProvider.getRandomValues(new Uint8Array(16))
    const randomPart = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
    return `goal-progress-${randomPart}`
  }

  throw new GoalIdentifierError(
    'A secure random ID generator is unavailable; inject an activityEventIdFactory to increase goal progress.',
  )
}

function snapshotGoal(goal) {
  if (goal === null) {
    return null
  }
  return Object.freeze({
    ...goal,
    completionPercentage: calculateCompletionPercentage(goal.progress, goal.targetValue),
  })
}

function snapshotGoals(goals) {
  return Object.freeze(goals.map((goal) => snapshotGoal(goal)))
}

function compareGoals(left, right, sortBy, sortOrder) {
  const direction = sortOrder === 'asc' ? 1 : -1
  let comparison
  if (sortBy === 'progress') {
    comparison =
      calculateCompletionPercentage(left.progress, left.targetValue) -
      calculateCompletionPercentage(right.progress, right.targetValue)
  } else if (sortBy === 'createdAt') {
    comparison = left.createdAt - right.createdAt
  } else {
    comparison = left.endDate.localeCompare(right.endDate)
  }

  if (comparison !== 0) {
    return comparison * direction
  }
  return left.createdAt - right.createdAt || left.id.localeCompare(right.id)
}

function matchesFilters(goal, filters) {
  if (!filters.includeArchived && goal.archived) {
    return false
  }
  if (filters.status === 'pending' && goal.completed) {
    return false
  }
  if (filters.status === 'completed' && !goal.completed) {
    return false
  }
  if (filters.category !== undefined && goal.category !== filters.category) {
    return false
  }
  return true
}

function validateProgressAmount(amount, name) {
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) {
    throw new GoalValidationError(`${name} must be a finite number greater than zero.`)
  }
  return amount
}

function overlapsMonth(goal, month) {
  const firstDate = `${month}-01`
  const [year, monthNumber] = month.split('-').map(Number)
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
  const lastDay = [
    31,
    leapYear ? 29 : 28,
    31,
    30,
    31,
    30,
    31,
    31,
    30,
    31,
    30,
    31,
  ][monthNumber - 1]
  const lastDate = `${month}-${String(lastDay).padStart(2, '0')}`

  return goal.startDate <= lastDate && goal.endDate >= firstDate
}

export class GoalService {
  #storage
  #clock
  #idFactory
  #activityEventIdFactory
  #onListenerError
  #goals
  #activityEvents
  #listeners = new Set()
  #disposed = false

  constructor({
    storage,
    key,
    clock = () => Date.now(),
    idFactory = createRandomGoalId,
    activityEventIdFactory = createRandomGoalActivityEventId,
    onListenerError = (error) => console.error('Goal service listener failed.', error),
  } = {}) {
    if (typeof clock !== 'function') {
      throw new GoalValidationError('clock must be a function returning a timestamp.')
    }
    if (typeof idFactory !== 'function') {
      throw new GoalValidationError('idFactory must be a function returning a goal ID.')
    }
    if (typeof activityEventIdFactory !== 'function') {
      throw new GoalValidationError(
        'activityEventIdFactory must be a function returning an activity event ID.',
      )
    }
    if (typeof onListenerError !== 'function') {
      throw new GoalValidationError('onListenerError must be a function.')
    }

    this.#storage = new GoalStorage({ storage, key })
    this.#clock = clock
    this.#idFactory = idFactory
    this.#activityEventIdFactory = activityEventIdFactory
    this.#onListenerError = onListenerError
    const state = this.#storage.load()
    this.#goals = state.goals
    this.#activityEvents = state.activityEvents
  }

  getGoals(options = {}) {
    this.#assertActive()
    const filters = normalizeGoalFilters(options)
    return snapshotGoals(
      this.#refresh()
        .filter((goal) => matchesFilters(goal, filters))
        .sort((left, right) =>
          compareGoals(left, right, filters.sortBy, filters.sortOrder),
        ),
    )
  }

  getPendingGoals(options = {}) {
    this.#assertActive()
    const filters = normalizeGoalFilters(options)
    return this.getGoals({ ...filters, status: 'pending' })
  }

  getCompletedGoals(options = {}) {
    this.#assertActive()
    const filters = normalizeGoalFilters(options)
    return this.getGoals({ ...filters, status: 'completed' })
  }

  getGoal(id) {
    this.#assertActive()
    validateGoalId(id)
    const goal = this.#refresh().find((candidate) => candidate.id === id)
    return snapshotGoal(goal ?? null)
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
    validateGoalActivityEventId(eventId)
    this.#refresh()

    if (!this.#activityEvents.some((event) => event.eventId === eventId)) {
      return false
    }

    const activityEvents = this.#activityEvents.filter(
      (event) => event.eventId !== eventId,
    )
    this.#storage.save(this.#goals, activityEvents)
    this.#activityEvents = activityEvents
    return true
  }

  getGoalsForMonth(month, options = {}) {
    this.#assertActive()
    validateGoalMonth(month)
    const filters = normalizeGoalFilters(options)
    const goals = this.#refresh()
      .filter((goal) => overlapsMonth(goal, month) && matchesFilters(goal, filters))
      .sort((left, right) =>
        compareGoals(left, right, filters.sortBy, filters.sortOrder),
      )
    return snapshotGoals(goals)
  }

  getCurrentMonthGoals(options = {}) {
    this.#assertActive()
    const currentMonth = new Date(this.#readTimestamp()).toISOString().slice(0, 7)
    return this.getGoalsForMonth(currentMonth, options)
  }

  createGoal(input) {
    this.#assertActive()
    const details = normalizeNewGoal(input)
    const current = this.#refresh()

    let id
    try {
      id = this.#idFactory()
    } catch (error) {
      throw new GoalIdentifierError('Unable to generate a goal ID.', { cause: error })
    }
    try {
      validateGoalId(id)
    } catch (error) {
      throw new GoalIdentifierError('The ID factory returned an invalid goal ID.', {
        cause: error,
      })
    }
    if (current.some((goal) => goal.id === id)) {
      throw new GoalIdentifierError(`The generated goal ID "${id}" already exists.`)
    }

    const timestamp = this.#readTimestamp()
    const completed = details.progress >= details.targetValue
    const goal = {
      id,
      ...details,
      createdAt: timestamp,
      updatedAt: timestamp,
      completed,
      completedAt: completed ? timestamp : null,
      archived: false,
      archivedAt: null,
    }
    validateGoalRecord(goal)
    this.#commit([...current, goal], 'goalcreated', goal)
    return snapshotGoal(goal)
  }

  updateGoal(id, changes) {
    this.#assertActive()
    validateGoalId(id)
    const normalized = normalizeGoalChanges(changes)
    const current = this.#refresh()
    const index = current.findIndex((goal) => goal.id === id)
    if (index === -1) {
      throw new GoalNotFoundError(id)
    }

    const existing = current[index]
    const details = { ...existing, ...normalized }
    validateGoalDate(details.startDate, 'startDate')
    validateGoalDate(details.endDate, 'endDate')
    const progress = Math.min(existing.progress, details.targetValue)
    const completed = progress >= details.targetValue
    const changed =
      Object.entries(normalized).some(([field, value]) => existing[field] !== value) ||
      progress !== existing.progress
    if (!changed) {
      return snapshotGoal(existing)
    }

    const timestamp = Math.max(this.#readTimestamp(), existing.updatedAt)
    const goal = {
      ...details,
      progress,
      updatedAt: timestamp,
      completed,
      completedAt: completed
        ? existing.completed
          ? existing.completedAt
          : timestamp
        : null,
    }
    validateGoalRecord(goal)
    const next = [...current]
    next[index] = goal
    const eventType = existing.completed === completed
      ? 'goalupdated'
      : completed
        ? 'goalcompleted'
        : 'goalreopened'
    this.#commit(next, eventType, goal)
    return snapshotGoal(goal)
  }

  deleteGoal(id) {
    this.#assertActive()
    validateGoalId(id)
    const current = this.#refresh()
    const index = current.findIndex((goal) => goal.id === id)
    if (index === -1) {
      throw new GoalNotFoundError(id)
    }
    const deletedGoal = current[index]
    const next = current.filter((goal) => goal.id !== id)
    this.#commit(next, 'goaldeleted', null, [id])
    return snapshotGoal(deletedGoal)
  }

  setGoalProgress(id, progress) {
    this.#assertActive()
    normalizeGoalProgress(progress)
    return this.#changeProgress(id, () => progress)
  }

  incrementGoalProgress(id, amount = 1) {
    this.#assertActive()
    validateProgressAmount(amount, 'Increment amount')
    return this.#changeProgress(id, (goal) => goal.progress + amount)
  }

  decrementGoalProgress(id, amount = 1) {
    this.#assertActive()
    validateProgressAmount(amount, 'Decrement amount')
    return this.#changeProgress(id, (goal) => Math.max(0, goal.progress - amount))
  }

  completeGoal(id) {
    this.#assertActive()
    const goal = this.#findGoal(id)
    return this.#changeProgress(id, () => goal.targetValue)
  }

  reopenGoal(id, progress = 0) {
    this.#assertActive()
    const desiredProgress = normalizeGoalProgress(progress)
    const goal = this.#findGoal(id)
    if (desiredProgress >= goal.targetValue) {
      throw new GoalValidationError('Reopened goal progress must be below its target.')
    }
    return this.#changeProgress(id, () => desiredProgress)
  }

  archiveGoal(id) {
    this.#assertActive()
    return this.#setArchived(id, true)
  }

  restoreGoal(id) {
    this.#assertActive()
    return this.#setArchived(id, false)
  }

  archiveGoalsBefore(month) {
    this.#assertActive()
    validateGoalMonth(month)
    const cutoff = `${month}-01`
    const current = this.#refresh()
    const oldGoals = current.filter(
      (goal) => !goal.archived && goal.endDate < cutoff,
    )
    if (oldGoals.length === 0) {
      return Object.freeze([])
    }

    const timestamp = this.#readTimestamp()
    const oldIds = new Set(oldGoals.map((goal) => goal.id))
    const archivedGoals = oldGoals.map((goal) => {
      const archivedAt = Math.max(timestamp, goal.updatedAt, goal.createdAt)
      const archivedGoal = {
        ...goal,
        updatedAt: archivedAt,
        archived: true,
        archivedAt,
      }
      validateGoalRecord(archivedGoal)
      return archivedGoal
    })
    const archivedById = new Map(archivedGoals.map((goal) => [goal.id, goal]))
    const next = current.map((goal) =>
      oldIds.has(goal.id)
        ? archivedById.get(goal.id)
        : goal,
    )
    this.#commit(next, 'goalsarchived', null, archivedGoals.map((goal) => goal.id))
    return snapshotGoals(archivedGoals)
  }

  subscribe(listener) {
    this.#assertActive()
    if (typeof listener !== 'function') {
      throw new GoalValidationError('Goal subscription listener must be a function.')
    }
    this.#refresh()
    this.#listeners.add(listener)
    this.#notifyListener(listener, Object.freeze({
      type: 'snapshot',
      goals: snapshotGoals(this.#goals),
    }))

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

  #changeProgress(id, getProgress) {
    validateGoalId(id)
    const current = this.#refresh()
    const index = current.findIndex((goal) => goal.id === id)
    if (index === -1) {
      throw new GoalNotFoundError(id)
    }

    const existing = current[index]
    const progress = Math.min(getProgress(existing), existing.targetValue)
    if (progress === existing.progress) {
      return snapshotGoal(existing)
    }

    const completed = progress >= existing.targetValue
    const timestamp = Math.max(
      this.#readTimestamp(),
      existing.createdAt,
      existing.updatedAt,
    )
    const goal = {
      ...existing,
      progress,
      updatedAt: timestamp,
      completed,
      completedAt: completed
        ? existing.completed
          ? existing.completedAt
          : timestamp
        : null,
    }
    validateGoalRecord(goal)
    const next = [...current]
    next[index] = goal
    let activityEvents = this.#activityEvents
    if (progress > existing.progress) {
      activityEvents = [
        ...activityEvents,
        Object.freeze({
          eventId: this.#createActivityEventId(),
          sourceType: 'goal.progress-increased',
          entityId: goal.id,
          occurredAt: timestamp,
          progressBefore: existing.progress,
          progressAfter: progress,
        }),
      ]
    }
    const eventType = existing.completed === completed
      ? 'goalprogress'
      : completed
        ? 'goalcompleted'
        : 'goalreopened'
    this.#commit(next, eventType, goal, undefined, activityEvents)
    return snapshotGoal(goal)
  }

  #setArchived(id, archived) {
    validateGoalId(id)
    const current = this.#refresh()
    const index = current.findIndex((goal) => goal.id === id)
    if (index === -1) {
      throw new GoalNotFoundError(id)
    }
    const existing = current[index]
    if (existing.archived === archived) {
      return snapshotGoal(existing)
    }

    const timestamp = Math.max(
      this.#readTimestamp(),
      existing.createdAt,
      existing.updatedAt,
    )
    const goal = {
      ...existing,
      updatedAt: timestamp,
      archived,
      archivedAt: archived ? timestamp : null,
    }
    validateGoalRecord(goal)
    const next = [...current]
    next[index] = goal
    this.#commit(next, archived ? 'goalarchived' : 'goalrestored', goal)
    return snapshotGoal(goal)
  }

  #findGoal(id) {
    validateGoalId(id)
    const goal = this.#refresh().find((candidate) => candidate.id === id)
    if (!goal) {
      throw new GoalNotFoundError(id)
    }
    return goal
  }

  #refresh() {
    const state = this.#storage.load()
    this.#goals = state.goals
    this.#activityEvents = state.activityEvents
    return state.goals
  }

  #commit(goals, type, goal, goalIds, activityEvents = this.#activityEvents) {
    this.#storage.save(goals, activityEvents)
    this.#goals = goals
    this.#activityEvents = activityEvents
    const event = {
      type,
      goals: snapshotGoals(goals),
    }
    if (goal !== null) {
      event.goal = snapshotGoal(goal)
    }
    if (goalIds !== undefined) {
      event.goalIds = Object.freeze([...goalIds])
    }
    this.#emit(Object.freeze(event))
  }

  #createActivityEventId() {
    let eventId
    try {
      eventId = this.#activityEventIdFactory()
    } catch (error) {
      throw new GoalIdentifierError(
        'Unable to generate a goal progress activity event ID.',
        { cause: error },
      )
    }

    try {
      validateGoalActivityEventId(eventId)
    } catch (error) {
      throw new GoalIdentifierError(
        'The activityEventIdFactory returned an invalid event ID.',
        { cause: error },
      )
    }
    if (this.#activityEvents.some((event) => event.eventId === eventId)) {
      throw new GoalIdentifierError(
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
          console.error('Goal service listener error handler failed.', reportingError, error)
        } catch {
          // Keep listener reporting failures isolated from persisted mutations and dispatch.
        }
      }
    }
  }

  #readTimestamp() {
    const timestamp = this.#clock()
    if (
      !Number.isSafeInteger(timestamp) ||
      timestamp < 0 ||
      timestamp > MAX_DATE_TIMESTAMP
    ) {
      throw new GoalValidationError(
        'clock must return a valid non-negative Unix timestamp in milliseconds.',
      )
    }
    return timestamp
  }

  #assertActive() {
    if (this.#disposed) {
      throw new GoalServiceDisposedError()
    }
  }
}

export function createGoalService(options) {
  return new GoalService(options)
}
