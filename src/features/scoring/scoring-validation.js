import { ScoringValidationError } from './scoring-errors.js'

export const SCORING_STORAGE_KEY = 'evolve.scoring.v1'
export const SCORING_SCHEMA_VERSION = 1
export const MAX_RECALCULATION_DAYS = 3660
export const SCORE_COMPONENT_KEYS = Object.freeze([
  'tasks',
  'focusSessions',
  'monthlyGoals',
  'consistency',
])
export const DEFAULT_SCORING_CONFIG = Object.freeze({
  weights: Object.freeze({
    tasks: 40,
    focusSessions: 30,
    monthlyGoals: 20,
    consistency: 10,
  }),
  focusTargetMs: 90 * 60 * 1000,
  maxTasksPerDay: 10,
  maxGoalsPerMonth: 5,
})
export const MAX_SCORING_TIMESTAMP = Date.UTC(9999, 11, 30)

const configFields = new Set([
  'weights',
  'focusTargetMs',
  'maxTasksPerDay',
  'maxGoalsPerMonth',
])
const scoreRecordFields = new Set([
  'date',
  'timeZone',
  'score',
  'maxScore',
  'percentage',
  'components',
  'missingData',
  'config',
])
const sourceProviderKeys = new Set([
  'tasks',
  'focusSessions',
  'goals',
  'consistency',
])
const datePattern = /^(\d{4})-(\d{2})-(\d{2})$/
const idPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function assertAllowedKeys(value, allowedKeys, label) {
  for (const key of Object.keys(value)) {
    if (!allowedKeys.has(key)) {
      throw new ScoringValidationError(`${label} contains an unsupported field: "${key}".`)
    }
  }
}

export function validateScoreDate(date, fieldName = 'date') {
  const match = typeof date === 'string' ? date.match(datePattern) : null
  if (!match) {
    throw new ScoringValidationError(`${fieldName} must be a valid YYYY-MM-DD date.`)
  }
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const daysInMonth = calendarDaysInMonth(year, month)
  if (year < 1 || !daysInMonth || day < 1 || day > daysInMonth) {
    throw new ScoringValidationError(`${fieldName} must be a valid YYYY-MM-DD date.`)
  }
  return date
}

export function calendarDaysInMonth(year, month) {
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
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

export function validateScoreMonth(month) {
  if (
    typeof month !== 'string' ||
    !/^\d{4}-(0[1-9]|1[0-2])$/.test(month) ||
    Number(month.slice(0, 4)) < 1
  ) {
    throw new ScoringValidationError('Month must be a valid YYYY-MM value.')
  }
  return month
}

export function validateScoringTimestamp(timestamp, fieldName = 'timestamp') {
  if (
    !Number.isSafeInteger(timestamp) ||
    timestamp < 0 ||
    timestamp > MAX_SCORING_TIMESTAMP
  ) {
    throw new ScoringValidationError(
      `${fieldName} must be a valid non-negative Unix millisecond timestamp.`,
    )
  }
  return timestamp
}

export function createScoringDateFormatter(timeZone) {
  if (typeof timeZone !== 'string' || !timeZone.trim()) {
    throw new ScoringValidationError('timeZone must be a valid IANA time zone.')
  }
  try {
    return new Intl.DateTimeFormat('en-US-u-ca-gregory-nu-latn', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    })
  } catch (error) {
    throw new ScoringValidationError(`Invalid IANA time zone: "${timeZone}".`, {
      cause: error,
    })
  }
}

export function dateInScoringTimeZone(timestamp, formatter) {
  validateScoringTimestamp(timestamp)
  const parts = formatter.formatToParts(new Date(timestamp))
  const value = (type) => parts.find((part) => part.type === type)?.value
  const year = value('year')
  const month = value('month')
  const day = value('day')
  if (!year || !month || !day) {
    throw new ScoringValidationError('Could not derive a calendar date from a timestamp.')
  }
  const date = `${year.padStart(4, '0')}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`
  return validateScoreDate(date)
}

export function normalizeScoringConfig(config = {}) {
  if (!isRecord(config)) {
    throw new ScoringValidationError('Scoring config must be an object.')
  }
  assertAllowedKeys(config, configFields, 'Scoring config')

  const weights = { ...DEFAULT_SCORING_CONFIG.weights }
  if (config.weights !== undefined) {
    if (!isRecord(config.weights)) {
      throw new ScoringValidationError('Scoring weights must be an object.')
    }
    assertAllowedKeys(config.weights, new Set(SCORE_COMPONENT_KEYS), 'Scoring weights')
    Object.assign(weights, config.weights)
  }
  for (const component of SCORE_COMPONENT_KEYS) {
    if (
      typeof weights[component] !== 'number' ||
      !Number.isFinite(weights[component]) ||
      weights[component] < 0
    ) {
      throw new ScoringValidationError(
        `Weight for "${component}" must be a finite non-negative number.`,
      )
    }
  }
  const weightTotal = SCORE_COMPONENT_KEYS.reduce(
    (total, component) => total + weights[component],
    0,
  )
  if (Math.abs(weightTotal - 100) > 1e-9) {
    throw new ScoringValidationError('Scoring weights must add up to exactly 100 points.')
  }

  const normalized = {
    weights: Object.freeze(weights),
    focusTargetMs:
      config.focusTargetMs === undefined
        ? DEFAULT_SCORING_CONFIG.focusTargetMs
        : config.focusTargetMs,
    maxTasksPerDay:
      config.maxTasksPerDay === undefined
        ? DEFAULT_SCORING_CONFIG.maxTasksPerDay
        : config.maxTasksPerDay,
    maxGoalsPerMonth:
      config.maxGoalsPerMonth === undefined
        ? DEFAULT_SCORING_CONFIG.maxGoalsPerMonth
        : config.maxGoalsPerMonth,
  }
  if (!Number.isSafeInteger(normalized.focusTargetMs) || normalized.focusTargetMs <= 0) {
    throw new ScoringValidationError('focusTargetMs must be a positive safe integer.')
  }
  for (const field of ['maxTasksPerDay', 'maxGoalsPerMonth']) {
    if (
      !Number.isSafeInteger(normalized[field]) ||
      normalized[field] < 1 ||
      normalized[field] > 1000
    ) {
      throw new ScoringValidationError(`${field} must be an integer from 1 to 1000.`)
    }
  }

  return Object.freeze(normalized)
}

export function validateSourceProviders(providers) {
  if (!isRecord(providers)) {
    throw new ScoringValidationError('sourceProviders must be an object.')
  }
  assertAllowedKeys(providers, sourceProviderKeys, 'sourceProviders')
  for (const [name, provider] of Object.entries(providers)) {
    if (provider !== undefined && provider !== null && typeof provider !== 'function') {
      throw new ScoringValidationError(`sourceProviders.${name} must be a function.`)
    }
  }
  return providers
}

function validateProviderList(value, sourceName) {
  if (!Array.isArray(value)) {
    throw new ScoringValidationError(`${sourceName} provider must return an array or null.`)
  }
}

function validateSourceId(id, sourceName) {
  if (typeof id !== 'string' || !idPattern.test(id)) {
    throw new ScoringValidationError(`${sourceName} record ID must be a safe non-empty string.`)
  }
  return id
}

function validateTask(task, formatter) {
  if (!isRecord(task)) {
    throw new ScoringValidationError('Task provider returned a non-object record.')
  }
  validateSourceId(task.id, 'Task')
  if (task.dueDate !== null) {
    validateScoreDate(task.dueDate, 'Task dueDate')
  }
  validateScoringTimestamp(task.createdAt, 'Task createdAt')
  if (typeof task.completed !== 'boolean') {
    throw new ScoringValidationError('Task completed must be a boolean.')
  }
  if (task.completedAt !== null) {
    validateScoringTimestamp(task.completedAt, 'Task completedAt')
  }
  if (task.completed !== (task.completedAt !== null)) {
    throw new ScoringValidationError('Task completion status and timestamp are inconsistent.')
  }
  if (task.completed && task.completedAt < task.createdAt) {
    throw new ScoringValidationError('Task completedAt cannot precede createdAt.')
  }
  return {
    id: task.id,
    dueDate: task.dueDate,
    createdAt: task.createdAt,
    createdDate: dateInScoringTimeZone(task.createdAt, formatter),
    completed: task.completed,
    completedAt: task.completedAt,
    completedDate:
      task.completedAt === null
        ? null
        : dateInScoringTimeZone(task.completedAt, formatter),
  }
}

export function normalizeTaskData(value, formatter) {
  if (value === null || value === undefined) {
    return null
  }
  validateProviderList(value, 'tasks')
  const tasksById = new Map()
  for (const rawTask of value) {
    const task = validateTask(rawTask, formatter)
    const existing = tasksById.get(task.id)
    if (existing && JSON.stringify(existing) !== JSON.stringify(task)) {
      throw new ScoringValidationError(`Task provider returned conflicting records for "${task.id}".`)
    }
    tasksById.set(task.id, task)
  }
  return [...tasksById.values()]
}

function validateFocusSession(session, formatter) {
  if (!isRecord(session)) {
    throw new ScoringValidationError('Focus-session provider returned a non-object record.')
  }
  validateSourceId(session.id, 'Focus session')
  if (!['focus', 'shortBreak', 'longBreak'].includes(session.phase)) {
    throw new ScoringValidationError('Focus session phase is invalid.')
  }
  if (
    session.status !== undefined &&
    !['idle', 'running', 'paused', 'completed'].includes(session.status)
  ) {
    throw new ScoringValidationError('Focus session status is invalid.')
  }
  if (session.completed !== undefined && typeof session.completed !== 'boolean') {
    throw new ScoringValidationError('Focus session completed flag must be a boolean.')
  }
  if (
    session.completed !== undefined &&
    session.status !== undefined &&
    (session.completed !== (session.status === 'completed'))
  ) {
    throw new ScoringValidationError('Focus session status and completion flag conflict.')
  }
  if (
    session.completed === false ||
    (session.status !== undefined && session.status !== 'completed')
  ) {
    return null
  }
  if (session.phase !== 'focus') {
    return null
  }
  validateScoringTimestamp(session.startedAtWallMs, 'Focus session startedAtWallMs')
  validateScoringTimestamp(session.completedAtWallMs, 'Focus session completedAtWallMs')
  if (
    !Number.isSafeInteger(session.durationMs) ||
    session.durationMs <= 0 ||
    !Number.isSafeInteger(session.actualDurationMs) ||
    session.actualDurationMs < 0 ||
    session.actualDurationMs > session.durationMs
  ) {
    throw new ScoringValidationError('Focus session duration values are invalid.')
  }
  return {
    id: session.id,
    phase: session.phase,
    startedAtWallMs: session.startedAtWallMs,
    completedAtWallMs: session.completedAtWallMs,
    completedDate: dateInScoringTimeZone(session.completedAtWallMs, formatter),
    durationMs: session.durationMs,
    actualDurationMs: session.actualDurationMs,
  }
}

export function normalizeFocusSessionData(value, formatter) {
  if (value === null || value === undefined) {
    return null
  }
  validateProviderList(value, 'focusSessions')
  const sessionsById = new Map()
  for (const rawSession of value) {
    const session = validateFocusSession(rawSession, formatter)
    if (session === null) {
      continue
    }
    const existing = sessionsById.get(session.id)
    if (existing && JSON.stringify(existing) !== JSON.stringify(session)) {
      throw new ScoringValidationError(
        `Focus-session provider returned conflicting records for "${session.id}".`,
      )
    }
    sessionsById.set(session.id, session)
  }
  return [...sessionsById.values()]
}

function validateGoal(goal, formatter) {
  if (!isRecord(goal)) {
    throw new ScoringValidationError('Goal provider returned a non-object record.')
  }
  validateSourceId(goal.id, 'Goal')
  validateScoreDate(goal.startDate, 'Goal startDate')
  validateScoreDate(goal.endDate, 'Goal endDate')
  if (goal.startDate > goal.endDate) {
    throw new ScoringValidationError('Goal startDate cannot be after endDate.')
  }
  validateScoringTimestamp(goal.createdAt, 'Goal createdAt')
  if (
    typeof goal.targetValue !== 'number' ||
    !Number.isFinite(goal.targetValue) ||
    goal.targetValue <= 0 ||
    typeof goal.progress !== 'number' ||
    !Number.isFinite(goal.progress) ||
    goal.progress < 0 ||
    goal.progress > goal.targetValue
  ) {
    throw new ScoringValidationError('Goal targetValue or progress is invalid.')
  }
  return {
    id: goal.id,
    startDate: goal.startDate,
    endDate: goal.endDate,
    createdAt: goal.createdAt,
    createdDate: dateInScoringTimeZone(goal.createdAt, formatter),
    targetValue: goal.targetValue,
    progress: goal.progress,
    completionRatio: Math.min(goal.progress / goal.targetValue, 1),
  }
}

export function normalizeGoalData(value, formatter) {
  if (value === null || value === undefined) {
    return null
  }
  validateProviderList(value, 'goals')
  const goalsById = new Map()
  for (const rawGoal of value) {
    const goal = validateGoal(rawGoal, formatter)
    const existing = goalsById.get(goal.id)
    if (existing && JSON.stringify(existing) !== JSON.stringify(goal)) {
      throw new ScoringValidationError(`Goal provider returned conflicting records for "${goal.id}".`)
    }
    goalsById.set(goal.id, goal)
  }
  return [...goalsById.values()]
}

export function normalizeConsistencyData(value) {
  if (value === null || value === undefined) {
    return null
  }
  if (typeof value === 'boolean') {
    return value
  }
  if (isRecord(value) && typeof value.active === 'boolean') {
    return value.active
  }
  throw new ScoringValidationError(
    'consistency provider must return a boolean, an object with boolean active, or null.',
  )
}

function hasExactKeys(value, keys) {
  return (
    isRecord(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key))
  )
}

function validCount(value) {
  return Number.isSafeInteger(value) && value >= 0
}

function roundScore(value) {
  return Math.round((value + Number.EPSILON) * 100) / 100
}

function validateScoreDetails(name, details, component, config, date) {
  if (!component.available) {
    if (
      component.points !== 0 ||
      !hasExactKeys(details, ['reason']) ||
      details.reason !== 'source-unavailable'
    ) {
      throw new ScoringValidationError(`Unavailable "${name}" score details are invalid.`)
    }
    return
  }

  let expectedPoints = 0
  if (name === 'tasks') {
    if (
      !hasExactKeys(details, [
        'dueTaskCount',
        'scoredTaskCount',
        'completedTaskCount',
        'maxTasksPerDay',
        'noTasksDue',
      ]) ||
      !validCount(details.dueTaskCount) ||
      !validCount(details.scoredTaskCount) ||
      !validCount(details.completedTaskCount) ||
      details.maxTasksPerDay !== config.maxTasksPerDay ||
      details.scoredTaskCount !== Math.min(details.dueTaskCount, config.maxTasksPerDay) ||
      details.completedTaskCount > details.scoredTaskCount ||
      details.noTasksDue !== (details.dueTaskCount === 0)
    ) {
      throw new ScoringValidationError('Stored task score details are invalid.')
    }
    expectedPoints =
      details.scoredTaskCount === 0
        ? 0
        : config.weights.tasks *
          (details.completedTaskCount / details.scoredTaskCount)
  } else if (name === 'focusSessions') {
    if (
      !hasExactKeys(details, [
        'completedSessionCount',
        'creditedDurationMs',
        'targetDurationMs',
      ]) ||
      !validCount(details.completedSessionCount) ||
      !Number.isFinite(details.creditedDurationMs) ||
      details.creditedDurationMs < 0 ||
      details.targetDurationMs !== config.focusTargetMs
    ) {
      throw new ScoringValidationError('Stored focus-session score details are invalid.')
    }
    expectedPoints =
      config.weights.focusSessions *
      Math.min(details.creditedDurationMs / config.focusTargetMs, 1)
  } else if (name === 'monthlyGoals') {
    if (
      !hasExactKeys(details, [
        'month',
        'eligibleGoalCount',
        'scoredGoalCount',
        'goalProgressRatio',
        'maxGoalsPerMonth',
      ]) ||
      details.month !== date.slice(0, 7) ||
      !validCount(details.eligibleGoalCount) ||
      !validCount(details.scoredGoalCount) ||
      details.scoredGoalCount !==
        Math.min(details.eligibleGoalCount, config.maxGoalsPerMonth) ||
      !Number.isFinite(details.goalProgressRatio) ||
      details.goalProgressRatio < 0 ||
      details.goalProgressRatio >
        details.scoredGoalCount / config.maxGoalsPerMonth ||
      details.maxGoalsPerMonth !== config.maxGoalsPerMonth ||
      (details.scoredGoalCount === 0 && details.goalProgressRatio !== 0)
    ) {
      throw new ScoringValidationError('Stored monthly-goal score details are invalid.')
    }
    expectedPoints = config.weights.monthlyGoals * details.goalProgressRatio
  } else if (name === 'consistency') {
    if (!hasExactKeys(details, ['activeDay']) || typeof details.activeDay !== 'boolean') {
      throw new ScoringValidationError('Stored consistency score details are invalid.')
    }
    expectedPoints = details.activeDay ? config.weights.consistency : 0
  }

  if (component.points !== Math.min(roundScore(expectedPoints), component.maxPoints)) {
    throw new ScoringValidationError(`Stored "${name}" score does not match its details.`)
  }
}

export function validateScoreRecord(record) {
  if (!isRecord(record)) {
    throw new ScoringValidationError('Stored daily score must be an object.')
  }
  assertAllowedKeys(record, scoreRecordFields, 'Stored daily score')
  if (Object.keys(record).length !== scoreRecordFields.size) {
    throw new ScoringValidationError('Stored daily score is missing required fields.')
  }
  validateScoreDate(record.date)
  createScoringDateFormatter(record.timeZone)
  const config = normalizeScoringConfig(record.config)
  if (
    record.maxScore !== 100 ||
    !Number.isFinite(record.score) ||
    record.score < 0 ||
    record.score > 100 ||
    record.percentage !== record.score
  ) {
    throw new ScoringValidationError('Stored score total is invalid.')
  }
  if (!isRecord(record.components)) {
    throw new ScoringValidationError('Stored score components must be an object.')
  }
  assertAllowedKeys(record.components, new Set(SCORE_COMPONENT_KEYS), 'Stored score components')
  if (Object.keys(record.components).length !== SCORE_COMPONENT_KEYS.length) {
    throw new ScoringValidationError('Stored score is missing components.')
  }

  const unavailable = []
  let componentTotal = 0
  for (const componentName of SCORE_COMPONENT_KEYS) {
    const component = record.components[componentName]
    if (
      !isRecord(component) ||
      Object.keys(component).length !== 4 ||
      !Object.hasOwn(component, 'points') ||
      !Object.hasOwn(component, 'maxPoints') ||
      !Object.hasOwn(component, 'available') ||
      !Object.hasOwn(component, 'details') ||
      !Number.isFinite(component.points) ||
      component.points < 0 ||
      !Number.isFinite(component.maxPoints) ||
      component.maxPoints !== config.weights[componentName] ||
      component.points > component.maxPoints ||
      typeof component.available !== 'boolean' ||
      !isRecord(component.details)
    ) {
      throw new ScoringValidationError(`Stored "${componentName}" score is invalid.`)
    }
    validateScoreDetails(
      componentName,
      component.details,
      component,
      config,
      record.date,
    )
    if (!component.available) {
      if (component.points !== 0) {
        throw new ScoringValidationError(
          `Unavailable "${componentName}" data cannot contribute score points.`,
        )
      }
      unavailable.push(componentName)
    }
    componentTotal += component.points
  }
  if (!Array.isArray(record.missingData)) {
    throw new ScoringValidationError('Stored missingData must be an array.')
  }
  const missingData = [...new Set(record.missingData)]
  if (
    missingData.length !== record.missingData.length ||
    missingData.some(
      (component) =>
        !SCORE_COMPONENT_KEYS.includes(component) || !unavailable.includes(component),
    ) ||
    unavailable.some((component) => !missingData.includes(component))
  ) {
    throw new ScoringValidationError('Stored missingData does not match component availability.')
  }
  if (Math.abs(Math.round(componentTotal * 100) / 100 - record.score) > 0.01) {
    throw new ScoringValidationError('Stored score does not match its component breakdown.')
  }
  return { ...record, config }
}

export function nextScoreDate(date) {
  validateScoreDate(date)
  const [year, month, day] = date.split('-').map(Number)
  const daysInMonth = calendarDaysInMonth(year, month)
  if (day < daysInMonth) {
    return `${date.slice(0, 8)}${String(day + 1).padStart(2, '0')}`
  }
  if (month < 12) {
    return `${date.slice(0, 5)}${String(month + 1).padStart(2, '0')}-01`
  }
  if (year < 9999) {
    return `${String(year + 1).padStart(4, '0')}-01-01`
  }
  return null
}
