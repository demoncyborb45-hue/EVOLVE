import { ScoringValidationError } from './scoring-errors.js'
import {
  calendarDaysInMonth,
  DEFAULT_SCORING_CONFIG,
  SCORE_COMPONENT_KEYS,
  normalizeScoringConfig,
} from './scoring-validation.js'

function roundScore(value) {
  return Math.round((value + Number.EPSILON) * 100) / 100
}

function component(points, maxPoints, available, details) {
  return Object.freeze({
    points: Math.min(roundScore(Math.min(points, maxPoints)), maxPoints),
    maxPoints,
    available,
    details: Object.freeze(details),
  })
}

function unavailableComponent(maxPoints) {
  return component(0, maxPoints, false, { reason: 'source-unavailable' })
}

function calculateTasks(tasks, date, config, weight) {
  if (tasks === null) {
    return unavailableComponent(weight)
  }

  const dueTasks = tasks
    .filter((task) => task.dueDate === date && task.createdDate <= date)
    .sort((left, right) => left.createdAt - right.createdAt || left.id.localeCompare(right.id))
    .slice(0, config.maxTasksPerDay)

  if (dueTasks.length === 0) {
    return component(0, weight, true, {
      dueTaskCount: 0,
      scoredTaskCount: 0,
      completedTaskCount: 0,
      maxTasksPerDay: config.maxTasksPerDay,
      noTasksDue: true,
    })
  }

  const completedTaskCount = dueTasks.filter(
    (task) => task.completed && task.completedDate <= date,
  ).length
  return component(
    weight * (completedTaskCount / dueTasks.length),
    weight,
    true,
    {
      dueTaskCount: tasks.filter(
        (task) => task.dueDate === date && task.createdDate <= date,
      ).length,
      scoredTaskCount: dueTasks.length,
      completedTaskCount,
      maxTasksPerDay: config.maxTasksPerDay,
      noTasksDue: false,
    },
  )
}

function calculateFocusSessions(focusSessions, date, config, weight) {
  if (focusSessions === null) {
    return unavailableComponent(weight)
  }

  const sessions = focusSessions.filter((session) => session.completedDate === date)
  const creditedDurationMs = sessions.reduce(
    (total, session) => total + session.actualDurationMs,
    0,
  )
  const ratio = Math.min(creditedDurationMs / config.focusTargetMs, 1)
  return component(weight * ratio, weight, true, {
    completedSessionCount: sessions.length,
    creditedDurationMs,
    targetDurationMs: config.focusTargetMs,
  })
}

function calculateMonthlyGoals(goals, date, config, weight) {
  if (goals === null) {
    return unavailableComponent(weight)
  }

  const month = date.slice(0, 7)
  const monthStart = `${month}-01`
  const monthEnd = `${month}-${String(
    calendarDaysInMonth(Number(month.slice(0, 4)), Number(month.slice(5, 7))),
  ).padStart(2, '0')}`
  const eligibleGoals = goals
    .filter(
      (goal) =>
        goal.startDate <= monthEnd &&
        goal.endDate >= monthStart &&
        goal.startDate <= date &&
        goal.createdDate < date,
    )
    .sort((left, right) => left.createdAt - right.createdAt || left.id.localeCompare(right.id))
  const scoredGoals = eligibleGoals.slice(0, config.maxGoalsPerMonth)
  const goalProgressRatio =
    scoredGoals.reduce((total, goal) => total + goal.completionRatio, 0) /
    config.maxGoalsPerMonth

  return component(weight * goalProgressRatio, weight, true, {
    month,
    eligibleGoalCount: eligibleGoals.length,
    scoredGoalCount: scoredGoals.length,
    goalProgressRatio,
    maxGoalsPerMonth: config.maxGoalsPerMonth,
  })
}

function calculateConsistency(active, weight) {
  if (active === null) {
    return unavailableComponent(weight)
  }
  return component(active ? weight : 0, weight, true, { activeDay: active })
}

export function calculateDailyScore(data, suppliedConfig = DEFAULT_SCORING_CONFIG) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new ScoringValidationError('Score calculation data must be an object.')
  }
  const config = normalizeScoringConfig(suppliedConfig)
  const { date, timeZone, tasks, focusSessions, goals, consistency } = data
  if (typeof date !== 'string' || typeof timeZone !== 'string') {
    throw new ScoringValidationError('Score calculation requires date and timeZone.')
  }

  const components = {
    tasks: calculateTasks(tasks, date, config, config.weights.tasks),
    focusSessions: calculateFocusSessions(
      focusSessions,
      date,
      config,
      config.weights.focusSessions,
    ),
    monthlyGoals: calculateMonthlyGoals(
      goals,
      date,
      config,
      config.weights.monthlyGoals,
    ),
    consistency: calculateConsistency(consistency, config.weights.consistency),
  }
  const missingData = SCORE_COMPONENT_KEYS.filter(
    (name) => !components[name].available,
  )
  const score = roundScore(
    SCORE_COMPONENT_KEYS.reduce(
      (total, name) => total + components[name].points,
      0,
    ),
  )

  return Object.freeze({
    date,
    timeZone,
    score,
    maxScore: 100,
    percentage: score,
    components: Object.freeze(components),
    missingData: Object.freeze(missingData),
    config,
  })
}
