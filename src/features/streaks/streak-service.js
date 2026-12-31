import { calculateStreakSummary } from './streak-calculator.js'
import {
  StreakIdentifierError,
  StreakServiceDisposedError,
  StreakValidationError,
} from './streak-errors.js'
import { StreakStorage } from './streak-storage.js'
import {
  DEFAULT_ACTIVITY_SOURCES,
  calendarDaysInMonth,
  normalizeActivityInput,
  normalizeHistoryOptions,
  validateActivityId,
  validateActivityTimestamp,
  validateCalendarDate,
  validateCalendarMonth,
  validateSourceType,
} from './streak-validation.js'

function createRandomActivityId() {
  const cryptoProvider = globalThis.crypto
  if (typeof cryptoProvider?.randomUUID === 'function') {
    return `activity-${cryptoProvider.randomUUID()}`
  }
  if (typeof cryptoProvider?.getRandomValues === 'function') {
    const bytes = cryptoProvider.getRandomValues(new Uint8Array(16))
    const randomPart = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
    return `activity-${randomPart}`
  }

  throw new StreakIdentifierError(
    'A secure random ID generator is unavailable; inject an idFactory to record activities.',
  )
}

function getBrowserTimeZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  } catch {
    return 'UTC'
  }
}

function createDateFormatter(timeZone) {
  if (typeof timeZone !== 'string' || !timeZone.trim()) {
    throw new StreakValidationError('timeZone must be a valid IANA time zone.')
  }
  try {
    return new Intl.DateTimeFormat('en-US-u-ca-gregory-nu-latn', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    })
  } catch (error) {
    throw new StreakValidationError(`Invalid IANA time zone: "${timeZone}".`, {
      cause: error,
    })
  }
}

function activitySourceTypes(additionalActivitySources) {
  if (!Array.isArray(additionalActivitySources)) {
    throw new StreakValidationError('additionalActivitySources must be an array.')
  }

  const sourceTypes = new Set(DEFAULT_ACTIVITY_SOURCES)
  for (const sourceType of additionalActivitySources) {
    validateSourceType(sourceType)
    if (sourceTypes.has(sourceType)) {
      throw new StreakValidationError(`Activity source "${sourceType}" is duplicated.`)
    }
    sourceTypes.add(sourceType)
  }
  return sourceTypes
}

function activityKey(activity) {
  return JSON.stringify([activity.sourceType, activity.sourceId])
}

function compareActivities(left, right) {
  return left.timestamp - right.timestamp || left.id.localeCompare(right.id)
}

function freezeSummary(summary) {
  return Object.freeze({
    ...summary,
    streakHistory: Object.freeze(
      summary.streakHistory.map((streak) => Object.freeze({ ...streak })),
    ),
  })
}

export class StreakService {
  #storage
  #clock
  #idFactory
  #dateFormatter
  #timeZone
  #sourceTypes
  #onListenerError
  #activities
  #listeners = new Set()
  #disposed = false

  constructor({
    storage,
    key,
    clock = () => Date.now(),
    timeZone = getBrowserTimeZone(),
    additionalActivitySources = [],
    idFactory = createRandomActivityId,
    onListenerError = (error) => console.error('Streak service listener failed.', error),
  } = {}) {
    if (typeof clock !== 'function') {
      throw new StreakValidationError('clock must be a function returning a timestamp.')
    }
    if (typeof idFactory !== 'function') {
      throw new StreakValidationError(
        'idFactory must be a function returning an activity ID.',
      )
    }
    if (typeof onListenerError !== 'function') {
      throw new StreakValidationError('onListenerError must be a function.')
    }

    this.#dateFormatter = createDateFormatter(timeZone)
    this.#timeZone = timeZone
    this.#sourceTypes = activitySourceTypes(additionalActivitySources)
    this.#storage = new StreakStorage({ storage, key })
    this.#clock = clock
    this.#idFactory = idFactory
    this.#onListenerError = onListenerError
    this.#activities = this.#storage.load()
  }

  getTimeZone() {
    this.#assertActive()
    return this.#timeZone
  }

  recordActivity(input) {
    this.#assertActive()
    const details = normalizeActivityInput(input)
    if (!this.#sourceTypes.has(details.sourceType)) {
      throw new StreakValidationError(
        `Activity source "${details.sourceType}" is not configured as qualifying.`,
      )
    }

    const current = this.#refresh()
    const existing = current.find(
      (activity) => activityKey(activity) === activityKey(details),
    )
    if (existing) {
      return Object.freeze({
        activity: this.#snapshotActivity(existing),
        inserted: false,
      })
    }

    const timestamp = details.timestamp ?? this.#readTimestamp()
    validateActivityTimestamp(timestamp)
    this.#dateForTimestamp(timestamp)

    let id
    try {
      id = this.#idFactory()
    } catch (error) {
      throw new StreakIdentifierError('Unable to generate an activity ID.', {
        cause: error,
      })
    }
    try {
      validateActivityId(id)
    } catch (error) {
      throw new StreakIdentifierError('The ID factory returned an invalid activity ID.', {
        cause: error,
      })
    }
    if (current.some((activity) => activity.id === id)) {
      throw new StreakIdentifierError(`The generated activity ID "${id}" already exists.`)
    }

    const activity = {
      id,
      ...details,
      timestamp,
    }
    this.#commit([...current, activity], activity)
    return Object.freeze({
      activity: this.#snapshotActivity(activity),
      inserted: true,
    })
  }

  getActivityHistory(options) {
    this.#assertActive()
    const filters = normalizeHistoryOptions(options)
    return Object.freeze(
      this.#refresh()
        .filter((activity) => {
          const date = this.#dateForTimestamp(activity.timestamp)
          return (
            date >= filters.startDate &&
            date <= filters.endDate &&
            (filters.sourceType === undefined ||
              activity.sourceType === filters.sourceType)
          )
        })
        .sort(compareActivities)
        .map((activity) => this.#snapshotActivity(activity)),
    )
  }

  getActiveDaysForMonth(month) {
    this.#assertActive()
    validateCalendarMonth(month)
    const activeDays = new Set()
    for (const activity of this.#refresh()) {
      const date = this.#dateForTimestamp(activity.timestamp)
      if (date.startsWith(`${month}-`)) {
        activeDays.add(date)
      }
    }
    return Object.freeze([...activeDays].sort())
  }

  getDailyActivityStatus(date) {
    this.#assertActive()
    validateCalendarDate(date)
    const activities = this.#refresh()
      .filter((activity) => this.#dateForTimestamp(activity.timestamp) === date)
      .sort(compareActivities)
      .map((activity) => this.#snapshotActivity(activity))
    return Object.freeze({
      date,
      active: activities.length > 0,
      activityCount: activities.length,
      activities: Object.freeze(activities),
    })
  }

  getTodayActivityStatus() {
    this.#assertActive()
    const today = this.#dateForTimestamp(this.#readTimestamp())
    return this.getDailyActivityStatus(today)
  }

  getStreakSummary() {
    this.#assertActive()
    const today = this.#dateForTimestamp(this.#readTimestamp())
    return freezeSummary(
      calculateStreakSummary(this.#getActiveDates(), today),
    )
  }

  getCurrentStreak() {
    return this.getStreakSummary().currentStreak
  }

  getLongestStreak() {
    return this.getStreakSummary().longestStreak
  }

  getTotalActiveDays() {
    return this.getStreakSummary().totalActiveDays
  }

  getPreviousActiveDay() {
    return this.getStreakSummary().previousActiveDay
  }

  getCalendarSummary(month) {
    this.#assertActive()
    validateCalendarMonth(month)
    const year = Number(month.slice(0, 4))
    const monthNumber = Number(month.slice(5, 7))
    const [yearText, monthText] = month.split('-')
    const daysInMonth = calendarDaysInMonth(year, monthNumber)
    const counts = new Map()
    for (const activity of this.#refresh()) {
      const date = this.#dateForTimestamp(activity.timestamp)
      if (date.startsWith(`${month}-`)) {
        counts.set(date, (counts.get(date) ?? 0) + 1)
      }
    }

    return Object.freeze(
      Array.from({ length: daysInMonth }, (_, index) => {
        const day = String(index + 1).padStart(2, '0')
        const date = `${yearText}-${monthText}-${day}`
        const activityCount = counts.get(date) ?? 0
        return Object.freeze({
          date,
          active: activityCount > 0,
          activityCount,
        })
      }),
    )
  }

  subscribe(listener) {
    this.#assertActive()
    if (typeof listener !== 'function') {
      throw new StreakValidationError('Streak subscription listener must be a function.')
    }

    this.#refresh()
    const event = Object.freeze({
      type: 'snapshot',
      summary: freezeSummary(
        calculateStreakSummary(
          this.#activeDatesFrom(this.#activities),
          this.#dateForTimestamp(this.#readTimestamp()),
        ),
      ),
    })
    this.#listeners.add(listener)
    this.#notifyListener(listener, event)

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

  #getActiveDates() {
    return this.#activeDatesFrom(this.#refresh())
  }

  #activeDatesFrom(activities) {
    return [...new Set(
      activities.map((activity) => this.#dateForTimestamp(activity.timestamp)),
    )]
  }

  #snapshotActivity(activity) {
    return Object.freeze({
      ...activity,
      date: this.#dateForTimestamp(activity.timestamp),
    })
  }

  #dateForTimestamp(timestamp) {
    const parts = this.#dateFormatter.formatToParts(new Date(timestamp))
    const part = (type) => parts.find((entry) => entry.type === type)?.value
    const year = part('year')
    const month = part('month')
    const day = part('day')
    if (!year || !month || !day) {
      throw new StreakValidationError('Could not derive a calendar date for the timestamp.')
    }
    const date = `${year.padStart(4, '0')}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`
    validateCalendarDate(date)
    return date
  }

  #commit(activities, activity) {
    this.#storage.save(activities)
    this.#activities = activities
    this.#emit(
      Object.freeze({
        type: 'activityrecorded',
        activity: this.#snapshotActivity(activity),
      }),
    )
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
          console.error('Streak service listener error handler failed.', reportingError, error)
        } catch {
          // Keep listener reporting failures isolated from persisted mutations and dispatch.
        }
      }
    }
  }

  #readTimestamp() {
    const timestamp = this.#clock()
    validateActivityTimestamp(timestamp)
    return timestamp
  }

  #refresh() {
    const activities = this.#storage.load()
    this.#activities = activities
    return activities
  }

  #assertActive() {
    if (this.#disposed) {
      throw new StreakServiceDisposedError()
    }
  }
}

export function createStreakService(options) {
  return new StreakService(options)
}
