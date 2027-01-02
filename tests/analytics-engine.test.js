import assert from 'node:assert/strict'
import test from 'node:test'
import {
  AnalyticsSourceError,
  AnalyticsValidationError,
  createAnalyticsService,
} from '../src/features/analytics/index.js'

const memoryNow = Date.parse('2026-06-17T12:00:00.000Z')
const TODAY = '2026-06-17'

function at(date, hour = 12, minute = 0) {
  return Date.parse(`${date}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00.000Z`)
}

function makeTask(
  id,
  {
    createdDate = '2026-06-10',
    dueDate = TODAY,
    completed = false,
    completedDate = null,
    priority = 'medium',
    archived = false,
    archivedDate = null,
  } = {},
) {
  return {
    id,
    title: id,
    description: '',
    priority,
    dueDate,
    createdAt: at(createdDate),
    updatedAt: at(completedDate ?? archivedDate ?? createdDate),
    completed,
    completedAt: completedDate === null ? null : at(completedDate),
    ...(archived
      ? { archived: true, archivedAt: archivedDate === null ? at(TODAY) : at(archivedDate) }
      : {}),
  }
}

function makeSession(id, date, durationMs, options = {}) {
  const completed = options.completed !== false
  const completedAtWallMs =
    options.completedAtWallMs === undefined
      ? completed
        ? at(date, options.hour ?? 12)
        : null
      : options.completedAtWallMs
  return {
    id,
    phase: options.phase ?? 'focus',
    startedAtWallMs: completedAtWallMs === null ? at(date, 10) : completedAtWallMs - durationMs,
    completedAtWallMs,
    durationMs,
    actualDurationMs: options.actualDurationMs ?? durationMs,
    ...(options.status ? { status: options.status } : {}),
    ...(options.completed === undefined ? {} : { completed: options.completed }),
  }
}

function makeGoal(
  id,
  {
    startDate = '2026-06-01',
    endDate = '2026-06-30',
    createdDate = '2026-06-01',
    targetValue = 10,
    progress = 0,
    completed = false,
    completedDate = null,
    archived = false,
    archivedDate = null,
  } = {},
) {
  return {
    id,
    title: id,
    description: '',
    category: null,
    targetValue,
    progress,
    unit: 'tasks',
    startDate,
    endDate,
    createdAt: at(createdDate),
    updatedAt: at(completedDate ?? archivedDate ?? createdDate),
    completed,
    completedAt: completedDate === null ? null : at(completedDate),
    archived,
    archivedAt: archived ? at(archivedDate ?? TODAY) : null,
  }
}

function makeScore(date, score, timeZone = 'UTC', missingData = []) {
  return { date, score, timeZone, missingData }
}

function emptyStreak({
  activeDays = [],
  currentStreak = 0,
  longestStreak = 0,
  totalActiveDays = activeDays.length,
} = {}) {
  return {
    timeZone: 'UTC',
    summary: { currentStreak, longestStreak, totalActiveDays },
    activeDays,
  }
}

function createHarness({
  now = memoryNow,
  timeZone = 'UTC',
  providers = {},
  focusTargetMsPerDay,
} = {}) {
  return createAnalyticsService({
    clock: () => now,
    timeZone,
    ...(focusTargetMsPerDay === undefined ? {} : { focusTargetMsPerDay }),
    sourceProviders: providers,
  })
}

test('resolves inclusive preset periods with Monday weeks and calendar months', () => {
  const analytics = createHarness()
  assert.deepEqual(
    analytics.getAnalytics({ period: 'last7Days' }).period.asOfDate,
    TODAY,
  )
  const currentWeek = analytics.getAnalytics({ period: 'currentWeek' }).period
  assert.equal(currentWeek.startDate, '2026-06-15')
  assert.equal(currentWeek.endDate, TODAY)
  const previousWeek = analytics.getAnalytics({ period: 'previousWeek' }).period
  assert.equal(previousWeek.startDate, '2026-06-08')
  assert.equal(previousWeek.endDate, '2026-06-14')
  const currentMonth = analytics.getAnalytics({ period: 'currentMonth' }).period
  assert.equal(currentMonth.startDate, '2026-06-01')
  assert.equal(currentMonth.endDate, TODAY)
  const last30Days = analytics.getAnalytics({ period: 'last30Days' }).period
  assert.equal(last30Days.startDate, '2026-05-19')
  assert.equal(last30Days.days, 30)
  const previousMonth = analytics.getAnalytics({ period: 'previousMonth' }).period
  assert.equal(previousMonth.startDate, '2026-05-01')
  assert.equal(previousMonth.endDate, '2026-05-31')
  assert.equal(
    analytics.getAnalytics({ period: 'yesterday' }).period.startDate,
    '2026-06-16',
  )
})

test('productivity overview aggregates stored scores without filling missing dates', () => {
  const analytics = createHarness({
    providers: {
      scores: () => [
        makeScore('2026-06-15', 50),
        makeScore('2026-06-17', 80),
        makeScore('2026-06-17', 80),
      ],
    },
  })
  const result = analytics.getProductivityOverview({
    period: { startDate: '2026-06-15', endDate: TODAY },
  })
  assert.equal(result.totalScore, 130)
  assert.equal(result.averageScore, 65)
  assert.deepEqual(result.highestScoringDay, {
    date: TODAY,
    score: 80,
    missingData: [],
    completeness: 'complete',
  })
  assert.deepEqual(result.lowestScoringDay, {
    date: '2026-06-15',
    score: 50,
    missingData: [],
    completeness: 'complete',
  })
  assert.deepEqual(result.scoreChanges, [
    { fromDate: '2026-06-15', toDate: TODAY, daysBetween: 2, delta: 30 },
  ])
  assert.equal(result.dailyScores.length, 2)
  assert.equal(result.completeScoreCount, 2)
  assert.equal(Object.isFrozen(result.dailyScores), true)
})

test('score snapshots expose incomplete and unknown component data instead of concealing it', () => {
  const analytics = createHarness({
    providers: {
      scores: () => [
        makeScore(TODAY, 60, 'UTC', ['focusSessions']),
        { date: '2026-06-16', score: 0, timeZone: 'UTC' },
      ],
    },
  })
  const result = analytics.getProductivityOverview({ period: 'last7Days' })
  assert.equal(result.partialScoreCount, 1)
  assert.equal(result.unknownScoreCount, 1)
  assert.deepEqual(result.missingComponents, ['focusSessions'])
  assert.equal(result.dailyScores[0].completeness, 'unknown')
  assert.equal(result.dailyScores[1].completeness, 'partial')
})

test('task statistics use a matching snapshot, exclude archived tasks, and trend retained completions', () => {
  const analytics = createHarness({
    providers: {
      tasks: () => [
        makeTask('done', {
          createdDate: '2026-06-10',
          dueDate: '2026-06-16',
          completed: true,
          completedDate: '2026-06-16',
          priority: 'high',
        }),
        makeTask('late', {
          createdDate: '2026-06-12',
          dueDate: '2026-06-15',
          priority: 'medium',
        }),
        makeTask('no-due', {
          createdDate: TODAY,
          dueDate: null,
          priority: 'low',
        }),
        makeTask('archived', {
          completed: true,
          completedDate: '2026-06-16',
          archived: true,
        }),
      ],
    },
  })
  const result = analytics.getTaskAnalytics({ period: 'currentWeek' })
  assert.equal(result.available, true)
  assert.equal(result.stateAvailable, true)
  assert.equal(result.totalTasks, 3)
  assert.equal(result.completedTasks, 1)
  assert.equal(result.pendingTasks, 2)
  assert.equal(result.overdueTasks, 1)
  assert.ok(Math.abs(result.completionPercentage - 100 / 3) < 1e-12)
  assert.deepEqual(result.priorityDistribution.high, {
    total: 1,
    completed: 1,
    pending: 0,
  })
  assert.equal(result.dailyCompletionTrend[1].key, '2026-06-16')
  assert.equal(result.dailyCompletionTrend[1].value, 1)
  assert.equal(result.historyComplete, false)
})

test('historical task state is unavailable unless the provider supplies an as-of snapshot', () => {
  const analytics = createHarness({
    providers: { tasks: () => [makeTask('one')] },
  })
  const yesterday = analytics.getTaskAnalytics({ period: 'yesterday' })
  assert.equal(yesterday.available, true)
  assert.equal(yesterday.stateAvailable, false)
  assert.equal(yesterday.totalTasks, null)
  assert.equal(yesterday.completionPercentage, null)
})

test('focus analytics deduplicates sessions, excludes incomplete and break sessions, and caps target achievement', () => {
  const session1 = makeSession('long-session', '2026-06-16', 60 * 60 * 1000)
  const session2 = makeSession('short-session', TODAY, 30 * 60 * 1000)
  const incomplete = makeSession('running', TODAY, 60 * 60 * 1000, {
    completed: false,
    status: 'running',
  })
  const breakSession = makeSession('break', TODAY, 60 * 60 * 1000, {
    phase: 'shortBreak',
  })
  const analytics = createHarness({
    focusTargetMsPerDay: 60 * 60 * 1000,
    providers: {
      focusSessions: () => ({
        sessions: [session1, session2, { ...session1 }, incomplete, breakSession],
        historyComplete: true,
      }),
    },
  })
  const result = analytics.getFocusAnalytics({
    period: { startDate: '2026-06-16', endDate: TODAY },
  })
  assert.equal(result.completedSessionCount, 2)
  assert.equal(result.totalCompletedFocusTimeMs, 90 * 60 * 1000)
  assert.equal(result.averageSessionDurationMs, 45 * 60 * 1000)
  assert.equal(result.focusTargetAchievementPercentage, 75)
  assert.deepEqual(result.mostProductiveDay, {
    date: '2026-06-16',
    focusTimeMs: 60 * 60 * 1000,
  })
  assert.equal(result.weeklyFocusTotals[0].value, 90 * 60 * 1000)
  assert.equal(result.historyComplete, true)
})

test('goal statistics exclude archived goals and deduplicate measurable progress events', () => {
  const goal1 = makeGoal('in-progress', { progress: 5 })
  const goal2 = makeGoal('complete', {
    progress: 10,
    completed: true,
    completedDate: '2026-06-10',
  })
  const archived = makeGoal('archived', {
    progress: 10,
    completed: true,
    completedDate: '2026-06-10',
    archived: true,
  })
  const event = {
    id: 'progress-1',
    goalId: 'in-progress',
    timestamp: at('2026-06-12'),
    previousProgress: 2,
    progress: 5,
    targetValue: 10,
  }
  const analytics = createHarness({
    providers: {
      goals: () => ({
        goals: [goal1, goal2, archived],
        snapshotDate: TODAY,
        progressEvents: [event, { ...event }],
      }),
    },
  })
  const result = analytics.getGoalAnalytics({ period: 'currentMonth' })
  assert.equal(result.stateAvailable, true)
  assert.equal(result.totalActiveGoals, 2)
  assert.equal(result.completedGoals, 1)
  assert.equal(result.inProgressGoals, 1)
  assert.equal(result.overallProgressPercentage, 75)
  assert.deepEqual(result.completionHistory, [
    { goalId: 'archived', date: '2026-06-10' },
    { goalId: 'complete', date: '2026-06-10' },
  ])
  assert.equal(result.monthlyProgressTrend.available, true)
  assert.equal(result.monthlyProgressTrend.points[0].value, 30)
  assert.equal(result.monthlyProgressTrend.points[0].eventCount, 1)
})

test('goal progress trends are unavailable without events and historical snapshots are not reused', () => {
  const analytics = createHarness({
    providers: { goals: () => [makeGoal('goal', { progress: 4 })] },
  })
  const current = analytics.getGoalAnalytics({ period: 'today' })
  assert.equal(current.stateAvailable, true)
  assert.equal(current.monthlyProgressTrend.available, false)
  const old = analytics.getGoalAnalytics({ period: 'yesterday' })
  assert.equal(old.stateAvailable, false)
  assert.equal(old.overallProgressPercentage, null)
})

test('streak analytics use unique active calendar dates and period day counts', () => {
  const analytics = createHarness({
    providers: {
      streak: () => ({
        timeZone: 'UTC',
        summary: { currentStreak: 3, longestStreak: 5, totalActiveDays: 10 },
        activities: [
          { id: 'a', date: '2026-06-15' },
          { id: 'b', date: '2026-06-15' },
          { id: 'c', date: TODAY },
        ],
      }),
    },
  })
  const result = analytics.getStreakAnalytics({
    period: { startDate: '2026-06-15', endDate: TODAY },
  })
  assert.equal(result.currentStreak, 3)
  assert.equal(result.longestStreak, 5)
  assert.equal(result.totalActiveDays, 10)
  assert.equal(result.periodActiveDayCount, 2)
  assert.equal(result.activeDayPercentage, (2 / 3) * 100)
  assert.deepEqual(result.activeDays, ['2026-06-15', TODAY])
  assert.deepEqual(
    result.calendarHistory.map((day) => day.active),
    [true, false, true],
  )
})

test('missing and empty providers remain distinguishable from known zero values', () => {
  const missing = createHarness().getAnalytics({ period: 'today' })
  assert.equal(missing.productivity.available, false)
  assert.equal(missing.productivity.totalScore, null)
  assert.equal(missing.tasks.available, false)
  assert.equal(missing.focus.totalCompletedFocusTimeMs, null)
  assert.equal(missing.goals.overallProgressPercentage, null)
  assert.equal(missing.streak.activeDayPercentage, null)

  const empty = createHarness({
    providers: {
      scores: () => [],
      tasks: () => [],
      focusSessions: () => [],
      goals: () => [],
      streak: () => ({
        summary: { currentStreak: 0, longestStreak: 0, totalActiveDays: 0 },
        activeDays: [],
      }),
    },
  }).getAnalytics({ period: 'today' })
  assert.equal(empty.productivity.available, true)
  assert.equal(empty.productivity.hasData, false)
  assert.equal(empty.productivity.totalScore, 0)
  assert.equal(empty.tasks.stateAvailable, true)
  assert.equal(empty.tasks.totalTasks, 0)
  assert.equal(empty.tasks.completionPercentage, 0)
  assert.equal(empty.focus.hasData, false)
  assert.equal(empty.focus.averageSessionDurationMs, 0)
  assert.equal(empty.goals.totalActiveGoals, 0)
  assert.equal(empty.goals.overallProgressPercentage, 0)
  assert.equal(empty.streak.activeDayPercentage, 0)
})

test('period comparisons read each provider once and leave unavailable historical metrics null', () => {
  let taskReads = 0
  let scoreReads = 0
  const analytics = createHarness({
    providers: {
      tasks: () => {
        taskReads += 1
        return [makeTask('task')]
      },
      scores: () => {
        scoreReads += 1
        return [
          makeScore('2026-06-16', 20),
          makeScore(TODAY, 60),
        ]
      },
      focusSessions: () => [],
      goals: () => [makeGoal('goal')],
      streak: () => emptyStreak({ activeDays: ['2026-06-16', TODAY] }),
    },
  })
  const comparison = analytics.comparePeriods({
    current: 'today',
    previous: 'yesterday',
  })
  assert.equal(taskReads, 1)
  assert.equal(scoreReads, 1)
  assert.equal(comparison.metrics.productivityTotalScore.delta, 40)
  assert.equal(comparison.scoreQuality.current.completeScoreCount, 1)
  assert.equal(
    comparison.metrics.taskCompletionPercentage.available,
    false,
  )
  assert.equal(comparison.metrics.activeDayPercentage.delta, 0)
})

test('providers can supply dated task and goal snapshots for accurate historical comparisons', () => {
  const analytics = createHarness({
    providers: {
      tasks: () => ({
        tasks: [makeTask('task', { completed: true, completedDate: TODAY })],
        snapshotDate: TODAY,
        snapshots: [
          {
            snapshotDate: '2026-06-16',
            tasks: [makeTask('task', { completed: false })],
          },
          {
            snapshotDate: TODAY,
            tasks: [makeTask('task', { completed: true, completedDate: TODAY })],
          },
        ],
      }),
      goals: () => ({
        goals: [makeGoal('goal', { progress: 5 })],
        snapshotDate: TODAY,
        snapshots: [
          {
            snapshotDate: '2026-06-16',
            goals: [makeGoal('goal', { progress: 2 })],
          },
          {
            snapshotDate: TODAY,
            goals: [makeGoal('goal', { progress: 5 })],
          },
        ],
      }),
    },
  })
  const comparison = analytics.comparePeriods({
    current: 'today',
    previous: 'yesterday',
  })
  assert.equal(comparison.metrics.taskCompletionPercentage.available, true)
  assert.equal(comparison.metrics.taskCompletionPercentage.current, 100)
  assert.equal(comparison.metrics.taskCompletionPercentage.previous, 0)
  assert.equal(comparison.metrics.goalProgressPercentage.available, true)
  assert.equal(comparison.metrics.goalProgressPercentage.delta, 30)
  const historicalTasks = analytics.getTaskAnalytics({ period: 'yesterday' })
  assert.equal(historicalTasks.stateAsOfDate, '2026-06-16')
})

test('time-series aggregation averages scores and groups focus time by week and month', () => {
  const analytics = createHarness({
    providers: {
      scores: () => [
        makeScore('2026-06-15', 20),
        makeScore('2026-06-17', 80),
      ],
      focusSessions: () => [
        makeSession('a', '2026-06-15', 25 * 60 * 1000),
        makeSession('b', '2026-06-17', 35 * 60 * 1000),
      ],
    },
  })
  const period = { startDate: '2026-06-15', endDate: TODAY }
  const scoreSeries = analytics.getTimeSeries({
    metric: 'score',
    period,
    interval: 'week',
  })
  assert.equal(scoreSeries.points[0].value, 50)
  assert.equal(scoreSeries.points[0].scoreCount, 2)
  const focusWeekly = analytics.getTimeSeries({
    metric: 'focusTimeMs',
    period,
    interval: 'week',
  })
  assert.equal(focusWeekly.points[0].value, 60 * 60 * 1000)
  const focusMonthly = analytics.getTimeSeries({
    metric: 'focusTimeMs',
    period,
    interval: 'month',
  })
  assert.equal(focusMonthly.points[0].key, '2026-06')
  assert.equal(focusMonthly.points[0].value, 60 * 60 * 1000)
})

test('task, goal-progress, and active-day chart metrics return typed time-series points', () => {
  const analytics = createHarness({
    providers: {
      tasks: () => [
        makeTask('completed', {
          completed: true,
          completedDate: '2026-06-16',
        }),
      ],
      goals: () => ({
        goals: [makeGoal('goal', { progress: 5 })],
        progressEvents: [
          {
            id: 'event',
            goalId: 'goal',
            timestamp: at('2026-06-16'),
            previousProgress: 0,
            progress: 5,
            targetValue: 10,
          },
        ],
      }),
      streak: () => emptyStreak({ activeDays: ['2026-06-16', TODAY] }),
    },
  })
  const period = { startDate: '2026-06-15', endDate: TODAY }
  const tasks = analytics.getTimeSeries({
    metric: 'tasksCompleted',
    period,
    interval: 'week',
  })
  assert.equal(tasks.points[0].value, 1)
  assert.equal(tasks.historyComplete, false)
  const goalProgress = analytics.getTimeSeries({
    metric: 'goalProgressDelta',
    period,
    interval: 'month',
  })
  assert.equal(goalProgress.points[0].value, 50)
  const activeDays = analytics.getTimeSeries({
    metric: 'activeDays',
    period,
    interval: 'week',
  })
  assert.equal(activeDays.points[0].value, 2)
})

test('local timestamps follow timezone boundaries and daylight-saving transitions', () => {
  const analytics = createHarness({
    now: Date.parse('2024-03-10T20:00:00.000Z'),
    timeZone: 'America/Los_Angeles',
    providers: {
      focusSessions: () => [
        makeSession('before-jump', '2024-03-10', 30 * 60 * 1000, {
          completedAtWallMs: Date.parse('2024-03-10T07:30:00.000Z'),
        }),
        makeSession('after-jump', '2024-03-10', 30 * 60 * 1000, {
          completedAtWallMs: Date.parse('2024-03-10T10:30:00.000Z'),
        }),
      ],
    },
  })
  assert.equal(analytics.getAnalytics({ period: 'today' }).period.startDate, '2024-03-10')
  const focus = analytics.getFocusAnalytics({
    period: { startDate: '2024-03-09', endDate: '2024-03-10' },
  })
  assert.deepEqual(
    focus.dailyFocusTime.map((point) => [point.key, point.value]),
    [
      ['2024-03-09', 30 * 60 * 1000],
      ['2024-03-10', 30 * 60 * 1000],
    ],
  )
})

test('calendar presets handle timezone-local today and leap-month boundaries', () => {
  const localDay = createHarness({
    now: Date.parse('2026-06-17T01:00:00.000Z'),
    timeZone: 'America/Los_Angeles',
  })
  assert.equal(localDay.getAnalytics({ period: 'today' }).period.startDate, '2026-06-16')

  const leap = createHarness({ now: Date.parse('2024-03-01T12:00:00.000Z') })
  const previousMonth = leap.getAnalytics({ period: 'previousMonth' }).period
  assert.equal(previousMonth.startDate, '2024-02-01')
  assert.equal(previousMonth.endDate, '2024-02-29')

  const yearBoundary = createHarness({ now: Date.parse('2024-01-01T12:00:00.000Z') })
    .getAnalytics({ period: 'previousMonth' }).period
  assert.equal(yearBoundary.startDate, '2023-12-01')
  assert.equal(yearBoundary.endDate, '2023-12-31')
})

test('rejects invalid provider records, conflicting duplicates, timezones, and options', () => {
  assert.throws(
    () => createAnalyticsService({ timeZone: 'Mars/Olympus' }),
    AnalyticsValidationError,
  )
  assert.throws(
    () => createAnalyticsService({ sourceProviders: { unknown: () => [] } }),
    AnalyticsValidationError,
  )
  assert.throws(
    () => createAnalyticsService({ focusTargetMsPerDay: 0 }),
    AnalyticsValidationError,
  )
  assert.throws(
    () =>
      createHarness({
        timeZone: 'America/Los_Angeles',
        providers: { scores: () => [makeScore(TODAY, 30, 'UTC')] },
      }).getProductivityOverview(),
    AnalyticsValidationError,
  )
  assert.throws(
    () =>
      createHarness({
        providers: {
          scores: () => [makeScore(TODAY, 30), makeScore(TODAY, 31)],
        },
      }).getProductivityOverview(),
    AnalyticsValidationError,
  )
  assert.throws(
    () =>
      createHarness({
        providers: {
          tasks: () => [
            makeTask('same', { completed: false }),
            makeTask('same', {
              completed: true,
              completedDate: TODAY,
            }),
          ],
        },
      }).getTaskAnalytics(),
    AnalyticsValidationError,
  )
  assert.throws(
    () =>
      createHarness({
        providers: {
          focusSessions: () => [
            makeSession('invalid', TODAY, 10, { actualDurationMs: 11 }),
          ],
        },
      }).getFocusAnalytics(),
    AnalyticsValidationError,
  )
  assert.throws(
    () =>
      createHarness({
        providers: { goals: () => [makeGoal('bad', { targetValue: 0 })] },
      }).getGoalAnalytics(),
    AnalyticsValidationError,
  )
  assert.throws(
    () =>
      createHarness({
        providers: {
          goals: () => [
            makeGoal('same', { progress: 1 }),
            makeGoal('same', { progress: 2 }),
          ],
        },
      }).getGoalAnalytics(),
    AnalyticsValidationError,
  )
  assert.throws(
    () =>
      createHarness({
        providers: {
          streak: () => ({
            timeZone: 'America/New_York',
            summary: { currentStreak: 0, longestStreak: 0, totalActiveDays: 0 },
            activeDays: [],
          }),
        },
      }).getStreakAnalytics(),
    AnalyticsValidationError,
  )
  assert.throws(
    () => createHarness().getTaskAnalytics({ period: { startDate: TODAY, endDate: '2027-01-01' } }),
    AnalyticsValidationError,
  )
})

test('provider failures are surfaced with the failing source name', () => {
  const cause = new Error('storage failure')
  const analytics = createHarness({
    providers: { scores: () => { throw cause } },
  })
  assert.throws(
    () => analytics.getProductivityOverview(),
    (error) =>
      error instanceof AnalyticsSourceError &&
      error.source === 'scores' &&
      error.cause === cause,
  )
})

test('validates missing data periods, invalid time-series requests, and comparison ranges', () => {
  const analytics = createHarness()
  assert.throws(
    () => analytics.getAnalytics({ period: 'forever' }),
    AnalyticsValidationError,
  )
  assert.throws(
    () => analytics.getTimeSeries({ metric: 'unknown' }),
    AnalyticsValidationError,
  )
  assert.throws(
    () => analytics.getTimeSeries({ metric: 'score', interval: 'quarter' }),
    AnalyticsValidationError,
  )
  assert.throws(
    () =>
      analytics.comparePeriods({
        current: { startDate: '2020-01-01', endDate: TODAY },
        previous: { startDate: '2010-01-01', endDate: '2016-06-17' },
      }),
    AnalyticsValidationError,
  )
  assert.throws(
    () => analytics.comparePeriods({ current: 'today' }),
    AnalyticsValidationError,
  )
})

test('empty available focus datasets avoid zero denominators', () => {
  const analytics = createHarness({ providers: { focusSessions: () => [] } })
  const focus = analytics.getFocusAnalytics({ period: 'today' })
  assert.equal(focus.available, true)
  assert.equal(focus.completedSessionCount, 0)
  assert.equal(focus.averageSessionDurationMs, 0)
  assert.equal(focus.focusTargetAchievementPercentage, 0)
  assert.equal(focus.mostProductiveDay, null)
})
