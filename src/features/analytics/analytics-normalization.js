import { AnalyticsValidationError } from './analytics-errors.js'
import {
  assertOnlyKeys,
  dateAtTimestamp,
  isRecord,
  validateAnalyticsDate,
  validateAnalyticsId,
  validateAnalyticsTimestamp,
} from './analytics-validation.js'

function unwrap(value, arrayKey, source, envelopeKeys, snapshotsOptional = false) {
  if (value === null || value === undefined) return null
  if (Array.isArray(value)) {
    return { records: value, metadata: {} }
  }
  if (!isRecord(value)) {
    throw new AnalyticsValidationError(`${source} provider must return an array or object.`)
  }
  assertOnlyKeys(value, new Set(envelopeKeys), `${source} provider result`)
  const providedRecords = value[arrayKey]
  if (
    !Array.isArray(providedRecords) &&
    !(snapshotsOptional && Array.isArray(value.snapshots))
  ) {
    throw new AnalyticsValidationError(
      `${source} provider result must contain a "${arrayKey}" array.`,
    )
  }
  const records = Array.isArray(providedRecords) ? providedRecords : []
  const { [arrayKey]: ignored, ...metadata } = value
  return { records, metadata }
}

function deduplicate(records, keyOf, signatureOf, label) {
  const unique = new Map()
  for (const record of records) {
    const key = keyOf(record)
    const signature = signatureOf(record)
    const prior = unique.get(key)
    if (prior && prior.signature !== signature) {
      throw new AnalyticsValidationError(
        `Conflicting duplicate ${label} record "${key}" was returned.`,
      )
    }
    if (!prior) unique.set(key, { signature, record })
  }
  return [...unique.values()].map((entry) => entry.record)
}

function normalizeTasks(value, today, formatter) {
  const result = unwrap(value, 'tasks', 'tasks', [
    'tasks',
    'snapshotDate',
    'historyComplete',
    'snapshots',
  ], true)
  if (result === null) return null
  const tasks = result.records.map((task) => {
    if (!isRecord(task)) {
      throw new AnalyticsValidationError('Task provider returned a non-object record.')
    }
    const id = validateAnalyticsId(task.id, 'Task ID')
    if (task.dueDate !== null) validateAnalyticsDate(task.dueDate, 'Task dueDate')
    const createdAt = validateAnalyticsTimestamp(task.createdAt, 'Task createdAt')
    const createdDate = dateAtTimestamp(createdAt, formatter, 'Task createdAt')
    if (typeof task.completed !== 'boolean') {
      throw new AnalyticsValidationError('Task completed must be a boolean.')
    }
    const completedAt =
      task.completedAt === null
        ? null
        : validateAnalyticsTimestamp(task.completedAt, 'Task completedAt')
    if (task.completed !== (completedAt !== null)) {
      throw new AnalyticsValidationError(
        'Task completion status and completedAt timestamp are inconsistent.',
      )
    }
    if (completedAt !== null && completedAt < createdAt) {
      throw new AnalyticsValidationError('Task completedAt cannot precede createdAt.')
    }
    if (!['low', 'medium', 'high'].includes(task.priority)) {
      throw new AnalyticsValidationError('Task priority must be low, medium, or high.')
    }
    const archived = task.archived ?? false
    if (typeof archived !== 'boolean') {
      throw new AnalyticsValidationError('Task archived must be a boolean when supplied.')
    }
    const archivedAt =
      task.archivedAt === undefined || task.archivedAt === null
        ? null
        : validateAnalyticsTimestamp(task.archivedAt, 'Task archivedAt')
    if (archivedAt !== null && !archived) {
      throw new AnalyticsValidationError('An unarchived task cannot have archivedAt.')
    }
    if (archivedAt !== null && archivedAt < createdAt) {
      throw new AnalyticsValidationError('Task archivedAt cannot precede createdAt.')
    }
    return {
      id,
      dueDate: task.dueDate,
      createdAt,
      createdDate,
      completed: task.completed,
      completedAt,
      completedDate:
        completedAt === null
          ? null
          : dateAtTimestamp(completedAt, formatter, 'Task completedAt'),
      priority: task.priority,
      archived,
      archivedAt,
      archivedDate:
        archivedAt === null
          ? null
          : dateAtTimestamp(archivedAt, formatter, 'Task archivedAt'),
    }
  })
  const uniqueTasks = deduplicate(
    tasks,
    (task) => task.id,
    (task) =>
      JSON.stringify([
        task.dueDate,
        task.createdAt,
        task.completed,
        task.completedAt,
        task.priority,
        task.archived,
        task.archivedAt,
      ]),
    'task',
  )
  const snapshotDate =
    result.metadata.snapshotDate === undefined
      ? today
      : validateAnalyticsDate(result.metadata.snapshotDate, 'tasks snapshotDate')
  if (snapshotDate > today) {
    throw new AnalyticsValidationError('Task snapshotDate cannot be in the future.')
  }
  if (
    result.metadata.historyComplete !== undefined &&
    typeof result.metadata.historyComplete !== 'boolean'
  ) {
    throw new AnalyticsValidationError('tasks historyComplete must be a boolean.')
  }
  const snapshots = {}
  if (result.metadata.snapshots !== undefined) {
    if (!Array.isArray(result.metadata.snapshots)) {
      throw new AnalyticsValidationError('tasks snapshots must be an array.')
    }
    for (const snapshot of result.metadata.snapshots) {
      if (!isRecord(snapshot)) {
        throw new AnalyticsValidationError('Task state snapshot must be an object.')
      }
      assertOnlyKeys(snapshot, new Set(['snapshotDate', 'tasks']), 'Task state snapshot')
      const snapshotDate = validateAnalyticsDate(
        snapshot.snapshotDate,
        'task state snapshotDate',
      )
      if (snapshotDate > today || snapshots[snapshotDate] !== undefined) {
        throw new AnalyticsValidationError(
          'Task state snapshots must have unique dates no later than today.',
        )
      }
      const normalized = normalizeTasks(
        { tasks: snapshot.tasks, snapshotDate },
        today,
        formatter,
      )
      snapshots[snapshotDate] = normalized.records
    }
  }
  return {
    records: uniqueTasks,
    snapshotDate,
    snapshots,
    historyComplete: result.metadata.historyComplete ?? false,
  }
}

function normalizeFocusSessions(value, formatter) {
  const result = unwrap(value, 'sessions', 'focusSessions', [
    'sessions',
    'historyComplete',
  ])
  if (result === null) return null
  if (
    result.metadata.historyComplete !== undefined &&
    typeof result.metadata.historyComplete !== 'boolean'
  ) {
    throw new AnalyticsValidationError(
      'focusSessions historyComplete must be a boolean.',
    )
  }
  const sessions = result.records.map((session) => {
    if (!isRecord(session)) {
      throw new AnalyticsValidationError(
        'Focus session provider returned a non-object record.',
      )
    }
    const id = validateAnalyticsId(session.id, 'Focus session ID')
    if (!['focus', 'shortBreak', 'longBreak'].includes(session.phase)) {
      throw new AnalyticsValidationError('Focus session phase is invalid.')
    }
    if (session.phase !== 'focus') {
      return null
    }
    const startedAtWallMs = validateAnalyticsTimestamp(
      session.startedAtWallMs,
      'Focus session startedAtWallMs',
    )
    const durationMs = session.durationMs
    const actualDurationMs = session.actualDurationMs
    if (!Number.isSafeInteger(durationMs) || durationMs <= 0) {
      throw new AnalyticsValidationError(
        'Focus session durationMs must be a positive safe integer.',
      )
    }
    if (
      !Number.isSafeInteger(actualDurationMs) ||
      actualDurationMs < 0 ||
      actualDurationMs > durationMs
    ) {
      throw new AnalyticsValidationError(
        'Focus session actualDurationMs must be between zero and durationMs.',
      )
    }
    const completedAtWallMs =
      session.completedAtWallMs === null || session.completedAtWallMs === undefined
        ? null
        : validateAnalyticsTimestamp(
            session.completedAtWallMs,
            'Focus session completedAtWallMs',
          )
    if (
      session.completed !== undefined &&
      typeof session.completed !== 'boolean'
    ) {
      throw new AnalyticsValidationError(
        'Focus session completed must be a boolean when supplied.',
      )
    }
    if (
      session.status !== undefined &&
      !['completed', 'running', 'paused', 'idle'].includes(session.status)
    ) {
      throw new AnalyticsValidationError('Focus session status is invalid.')
    }
    const completed =
      session.completed === true ||
      (session.completed === undefined &&
        completedAtWallMs !== null &&
        session.status !== 'running' &&
        session.status !== 'paused')
    if (
      completed &&
      session.status !== undefined &&
      session.status !== 'completed'
    ) {
      throw new AnalyticsValidationError(
        'A completed focus session cannot have an incomplete status.',
      )
    }
    if (session.status === 'completed' && !completed) {
      throw new AnalyticsValidationError(
        'A completed focus-session status requires a completion timestamp.',
      )
    }
    if (completed && completedAtWallMs === null) {
      throw new AnalyticsValidationError(
        'A completed focus session requires completedAtWallMs.',
      )
    }
    if (!completed && completedAtWallMs !== null) {
      throw new AnalyticsValidationError(
        'An incomplete focus session cannot have completedAtWallMs.',
      )
    }
    return {
      id,
      phase: session.phase,
      startedAtWallMs,
      completedAtWallMs,
      completedDate:
        completedAtWallMs === null
          ? null
          : dateAtTimestamp(
              completedAtWallMs,
              formatter,
              'Focus session completedAtWallMs',
            ),
      durationMs,
      actualDurationMs,
      completed,
    }
  })
  const focusSessions = deduplicate(
    sessions.filter(Boolean),
    (session) => session.id,
    (session) =>
      JSON.stringify([
        session.phase,
        session.startedAtWallMs,
        session.completedAtWallMs,
        session.durationMs,
        session.actualDurationMs,
        session.completed,
      ]),
    'focus session',
  )
  return {
    records: focusSessions,
    historyComplete: result.metadata.historyComplete ?? false,
  }
}

function normalizeGoals(value, today, formatter) {
  const result = unwrap(value, 'goals', 'goals', [
    'goals',
    'snapshotDate',
    'progressEvents',
    'historyComplete',
    'snapshots',
  ], true)
  if (result === null) return null
  const goals = result.records.map((goal) => {
    if (!isRecord(goal)) {
      throw new AnalyticsValidationError('Goal provider returned a non-object record.')
    }
    const id = validateAnalyticsId(goal.id, 'Goal ID')
    validateAnalyticsDate(goal.startDate, 'Goal startDate')
    validateAnalyticsDate(goal.endDate, 'Goal endDate')
    if (goal.startDate > goal.endDate) {
      throw new AnalyticsValidationError('Goal startDate cannot be after endDate.')
    }
    const createdAt = validateAnalyticsTimestamp(goal.createdAt, 'Goal createdAt')
    if (
      typeof goal.targetValue !== 'number' ||
      !Number.isFinite(goal.targetValue) ||
      goal.targetValue <= 0
    ) {
      throw new AnalyticsValidationError(
        'Goal targetValue must be a positive finite number.',
      )
    }
    if (
      typeof goal.progress !== 'number' ||
      !Number.isFinite(goal.progress) ||
      goal.progress < 0 ||
      goal.progress > goal.targetValue
    ) {
      throw new AnalyticsValidationError(
        'Goal progress must be between zero and targetValue.',
      )
    }
    if (typeof goal.completed !== 'boolean') {
      throw new AnalyticsValidationError('Goal completed must be a boolean.')
    }
    const completedAt =
      goal.completedAt === null
        ? null
        : validateAnalyticsTimestamp(goal.completedAt, 'Goal completedAt')
    if (goal.completed !== (completedAt !== null)) {
      throw new AnalyticsValidationError(
        'Goal completion status and completedAt timestamp are inconsistent.',
      )
    }
    if (completedAt !== null && completedAt < createdAt) {
      throw new AnalyticsValidationError('Goal completedAt cannot precede createdAt.')
    }
    const archived = goal.archived ?? false
    if (typeof archived !== 'boolean') {
      throw new AnalyticsValidationError('Goal archived must be a boolean when supplied.')
    }
    const archivedAt =
      goal.archivedAt === undefined || goal.archivedAt === null
        ? null
        : validateAnalyticsTimestamp(goal.archivedAt, 'Goal archivedAt')
    if (archivedAt !== null && !archived) {
      throw new AnalyticsValidationError('An unarchived goal cannot have archivedAt.')
    }
    if (archivedAt !== null && archivedAt < createdAt) {
      throw new AnalyticsValidationError('Goal archivedAt cannot precede createdAt.')
    }
    return {
      id,
      startDate: goal.startDate,
      endDate: goal.endDate,
      createdAt,
      createdDate: dateAtTimestamp(createdAt, formatter, 'Goal createdAt'),
      targetValue: goal.targetValue,
      progress: goal.progress,
      completionRatio: Math.min(goal.progress / goal.targetValue, 1),
      completed: goal.completed,
      completedAt,
      completedDate:
        completedAt === null
          ? null
          : dateAtTimestamp(completedAt, formatter, 'Goal completedAt'),
      archived,
      archivedAt,
      archivedDate:
        archivedAt === null
          ? null
          : dateAtTimestamp(archivedAt, formatter, 'Goal archivedAt'),
    }
  })
  const uniqueGoals = deduplicate(
    goals,
    (goal) => goal.id,
    (goal) =>
      JSON.stringify([
        goal.startDate,
        goal.endDate,
        goal.createdAt,
        goal.targetValue,
        goal.progress,
        goal.completed,
        goal.completedAt,
        goal.archived,
        goal.archivedAt,
      ]),
    'goal',
  )
  const snapshotDate =
    result.metadata.snapshotDate === undefined
      ? today
      : validateAnalyticsDate(result.metadata.snapshotDate, 'goals snapshotDate')
  if (snapshotDate > today) {
    throw new AnalyticsValidationError('Goal snapshotDate cannot be in the future.')
  }
  if (
    result.metadata.historyComplete !== undefined &&
    typeof result.metadata.historyComplete !== 'boolean'
  ) {
    throw new AnalyticsValidationError('goals historyComplete must be a boolean.')
  }
  const snapshots = {}
  if (result.metadata.snapshots !== undefined) {
    if (!Array.isArray(result.metadata.snapshots)) {
      throw new AnalyticsValidationError('goals snapshots must be an array.')
    }
    for (const snapshot of result.metadata.snapshots) {
      if (!isRecord(snapshot)) {
        throw new AnalyticsValidationError('Goal state snapshot must be an object.')
      }
      assertOnlyKeys(snapshot, new Set(['snapshotDate', 'goals']), 'Goal state snapshot')
      const snapshotDate = validateAnalyticsDate(
        snapshot.snapshotDate,
        'goal state snapshotDate',
      )
      if (snapshotDate > today || snapshots[snapshotDate] !== undefined) {
        throw new AnalyticsValidationError(
          'Goal state snapshots must have unique dates no later than today.',
        )
      }
      const normalized = normalizeGoals(
        { goals: snapshot.goals, snapshotDate },
        today,
        formatter,
      )
      snapshots[snapshotDate] = normalized.records
    }
  }
  let progressEvents = null
  if (result.metadata.progressEvents !== undefined) {
    if (!Array.isArray(result.metadata.progressEvents)) {
      throw new AnalyticsValidationError('goals progressEvents must be an array.')
    }
    const events = result.metadata.progressEvents.map((event) => {
      if (!isRecord(event)) {
        throw new AnalyticsValidationError(
          'Goal progress event must be an object.',
        )
      }
      const eventId = validateAnalyticsId(event.id, 'Goal progress event ID')
      const goalId = validateAnalyticsId(event.goalId, 'Goal progress event goalId')
      const timestamp = validateAnalyticsTimestamp(
        event.timestamp,
        'Goal progress event timestamp',
      )
      if (
        typeof event.targetValue !== 'number' ||
        !Number.isFinite(event.targetValue) ||
        event.targetValue <= 0
      ) {
        throw new AnalyticsValidationError(
          'Goal progress event targetValue must be positive and finite.',
        )
      }
      for (const field of ['previousProgress', 'progress']) {
        if (
          typeof event[field] !== 'number' ||
          !Number.isFinite(event[field]) ||
          event[field] < 0 ||
          event[field] > event.targetValue
        ) {
          throw new AnalyticsValidationError(
            `Goal progress event ${field} must be between zero and targetValue.`,
          )
        }
      }
      return {
        id: eventId,
        goalId,
        timestamp,
        date: dateAtTimestamp(
          timestamp,
          formatter,
          'Goal progress event timestamp',
        ),
        ratioDelta:
          Math.min(event.progress / event.targetValue, 1) -
          Math.min(event.previousProgress / event.targetValue, 1),
      }
    })
    progressEvents = deduplicate(
      events,
      (event) => event.id,
      (event) =>
        JSON.stringify([
          event.goalId,
          event.timestamp,
          event.ratioDelta,
        ]),
      'goal progress event',
    )
  }
  return {
    records: uniqueGoals,
    snapshotDate,
    snapshots,
    historyComplete: result.metadata.historyComplete ?? false,
    progressEvents,
  }
}

function normalizeStreak(value, formatter, timeZone) {
  if (value === null || value === undefined) return null
  if (!isRecord(value)) {
    throw new AnalyticsValidationError('streak provider must return an object or null.')
  }
  assertOnlyKeys(
    value,
    new Set(['summary', 'activities', 'activeDays', 'historyComplete', 'timeZone']),
    'streak provider result',
  )
  if (value.timeZone !== undefined && value.timeZone !== timeZone) {
    throw new AnalyticsValidationError(
      `Streak timezone "${value.timeZone}" does not match analytics timezone "${timeZone}".`,
    )
  }
  const summary = value.summary
  if (!isRecord(summary)) {
    throw new AnalyticsValidationError('streak provider result requires a summary object.')
  }
  for (const field of ['currentStreak', 'longestStreak', 'totalActiveDays']) {
    if (!Number.isSafeInteger(summary[field]) || summary[field] < 0) {
      throw new AnalyticsValidationError(
        `Streak summary ${field} must be a non-negative integer.`,
      )
    }
  }
  if (
    summary.currentStreak > summary.longestStreak ||
    summary.longestStreak > summary.totalActiveDays
  ) {
    throw new AnalyticsValidationError('Streak summary counts are inconsistent.')
  }
  if (
    summary.todayActive !== undefined &&
    typeof summary.todayActive !== 'boolean'
  ) {
    throw new AnalyticsValidationError('Streak summary todayActive must be a boolean.')
  }
  if (
    value.historyComplete !== undefined &&
    typeof value.historyComplete !== 'boolean'
  ) {
    throw new AnalyticsValidationError('streak historyComplete must be a boolean.')
  }
  if (value.activities !== undefined && value.activeDays !== undefined) {
    throw new AnalyticsValidationError(
      'Provide streak activities or activeDays, not both.',
    )
  }
  let activeDays
  if (value.activeDays !== undefined) {
    if (!Array.isArray(value.activeDays)) {
      throw new AnalyticsValidationError('streak activeDays must be an array.')
    }
    activeDays = [...new Set(value.activeDays.map((date) =>
      validateAnalyticsDate(date, 'Streak active day'),
    ))].sort()
  } else if (value.activities !== undefined) {
    if (!Array.isArray(value.activities)) {
      throw new AnalyticsValidationError('streak activities must be an array.')
    }
    const activities = value.activities.map((activity) => {
      if (!isRecord(activity)) {
        throw new AnalyticsValidationError('Streak activity must be an object.')
      }
      const date =
        activity.date !== undefined
          ? validateAnalyticsDate(activity.date, 'Streak activity date')
          : dateAtTimestamp(
              activity.timestamp,
              formatter,
              'Streak activity timestamp',
            )
      if (activity.id !== undefined) validateAnalyticsId(activity.id, 'Streak activity ID')
      if (activity.timestamp !== undefined) {
        validateAnalyticsTimestamp(activity.timestamp, 'Streak activity timestamp')
        if (
          activity.date !== undefined &&
          dateAtTimestamp(activity.timestamp, formatter, 'Streak activity timestamp') !== date
        ) {
          throw new AnalyticsValidationError(
            'Streak activity date does not match its timestamp in the configured timezone.',
          )
        }
      }
      return { id: activity.id ?? null, date, timestamp: activity.timestamp ?? null }
    })
    const uniqueActivities = deduplicate(
      activities.filter((activity) => activity.id !== null),
      (activity) => activity.id,
      (activity) => JSON.stringify([activity.date, activity.timestamp]),
      'streak activity',
    )
    const activityDates = activities
      .filter((activity) => activity.id === null)
      .map((activity) => activity.date)
    activeDays = [...new Set([
      ...uniqueActivities.map((activity) => activity.date),
      ...activityDates,
    ])].sort()
  } else {
    throw new AnalyticsValidationError(
      'streak provider result requires activities or activeDays.',
    )
  }
  if (activeDays.length > summary.totalActiveDays) {
    throw new AnalyticsValidationError(
      'Streak activity history exceeds summary totalActiveDays.',
    )
  }
  return {
    summary: Object.freeze({
      currentStreak: summary.currentStreak,
      longestStreak: summary.longestStreak,
      totalActiveDays: summary.totalActiveDays,
      todayDate:
        summary.todayDate === undefined
          ? null
          : validateAnalyticsDate(summary.todayDate, 'Streak summary todayDate'),
      todayActive:
        summary.todayActive === undefined
          ? null
          : summary.todayActive,
    }),
    activeDays,
    historyComplete: value.historyComplete ?? true,
  }
}

function normalizeScores(value, timeZone) {
  const result = unwrap(value, 'scores', 'scores', ['scores', 'historyComplete'])
  if (result === null) return null
  if (
    result.metadata.historyComplete !== undefined &&
    typeof result.metadata.historyComplete !== 'boolean'
  ) {
    throw new AnalyticsValidationError('scores historyComplete must be a boolean.')
  }
  const scores = result.records.map((record) => {
    if (!isRecord(record)) {
      throw new AnalyticsValidationError('Score provider returned a non-object record.')
    }
    const date = validateAnalyticsDate(record.date, 'Score date')
    if (
      typeof record.score !== 'number' ||
      !Number.isFinite(record.score) ||
      record.score < 0 ||
      record.score > 100
    ) {
      throw new AnalyticsValidationError('Score must be a finite number from 0 to 100.')
    }
    if (record.timeZone !== undefined) {
      if (typeof record.timeZone !== 'string') {
        throw new AnalyticsValidationError('Score timeZone must be a string.')
      }
      try {
        new Intl.DateTimeFormat('en-US', { timeZone: record.timeZone })
      } catch (error) {
        throw new AnalyticsValidationError('Score timeZone must be a valid IANA timezone.', {
          cause: error,
        })
      }
      if (record.timeZone !== timeZone) {
        throw new AnalyticsValidationError(
          `Score timezone "${record.timeZone}" does not match analytics timezone "${timeZone}".`,
        )
      }
    }
    let missingData = null
    if (record.missingData !== undefined) {
      if (
        !Array.isArray(record.missingData) ||
        record.missingData.some((name) => typeof name !== 'string')
      ) {
        throw new AnalyticsValidationError('Score missingData must be an array of strings.')
      }
      missingData = [...new Set(record.missingData)].sort()
    }
    return {
      date,
      score: record.score,
      timeZone: record.timeZone ?? timeZone,
      missingData,
    }
  })
  const uniqueScores = deduplicate(
    scores,
    (score) => score.date,
    (score) =>
      JSON.stringify([score.score, score.timeZone, score.missingData]),
    'daily score',
  )
  return {
    records: uniqueScores.sort((left, right) => left.date.localeCompare(right.date)),
    historyComplete: result.metadata.historyComplete ?? true,
  }
}

export function normalizeAnalyticsSources(raw, today, formatter, timeZone) {
  return {
    tasks: normalizeTasks(raw.tasks, today, formatter),
    focusSessions: normalizeFocusSessions(raw.focusSessions, formatter),
    goals: normalizeGoals(raw.goals, today, formatter),
    streak: normalizeStreak(raw.streak, formatter, timeZone),
    scores: normalizeScores(raw.scores, timeZone),
  }
}
