import { StreakValidationError } from './streak-errors.js'

export const STREAK_STORAGE_KEY = 'evolve.streaks.v1'
export const STREAK_SCHEMA_VERSION = 1
export const DEFAULT_ACTIVITY_SOURCES = Object.freeze([
  'task.completed',
  'focusSession.completed',
  'goal.progress',
])
export const MAX_ACTIVITY_TIMESTAMP = Date.UTC(9999, 11, 30)

const activityFields = new Set(['id', 'sourceType', 'sourceId', 'timestamp'])
const activityInputFields = new Set(['sourceType', 'sourceId', 'timestamp'])
const historyOptionFields = new Set(['startDate', 'endDate', 'sourceType'])
const idPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/
const sourceTypePattern = /^[a-z][A-Za-z0-9]*(?:[._-][A-Za-z0-9]+)*$/

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function assertAllowedKeys(value, allowedKeys, label) {
  for (const key of Object.keys(value)) {
    if (!allowedKeys.has(key)) {
      throw new StreakValidationError(`${label} contains an unsupported field: "${key}".`)
    }
  }
}

export function validateActivityId(id, field = 'Activity ID') {
  if (typeof id !== 'string' || !idPattern.test(id)) {
    throw new StreakValidationError(`${field} must be a non-empty string of safe characters.`)
  }
  return id
}

export function validateSourceType(sourceType) {
  if (typeof sourceType !== 'string' || !sourceTypePattern.test(sourceType)) {
    throw new StreakValidationError(
      'sourceType must start with a lowercase letter and contain only letters, numbers, dots, underscores, or hyphens.',
    )
  }
  return sourceType
}

export function validateActivityTimestamp(timestamp) {
  if (
    !Number.isSafeInteger(timestamp) ||
    timestamp < 0 ||
    timestamp > MAX_ACTIVITY_TIMESTAMP
  ) {
    throw new StreakValidationError(
      'Activity timestamp must be a valid non-negative Unix millisecond timestamp.',
    )
  }
  return timestamp
}

export function validateCalendarDate(date, fieldName = 'date') {
  const match = typeof date === 'string'
    ? date.match(/^(\d{4})-(\d{2})-(\d{2})$/)
    : null
  if (!match) {
    throw new StreakValidationError(`${fieldName} must be a valid YYYY-MM-DD date.`)
  }

  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
  const daysInMonth = calendarDaysInMonth(year, month, leapYear)
  if (year < 1 || !daysInMonth || day < 1 || day > daysInMonth) {
    throw new StreakValidationError(`${fieldName} must be a valid YYYY-MM-DD date.`)
  }
  return date
}

export function calendarDaysInMonth(year, month, leapYearOverride) {
  const leapYear =
    leapYearOverride ??
    (year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0))
  return [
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
}

export function validateCalendarMonth(month) {
  if (
    typeof month !== 'string' ||
    !/^(\d{4})-(0[1-9]|1[0-2])$/.test(month) ||
    Number(month.slice(0, 4)) < 1
  ) {
    throw new StreakValidationError('Month must be a valid YYYY-MM value.')
  }
  return month
}

export function normalizeActivityInput(input) {
  if (!isRecord(input)) {
    throw new StreakValidationError('Activity details must be an object.')
  }
  assertAllowedKeys(input, activityInputFields, 'Activity details')

  const sourceType = validateSourceType(input.sourceType)
  const sourceId = validateActivityId(input.sourceId, 'sourceId')
  const timestamp = input.timestamp === undefined
    ? undefined
    : validateActivityTimestamp(input.timestamp)

  return { sourceType, sourceId, timestamp }
}

export function validateActivityRecord(activity) {
  if (!isRecord(activity)) {
    throw new StreakValidationError('Stored activity must be an object.')
  }
  assertAllowedKeys(activity, activityFields, 'Stored activity')
  if (Object.keys(activity).length !== activityFields.size) {
    throw new StreakValidationError('Stored activity is missing required fields.')
  }

  validateActivityId(activity.id)
  validateSourceType(activity.sourceType)
  validateActivityId(activity.sourceId, 'Stored activity sourceId')
  validateActivityTimestamp(activity.timestamp)
  return activity
}

export function validateActivityCollection(activities) {
  if (!Array.isArray(activities)) {
    throw new StreakValidationError('Stored activities must be an array.')
  }
  const ids = new Set()
  const sourceEvents = new Set()
  for (const activity of activities) {
    validateActivityRecord(activity)
    if (ids.has(activity.id)) {
      throw new StreakValidationError(`Stored activity ID "${activity.id}" is duplicated.`)
    }
    const sourceEventKey = JSON.stringify([activity.sourceType, activity.sourceId])
    if (sourceEvents.has(sourceEventKey)) {
      throw new StreakValidationError(
        `Stored source event "${activity.sourceType}:${activity.sourceId}" is duplicated.`,
      )
    }
    ids.add(activity.id)
    sourceEvents.add(sourceEventKey)
  }
  return activities
}

export function normalizeHistoryOptions(options) {
  if (!isRecord(options)) {
    throw new StreakValidationError('Activity history options must be an object.')
  }
  assertAllowedKeys(options, historyOptionFields, 'Activity history options')
  if (options.startDate === undefined || options.endDate === undefined) {
    throw new StreakValidationError('Activity history requires startDate and endDate.')
  }
  validateCalendarDate(options.startDate, 'startDate')
  validateCalendarDate(options.endDate, 'endDate')
  if (options.startDate > options.endDate) {
    throw new StreakValidationError('startDate cannot be later than endDate.')
  }
  if (options.sourceType !== undefined) {
    validateSourceType(options.sourceType)
  }
  return {
    startDate: options.startDate,
    endDate: options.endDate,
    sourceType: options.sourceType,
  }
}
