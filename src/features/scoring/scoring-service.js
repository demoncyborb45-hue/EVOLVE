import { calculateDailyScore as calculateScore } from './scoring-calculator.js'
import {
  ScoringSourceError,
  ScoringValidationError,
} from './scoring-errors.js'
import { ScoringStorage } from './scoring-storage.js'
import {
  createScoringDateFormatter,
  dateInScoringTimeZone,
  MAX_RECALCULATION_DAYS,
  normalizeConsistencyData,
  normalizeFocusSessionData,
  normalizeGoalData,
  normalizeScoringConfig,
  normalizeTaskData,
  nextScoreDate,
  validateScoreDate,
  validateScoringTimestamp,
  validateSourceProviders,
} from './scoring-validation.js'

function getBrowserTimeZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  } catch {
    return 'UTC'
  }
}

function freezeScore(score) {
  const components = Object.fromEntries(
    Object.entries(score.components).map(([name, value]) => [
      name,
      Object.freeze({
        ...value,
        details: Object.freeze({ ...value.details }),
      }),
    ]),
  )
  return Object.freeze({
    ...score,
    components: Object.freeze(components),
    missingData: Object.freeze([...score.missingData]),
    config: Object.freeze({
      ...score.config,
      weights: Object.freeze({ ...score.config.weights }),
    }),
  })
}

function normalizeHistoryOptions(options = {}) {
  if (
    options === null ||
    typeof options !== 'object' ||
    Array.isArray(options)
  ) {
    throw new ScoringValidationError('Score history options must be an object.')
  }
  for (const key of Object.keys(options)) {
    if (key !== 'startDate' && key !== 'endDate') {
      throw new ScoringValidationError(
        `Score history options contain an unsupported field: "${key}".`,
      )
    }
  }
  const hasStart = options.startDate !== undefined
  const hasEnd = options.endDate !== undefined
  if (hasStart !== hasEnd) {
    throw new ScoringValidationError('Score history requires both startDate and endDate.')
  }
  if (!hasStart) {
    return null
  }
  validateScoreDate(options.startDate, 'startDate')
  validateScoreDate(options.endDate, 'endDate')
  if (options.startDate > options.endDate) {
    throw new ScoringValidationError('startDate cannot be later than endDate.')
  }
  return { startDate: options.startDate, endDate: options.endDate }
}

export class ScoringService {
  #storage
  #clock
  #timeZone
  #dateFormatter
  #sourceProviders
  #config

  constructor(options = {}) {
    if (options === null || typeof options !== 'object' || Array.isArray(options)) {
      throw new ScoringValidationError('Scoring service options must be an object.')
    }
    const allowedOptions = new Set([
      'storage',
      'key',
      'clock',
      'timeZone',
      'sourceProviders',
      'config',
    ])
    for (const key of Object.keys(options)) {
      if (!allowedOptions.has(key)) {
        throw new ScoringValidationError(
          `Scoring service options contain an unsupported field: "${key}".`,
        )
      }
    }
    const {
      storage,
      key,
      clock = () => Date.now(),
      timeZone = getBrowserTimeZone(),
      sourceProviders = {},
      config,
    } = options
    if (typeof clock !== 'function') {
      throw new ScoringValidationError('clock must be a function returning a timestamp.')
    }
    this.#dateFormatter = createScoringDateFormatter(timeZone)
    this.#timeZone = timeZone
    this.#clock = clock
    this.#sourceProviders = Object.freeze({
      ...validateSourceProviders(sourceProviders),
    })
    this.#config = normalizeScoringConfig(config)
    this.#storage = new ScoringStorage({ storage, key })
    this.#storage.load()
  }

  getTimeZone() {
    return this.#timeZone
  }

  getConfig() {
    return this.#config
  }

  calculateDailyScore(date) {
    validateScoreDate(date)
    const current = this.#refresh()
    const score = this.#calculate(date)
    const next = [
      ...current.filter((savedScore) => savedScore.date !== date),
      score,
    ].sort((left, right) => left.date.localeCompare(right.date))
    this.#storage.save(next)
    return freezeScore(score)
  }

  recalculateDailyScore(date) {
    return this.calculateDailyScore(date)
  }

  calculateTodayScore() {
    const today = dateInScoringTimeZone(this.#readTimestamp(), this.#dateFormatter)
    return this.calculateDailyScore(today)
  }

  getDailyScore(date) {
    validateScoreDate(date)
    const score = this.#refresh().find((savedScore) => savedScore.date === date)
    return score ? freezeScore(score) : null
  }

  getTodayScore() {
    const today = dateInScoringTimeZone(this.#readTimestamp(), this.#dateFormatter)
    return this.getDailyScore(today)
  }

  getScoreHistory(options = {}) {
    const filters = normalizeHistoryOptions(options)
    const scores = this.#refresh()
      .filter(
        (score) =>
          filters === null ||
          (score.date >= filters.startDate && score.date <= filters.endDate),
      )
      .sort((left, right) => left.date.localeCompare(right.date))
    return Object.freeze(scores.map(freezeScore))
  }

  recalculateScores(options = {}) {
    if (
      options === null ||
      typeof options !== 'object' ||
      Array.isArray(options)
    ) {
      throw new ScoringValidationError('Recalculation options must be an object.')
    }
    for (const key of Object.keys(options)) {
      if (key !== 'startDate' && key !== 'endDate') {
        throw new ScoringValidationError(
          `Recalculation options contain an unsupported field: "${key}".`,
        )
      }
    }
    const { startDate, endDate } = options
    validateScoreDate(startDate, 'startDate')
    validateScoreDate(endDate, 'endDate')
    if (startDate > endDate) {
      throw new ScoringValidationError('startDate cannot be later than endDate.')
    }

    const dates = []
    let date = startDate
    while (date !== null && date <= endDate) {
      dates.push(date)
      if (dates.length > MAX_RECALCULATION_DAYS) {
        throw new ScoringValidationError(
          `A single recalculation cannot exceed ${MAX_RECALCULATION_DAYS} days.`,
        )
      }
      date = date === endDate ? null : nextScoreDate(date)
    }

    const current = this.#refresh()
    const recalculated = dates.map((scoreDate) => this.#calculate(scoreDate))
    const recalculatedDates = new Set(dates)
    const next = [
      ...current.filter((score) => !recalculatedDates.has(score.date)),
      ...recalculated,
    ].sort((left, right) => left.date.localeCompare(right.date))
    this.#storage.save(next)
    return Object.freeze(recalculated.map(freezeScore))
  }

  #calculate(date) {
    const context = Object.freeze({
      date,
      month: date.slice(0, 7),
      timeZone: this.#timeZone,
    })
    const rawSources = {
      tasks: this.#readSource('tasks', context),
      focusSessions: this.#readSource('focusSessions', context),
      goals: this.#readSource('goals', context),
      consistency: this.#readSource('consistency', context),
    }
    const normalizedSources = {
      tasks: normalizeTaskData(rawSources.tasks, this.#dateFormatter),
      focusSessions: normalizeFocusSessionData(
        rawSources.focusSessions,
        this.#dateFormatter,
      ),
      goals: normalizeGoalData(rawSources.goals, this.#dateFormatter),
      consistency: normalizeConsistencyData(rawSources.consistency),
    }
    return calculateScore(
      {
        date,
        timeZone: this.#timeZone,
        ...normalizedSources,
      },
      this.#config,
    )
  }

  #readSource(name, context) {
    const provider = this.#sourceProviders[name]
    if (!provider) {
      return null
    }
    try {
      return provider(context)
    } catch (error) {
      throw new ScoringSourceError(
        name,
        `The ${name} data provider failed.`,
        { cause: error },
      )
    }
  }

  #readTimestamp() {
    const timestamp = this.#clock()
    validateScoringTimestamp(timestamp, 'clock timestamp')
    return timestamp
  }

  #refresh() {
    return this.#storage.load()
  }
}

export function createScoringService(options) {
  return new ScoringService(options)
}
