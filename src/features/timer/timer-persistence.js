import { MAX_DURATION_MS, MIN_DURATION_MS, TIMER_MODES, normalizeTimerConfig } from './timer-config.js'

export const TIMER_STATE_STORAGE_KEY = 'evolve.timer.state.v1'
export const FOCUS_SESSIONS_STORAGE_KEY = 'evolve.focusSessions.v1'
export const MAX_FOCUS_SESSION_RECORDS = 500

const statuses = ['idle', 'running', 'paused', 'completed']
const pomodoroPhases = ['focus', 'shortBreak', 'longBreak']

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
  return (
    Array.isArray(value) &&
    value.every(
      (session) =>
        session &&
        typeof session.id === 'string' &&
        session.id.length > 0 &&
        session.phase === 'focus' &&
        Number.isFinite(session.startedAtWallMs) &&
        Number.isFinite(session.completedAtWallMs) &&
        Number.isSafeInteger(session.durationMs) &&
        session.durationMs > 0 &&
        Number.isSafeInteger(session.actualDurationMs) &&
        session.actualDurationMs >= 0 &&
        session.actualDurationMs <= session.durationMs,
    )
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
    const readResult = readJson(this.storage, FOCUS_SESSIONS_STORAGE_KEY, 'focus session history')
    if (!readResult.ok) {
      return readResult
    }

    const sessions = readResult.value ?? []
    if (!validateFocusSessions(sessions)) {
      return failure('Saved focus session history is invalid; the completed session was not recorded.')
    }

    if (sessions.some((existing) => existing.id === session.id)) {
      return { ok: true, inserted: false }
    }

    if (!this.storage) {
      return failure('Browser storage is unavailable; the completed session was not persisted.')
    }

    try {
      this.storage.setItem(
        FOCUS_SESSIONS_STORAGE_KEY,
        JSON.stringify([...sessions, session].slice(-MAX_FOCUS_SESSION_RECORDS)),
      )
      return { ok: true, inserted: true }
    } catch {
      return failure('The completed focus session could not be saved to local storage.')
    }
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

    const result = readJson(this.storage, FOCUS_SESSIONS_STORAGE_KEY, 'focus session history')
    if (!result.ok) {
      return result
    }

    const sessions = result.value ?? []
    if (!validateFocusSessions(sessions)) {
      return failure('Saved focus session history is invalid.')
    }

    const filtered = sessions
      .filter((session) => sinceWallMs === undefined || session.completedAtWallMs >= sinceWallMs)
      .slice(-limit)

    return { ok: true, sessions: filtered.map((session) => ({ ...session })) }
  }
}
