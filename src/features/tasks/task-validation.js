import { TaskValidationError } from './task-errors.js'

export const TASK_PRIORITIES = Object.freeze(['low', 'medium', 'high'])
export const TASK_SORT_FIELDS = Object.freeze(['createdAt', 'dueDate', 'priority'])
export const TASK_STATUSES = Object.freeze(['all', 'pending', 'completed'])
export const MAX_TASK_TITLE_LENGTH = 200
export const MAX_TASK_DESCRIPTION_LENGTH = 5000

const taskFields = new Set([
  'id',
  'title',
  'description',
  'priority',
  'dueDate',
  'createdAt',
  'updatedAt',
  'completed',
  'completedAt',
])
const editableFields = new Set(['title', 'description', 'priority', 'dueDate'])
const filterFields = new Set([
  'status',
  'priority',
  'dueDate',
  'dueAfter',
  'dueBefore',
  'sortBy',
  'sortOrder',
])
const activityEventFields = new Set([
  'eventId',
  'sourceType',
  'entityId',
  'occurredAt',
])
const activityEventIdPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function assertAllowedKeys(value, allowedKeys, label) {
  for (const key of Object.keys(value)) {
    if (!allowedKeys.has(key)) {
      throw new TaskValidationError(`${label} contains an unsupported field: "${key}".`)
    }
  }
}

export function validateTaskId(id) {
  if (
    typeof id !== 'string' ||
    !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(id)
  ) {
    throw new TaskValidationError(
      'Task ID must be a non-empty string of up to 128 safe characters.',
    )
  }

  return id
}

export function validateDueDate(value, fieldName = 'dueDate') {
  if (
    typeof value !== 'string' ||
    !/^(\d{4})-(\d{2})-(\d{2})$/.test(value)
  ) {
    throw new TaskValidationError(`${fieldName} must be a valid YYYY-MM-DD date.`)
  }

  const [, yearText, monthText, dayText] = value.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  const year = Number(yearText)
  const month = Number(monthText)
  const day = Number(dayText)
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

  if (!daysInMonth || day < 1 || day > daysInMonth) {
    throw new TaskValidationError(`${fieldName} must be a valid YYYY-MM-DD date.`)
  }

  return value
}

function normalizeTitle(value) {
  if (typeof value !== 'string') {
    throw new TaskValidationError('Task title must be a string.')
  }

  const title = value.trim()
  if (!title) {
    throw new TaskValidationError('Task title cannot be empty.')
  }
  if (title.length > MAX_TASK_TITLE_LENGTH) {
    throw new TaskValidationError(
      `Task title cannot exceed ${MAX_TASK_TITLE_LENGTH} characters.`,
    )
  }

  return title
}

function normalizeDescription(value) {
  if (value === null || value === undefined) {
    return ''
  }
  if (typeof value !== 'string') {
    throw new TaskValidationError('Task description must be a string.')
  }

  const description = value.trim()
  if (description.length > MAX_TASK_DESCRIPTION_LENGTH) {
    throw new TaskValidationError(
      `Task description cannot exceed ${MAX_TASK_DESCRIPTION_LENGTH} characters.`,
    )
  }

  return description
}

function normalizePriority(value) {
  if (!TASK_PRIORITIES.includes(value)) {
    throw new TaskValidationError(
      `Task priority must be one of: ${TASK_PRIORITIES.join(', ')}.`,
    )
  }
  return value
}

function normalizeDueDate(value) {
  if (value === null || value === undefined) {
    return null
  }
  return validateDueDate(value)
}

export function normalizeNewTask(input) {
  if (!isRecord(input)) {
    throw new TaskValidationError('Task details must be an object.')
  }
  assertAllowedKeys(input, editableFields, 'Task details')
  if (!Object.hasOwn(input, 'title')) {
    throw new TaskValidationError('Task title is required.')
  }

  return {
    title: normalizeTitle(input.title),
    description: normalizeDescription(input.description),
    priority: input.priority === undefined ? 'medium' : normalizePriority(input.priority),
    dueDate: normalizeDueDate(input.dueDate),
  }
}

export function normalizeTaskChanges(changes) {
  if (!isRecord(changes)) {
    throw new TaskValidationError('Task changes must be an object.')
  }
  assertAllowedKeys(changes, editableFields, 'Task changes')

  const normalized = {}
  if (Object.hasOwn(changes, 'title')) {
    normalized.title = normalizeTitle(changes.title)
  }
  if (Object.hasOwn(changes, 'description')) {
    normalized.description = normalizeDescription(changes.description)
  }
  if (Object.hasOwn(changes, 'priority')) {
    normalized.priority = normalizePriority(changes.priority)
  }
  if (Object.hasOwn(changes, 'dueDate')) {
    normalized.dueDate = normalizeDueDate(changes.dueDate)
  }

  return normalized
}

export function validateTaskRecord(task) {
  if (!isRecord(task)) {
    throw new TaskValidationError('Stored task must be an object.')
  }
  assertAllowedKeys(task, taskFields, 'Stored task')
  if (Object.keys(task).length !== taskFields.size) {
    throw new TaskValidationError('Stored task is missing required fields.')
  }

  validateTaskId(task.id)
  if (typeof task.title !== 'string' || normalizeTitle(task.title) !== task.title) {
    throw new TaskValidationError('Stored task title is invalid.')
  }
  if (
    typeof task.description !== 'string' ||
    normalizeDescription(task.description) !== task.description
  ) {
    throw new TaskValidationError('Stored task description is invalid.')
  }
  normalizePriority(task.priority)
  if (task.dueDate !== null) {
    validateDueDate(task.dueDate)
  }

  for (const field of ['createdAt', 'updatedAt']) {
    if (!Number.isSafeInteger(task[field]) || task[field] < 0) {
      throw new TaskValidationError(`Stored task ${field} timestamp is invalid.`)
    }
  }
  if (task.updatedAt < task.createdAt) {
    throw new TaskValidationError('Stored task updatedAt cannot precede createdAt.')
  }
  if (typeof task.completed !== 'boolean') {
    throw new TaskValidationError('Stored task completion status is invalid.')
  }
  if (
    task.completed !== (task.completedAt !== null) ||
    (task.completedAt !== null &&
      (!Number.isSafeInteger(task.completedAt) ||
        task.completedAt < task.createdAt ||
        task.completedAt > task.updatedAt))
  ) {
    throw new TaskValidationError('Stored task completion timestamps are inconsistent.')
  }

  return task
}

export function validateTaskCollection(tasks) {
  if (!Array.isArray(tasks)) {
    throw new TaskValidationError('Stored tasks must be an array.')
  }

  const ids = new Set()
  for (const task of tasks) {
    validateTaskRecord(task)
    if (ids.has(task.id)) {
      throw new TaskValidationError(`Stored task ID "${task.id}" is duplicated.`)
    }
    ids.add(task.id)
  }

  return tasks
}

export function validateTaskActivityEventId(eventId) {
  if (typeof eventId !== 'string' || !activityEventIdPattern.test(eventId)) {
    throw new TaskValidationError(
      'Activity event ID must be a non-empty string of safe characters.',
    )
  }
  return eventId
}

export function validateTaskActivityEvent(event) {
  if (!isRecord(event)) {
    throw new TaskValidationError('Stored task activity event must be an object.')
  }
  assertAllowedKeys(event, activityEventFields, 'Stored task activity event')
  if (Object.keys(event).length !== activityEventFields.size) {
    throw new TaskValidationError('Stored task activity event is missing required fields.')
  }

  validateTaskActivityEventId(event.eventId)
  if (event.sourceType !== 'task.completed') {
    throw new TaskValidationError('Stored task activity event source type is invalid.')
  }
  validateTaskId(event.entityId)
  if (!Number.isSafeInteger(event.occurredAt) || event.occurredAt < 0) {
    throw new TaskValidationError('Stored task activity event timestamp is invalid.')
  }
  return event
}

export function validateTaskActivityEvents(events) {
  if (!Array.isArray(events)) {
    throw new TaskValidationError('Stored task activity events must be an array.')
  }

  const eventIds = new Set()
  for (const event of events) {
    validateTaskActivityEvent(event)
    if (eventIds.has(event.eventId)) {
      throw new TaskValidationError(
        `Stored task activity event ID "${event.eventId}" is duplicated.`,
      )
    }
    eventIds.add(event.eventId)
  }

  return events
}

export function normalizeTaskFilters(options = {}) {
  if (!isRecord(options)) {
    throw new TaskValidationError('Task filters must be an object.')
  }
  assertAllowedKeys(options, filterFields, 'Task filters')

  const filters = {
    status: options.status === undefined ? 'all' : options.status,
    priority: options.priority,
    dueDate: options.dueDate,
    dueAfter: options.dueAfter,
    dueBefore: options.dueBefore,
    sortBy: options.sortBy === undefined ? 'createdAt' : options.sortBy,
    sortOrder: options.sortOrder === undefined ? 'asc' : options.sortOrder,
  }

  if (!TASK_STATUSES.includes(filters.status)) {
    throw new TaskValidationError(
      `Task status must be one of: ${TASK_STATUSES.join(', ')}.`,
    )
  }
  if (filters.priority !== undefined) {
    normalizePriority(filters.priority)
  }
  for (const field of ['dueDate', 'dueAfter', 'dueBefore']) {
    if (filters[field] !== undefined) {
      validateDueDate(filters[field], field)
    }
  }
  if (
    filters.dueAfter !== undefined &&
    filters.dueBefore !== undefined &&
    filters.dueAfter > filters.dueBefore
  ) {
    throw new TaskValidationError('dueAfter cannot be later than dueBefore.')
  }
  if (!TASK_SORT_FIELDS.includes(filters.sortBy)) {
    throw new TaskValidationError(
      `sortBy must be one of: ${TASK_SORT_FIELDS.join(', ')}.`,
    )
  }
  if (!['asc', 'desc'].includes(filters.sortOrder)) {
    throw new TaskValidationError('sortOrder must be "asc" or "desc".')
  }

  return filters
}
