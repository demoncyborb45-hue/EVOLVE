import assert from 'node:assert/strict'
import test from 'node:test'

import { renderDashboard } from '../src/components/dashboard.js'
import { renderProfileSettings } from '../src/components/profile-settings.js'
import {
  ACTIVITY_PROCESSING_STATUS,
  createDashboardDataBinding,
  createDashboardIntegration,
} from '../src/features/dashboard/dashboard-integration.js'
import { STREAK_STORAGE_KEY } from '../src/features/streaks/index.js'

const TODAY = '2026-06-17'
const NOW = Date.parse(`${TODAY}T12:00:00.000Z`)

class MemoryStorage {
  #values = new Map()

  getItem(key) {
    return this.#values.get(key) ?? null
  }

  setItem(key, value) {
    this.#values.set(key, value)
  }
}

function taskRecord(overrides = {}) {
  return {
    id: 'task-1',
    title: 'Read',
    description: '',
    priority: 'medium',
    dueDate: TODAY,
    createdAt: Date.parse(`${TODAY}T08:00:00.000Z`),
    updatedAt: NOW,
    completed: true,
    completedAt: NOW,
    archived: false,
    archivedAt: null,
    ...overrides,
  }
}

function goalRecord(overrides = {}) {
  return {
    id: 'goal-1',
    title: 'Read',
    description: '',
    category: null,
    targetValue: 10,
    progress: 5,
    unit: 'pages',
    startDate: '2026-06-01',
    endDate: '2026-06-30',
    createdAt: Date.parse('2026-06-01T08:00:00.000Z'),
    updatedAt: NOW,
    completed: false,
    completedAt: null,
    archived: false,
    archivedAt: null,
    ...overrides,
  }
}

function focusSession(id = 'session-1', actualDurationMs = 30 * 60_000) {
  return {
    id,
    phase: 'focus',
    startedAtWallMs: NOW - actualDurationMs,
    completedAtWallMs: NOW,
    durationMs: actualDurationMs,
    actualDurationMs,
    status: 'completed',
  }
}

function makeSources({ sessions = [focusSession()], task = taskRecord(), goal = goalRecord() } = {}) {
  return {
    tasks: {
      getTasks(options = {}) {
        if (Object.keys(options).length > 0) {
          throw new Error('Unsupported Task filter.')
        }
        return [task]
      },
      subscribe() {
        return () => {}
      },
    },
    goals: {
      getGoals() {
        return [goal]
      },
      getGoalsForMonth() {
        return [goal]
      },
      subscribe() {
        return () => {}
      },
    },
    timer: {
      getCompletedFocusSessions() {
        return { ok: true, sessions }
      },
      subscribe() {
        return () => {}
      },
    },
  }
}

test('integrates local engines with one consistent timezone and actual records', () => {
  const sources = makeSources()
  const storage = new MemoryStorage()
  const integration = createDashboardIntegration({
    taskService: sources.tasks,
    goalService: sources.goals,
    storage,
    clock: () => NOW,
    timeZone: 'Asia/Kolkata',
  })

  assert.equal(integration.timeZone, 'Asia/Kolkata')
  assert.equal(integration.streakService.getTimeZone(), 'Asia/Kolkata')
  assert.equal(integration.scoringService.getTimeZone(), 'Asia/Kolkata')
  assert.equal(integration.analyticsService.getTimeZone(), 'Asia/Kolkata')

  const snapshot = integration.getSnapshot(sources.timer)
  assert.equal(snapshot.focus.available, true)
  assert.equal(snapshot.focus.totalCompletedFocusTimeMs, 30 * 60_000)
  assert.equal(snapshot.analyticsSeries.available, true)
  assert.equal(snapshot.analyticsSeries.metric, 'focusTimeMs')
  assert.equal(snapshot.analyticsSeries.historyComplete, false)
  assert.equal(snapshot.analyticsSeries.points.length, 7)
  assert.equal(snapshot.analyticsSummary.tasks.completedTasks, 1)
  assert.equal(snapshot.analyticsSummary.goals.totalActiveGoals, 1)
  assert.equal(snapshot.score.available, true)
  assert.equal(snapshot.score.completeness, 'partial')
  assert.ok(snapshot.score.missingData.includes('consistency'))
  assert.equal(snapshot.streak.available, true)
  assert.equal(snapshot.activityProcessing.enabled, false)
  assert.equal(storage.getItem(STREAK_STORAGE_KEY), null)
})

test('refreshes metrics from current source records and reports incomplete history', () => {
  let sessions = [focusSession()]
  const sources = makeSources({ sessions })
  sources.timer.getCompletedFocusSessions = () => ({ ok: true, sessions })
  const integration = createDashboardIntegration({
    taskService: sources.tasks,
    goalService: sources.goals,
    storage: new MemoryStorage(),
    clock: () => NOW,
    timeZone: 'UTC',
  })

  const first = integration.getSnapshot(sources.timer)
  sessions = [focusSession('session-1', 60 * 60_000)]
  const second = integration.getSnapshot(sources.timer)

  assert.equal(first.focus.totalCompletedFocusTimeMs, 30 * 60_000)
  assert.equal(second.focus.totalCompletedFocusTimeMs, 60 * 60_000)
  assert.equal(second.focus.historyComplete, false)
  assert.equal(second.analyticsSeries.historyComplete, false)
  assert.equal(second.score.completeness, 'partial')
})

test('Task analytics uses only supported Task API calls and exposes retained completions', () => {
  let getTasksCallCount = 0
  const task = taskRecord()
  const sources = makeSources({ task })
  sources.tasks.getTasks = (options = {}) => {
    getTasksCallCount += 1
    assert.deepEqual(options, {})
    return [task]
  }
  const integration = createDashboardIntegration({
    taskService: sources.tasks,
    goalService: sources.goals,
    storage: new MemoryStorage(),
    clock: () => NOW,
    timeZone: 'UTC',
  })

  const snapshot = integration.getSnapshot(sources.timer, 'tasksCompleted')

  assert.equal(snapshot.analyticsSummary.tasks.available, true)
  assert.equal(snapshot.analyticsSummary.tasks.stateAvailable, true)
  assert.equal(snapshot.analyticsSummary.tasks.completedTasks, 1)
  assert.equal(snapshot.analyticsSummary.tasks.totalTasks, 1)
  assert.equal(snapshot.analyticsSeries.available, true)
  assert.equal(
    snapshot.analyticsSeries.points.reduce((sum, point) => sum + point.value, 0),
    1,
  )
  assert.ok(getTasksCallCount > 0)
})

test('distinguishes an empty retained Task dataset from unavailable Task analytics', () => {
  const sources = makeSources({ task: null })
  sources.tasks.getTasks = (options = {}) => {
    assert.deepEqual(options, {})
    return []
  }
  const integration = createDashboardIntegration({
    taskService: sources.tasks,
    goalService: sources.goals,
    storage: new MemoryStorage(),
    clock: () => NOW,
    timeZone: 'UTC',
  })

  const snapshot = integration.getSnapshot(sources.timer, 'tasksCompleted')

  assert.equal(snapshot.analyticsSummary.tasks.available, true)
  assert.equal(snapshot.analyticsSummary.tasks.stateAvailable, true)
  assert.equal(snapshot.analyticsSummary.tasks.completedTasks, 0)
  assert.equal(snapshot.analyticsSummary.tasks.totalTasks, 0)
  assert.equal(snapshot.analyticsSeries.available, true)
  assert.ok(snapshot.analyticsSeries.points.every((point) => point.value === 0))

  const unavailableSources = makeSources()
  unavailableSources.tasks.getTasks = () => {
    throw new Error('Task storage unavailable')
  }
  const unavailableIntegration = createDashboardIntegration({
    taskService: unavailableSources.tasks,
    goalService: unavailableSources.goals,
    storage: new MemoryStorage(),
    clock: () => NOW,
    timeZone: 'UTC',
  })
  const unavailable = unavailableIntegration.getSnapshot(
    unavailableSources.timer,
    'tasksCompleted',
  )

  assert.equal(unavailable.analyticsSummary.tasks.available, false)
  assert.match(unavailable.analyticsSummary.tasks.error, /Task storage unavailable/)
  assert.equal(unavailable.analyticsSeries.available, false)
})

test('distinguishes an available zero from unavailable focus history', () => {
  const emptySources = makeSources({ sessions: [] })
  const integration = createDashboardIntegration({
    taskService: emptySources.tasks,
    goalService: emptySources.goals,
    storage: new MemoryStorage(),
    clock: () => NOW,
    timeZone: 'UTC',
  })
  const empty = integration.getSnapshot(emptySources.timer)

  assert.equal(empty.focus.available, true)
  assert.equal(empty.focus.hasData, false)
  assert.equal(empty.focus.totalCompletedFocusTimeMs, 0)
  assert.equal(empty.analyticsSeries.points.length, 7)
  assert.ok(empty.analyticsSeries.points.every((point) => point.value === 0))

  const failedTimer = {
    getCompletedFocusSessions() {
      return { ok: false, error: new Error('timer storage unavailable') }
    },
  }
  const unavailable = integration.getSnapshot(failedTimer)
  assert.equal(unavailable.focus.available, false)
  assert.match(unavailable.focus.error, /timer storage unavailable/)
  assert.equal(unavailable.analyticsSeries.available, false)
  assert.equal(unavailable.score.available, false)
})

test('withholds capped focus data from a score while labelling displayed focus as partial', () => {
  const sessions = Array.from(
    { length: 500 },
    (_, index) => focusSession(`session-${index}`),
  )
  const sources = makeSources({ sessions })
  const integration = createDashboardIntegration({
    taskService: sources.tasks,
    goalService: sources.goals,
    storage: new MemoryStorage(),
    clock: () => NOW,
    timeZone: 'UTC',
  })

  const snapshot = integration.getSnapshot(sources.timer)

  assert.equal(snapshot.focus.available, true)
  assert.equal(snapshot.focus.completedSessionCount, 500)
  assert.equal(snapshot.focus.sessionLimitReached, true)
  assert.equal(snapshot.analyticsSeries.sessionLimitReached, true)
  assert.equal(snapshot.score.completeness, 'partial')
  assert.ok(snapshot.score.missingData.includes('focusSessions'))
  assert.ok(snapshot.score.missingData.includes('consistency'))
})

test('renders actual values and marks the progression panel as an inactive preview', () => {
  const sources = makeSources()
  const integration = createDashboardIntegration({
    taskService: sources.tasks,
    goalService: sources.goals,
    storage: new MemoryStorage(),
    clock: () => NOW,
    timeZone: 'UTC',
  })
  const snapshot = integration.getSnapshot(sources.timer)
  const markup = renderDashboard(
    { displayName: 'Test User', initials: 'TU' },
    { tasks: [taskRecord()], goals: [goalRecord()], insightsSnapshot: snapshot },
  )

  assert.match(markup, /30m/)
  assert.match(markup, /PARTIAL/)
  assert.match(markup, /Focus time · last 7 days/)
  assert.match(markup, /History may be incomplete/)
  assert.match(markup, /Current task state/)
  assert.match(markup, /progress history is not tracked/)
  assert.match(markup, /Search tasks and goals/)
  assert.doesNotMatch(markup, /Notifications|Calendar/)
  assert.match(markup, /data-sidebar-toggle/)
  assert.match(markup, /aria-expanded="true"/)
  assert.match(markup, /Skip to main content/)
  assert.match(markup, /PROGRESSION PREVIEW · NOT ACTIVE/)
  assert.doesNotMatch(markup, /2h 40m|7,420|8,000 XP|SAMPLE DASHBOARD DATA/)
  assert.match(renderProfileSettings(), /data-open-focus-settings/)
  assert.match(renderProfileSettings(), /Personal details/)
})

test('provides selectable analytics series from existing local records', () => {
  const sources = makeSources()
  const integration = createDashboardIntegration({
    taskService: sources.tasks,
    goalService: sources.goals,
    storage: new MemoryStorage(),
    clock: () => NOW,
    timeZone: 'UTC',
  })

  const snapshot = integration.getSnapshot(sources.timer, 'tasksCompleted')
  assert.equal(snapshot.analyticsSeries.metric, 'tasksCompleted')
  assert.equal(snapshot.analyticsSeries.available, true)
  assert.equal(
    snapshot.analyticsSeries.points.reduce((sum, point) => sum + point.value, 0),
    1,
  )
  assert.equal(snapshot.analyticsSummary.focus.completedSessionCount, 1)
  assert.equal(snapshot.analyticsSummary.productivity.available, true)
  assert.match(
    renderDashboard(
      { displayName: 'Test User', initials: 'TU' },
      { tasks: [taskRecord()], goals: [goalRecord()], insightsSnapshot: snapshot },
    ),
    /Tasks completed · last 7 days/,
  )
})

test('reports an unsupported analytics metric as unavailable instead of falling back', () => {
  const integration = createDashboardIntegration({
    taskService: makeSources().tasks,
    goalService: makeSources().goals,
    storage: new MemoryStorage(),
    clock: () => NOW,
    timeZone: 'UTC',
  })

  const snapshot = integration.getSnapshot(null, 'not-a-metric')
  assert.equal(snapshot.analyticsSeries.available, false)
  assert.match(snapshot.analyticsSeries.error, /Unsupported dashboard analytics metric/)
  assert.equal(snapshot.analyticsSeries.metric, 'not-a-metric')
})

test('renders missing score days as missing rather than zero-valued records', () => {
  const points = Array.from({ length: 7 }, (_, index) => ({
    key: `2026-06-${String(index + 11).padStart(2, '0')}`,
    value: index === 0 ? null : 0,
  }))
  const markup = renderDashboard(
    { displayName: 'Test User', initials: 'TU' },
    {
      insightsSnapshot: {
        analyticsSeries: { available: true, metric: 'score', points },
        analyticsSummary: {},
      },
    },
  )

  assert.match(markup, /no saved score/)
  assert.match(markup, /Average of 6 saved days/)
  assert.doesNotMatch(markup, /Average of 7 saved days/)
})

test('dashboard binding avoids duplicate subscriptions and restores after suspension', async () => {
  const makeObservable = () => {
    const listeners = new Set()
    return {
      listeners,
      subscribe(listener) {
        listeners.add(listener)
        listener({ type: 'snapshot' })
        return () => listeners.delete(listener)
      },
      emit(event) {
        for (const listener of listeners) listener(event)
      },
    }
  }
  const streakEvents = makeObservable()
  const integration = createDashboardDataBinding({
    streakService: streakEvents,
  })
  let updates = 0
  const listener = () => { updates += 1 }

  assert.equal(integration.start(listener), true)
  assert.equal(integration.start(listener), false)
  assert.equal(streakEvents.listeners.size, 1)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(updates, 1)

  integration.refresh()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(updates, 2)

  assert.equal(integration.stop(), true)
  assert.equal(integration.stop(), false)
  assert.equal(streakEvents.listeners.size, 0)

  assert.equal(integration.start(listener), true)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(updates, 3)
  assert.equal(ACTIVITY_PROCESSING_STATUS.enabled, false)
  integration.stop()
})
