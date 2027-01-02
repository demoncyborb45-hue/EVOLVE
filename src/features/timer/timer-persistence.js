import { MAX_DURATION_MS, MIN_DURATION_MS, TIMER_MODES, normalizeTimerConfig } from './timer-config.js'

export const TIMER_STATE_STORAGE_KEY = 'evolve.timer.state.v1'
export const FOCUS_SESSIONS_STORAGE_KEY = 'evolve.focusSessions.v2'
export const LEGACY_FOCUS_SESSIONS_STORAGE_KEY = 'evolve.focusSessions.v1'
export const MAX_FOCUS_SESSION_RECORDS = 500

const statuses = ['idle', 'running', 'paused', 'completed']
const pomodoroPhases = ['focus', 'shortBreak', 'longBreak']
const FOCUS_SESSION_ACTIVITY_SOURCE = 'focusSession.completed'
const MAX_ACTIVITY_TIMESTAMP = Date.UTC(9999, 11, 30)
const activityEventIdPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/

function failure(message) {
  return { ok: false, error: new Error(message) }
}

function readJson(storage, key, label) {
  if (!storage) {
    return failure('Browser storage is unavailable.')
  }

  let serialized
  try {
    serialized = storage.getItem(key)
  } catch {
    return failure(`Could not read ${label} from local storage.`)
  }

  if (serialized === null) {
    return { ok: true, value: null }
  }

  try {
    return { ok: true, value: JSON.parse(serialized) }
  } catch {
    return failure(`Saved ${label} data is not valid JSON.`)
  }
}

function isDuration(value) {
  return Number.isSafeInteger(value) && value >= MIN_DURATION_MS && value <= MAX_DURATION_MS
}

function validatePersistedState(value) {
  if (
    !value ||
    typeof value !== 'object' ||
    value.schemaVersion !== 1 ||
    !TIMER_MODES.includes(value.mode) ||
    !statuses.includes(value.status) ||
    !Number.isFinite(value.savedAtWallMs) ||
    !Number.isFinite(value.elapsedMs) ||
    value.elapsedMs < 0 ||
    !Number.isSafeInteger(value.completedFocusSessions ?? 0) ||
    (value.completedFocusSessions ?? 0) < 0 ||
    !Array.isArray(value.laps) ||
    !Array.isArray(value.pendingFocusSessions ?? []) ||
    !value.config ||
    typeof value.config !== 'object' ||
    Array.isArray(value.config)
  ) {
    return false
  }

  if (
    !value.laps.every(
      (lap, index) =>
        lap &&
        lap.index === index + 1 &&
        Number.isFinite(lap.elapsedMs) &&
        lap.elapsedMs >= 0 &&
        Number.isFinite(lap.splitMs) &&
        lap.splitMs >= 0 &&
        Number.isFinite(lap.recordedAtWallMs),
    )
  ) {
    return false
  }

  if (!validateFocusSessions(value.pendingFocusSessions ?? [])) {
    return false
  }

  let config
  try {
    config = normalizeTimerConfig(value.config)
  } catch {
    return false
  }

  const hasNoSession = (value.sessionId ?? null) === null && (value.sessionStartedAtWallMs ?? null) === null
  const hasValidElapsed = value.elapsedMs === value.durationMs - value.remainingMs

  if (value.mode === 'stopwatch') {
    return (
      value.durationMs === null &&
      value.remainingMs === null &&
      value.phase === null &&
      value.nextPhase === null &&
      hasNoSession &&
      value.status !== 'completed' &&
      (value.status !== 'idle' || (value.elapsedMs === 0 && value.laps.length === 0)) &&
      value.laps.every((lap) => lap.elapsedMs <= value.elapsedMs)
    )
  }

  if (!isDuration(value.durationMs) || !Number.isFinite(value.remainingMs) || value.remainingMs < 0 || value.remainingMs > value.durationMs) {
    return false
  }

  if (value.mode === 'pomodoro') {
    const expectedDuration = value.phase === 'focus'
      ? config.pomodoro.focusDurationMs
      : value.phase === 'shortBreak'
        ? config.pomodoro.shortBreakDurationMs
        : value.phase === 'longBreak'
          ? config.pomodoro.longBreakDurationMs
          : null
    const hasSession = typeof value.sessionId === 'string' && value.sessionId.length > 0
    const hasSessionStart = Number.isFinite(value.sessionStartedAtWallMs)
    const isFocus = value.phase === 'focus'

    if (
      expectedDuration === null ||
      value.durationMs !== expectedDuration ||
      (value.nextPhase !== null && !pomodoroPhases.includes(value.nextPhase)) ||
      !hasValidElapsed ||
      value.laps.length !== 0 ||
      (isFocus ? hasSession !== hasSessionStart : !hasNoSession)
    ) {
      return false
    }

    if (value.status === 'idle') {
      return value.remainingMs === value.durationMs && value.nextPhase === null && !hasSession
    }
    if (value.status === 'running' || value.status === 'paused') {
      return value.remainingMs > 0 && value.nextPhase === null && (!isFocus || hasSession)
    }
    const expectedNextPhase = value.phase === 'focus'
      ? value.completedFocusSessions % config.pomodoro.sessionsUntilLongBreak === 0
        ? 'longBreak'
        : 'shortBreak'
      : 'focus'
    return (
      value.status === 'completed' &&
      config.pomodoro.transitionMode === 'manual' &&
      value.remainingMs === 0 &&
      value.nextPhase === expectedNextPhase &&
      !hasSession
    )
  }

  if (value.mode === 'countdown') {
    return (
      value.durationMs === config.countdownDurationMs &&
      value.phase === null &&
      value.nextPhase === null &&
      hasNoSession &&
      value.laps.length === 0 &&
      hasValidElapsed &&
      (value.status === 'idle'
        ? value.remainingMs === value.durationMs
        : value.status === 'completed'
          ? value.remainingMs === 0
          : value.remainingMs > 0)
    )
  }

  return false
}

function validateFocusSessions(value) {
  if (!Array.isArray(value)) {
    return false
  }

  const ids = new Set()
  for (const session of value) {
    if (
      !session ||
      typeof session.id !== 'string' ||
      session.id.length === 0 ||
      session.phase !== 'focus' ||
      !Number.isFinite(session.startedAtWallMs) ||
      !Number.isFinite(session.completedAtWallMs) ||
      !Number.isSafeInteger(session.durationMs) ||
      session.durationMs <= 0 ||
      !Number.isSafeInteger(session.actualDurationMs) ||
      session.actualDurationMs < 0 ||
      session.actualDurationMs > session.durationMs ||
      ids.has(session.id)
    ) {
      return false
    }

    ids.add(session.id)
  }
  return true
}

function validateActivityEvents(value) {
  if (!Array.isArray(value)) {
    return false
  }

  const eventIds = new Set()
  return value.every((event) => {
    if (
      !event ||
      typeof event !== 'object' ||
      Array.isArray(event) ||
      Object.keys(event).length !== 4 ||
      !Object.hasOwn(event, 'eventId') ||
      !Object.hasOwn(event, 'sourceType') ||
      !Object.hasOwn(event, 'entityId') ||
      !Object.hasOwn(event, 'occurredAt') ||
      typeof event.eventId !== 'string' ||
      !activityEventIdPattern.test(event.eventId) ||
      event.sourceType !== FOCUS_SESSION_ACTIVITY_SOURCE ||
      event.entityId !== event.eventId ||
      !Number.isSafeInteger(event.occurredAt) ||
      event.occurredAt < 0 ||
      event.occurredAt > MAX_ACTIVITY_TIMESTAMP ||
      eventIds.has(event.eventId)
    ) {
      return false
    }

    eventIds.add(event.eventId)
    return true
  })
}

function validateCompletedSessionIds(value) {
  if (!Array.isArray(value)) {
    return false
  }

  const ids = new Set()
  for (const id of value) {
    if (typeof id !== 'string' || id.length === 0 || ids.has(id)) {
      return false
    }
    ids.add(id)
  }
  return true
}

function isFocusHistoryEnvelope(value) {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    value.schemaVersion === 2 &&
    Array.isArray(value.sessions) &&
    value.sessions.length <= MAX_FOCUS_SESSION_RECORDS &&
    Array.isArray(value.activityEvents) &&
    Array.isArray(value.completedSessionIds) &&
    Object.keys(value).length === 4 &&
    Object.hasOwn(value, 'schemaVersion') &&
    Object.hasOwn(value, 'sessions') &&
    Object.hasOwn(value, 'activityEvents') &&
    Object.hasOwn(value, 'completedSessionIds') &&
    validateFocusSessions(value.sessions) &&
    validateActivityEvents(value.activityEvents) &&
    validateCompletedSessionIds(value.completedSessionIds) &&
    value.sessions.every((session) => value.completedSessionIds.includes(session.id)) &&
    value.activityEvents.every((event) => value.completedSessionIds.includes(event.eventId))
  )
}

function resolveStorage(storage) {
  if (storage) {
    return storage
  }

  try {
    return globalThis.localStorage ?? null
  } catch {
    return null
  }
}

export class TimerPersistence {
  constructor(storage) {
    this.storage = resolveStorage(storage)
  }

  readState() {
    const result = readJson(this.storage, TIMER_STATE_STORAGE_KEY, 'timer state')
    if (!result.ok || result.value === null) {
      return result
    }

    if (!validatePersistedState(result.value)) {
      return failure('Saved timer state is invalid. It was not restored.')
    }

    try {
      normalizeTimerConfig(result.value.config)
    } catch (error) {
      return { ok: false, error }
    }

    return result
  }

  writeState(state, config, savedAtWallMs) {
    if (!this.storage) {
      return failure('Browser storage is unavailable; timer state was not persisted.')
    }

    const value = {
      schemaVersion: 1,
      ...state,
      config,
      savedAtWallMs,
    }

    try {
      this.storage.setItem(TIMER_STATE_STORAGE_KEY, JSON.stringify(value))
      return { ok: true }
    } catch {
      return failure('Timer state could not be written to local storage.')
    }
  }

  appendFocusSession(session) {
    if (!validateFocusSessions([session])) {
      return failure('The completed focus session is invalid and was not recorded.')
    }

    const readResult = this.readFocusHistory()
    if (!readResult.ok) {
      return readResult
    }

    const { sessions, activityEvents, completedSessionIds } = readResult.value

    if (completedSessionIds.includes(session.id)) {
      return {
        ok: true,
        inserted: false,
        eventPersisted: activityEvents.some((event) => event.eventId === session.id),
      }
    }

    const event = {
      eventId: session.id,
      sourceType: FOCUS_SESSION_ACTIVITY_SOURCE,
      entityId: session.id,
      occurredAt: session.completedAtWallMs,
    }
    const nextActivityEvents = activityEvents.some(
      (existing) => existing.eventId === event.eventId,
    )
      ? activityEvents
      : [...activityEvents, event]
    const nextSessions = [...sessions, { ...session }].slice(-MAX_FOCUS_SESSION_RECORDS)
    const nextCompletedSessionIds = [...completedSessionIds, session.id]
    const result = this.writeFocusHistory(
      nextSessions,
      nextActivityEvents,
      nextCompletedSessionIds,
    )
    return result.ok
      ? { ok: true, inserted: true, eventPersisted: true }
      : result
  }

  readFocusHistory() {
    const current = readJson(this.storage, FOCUS_SESSIONS_STORAGE_KEY, 'focus session history')
    if (!current.ok) {
      return current
    }
    if (current.value !== null) {
      if (!isFocusHistoryEnvelope(current.value)) {
        return failure('Saved focus session history is invalid. It was not restored.')
      }
      return {
        ok: true,
        value: {
          sessions: current.value.sessions.map((session) => ({ ...session })),
          activityEvents: current.value.activityEvents.map((event) => ({ ...event })),
          completedSessionIds: [...current.value.completedSessionIds],
        },
      }
    }

    const legacy = readJson(
      this.storage,
      LEGACY_FOCUS_SESSIONS_STORAGE_KEY,
      'legacy focus session history',
    )
    if (!legacy.ok) {
      return legacy
    }
    if (legacy.value === null) {
      return {
        ok: true,
        value: { sessions: [], activityEvents: [], completedSessionIds: [] },
      }
    }
    if (!validateFocusSessions(legacy.value)) {
      return failure('Saved legacy focus session history is invalid and was not migrated.')
    }

    const migrated = {
      sessions: legacy.value
        .slice(-MAX_FOCUS_SESSION_RECORDS)
        .map((session) => ({ ...session })),
      activityEvents: [],
      completedSessionIds: legacy.value.map((session) => session.id),
    }
    const writeResult = this.writeFocusHistory(
      migrated.sessions,
      migrated.activityEvents,
      migrated.completedSessionIds,
    )
    if (!writeResult.ok) {
      return failure(`Legacy focus session history could not be migrated: ${writeResult.error.message}`)
    }
    return { ok: true, value: migrated }
  }

  writeFocusHistory(sessions, activityEvents, completedSessionIds) {
    if (!this.storage) {
      return failure('Browser storage is unavailable; focus session history was not persisted.')
    }
    const value = {
      schemaVersion: 2,
      sessions,
      activityEvents,
      completedSessionIds,
    }
    if (!isFocusHistoryEnvelope(value)) {
      return failure('Focus session history or activity events are invalid and were not persisted.')
    }

    try {
      this.storage.setItem(FOCUS_SESSIONS_STORAGE_KEY, JSON.stringify(value))
      return { ok: true }
    } catch {
      return failure('Focus session history and activity events could not be saved to local storage.')
    }
  }

  getPendingActivityEvents() {
    const result = this.readFocusHistory()
    if (!result.ok) {
      return result
    }
    return {
      ok: true,
      events: result.value.activityEvents.map((event) => ({ ...event })),
    }
  }

  acknowledgeActivityEvent(eventId) {
    if (typeof eventId !== 'string' || !activityEventIdPattern.test(eventId)) {
      return failure('Activity event ID is invalid.')
    }

    const result = this.readFocusHistory()
    if (!result.ok) {
      return result
    }
    const { sessions, activityEvents, completedSessionIds } = result.value
    if (!activityEvents.some((event) => event.eventId === eventId)) {
      return { ok: true, acknowledged: false }
    }

    const writeResult = this.writeFocusHistory(
      sessions,
      activityEvents.filter((event) => event.eventId !== eventId),
      completedSessionIds,
    )
    return writeResult.ok
      ? { ok: true, acknowledged: true }
      : writeResult
  }

  getCompletedFocusSessions(options = {}) {
    if (!options || typeof options !== 'object' || Array.isArray(options)) {
      return failure('Focus session query options must be an object.')
    }
    const { sinceWallMs, limit = MAX_FOCUS_SESSION_RECORDS } = options
    if (sinceWallMs !== undefined && !Number.isFinite(sinceWallMs)) {
      return failure('sinceWallMs must be a finite timestamp.')
    }

    if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_FOCUS_SESSION_RECORDS) {
      return failure(`limit must be an integer between 1 and ${MAX_FOCUS_SESSION_RECORDS}.`)
    }

    const result = this.readFocusHistory()
    if (!result.ok) {
      return result
    }

    const sessions = result.value.sessions

    const filtered = sessions
      .filter((session) => sinceWallMs === undefined || session.completedAtWallMs >= sinceWallMs)
      .slice(-limit)

    return { ok: true, sessions: filtered.map((session) => ({ ...session })) }
  }
}
