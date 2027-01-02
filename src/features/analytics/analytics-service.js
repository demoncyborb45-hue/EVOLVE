import {
  calculateAnalytics,
  calculateTimeSeries,
  compareAnalytics,
} from './analytics-calculator.js'
import {
  AnalyticsSourceError,
  AnalyticsValidationError,
} from './analytics-errors.js'
import {
  dateOrdinal,
  createAnalyticsDateFormatter,
  MAX_ANALYTICS_RANGE_DAYS,
  resolveAnalyticsPeriod,
  validateAnalyticsTimestamp,
  validateAnalyticsOptions,
  ANALYTICS_SOURCE_NAMES,
} from './analytics-validation.js'
import { normalizeAnalyticsSources } from './analytics-normalization.js'

const periodOptions = new Set(['period'])
const comparisonOptions = new Set(['current', 'previous'])
const seriesOptions = new Set(['metric', 'period', 'interval'])
const seriesMetrics = new Set([
  'score',
  'tasksCompleted',
  'focusTimeMs',
  'goalProgressDelta',
  'activeDays',
  'focusTargetAchievement',
])
const intervals = new Set(['day', 'week', 'month'])

function assertOptions(options, allowed, label) {
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    throw new AnalyticsValidationError(`${label} must be an object.`)
  }
  for (const key of Object.keys(options)) {
    if (!allowed.has(key)) {
      throw new AnalyticsValidationError(
        `${label} contain an unsupported field: "${key}".`,
      )
    }
  }
}

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const nested of Object.values(value)) deepFreeze(nested)
    Object.freeze(value)
  }
  return value
}

export class AnalyticsService {
  #providers
  #clock
  #timeZone
  #formatter
  #focusTargetMsPerDay

  constructor(options = {}) {
    const normalized = validateAnalyticsOptions(options)
    this.#providers = normalized.providers
    this.#clock = normalized.clock
    this.#timeZone = normalized.timeZone
    this.#formatter = createAnalyticsDateFormatter(this.#timeZone)
    this.#focusTargetMsPerDay = normalized.focusTargetMsPerDay
    this.#readClock()
  }

  getTimeZone() {
    return this.#timeZone
  }

  getFocusTargetMsPerDay() {
    return this.#focusTargetMsPerDay
  }

  getAnalytics(options = {}) {
    assertOptions(options, periodOptions, 'Analytics options')
    const now = this.#readClock()
    const period = resolveAnalyticsPeriod(options.period, now, this.#formatter)
    const sources = this.#collectSources(
      period,
      ANALYTICS_SOURCE_NAMES,
      now,
    )
    return deepFreeze(
      calculateAnalytics(sources, period, this.#focusTargetMsPerDay),
    )
  }

  getProductivityOverview(options = {}) {
    return this.#getCategory(options, 'scores', 'productivity')
  }

  getTaskAnalytics(options = {}) {
    return this.#getCategory(options, 'tasks', 'tasks')
  }

  getFocusAnalytics(options = {}) {
    return this.#getCategory(options, 'focusSessions', 'focus')
  }

  getGoalAnalytics(options = {}) {
    return this.#getCategory(options, 'goals', 'goals')
  }

  getStreakAnalytics(options = {}) {
    return this.#getCategory(options, 'streak', 'streak')
  }

  comparePeriods(options) {
    assertOptions(options, comparisonOptions, 'Period comparison options')
    if (options.current === undefined || options.previous === undefined) {
      throw new AnalyticsValidationError(
        'Period comparison requires current and previous periods.',
      )
    }
    const now = this.#readClock()
    const currentPeriod = resolveAnalyticsPeriod(
      options.current,
      now,
      this.#formatter,
    )
    const previousPeriod = resolveAnalyticsPeriod(
      options.previous,
      now,
      this.#formatter,
    )
    const combinedPeriod = {
      startDate:
        currentPeriod.startDate < previousPeriod.startDate
          ? currentPeriod.startDate
          : previousPeriod.startDate,
      endDate:
        currentPeriod.endDate > previousPeriod.endDate
          ? currentPeriod.endDate
          : previousPeriod.endDate,
      asOfDate: currentPeriod.asOfDate,
    }
    const combinedDays =
      dateOrdinal(combinedPeriod.endDate) -
      dateOrdinal(combinedPeriod.startDate) +
      1
    if (combinedDays > MAX_ANALYTICS_RANGE_DAYS) {
      throw new AnalyticsValidationError(
        `Compared periods cannot span more than ${MAX_ANALYTICS_RANGE_DAYS} calendar days.`,
      )
    }
    const sources = this.#collectSources(
      combinedPeriod,
      ANALYTICS_SOURCE_NAMES,
      now,
    )
    const current = calculateAnalytics(
      sources,
      currentPeriod,
      this.#focusTargetMsPerDay,
    )
    const previous = calculateAnalytics(
      sources,
      previousPeriod,
      this.#focusTargetMsPerDay,
    )
    return deepFreeze(compareAnalytics(current, previous))
  }

  getTimeSeries(options) {
    assertOptions(options, seriesOptions, 'Time-series options')
    if (!seriesMetrics.has(options.metric)) {
      throw new AnalyticsValidationError(
        `metric must be one of: ${[...seriesMetrics].join(', ')}.`,
      )
    }
    const interval = options.interval ?? 'day'
    if (!intervals.has(interval)) {
      throw new AnalyticsValidationError(
        `interval must be one of: ${[...intervals].join(', ')}.`,
      )
    }
    const now = this.#readClock()
    const period = resolveAnalyticsPeriod(options.period, now, this.#formatter)
    const sourceName = {
      score: 'scores',
      tasksCompleted: 'tasks',
      focusTimeMs: 'focusSessions',
      goalProgressDelta: 'goals',
      activeDays: 'streak',
      focusTargetAchievement: 'focusSessions',
    }[options.metric]
    const sources = this.#collectSources(period, [sourceName], now)
    return deepFreeze(
      calculateTimeSeries(
        sources,
        period,
        options.metric,
        interval,
        this.#focusTargetMsPerDay,
      ),
    )
  }

  #getCategory(options, sourceName, category) {
    assertOptions(options, periodOptions, 'Analytics options')
    const now = this.#readClock()
    const period = resolveAnalyticsPeriod(options.period, now, this.#formatter)
    const sources = this.#collectSources(period, [sourceName], now)
    return deepFreeze(
      calculateAnalytics(sources, period, this.#focusTargetMsPerDay)[category],
    )
  }

  #readClock() {
    let timestamp
    try {
      timestamp = this.#clock()
    } catch (error) {
      throw new AnalyticsValidationError('clock failed to return a timestamp.', {
        cause: error,
      })
    }
    return validateAnalyticsTimestamp(timestamp, 'clock timestamp')
  }

  #collectSources(period, sourceNames, now) {
    const context = Object.freeze({
      startDate: period.startDate,
      endDate: period.endDate,
      asOfDate: period.asOfDate,
      timeZone: this.#timeZone,
    })
    const raw = Object.fromEntries(ANALYTICS_SOURCE_NAMES.map((name) => [name, null]))
    for (const name of sourceNames) {
      const provider = this.#providers[name]
      if (provider === undefined || provider === null) continue
      try {
        raw[name] = provider(context)
      } catch (error) {
        throw new AnalyticsSourceError(
          name,
          `Analytics source provider "${name}" failed.`,
          { cause: error },
        )
      }
    }
    const today = resolveAnalyticsPeriod(
      'today',
      now,
      this.#formatter,
    ).endDate
    return normalizeAnalyticsSources(raw, today, this.#formatter, this.#timeZone)
  }
}

export function createAnalyticsService(options = {}) {
  return new AnalyticsService(options)
}
