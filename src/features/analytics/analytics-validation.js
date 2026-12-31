import { AnalyticsValidationError } from './analytics-errors.js'

export const MAX_ANALYTICS_RANGE_DAYS = 3660
export const DEFAULT_FOCUS_TARGET_MS_PER_DAY = 90 * 60 * 1000
export const ANALYTICS_SOURCE_NAMES = Object.freeze([
  'tasks',
  'focusSessions',
  'goals',
  'streak',
  'scores',
])

const datePattern = /^(\d{4})-(\d{2})-(\d{2})$/
const supportedPeriods = new Set([
  'today',
  'yesterday',
  'last7Days',
  'last30Days',
  'currentWeek',
  'previousWeek',
  'currentMonth',
  'previousMonth',
])
const supportedOptions = new Set([
  'sourceProviders',
  'clock',
  'timeZone',
  'focusTargetMsPerDay',
])

export function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function assertOnlyKeys(value, allowed, label) {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) {
      throw new AnalyticsValidationError(
        `${label} contains an unsupported field: "${key}".`,
      )
    }
  }
}

export function validateAnalyticsOptions(options) {
  if (!isRecord(options)) {
    throw new AnalyticsValidationError('Analytics service options must be an object.')
  }
  assertOnlyKeys(options, supportedOptions, 'Analytics service options')
  if (options.clock !== undefined && typeof options.clock !== 'function') {
    throw new AnalyticsValidationError('clock must be a function returning a timestamp.')
  }
  if (
    options.focusTargetMsPerDay !== undefined &&
    (!Number.isSafeInteger(options.focusTargetMsPerDay) ||
      options.focusTargetMsPerDay <= 0)
  ) {
    throw new AnalyticsValidationError(
      'focusTargetMsPerDay must be a positive safe integer.',
    )
  }
  const providers =
    options.sourceProviders === undefined ? {} : options.sourceProviders
  if (!isRecord(providers)) {
    throw new AnalyticsValidationError('sourceProviders must be an object.')
  }
  assertOnlyKeys(providers, new Set(ANALYTICS_SOURCE_NAMES), 'sourceProviders')
  for (const [name, provider] of Object.entries(providers)) {
    if (provider !== undefined && provider !== null && typeof provider !== 'function') {
      throw new AnalyticsValidationError(`sourceProviders.${name} must be a function.`)
    }
  }
  return {
    providers: Object.freeze({ ...providers }),
    clock: options.clock === undefined ? () => Date.now() : options.clock,
    timeZone:
      options.timeZone === undefined ? getBrowserTimeZone() : options.timeZone,
    focusTargetMsPerDay:
      options.focusTargetMsPerDay ?? DEFAULT_FOCUS_TARGET_MS_PER_DAY,
  }
}

function getBrowserTimeZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  } catch {
    return 'UTC'
  }
}

export function createAnalyticsDateFormatter(timeZone) {
  if (typeof timeZone !== 'string' || !timeZone.trim()) {
    throw new AnalyticsValidationError('timeZone must be a valid IANA time zone.')
  }
  try {
    return new Intl.DateTimeFormat('en-US-u-ca-gregory-nu-latn', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    })
  } catch (error) {
    throw new AnalyticsValidationError(`Invalid IANA time zone: "${timeZone}".`, {
      cause: error,
    })
  }
}

export function validateAnalyticsDate(value, fieldName = 'date') {
  const match = typeof value === 'string' ? value.match(datePattern) : null
  if (!match) {
    throw new AnalyticsValidationError(`${fieldName} must be a valid YYYY-MM-DD date.`)
  }
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) {
    throw new AnalyticsValidationError(`${fieldName} must be a valid YYYY-MM-DD date.`)
  }
  return value
}

export function daysInMonth(year, month) {
  const leap =
    year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
  return [
    31,
    leap ? 29 : 28,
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

function utcDate(year, month, day) {
  const value = new Date(0)
  value.setUTCHours(0, 0, 0, 0)
  value.setUTCFullYear(year, month - 1, day)
  return value
}

export function dateOrdinal(date) {
  validateAnalyticsDate(date)
  const [year, month, day] = date.split('-').map(Number)
  return utcDate(year, month, day).getTime() / 86_400_000
}

export function dateFromOrdinal(ordinal) {
  if (!Number.isSafeInteger(ordinal)) {
    throw new AnalyticsValidationError('Calendar day ordinal must be an integer.')
  }
  const value = new Date(ordinal * 86_400_000)
  const year = String(value.getUTCFullYear()).padStart(4, '0')
  const month = String(value.getUTCMonth() + 1).padStart(2, '0')
  const day = String(value.getUTCDate()).padStart(2, '0')
  return validateAnalyticsDate(`${year}-${month}-${day}`)
}

export function addCalendarDays(date, amount) {
  validateAnalyticsDate(date)
  if (!Number.isSafeInteger(amount)) {
    throw new AnalyticsValidationError('Calendar day offset must be an integer.')
  }
  return dateFromOrdinal(dateOrdinal(date) + amount)
}

export function dateFromTimestamp(timestamp, formatter, fieldName = 'timestamp') {
  if (!Number.isSafeInteger(timestamp) || timestamp < 0 || timestamp > 253402300799999) {
    throw new AnalyticsValidationError(
      `${fieldName} must be a valid non-negative Unix millisecond timestamp.`,
    )
  }
  const parts = formatter.formatToParts(new Date(timestamp))
  const get = (type) => parts.find((part) => part.type === type)?.value
  const year = get('year')
  const month = get('month')
  const day = get('day')
  if (!year || !month || !day) {
    throw new AnalyticsValidationError(`Could not derive a calendar date from ${fieldName}.`)
  }
  return validateAnalyticsDate(
    `${year.padStart(4, '0')}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`,
  )
}

export function validateAnalyticsTimestamp(timestamp, fieldName = 'timestamp') {
  if (!Number.isSafeInteger(timestamp) || timestamp < 0 || timestamp > 253402300799999) {
    throw new AnalyticsValidationError(
      `${fieldName} must be a valid non-negative Unix millisecond timestamp.`,
    )
  }
  return timestamp
}

export function validateAnalyticsId(id, label) {
  if (typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/.test(id)) {
    throw new AnalyticsValidationError(`${label} must have a valid stable ID.`)
  }
  return id
}

export function dateAtTimestamp(timestamp, formatter, label) {
  return dateFromTimestamp(
    validateAnalyticsTimestamp(timestamp, label),
    formatter,
    label,
  )
}

function monthStart(date) {
  return `${date.slice(0, 7)}-01`
}

function previousMonthStart(date) {
  const [year, month] = date.slice(0, 7).split('-').map(Number)
  return month === 1
    ? `${String(year - 1).padStart(4, '0')}-12-01`
    : `${String(year).padStart(4, '0')}-${String(month - 1).padStart(2, '0')}-01`
}

function monthEnd(date) {
  const year = Number(date.slice(0, 4))
  const month = Number(date.slice(5, 7))
  return `${date.slice(0, 7)}-${String(daysInMonth(year, month)).padStart(2, '0')}`
}

function resolveDateInput(input, today) {
  if (input === undefined) input = 'last7Days'
  if (typeof input === 'string') {
    if (!supportedPeriods.has(input)) {
      throw new AnalyticsValidationError(`Unsupported analytics period: "${input}".`)
    }
    switch (input) {
      case 'today':
        return { type: input, startDate: today, endDate: today }
      case 'yesterday': {
        const yesterday = addCalendarDays(today, -1)
        return { type: input, startDate: yesterday, endDate: yesterday }
      }
      case 'last7Days':
      case 'last30Days': {
        const days = input === 'last7Days' ? 7 : 30
        return {
          type: input,
          startDate: addCalendarDays(today, 1 - days),
          endDate: today,
        }
      }
      case 'currentWeek': {
        const mondayOffset = ((dateOrdinal(today) + 3) % 7 + 7) % 7
        return {
          type: input,
          startDate: addCalendarDays(today, -mondayOffset),
          endDate: today,
        }
      }
      case 'previousWeek': {
        const mondayOffset = ((dateOrdinal(today) + 3) % 7 + 7) % 7
        const currentMonday = addCalendarDays(today, -mondayOffset)
        return {
          type: input,
          startDate: addCalendarDays(currentMonday, -7),
          endDate: addCalendarDays(currentMonday, -1),
        }
      }
      case 'currentMonth':
        return { type: input, startDate: monthStart(today), endDate: today }
      case 'previousMonth': {
        const startDate = previousMonthStart(today)
        return { type: input, startDate, endDate: monthEnd(startDate) }
      }
      default:
        break
    }
  }
  if (!isRecord(input)) {
    throw new AnalyticsValidationError(
      'period must be a supported preset or an object with startDate and endDate.',
    )
  }
  assertOnlyKeys(input, new Set(['startDate', 'endDate']), 'Custom period')
  validateAnalyticsDate(input.startDate, 'startDate')
  validateAnalyticsDate(input.endDate, 'endDate')
  if (input.startDate > input.endDate) {
    throw new AnalyticsValidationError('startDate cannot be later than endDate.')
  }
  if (input.endDate > today) {
    throw new AnalyticsValidationError('Analytics periods cannot end in the future.')
  }
  const days = dateOrdinal(input.endDate) - dateOrdinal(input.startDate) + 1
  if (days > MAX_ANALYTICS_RANGE_DAYS) {
    throw new AnalyticsValidationError(
      `An analytics period cannot exceed ${MAX_ANALYTICS_RANGE_DAYS} days.`,
    )
  }
  return { type: 'custom', startDate: input.startDate, endDate: input.endDate }
}

export function resolveAnalyticsPeriod(input, nowTimestamp, formatter) {
  validateAnalyticsTimestamp(nowTimestamp, 'clock timestamp')
  const today = dateFromTimestamp(nowTimestamp, formatter, 'clock timestamp')
  const period = resolveDateInput(input, today)
  const days = dateOrdinal(period.endDate) - dateOrdinal(period.startDate) + 1
  if (days > MAX_ANALYTICS_RANGE_DAYS) {
    throw new AnalyticsValidationError(
      `An analytics period cannot exceed ${MAX_ANALYTICS_RANGE_DAYS} days.`,
    )
  }
  return Object.freeze({ ...period, days, asOfDate: today })
}

export function resolveDateRange(startDate, endDate, nowTimestamp, formatter) {
  const current = resolveAnalyticsPeriod(
    { startDate, endDate },
    nowTimestamp,
    formatter,
  )
  return current
}
