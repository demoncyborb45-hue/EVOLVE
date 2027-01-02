import { GoalValidationError } from './goal-errors.js'

export const GOAL_STATUSES = Object.freeze(['all', 'pending', 'completed'])
export const GOAL_SORT_FIELDS = Object.freeze(['progress', 'createdAt', 'endDate'])
export const MAX_GOAL_TITLE_LENGTH = 200
export const MAX_GOAL_DESCRIPTION_LENGTH = 5000
export const MAX_GOAL_CATEGORY_LENGTH = 100
export const MAX_GOAL_UNIT_LENGTH = 50

const goalFields = new Set([
  'id',
  'title',
  'description',
  'category',
  'targetValue',
  'progress',
  'unit',
  'startDate',
  'endDate',
  'createdAt',
  'updatedAt',
  'completed',
  'completedAt',
  'archived',
  'archivedAt',
])
const editableFields = new Set([
  'title',
  'description',
  'category',
  'targetValue',
  'unit',
  'startDate',
  'endDate',
])
const filterFields = new Set([
  'status',
  'category',
  'includeArchived',
  'sortBy',
  'sortOrder',
])
const activityEventFields = new Set([
  'eventId',
  'sourceType',
  'entityId',
  'occurredAt',
  'progressBefore',
  'progressAfter',
])
const activityEventIdPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function assertAllowedKeys(value, allowedKeys, label) {
  for (const key of Object.keys(value)) {
    if (!allowedKeys.has(key)) {
      throw new GoalValidationError(`${label} contains an unsupported field: "${key}".`)
    }
  }
}

function normalizeText(value, field, maxLength, { optional = false } = {}) {
  if (optional && (value === undefined || value === null)) {
    return optional === 'nullable' ? null : ''
  }
  if (typeof value !== 'string') {
    throw new GoalValidationError(`${field} must be a string.`)
  }
  const normalized = value.trim()
  if (!normalized && !optional) {
    throw new GoalValidationError(`${field} cannot be empty.`)
  }
  if (normalized.length > maxLength) {
    throw new GoalValidationError(`${field} cannot exceed ${maxLength} characters.`)
  }
  return normalized
}

function normalizeDescription(value) {
  return normalizeText(value, 'Goal description', MAX_GOAL_DESCRIPTION_LENGTH, {
    optional: true,
  })
}

function normalizeCategory(value) {
  if (value === undefined || value === null) {
    return null
  }
  if (typeof value !== 'string') {
    throw new GoalValidationError('Goal category must be a string.')
  }
  const category = value.trim()
  if (category.length > MAX_GOAL_CATEGORY_LENGTH) {
    throw new GoalValidationError(
      `Goal category cannot exceed ${MAX_GOAL_CATEGORY_LENGTH} characters.`,
    )
  }
  return category || null
}

function normalizeTitle(value) {
  return normalizeText(value, 'Goal title', MAX_GOAL_TITLE_LENGTH)
}

function normalizeUnit(value) {
  return normalizeText(value, 'Goal unit', MAX_GOAL_UNIT_LENGTH)
}

export function validateGoalId(id) {
  if (
    typeof id !== 'string' ||
    !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(id)
  ) {
    throw new GoalValidationError(
      'Goal ID must be a non-empty string of up to 128 safe characters.',
    )
  }
  return id
}

export function validateGoalDate(value, fieldName = 'date') {
  const match = typeof value === 'string'
    ? value.match(/^(\d{4})-(\d{2})-(\d{2})$/)
    : null
  if (!match) {
    throw new GoalValidationError(`${fieldName} must be a valid YYYY-MM-DD date.`)
  }

  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
  const daysInMonth = [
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
  ][month - 1]

  if (year < 1 || !daysInMonth || day < 1 || day > daysInMonth) {
    throw new GoalValidationError(`${fieldName} must be a valid YYYY-MM-DD date.`)
  }
  return value
}

export function validateGoalMonth(month) {
  if (
    typeof month !== 'string' ||
    !/^(\d{4})-(0[1-9]|1[0-2])$/.test(month) ||
    Number(month.slice(0, 4)) < 1
  ) {
    throw new GoalValidationError('Month must be a valid YYYY-MM value.')
  }
  return month
}

function normalizeTargetValue(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new GoalValidationError('Goal targetValue must be a finite number greater than zero.')
  }
  return value
}

export function normalizeGoalProgress(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new GoalValidationError('Goal progress must be a finite non-negative number.')
  }
  return value
}

export function calculateCompletionPercentage(progress, targetValue) {
  const normalizedTarget = normalizeTargetValue(targetValue)
  const normalizedProgress = normalizeGoalProgress(progress)
  return Math.round(Math.min(normalizedProgress / normalizedTarget, 1) * 10_000) / 100
}

function normalizeDateRange(startDate, endDate) {
  validateGoalDate(startDate, 'startDate')
  validateGoalDate(endDate, 'endDate')
  if (startDate > endDate) {
    throw new GoalValidationError('Goal startDate cannot be later than endDate.')
  }
}

export function normalizeNewGoal(input) {
  if (!isRecord(input)) {
    throw new GoalValidationError('Goal details must be an object.')
  }
  assertAllowedKeys(input, new Set([...editableFields, 'progress']), 'Goal details')
  for (const field of ['title', 'targetValue', 'unit', 'startDate', 'endDate']) {
    if (!Object.hasOwn(input, field)) {
      throw new GoalValidationError(`Goal ${field} is required.`)
    }
  }

  const goal = {
    title: normalizeTitle(input.title),
    description: normalizeDescription(input.description),
    category: normalizeCategory(input.category),
    targetValue: normalizeTargetValue(input.targetValue),
    progress: normalizeGoalProgress(input.progress ?? 0),
    unit: normalizeUnit(input.unit),
    startDate: input.startDate,
    endDate: input.endDate,
  }
  normalizeDateRange(goal.startDate, goal.endDate)
  goal.progress = Math.min(goal.progress, goal.targetValue)
  return goal
}

export function normalizeGoalChanges(changes) {
  if (!isRecord(changes)) {
    throw new GoalValidationError('Goal changes must be an object.')
  }
  assertAllowedKeys(changes, editableFields, 'Goal changes')

  const normalized = {}
  if (Object.hasOwn(changes, 'title')) {
    normalized.title = normalizeTitle(changes.title)
  }
  if (Object.hasOwn(changes, 'description')) {
    normalized.description = normalizeDescription(changes.description)
  }
  if (Object.hasOwn(changes, 'category')) {
    normalized.category = normalizeCategory(changes.category)
  }
  if (Object.hasOwn(changes, 'targetValue')) {
    normalized.targetValue = normalizeTargetValue(changes.targetValue)
  }
  if (Object.hasOwn(changes, 'unit')) {
    normalized.unit = normalizeUnit(changes.unit)
  }
  if (Object.hasOwn(changes, 'startDate')) {
    normalized.startDate = changes.startDate
  }
  if (Object.hasOwn(changes, 'endDate')) {
    normalized.endDate = changes.endDate
  }

  return normalized
}

export function validateGoalRecord(goal) {
  if (!isRecord(goal)) {
    throw new GoalValidationError('Stored goal must be an object.')
  }
  assertAllowedKeys(goal, goalFields, 'Stored goal')
  if (Object.keys(goal).length !== goalFields.size) {
    throw new GoalValidationError('Stored goal is missing required fields.')
  }

  validateGoalId(goal.id)
  if (typeof goal.title !== 'string' || normalizeTitle(goal.title) !== goal.title) {
    throw new GoalValidationError('Stored goal title is invalid.')
  }
  if (
    typeof goal.description !== 'string' ||
    normalizeDescription(goal.description) !== goal.description
  ) {
    throw new GoalValidationError('Stored goal description is invalid.')
  }
  if (
    goal.category !== null &&
    (typeof goal.category !== 'string' ||
      normalizeCategory(goal.category) !== goal.category)
  ) {
    throw new GoalValidationError('Stored goal category is invalid.')
  }
  normalizeTargetValue(goal.targetValue)
  normalizeGoalProgress(goal.progress)
  if (goal.progress > goal.targetValue) {
    throw new GoalValidationError('Stored goal progress cannot exceed its target.')
  }
  if (typeof goal.unit !== 'string' || normalizeUnit(goal.unit) !== goal.unit) {
    throw new GoalValidationError('Stored goal unit is invalid.')
  }
  normalizeDateRange(goal.startDate, goal.endDate)

  for (const field of ['createdAt', 'updatedAt']) {
    if (!Number.isSafeInteger(goal[field]) || goal[field] < 0) {
      throw new GoalValidationError(`Stored goal ${field} timestamp is invalid.`)
    }
  }
  if (goal.updatedAt < goal.createdAt) {
    throw new GoalValidationError('Stored goal updatedAt cannot precede createdAt.')
  }
  if (typeof goal.completed !== 'boolean' || goal.completed !== (goal.progress >= goal.targetValue)) {
    throw new GoalValidationError('Stored goal completion status does not match its progress.')
  }
  if (
    goal.completed !== (goal.completedAt !== null) ||
    (goal.completedAt !== null &&
      (!Number.isSafeInteger(goal.completedAt) ||
        goal.completedAt < goal.createdAt ||
        goal.completedAt > goal.updatedAt))
  ) {
    throw new GoalValidationError('Stored goal completion timestamps are inconsistent.')
  }
  if (typeof goal.archived !== 'boolean') {
    throw new GoalValidationError('Stored goal archive status is invalid.')
  }
  if (
    goal.archived !== (goal.archivedAt !== null) ||
    (goal.archivedAt !== null &&
      (!Number.isSafeInteger(goal.archivedAt) ||
        goal.archivedAt < goal.createdAt ||
        goal.archivedAt > goal.updatedAt))
  ) {
    throw new GoalValidationError('Stored goal archive timestamps are inconsistent.')
  }

  return goal
}

export function validateGoalCollection(goals) {
  if (!Array.isArray(goals)) {
    throw new GoalValidationError('Stored goals must be an array.')
  }
  const ids = new Set()
  for (const goal of goals) {
    validateGoalRecord(goal)
    if (ids.has(goal.id)) {
      throw new GoalValidationError(`Stored goal ID "${goal.id}" is duplicated.`)
    }
    ids.add(goal.id)
  }
  return goals
}

export function validateGoalActivityEventId(eventId) {
  if (typeof eventId !== 'string' || !activityEventIdPattern.test(eventId)) {
    throw new GoalValidationError(
      'Activity event ID must be a non-empty string of safe characters.',
    )
  }
  return eventId
}

export function validateGoalActivityEvent(event) {
  if (!isRecord(event)) {
    throw new GoalValidationError('Stored goal activity event must be an object.')
  }
  assertAllowedKeys(event, activityEventFields, 'Stored goal activity event')
  if (Object.keys(event).length !== activityEventFields.size) {
    throw new GoalValidationError('Stored goal activity event is missing required fields.')
  }

  validateGoalActivityEventId(event.eventId)
  if (event.sourceType !== 'goal.progress-increased') {
    throw new GoalValidationError('Stored goal activity event source type is invalid.')
  }
  validateGoalId(event.entityId)
  if (!Number.isSafeInteger(event.occurredAt) || event.occurredAt < 0) {
    throw new GoalValidationError('Stored goal activity event timestamp is invalid.')
  }
  normalizeGoalProgress(event.progressBefore)
  normalizeGoalProgress(event.progressAfter)
  if (event.progressAfter <= event.progressBefore) {
    throw new GoalValidationError(
      'Stored goal activity event must record an increase in progress.',
    )
  }
  return event
}

export function validateGoalActivityEvents(events) {
  if (!Array.isArray(events)) {
    throw new GoalValidationError('Stored goal activity events must be an array.')
  }

  const eventIds = new Set()
  for (const event of events) {
    validateGoalActivityEvent(event)
    if (eventIds.has(event.eventId)) {
      throw new GoalValidationError(
        `Stored goal activity event ID "${event.eventId}" is duplicated.`,
      )
    }
    eventIds.add(event.eventId)
  }
  return events
}

export function normalizeGoalFilters(options = {}) {
  if (!isRecord(options)) {
    throw new GoalValidationError('Goal filters must be an object.')
  }
  assertAllowedKeys(options, filterFields, 'Goal filters')

  const filters = {
    status: options.status === undefined ? 'all' : options.status,
    category: options.category,
    includeArchived: options.includeArchived === undefined ? false : options.includeArchived,
    sortBy: options.sortBy === undefined ? 'createdAt' : options.sortBy,
    sortOrder: options.sortOrder === undefined ? 'asc' : options.sortOrder,
  }
  if (!GOAL_STATUSES.includes(filters.status)) {
    throw new GoalValidationError(
      `Goal status must be one of: ${GOAL_STATUSES.join(', ')}.`,
    )
  }
  if (filters.category !== undefined && filters.category !== null) {
    filters.category = normalizeCategory(filters.category)
    if (filters.category === null) {
      throw new GoalValidationError('Goal category filter cannot be empty.')
    }
  }
  if (typeof filters.includeArchived !== 'boolean') {
    throw new GoalValidationError('includeArchived must be a boolean.')
  }
  if (!GOAL_SORT_FIELDS.includes(filters.sortBy)) {
    throw new GoalValidationError(
      `sortBy must be one of: ${GOAL_SORT_FIELDS.join(', ')}.`,
    )
  }
  if (!['asc', 'desc'].includes(filters.sortOrder)) {
    throw new GoalValidationError('sortOrder must be "asc" or "desc".')
  }

  return filters
}
