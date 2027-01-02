import { createAnalyticsService, DEFAULT_FOCUS_TARGET_MS_PER_DAY } from '../analytics/index.js'
import { createScoringService } from '../scoring/index.js'
import { createStreakService } from '../streaks/index.js'

const MAX_FOCUS_SESSIONS = 500
const ANALYTICS_SERIES_METRICS = new Set([
  'focusTimeMs',
  'score',
  'tasksCompleted',
  'activeDays',
])

export const ACTIVITY_PROCESSING_STATUS = Object.freeze({
  enabled: false,
  reason:
    'Activity processing is disabled because LocalStorage does not provide a cross-tab write fence shared by every Streak writer.',
})

function readBrowserTimeZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  } catch {
    return 'UTC'
  }
}

function errorMessage(error) {
  if (!(error instanceof Error)) {
    return String(error)
  }
  return error.cause instanceof Error
    ? `${error.message} ${error.cause.message}`
    : error.message
}

function unavailable(error) {
  return Object.freeze({
    available: false,
    error: errorMessage(error),
  })
}

function safeCreate(create, options) {
  try {
    return { service: create(options), error: null }
  } catch (error) {
    return { service: null, error }
  }
}

function readAnalyticsSummary(read) {
  try {
    return read()
  } catch (error) {
    return unavailable(error)
  }
}

export function createDashboardIntegration({
  taskService = null,
  goalService = null,
  storage,
  clock = () => Date.now(),
  timeZone = readBrowserTimeZone(),
} = {}) {
  const sharedOptions = {
    ...(storage === undefined ? {} : { storage }),
    clock,
    timeZone,
  }
  const streakResult = safeCreate(createStreakService, sharedOptions)
  const streakService = streakResult.service

  let timerService = null
  let focusSessionSnapshot = null
  let focusSessionLimitReached = false

  function readFocusSessions() {
    if (focusSessionSnapshot === null) {
      if (!timerService) {
        throw new Error('Focus history is unavailable until the timer is initialized.')
      }

      const result = timerService.getCompletedFocusSessions({
        limit: MAX_FOCUS_SESSIONS,
      })
      if (!result || result.ok !== true || !Array.isArray(result.sessions)) {
        throw result && result.error
          ? result.error
          : new Error('Completed focus sessions could not be retrieved.')
      }

      focusSessionSnapshot = Object.freeze([...result.sessions])
      focusSessionLimitReached = result.sessions.length === MAX_FOCUS_SESSIONS
    }

    return focusSessionSnapshot
  }

  const scoringResult = safeCreate(createScoringService, {
    ...sharedOptions,
    sourceProviders: {
      tasks: () => taskService?.getTasks() ?? null,
      focusSessions: () => {
        const sessions = readFocusSessions()
        return focusSessionLimitReached ? null : sessions
      },
      goals: ({ month }) => goalService?.getGoalsForMonth(month) ?? null,
      // Do not award consistency points from history that is not safely maintained.
      consistency: () => null,
    },
  })
  const scoringService = scoringResult.service

  const analyticsResult = safeCreate(createAnalyticsService, {
    clock,
    timeZone,
    focusTargetMsPerDay: DEFAULT_FOCUS_TARGET_MS_PER_DAY,
    sourceProviders: {
      tasks: ({ asOfDate }) =>
        taskService
          ? {
              tasks: taskService.getTasks(),
              snapshotDate: asOfDate,
              historyComplete: false,
            }
          : null,
      focusSessions: () => ({
        sessions: readFocusSessions(),
        historyComplete: false,
      }),
      goals: ({ asOfDate }) =>
        goalService
          ? {
              goals: goalService.getGoals({ includeArchived: true }),
              snapshotDate: asOfDate,
              historyComplete: false,
            }
          : null,
      streak: ({ startDate, endDate }) =>
        streakService
          ? {
              timeZone,
              summary: streakService.getStreakSummary(),
              activities: streakService.getActivityHistory({ startDate, endDate }),
              historyComplete: false,
            }
          : null,
      scores: ({ startDate, endDate }) =>
        scoringService
          ? {
              scores: scoringService.getScoreHistory({ startDate, endDate }),
              historyComplete: false,
            }
          : null,
    },
  })
  const analyticsService = analyticsResult.service

  function getSnapshot(nextTimerService, seriesMetric = 'focusTimeMs') {
    timerService = nextTimerService ?? null
    focusSessionSnapshot = null
    focusSessionLimitReached = false

    let streak
    if (!streakService) {
      streak = unavailable(streakResult.error)
    } else {
      try {
        streak = Object.freeze({
          available: true,
          ...streakService.getStreakSummary(),
          historyComplete: false,
          trackingEnabled: ACTIVITY_PROCESSING_STATUS.enabled,
        })
      } catch (error) {
        streak = unavailable(error)
      }
    }

    let score
    if (!scoringService) {
      score = unavailable(scoringResult.error)
    } else {
      try {
        const result = scoringService.calculateTodayScore()
        const missingData = [...result.missingData]
        if (focusSessionLimitReached && !missingData.includes('focusSessions')) {
          missingData.push('focusSessions')
        }
        if (!missingData.includes('consistency')) {
          missingData.push('consistency')
        }
        score = Object.freeze({
          available: true,
          value: result.score,
          missingData: Object.freeze(missingData),
          completeness: missingData.length === 0 ? 'complete' : 'partial',
          historyComplete: false,
        })
      } catch (error) {
        score = unavailable(error)
      }
    }

    let focus
    let analyticsSeries
    let analyticsSummary
    if (!analyticsService) {
      focus = unavailable(analyticsResult.error)
      analyticsSeries = Object.freeze({
        ...unavailable(analyticsResult.error),
        metric: seriesMetric,
      })
      analyticsSummary = Object.freeze({
        tasks: unavailable(analyticsResult.error),
        focus: unavailable(analyticsResult.error),
        goals: unavailable(analyticsResult.error),
        productivity: unavailable(analyticsResult.error),
        streak: unavailable(analyticsResult.error),
      })
    } else {
      try {
        const result = analyticsService.getFocusAnalytics({ period: 'today' })
        focus = Object.freeze({
          ...result,
          historyComplete: false,
          sessionLimitReached: focusSessionLimitReached,
        })
      } catch (error) {
        focus = unavailable(error)
      }

      if (!ANALYTICS_SERIES_METRICS.has(seriesMetric)) {
        analyticsSeries = Object.freeze({
          ...unavailable(
            new TypeError(`Unsupported dashboard analytics metric "${seriesMetric}".`),
          ),
          metric: seriesMetric,
        })
      } else {
        try {
          const result = analyticsService.getTimeSeries({
            metric: seriesMetric,
            period: 'last7Days',
            interval: 'day',
          })
          analyticsSeries = Object.freeze({
            ...result,
            metric: seriesMetric,
            historyComplete: false,
            sessionLimitReached: focusSessionLimitReached,
          })
        } catch (error) {
          analyticsSeries = Object.freeze({
            ...unavailable(error),
            metric: seriesMetric,
          })
        }
      }

      analyticsSummary = Object.freeze({
        tasks: readAnalyticsSummary(() =>
          analyticsService.getTaskAnalytics({ period: 'last7Days' }),
        ),
        focus: readAnalyticsSummary(() =>
          analyticsService.getFocusAnalytics({ period: 'last7Days' }),
        ),
        goals: readAnalyticsSummary(() =>
          analyticsService.getGoalAnalytics({ period: 'last7Days' }),
        ),
        productivity: readAnalyticsSummary(() =>
          analyticsService.getProductivityOverview({ period: 'last7Days' }),
        ),
        streak: readAnalyticsSummary(() =>
          analyticsService.getStreakAnalytics({ period: 'last7Days' }),
        ),
      })
    }

    return Object.freeze({
      timeZone,
      activityProcessing: ACTIVITY_PROCESSING_STATUS,
      streak,
      score,
      focus,
      analyticsSeries,
      analyticsSummary,
    })
  }

  return Object.freeze({
    timeZone,
    activityProcessing: ACTIVITY_PROCESSING_STATUS,
    streakService,
    scoringService,
    analyticsService,
    initializationErrors: Object.freeze({
      streak: streakResult.error,
      scoring: scoringResult.error,
      analytics: analyticsResult.error,
    }),
    getSnapshot,
  })
}

export function createDashboardDataBinding({
  streakService = null,
} = {}) {
  let active = false
  let updateListener = null
  let updateScheduled = false
  let unsubscribers = []

  function scheduleUpdate() {
    if (!active || updateScheduled) {
      return
    }
    updateScheduled = true
    queueMicrotask(() => {
      updateScheduled = false
      if (active) {
        updateListener()
      }
    })
  }

  function start(listener) {
    if (active) {
      return false
    }
    if (typeof listener !== 'function') {
      throw new TypeError('A dashboard update listener is required.')
    }

    updateListener = listener
    active = true

    try {
      if (streakService && typeof streakService.subscribe === 'function') {
        unsubscribers.push(streakService.subscribe(scheduleUpdate))
      }
    } catch (error) {
      stop()
      throw error
    }

    scheduleUpdate()
    return true
  }

  function refresh() {
    scheduleUpdate()
  }

  function stop() {
    if (!active) {
      return false
    }
    active = false
    for (const unsubscribe of [...unsubscribers].reverse()) {
      unsubscribe()
    }
    unsubscribers = []
    updateListener = null
    return true
  }

  return Object.freeze({ start, refresh, stop })
}
