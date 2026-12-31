import { AnalyticsValidationError } from './analytics-errors.js'
import {
  addCalendarDays,
  dateOrdinal,
  daysInMonth,
} from './analytics-validation.js'

function inRange(date, period) {
  return date !== null && date >= period.startDate && date <= period.endDate
}

function createBuckets(period, interval) {
  const buckets = []
  if (interval === 'day') {
    const startOrdinal = dateOrdinal(period.startDate)
    const endOrdinal = dateOrdinal(period.endDate)
    for (let ordinal = startOrdinal; ordinal <= endOrdinal; ordinal += 1) {
      const date = addCalendarDays(period.startDate, ordinal - startOrdinal)
      buckets.push({ key: date, startDate: date, endDate: date })
    }
    return buckets
  }

  if (interval === 'week') {
    let date = period.startDate
    while (date <= period.endDate) {
      const mondayOffset = ((dateOrdinal(date) + 3) % 7 + 7) % 7
      const weekStart = addCalendarDays(date, -mondayOffset)
      const weekEnd = addCalendarDays(weekStart, 6)
      buckets.push({
        key: weekStart,
        startDate: date,
        endDate: weekEnd < period.endDate ? weekEnd : period.endDate,
      })
      date = addCalendarDays(buckets[buckets.length - 1].endDate, 1)
    }
    return buckets
  }

  if (interval === 'month') {
    let date = period.startDate
    while (date <= period.endDate) {
      const year = Number(date.slice(0, 4))
      const month = Number(date.slice(5, 7))
      const last = `${date.slice(0, 7)}-${String(daysInMonth(year, month)).padStart(2, '0')}`
      buckets.push({
        key: date.slice(0, 7),
        startDate: date,
        endDate: last < period.endDate ? last : period.endDate,
      })
      date = addCalendarDays(buckets[buckets.length - 1].endDate, 1)
    }
    return buckets
  }

  throw new AnalyticsValidationError('interval must be day, week, or month.')
}

function aggregateByBuckets(buckets, records, dateOf, valueOf, initialValue, combine) {
  const points = buckets.map((bucket) => ({
    ...bucket,
    value: initialValue,
  }))
  const bucketIndexes = new Map()
  buckets.forEach((bucket, index) => {
    const startOrdinal = dateOrdinal(bucket.startDate)
    for (
      let ordinal = startOrdinal;
      ordinal <= dateOrdinal(bucket.endDate);
      ordinal += 1
    ) {
      bucketIndexes.set(
        addCalendarDays(bucket.startDate, ordinal - startOrdinal),
        index,
      )
    }
  })
  for (const record of records) {
    const date = dateOf(record)
    if (date === null) continue
    const index = bucketIndexes.get(date)
    if (index !== undefined) {
      points[index].value = combine(points[index].value, valueOf(record))
    }
  }
  return points
}

function scoreOverview(scores, period) {
  if (scores === null) {
    return {
      available: false,
      hasData: false,
      totalScore: null,
      averageScore: null,
      highestScoringDay: null,
      lowestScoringDay: null,
      dailyScores: [],
      scoreChanges: [],
      completeScoreCount: null,
      partialScoreCount: null,
      unknownScoreCount: null,
      missingComponents: [],
      reason: 'source-unavailable',
    }
  }
  const dailyScores = scores.records
    .filter((record) => inRange(record.date, period))
    .map((record) => ({
      date: record.date,
      score: record.score,
      missingData: record.missingData,
      completeness:
        record.missingData === null
          ? 'unknown'
          : record.missingData.length === 0
            ? 'complete'
            : 'partial',
    }))
  const totalScore = dailyScores.reduce((sum, record) => sum + record.score, 0)
  const averageScore = dailyScores.length === 0 ? 0 : totalScore / dailyScores.length
  let highestScoringDay = null
  let lowestScoringDay = null
  for (const record of dailyScores) {
    if (highestScoringDay === null || record.score > highestScoringDay.score) {
      highestScoringDay = record
    }
    if (lowestScoringDay === null || record.score < lowestScoringDay.score) {
      lowestScoringDay = record
    }
  }
  const scoreChanges = []
  for (let index = 1; index < dailyScores.length; index += 1) {
    const previous = dailyScores[index - 1]
    const current = dailyScores[index]
    scoreChanges.push({
      fromDate: previous.date,
      toDate: current.date,
      daysBetween: dateOrdinal(current.date) - dateOrdinal(previous.date),
      delta: current.score - previous.score,
    })
  }
  const completeScoreCount = dailyScores.filter(
    (record) => record.completeness === 'complete',
  ).length
  const partialScoreCount = dailyScores.filter(
    (record) => record.completeness === 'partial',
  ).length
  const unknownScoreCount = dailyScores.filter(
    (record) => record.completeness === 'unknown',
  ).length
  const missingComponents = [
    ...new Set(dailyScores.flatMap((record) => record.missingData ?? [])),
  ].sort()
  return {
    available: true,
    hasData: dailyScores.length > 0,
    totalScore,
    averageScore,
    highestScoringDay,
    lowestScoringDay,
    dailyScores,
    scoreChanges,
    completeScoreCount,
    partialScoreCount,
    unknownScoreCount,
    missingComponents,
    historyComplete: scores.historyComplete,
  }
}

function taskAnalytics(tasks, period) {
  if (tasks === null) {
    return {
      available: false,
      stateAvailable: false,
      totalTasks: null,
      completedTasks: null,
      pendingTasks: null,
      overdueTasks: null,
      completionPercentage: null,
      dailyCompletionTrend: [],
      weeklyCompletionTrend: [],
      priorityDistribution: null,
      historyComplete: false,
      reason: 'source-unavailable',
    }
  }
  const stateRecords =
    tasks.snapshots[period.endDate] ??
    (tasks.snapshotDate === period.endDate ? tasks.records : null)
  const stateAvailable = stateRecords !== null
  const retainedTasks = (stateRecords ?? tasks.records).filter(
    (task) =>
      (!task.archived ||
        (task.archivedDate !== null && task.archivedDate > period.endDate)) &&
      task.createdDate <= period.endDate,
  )
  const completedTasks = stateAvailable
    ? retainedTasks.filter(
        (task) => task.completed && task.completedDate <= period.endDate,
      ).length
    : null
  const totalTasks = stateAvailable ? retainedTasks.length : null
  const pendingTasks = stateAvailable ? totalTasks - completedTasks : null
  const overdueTasks = stateAvailable
    ? retainedTasks.filter(
        (task) =>
          task.dueDate !== null &&
          task.dueDate < period.endDate &&
          !(task.completed && task.completedDate <= period.endDate),
      ).length
    : null
  const completionPercentage =
    !stateAvailable
      ? null
      : totalTasks === 0
        ? 0
        : (completedTasks / totalTasks) * 100

  const recordedCompletions = retainedTasks.filter(
    (task) => task.completed && inRange(task.completedDate, period),
  )
  const dailyCompletionTrend = aggregateByBuckets(
    createBuckets(period, 'day'),
    recordedCompletions,
    (task) => task.completedDate,
    () => 1,
    0,
    (total, value) => total + value,
  )
  const weeklyCompletionTrend = aggregateByBuckets(
    createBuckets(period, 'week'),
    recordedCompletions,
    (task) => task.completedDate,
    () => 1,
    0,
    (total, value) => total + value,
  )
  const priorityDistribution = stateAvailable
    ? Object.fromEntries(
        ['low', 'medium', 'high'].map((priority) => {
          const matches = retainedTasks.filter((task) => task.priority === priority)
          const complete = matches.filter(
            (task) => task.completed && task.completedDate <= period.endDate,
          ).length
          return [
            priority,
            { total: matches.length, completed: complete, pending: matches.length - complete },
          ]
        }),
      )
    : null
  return {
    available: true,
    hasData: retainedTasks.length > 0,
    stateAvailable,
    stateAsOfDate: stateAvailable ? period.endDate : null,
    totalTasks,
    completedTasks,
    pendingTasks,
    overdueTasks,
    completionPercentage,
    dailyCompletionTrend,
    weeklyCompletionTrend,
    priorityDistribution,
    historyComplete: tasks.historyComplete,
    historyNote: tasks.historyComplete
      ? null
      : 'Completion timestamps are current retained task state; reopened or deleted task history may be absent.',
  }
}

function focusAnalytics(sessions, period, focusTargetMsPerDay) {
  if (sessions === null) {
    return {
      available: false,
      hasData: false,
      totalCompletedFocusTimeMs: null,
      averageSessionDurationMs: null,
      completedSessionCount: null,
      dailyFocusTime: [],
      weeklyFocusTotals: [],
      monthlyFocusTotals: [],
      mostProductiveDay: null,
      focusTargetAchievementPercentage: null,
      focusTargetMsPerDay,
      historyComplete: false,
      reason: 'source-unavailable',
    }
  }
  const completed = sessions.records.filter(
    (session) => session.completed && inRange(session.completedDate, period),
  )
  const totalCompletedFocusTimeMs = completed.reduce(
    (total, session) => total + session.actualDurationMs,
    0,
  )
  const completedSessionCount = completed.length
  const averageSessionDurationMs =
    completedSessionCount === 0
      ? 0
      : totalCompletedFocusTimeMs / completedSessionCount
  const dailyFocusTime = aggregateByBuckets(
    createBuckets(period, 'day'),
    completed,
    (session) => session.completedDate,
    (session) => session.actualDurationMs,
    0,
    (total, value) => total + value,
  )
  const weeklyFocusTotals = aggregateByBuckets(
    createBuckets(period, 'week'),
    completed,
    (session) => session.completedDate,
    (session) => session.actualDurationMs,
    0,
    (total, value) => total + value,
  )
  const monthlyFocusTotals = aggregateByBuckets(
    createBuckets(period, 'month'),
    completed,
    (session) => session.completedDate,
    (session) => session.actualDurationMs,
    0,
    (total, value) => total + value,
  )
  let mostProductiveDay = null
  for (const point of dailyFocusTime) {
    if (
      point.value > 0 &&
      (mostProductiveDay === null || point.value > mostProductiveDay.focusTimeMs)
    ) {
      mostProductiveDay = { date: point.key, focusTimeMs: point.value }
    }
  }
  const targetMs = focusTargetMsPerDay * period.days
  return {
    available: true,
    hasData: completedSessionCount > 0,
    totalCompletedFocusTimeMs,
    averageSessionDurationMs,
    completedSessionCount,
    dailyFocusTime,
    weeklyFocusTotals,
    monthlyFocusTotals,
    mostProductiveDay,
    focusTargetAchievementPercentage:
      targetMs === 0
        ? 0
        : Math.min((totalCompletedFocusTimeMs / targetMs) * 100, 100),
    focusTargetMsPerDay,
    historyComplete: sessions.historyComplete,
  }
}

function goalAnalytics(goals, period) {
  if (goals === null) {
    return {
      available: false,
      stateAvailable: false,
      totalActiveGoals: null,
      completedGoals: null,
      inProgressGoals: null,
      overallProgressPercentage: null,
      completionHistory: [],
      monthlyProgressTrend: { available: false, points: [] },
      reason: 'source-unavailable',
    }
  }
  const stateRecords =
    goals.snapshots[period.endDate] ??
    (goals.snapshotDate === period.endDate ? goals.records : null)
  const stateAvailable = stateRecords !== null
  const activeGoals = stateAvailable
    ? stateRecords.filter((goal) => {
        const activeAtEnd =
          goal.startDate <= period.endDate && goal.endDate >= period.endDate
        const createdByEnd = goal.createdDate <= period.endDate
        const archivedByEnd =
          goal.archived &&
          (goal.archivedDate === null || goal.archivedDate <= period.endDate)
        return activeAtEnd && createdByEnd && !archivedByEnd
      })
    : []
  const completedGoals = activeGoals.filter(
    (goal) => goal.completed && goal.completedDate <= period.endDate,
  ).length
  const totalActiveGoals = stateAvailable ? activeGoals.length : null
  const inProgressGoals = stateAvailable
    ? totalActiveGoals - completedGoals
    : null
  const overallProgressPercentage = stateAvailable
    ? activeGoals.length === 0
      ? 0
      : (activeGoals.reduce((sum, goal) => sum + goal.completionRatio, 0) /
          activeGoals.length) *
        100
    : null

  const completionHistory = goals.records
    .filter((goal) => goal.completed && inRange(goal.completedDate, period))
    .map((goal) => ({ goalId: goal.id, date: goal.completedDate }))
    .sort((left, right) => left.date.localeCompare(right.date) || left.goalId.localeCompare(right.goalId))
  const progressEvents =
    goals.progressEvents === null
      ? null
      : goals.progressEvents.filter((event) => inRange(event.date, period))
  const monthlyProgressTrend =
    progressEvents === null
      ? { available: false, points: [], reason: 'progress-history-unavailable' }
      : {
          available: true,
          historyComplete: goals.historyComplete,
          points: (() => {
            const buckets = createBuckets(period, 'month')
            const deltas = aggregateByBuckets(
              buckets,
              progressEvents,
              (event) => event.date,
              (event) => event.ratioDelta * 100,
              0,
              (total, value) => total + value,
            )
            const counts = aggregateByBuckets(
              buckets,
              progressEvents,
              (event) => event.date,
              () => 1,
              0,
              (total, value) => total + value,
            )
            return deltas.map((point, index) => ({
              ...point,
              eventCount: counts[index].value,
            }))
          })(),
        }
  return {
    available: true,
    stateAvailable,
    stateAsOfDate: stateAvailable ? period.endDate : null,
    totalActiveGoals,
    completedGoals: stateAvailable ? completedGoals : null,
    inProgressGoals,
    overallProgressPercentage,
    completionHistory,
    completionHistoryComplete: goals.historyComplete,
    monthlyProgressTrend,
    historyNote: stateAvailable
      ? null
      : 'Goal status and progress snapshots do not represent the selected historical end date.',
  }
}

function streakAnalytics(streak, period) {
  if (streak === null) {
    return {
      available: false,
      currentStreak: null,
      longestStreak: null,
      totalActiveDays: null,
      periodActiveDayCount: null,
      activeDayPercentage: null,
      activeDays: [],
      calendarHistory: [],
      reason: 'source-unavailable',
    }
  }
  const activeDays = streak.activeDays.filter((date) => inRange(date, period))
  const activeDaySet = new Set(activeDays)
  const calendarHistory = createBuckets(period, 'day').map((bucket) => ({
    date: bucket.key,
    active: activeDaySet.has(bucket.key),
  }))
  return {
    available: true,
    currentStreak: streak.summary.currentStreak,
    longestStreak: streak.summary.longestStreak,
    totalActiveDays: streak.summary.totalActiveDays,
    periodActiveDayCount: activeDays.length,
    activeDayPercentage: (activeDays.length / period.days) * 100,
    activeDays,
    calendarHistory,
    historyComplete: streak.historyComplete,
  }
}

export function calculateAnalytics(data, period, focusTargetMsPerDay) {
  return {
    period,
    productivity: scoreOverview(data.scores, period),
    tasks: taskAnalytics(data.tasks, period),
    focus: focusAnalytics(data.focusSessions, period, focusTargetMsPerDay),
    goals: goalAnalytics(data.goals, period),
    streak: streakAnalytics(data.streak, period),
  }
}

function percentChange(current, previous) {
  if (previous === 0) return null
  return ((current - previous) / Math.abs(previous)) * 100
}

function comparisonMetric(current, previous) {
  if (current === null || previous === null) {
    return {
      available: false,
      current,
      previous,
      delta: null,
      percentageChange: null,
    }
  }
  return {
    available: true,
    current,
    previous,
    delta: current - previous,
    percentageChange: percentChange(current, previous),
  }
}

export function compareAnalytics(current, previous) {
  const scoreQuality = (analytics) =>
    analytics.productivity.available
      ? {
          available: true,
          completeScoreCount: analytics.productivity.completeScoreCount,
          partialScoreCount: analytics.productivity.partialScoreCount,
          unknownScoreCount: analytics.productivity.unknownScoreCount,
          missingComponents: analytics.productivity.missingComponents,
        }
      : {
          available: false,
          completeScoreCount: null,
          partialScoreCount: null,
          unknownScoreCount: null,
          missingComponents: [],
        }
  return {
    currentPeriod: current.period,
    previousPeriod: previous.period,
    scoreQuality: {
      current: scoreQuality(current),
      previous: scoreQuality(previous),
    },
    metrics: {
      productivityTotalScore: comparisonMetric(
        current.productivity.available ? current.productivity.totalScore : null,
        previous.productivity.available ? previous.productivity.totalScore : null,
      ),
      productivityAverageScore: comparisonMetric(
        current.productivity.available ? current.productivity.averageScore : null,
        previous.productivity.available ? previous.productivity.averageScore : null,
      ),
      taskCompletionPercentage: comparisonMetric(
        current.tasks.stateAvailable ? current.tasks.completionPercentage : null,
        previous.tasks.stateAvailable ? previous.tasks.completionPercentage : null,
      ),
      completedFocusTimeMs: comparisonMetric(
        current.focus.available ? current.focus.totalCompletedFocusTimeMs : null,
        previous.focus.available ? previous.focus.totalCompletedFocusTimeMs : null,
      ),
      goalProgressPercentage: comparisonMetric(
        current.goals.stateAvailable ? current.goals.overallProgressPercentage : null,
        previous.goals.stateAvailable ? previous.goals.overallProgressPercentage : null,
      ),
      activeDayPercentage: comparisonMetric(
        current.streak.available ? current.streak.activeDayPercentage : null,
        previous.streak.available ? previous.streak.activeDayPercentage : null,
      ),
    },
  }
}

export function calculateTimeSeries(data, period, metric, interval, focusTargetMsPerDay) {
  const buckets = createBuckets(period, interval)
  const unavailable = (reason) => ({
    metric,
    interval,
    available: false,
    points: [],
    reason,
  })
  if (metric === 'score') {
    if (data.scores === null) return unavailable('source-unavailable')
    const scores = data.scores.records.filter((record) =>
      inRange(record.date, period),
    )
    const sums = aggregateByBuckets(
      buckets,
      scores,
      (score) => score.date,
      (score) => score.score,
      0,
      (total, score) => total + score,
    )
    const counts = aggregateByBuckets(
      buckets,
      scores,
      (score) => score.date,
      () => 1,
      0,
      (total, value) => total + value,
    )
    const incompleteCounts = aggregateByBuckets(
      buckets,
      scores.filter(
        (score) => score.missingData === null || score.missingData.length > 0,
      ),
      (score) => score.date,
      () => 1,
      0,
      (total, value) => total + value,
    )
    return {
      metric,
      interval,
      available: true,
      historyComplete: data.scores.historyComplete,
      points: sums.map((point, index) => ({
        ...point,
        value:
          counts[index].value === 0
            ? null
            : point.value / counts[index].value,
        scoreCount: counts[index].value,
        incompleteScoreCount: incompleteCounts[index].value,
      })),
    }
  }
  if (metric === 'tasksCompleted') {
    if (data.tasks === null) return unavailable('source-unavailable')
    const completions = data.tasks.records.filter(
      (task) =>
        !task.archived &&
        task.completed &&
        inRange(task.completedDate, period),
    )
    return {
      metric,
      interval,
      available: true,
      historyComplete: data.tasks.historyComplete,
      points: aggregateByBuckets(
        buckets,
        completions,
        (task) => task.completedDate,
        () => 1,
        0,
        (total, value) => total + value,
      ),
    }
  }
  if (metric === 'focusTimeMs') {
    if (data.focusSessions === null) return unavailable('source-unavailable')
    const sessions = data.focusSessions.records.filter(
      (session) => session.completed && inRange(session.completedDate, period),
    )
    return {
      metric,
      interval,
      available: true,
      historyComplete: data.focusSessions.historyComplete,
      points: aggregateByBuckets(
        buckets,
        sessions,
        (session) => session.completedDate,
        (session) => session.actualDurationMs,
        0,
        (total, value) => total + value,
      ),
    }
  }
  if (metric === 'goalProgressDelta') {
    if (data.goals === null || data.goals.progressEvents === null) {
      return unavailable('progress-history-unavailable')
    }
    const events = data.goals.progressEvents.filter((event) => inRange(event.date, period))
    return {
      metric,
      interval,
      available: true,
      historyComplete: data.goals.historyComplete,
      points: aggregateByBuckets(
        buckets,
        events,
        (event) => event.date,
        (event) => event.ratioDelta * 100,
        0,
        (total, value) => total + value,
      ),
    }
  }
  if (metric === 'activeDays') {
    if (data.streak === null) return unavailable('source-unavailable')
    const dates = data.streak.activeDays.filter((date) => inRange(date, period))
    const dailyRecords = dates.map((date) => ({ date }))
    return {
      metric,
      interval,
      available: true,
      historyComplete: data.streak.historyComplete,
      points: aggregateByBuckets(
        buckets,
        dailyRecords,
        (record) => record.date,
        () => 1,
        0,
        (total, value) => total + value,
      ),
    }
  }
  if (metric === 'focusTargetAchievement') {
    if (data.focusSessions === null) return unavailable('source-unavailable')
    const sessions = data.focusSessions.records.filter(
      (session) => session.completed && inRange(session.completedDate, period),
    )
    const dailyTarget = focusTargetMsPerDay
    const focusTotals = aggregateByBuckets(
      buckets,
      sessions,
      (session) => session.completedDate,
      (session) => session.actualDurationMs,
      0,
      (total, value) => total + value,
    )
    return {
      metric,
      interval,
      available: true,
      historyComplete: data.focusSessions.historyComplete,
      points: focusTotals.map((bucket) => {
        const days =
          dateOrdinal(bucket.endDate) - dateOrdinal(bucket.startDate) + 1
        return {
          ...bucket,
          value: Math.min((bucket.value / (dailyTarget * days)) * 100, 100),
        }
      }),
    }
  }
  throw new AnalyticsValidationError(`Unsupported time-series metric: "${metric}".`)
}
