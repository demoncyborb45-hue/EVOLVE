import { createCountdownState } from './modes/countdown-mode.js'
import { createPomodoroState, getNextPomodoroPhase, getPomodoroDuration } from './modes/pomodoro-mode.js'
import { createLap, createStopwatchState } from './modes/stopwatch-mode.js'
import {
  DEFAULT_TIMER_CONFIG,
  TIMER_MODES,
  normalizeTimerConfig,
  validateDuration,
} from './timer-config.js'
import {
  TimerConfigurationError,
  TimerNotInitializedError,
  TimerOwnershipError,
  TimerTransitionError,
} from './timer-errors.js'
import { createWebLockProvider } from './timer-lock.js'
import { MAX_FOCUS_SESSION_RECORDS, TimerPersistence } from './timer-persistence.js'
import { createTimerSyncProvider } from './timer-sync.js'

const CHECKPOINT_INTERVAL_MS = 15_000
const CLOCK_DRIFT_THRESHOLD_MS = 2_000

const systemClock = {
  wallNow: () => Date.now(),
  monotonicNow: () => globalThis.performance?.now() ?? Date.now(),
}

const systemScheduler = {
  setTimeout: (callback, delayMs) => globalThis.setTimeout(callback, delayMs),
  clearTimeout: (handle) => globalThis.clearTimeout(handle),
}

function cloneConfig(config) {
  return {
    ...config,
    pomodoro: { ...config.pomodoro },
  }
}

function createState(mode, config, completedFocusSessions = 0) {
  if (mode === 'pomodoro') {
    return createPomodoroState(config.pomodoro, completedFocusSessions)
  }

  if (mode === 'countdown') {
    return {
      ...createCountdownState(config.countdownDurationMs),
      completedFocusSessions,
    }
  }

  return createStopwatchState(completedFocusSessions)
}

function createSessionId() {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID()
  }

  return `focus-${Date.now()}-${Math.random().toString(36).slice(2)}`
}

function freezeSnapshot(state) {
  const snapshot = {
    ...state,
    laps: state.laps.map((lap) => Object.freeze({ ...lap })),
    config: cloneConfig(state.config),
  }

  Object.freeze(snapshot.laps)
  Object.freeze(snapshot.config.pomodoro)
  Object.freeze(snapshot.config)
  return Object.freeze(snapshot)
}

function isValidRemoteSnapshot(snapshot) {
  if (
    !snapshot ||
    typeof snapshot !== 'object' ||
    !TIMER_MODES.includes(snapshot.mode) ||
    !['idle', 'running', 'paused', 'completed'].includes(snapshot.status) ||
    !Array.isArray(snapshot.laps) ||
    !Number.isFinite(snapshot.elapsedMs) ||
    snapshot.elapsedMs < 0
  ) {
    return false
  }

  try {
    normalizeTimerConfig(snapshot.config)
  } catch {
    return false
  }

  if (snapshot.mode === 'stopwatch') {
    return snapshot.durationMs === null && snapshot.remainingMs === null
  }
  return (
    Number.isFinite(snapshot.durationMs) &&
    Number.isFinite(snapshot.remainingMs) &&
    snapshot.durationMs > 0 &&
    snapshot.remainingMs >= 0 &&
    snapshot.remainingMs <= snapshot.durationMs
  )
}

function isValidFocusSessionRecord(session) {
  return (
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
    session.actualDurationMs <= session.durationMs
  )
}

export class TimerEngine {
  #listeners = new Set()
  #initializePromise = null
  #initialized = false
  #disposed = false
  #lock = null
  #controlStatus = 'uninitialized'
  #ownershipReason = null
  #timerHandle = null
  #state
  #config
  #runStartedAtMonoMs = null
  #runStartedAtWallMs = null
  #phaseDeadlineWallMs = null
  #runRemainingAtStartMs = null
  #runElapsedAtStartMs = null
  #lastClockSample = null
  #lastCheckpointMonoMs = null
  #savedAtWallMs = null
  #restoredRemainingMs = null
  #pendingEvents = []
  #pendingFocusSessions = []
  #pendingFocusSessionsDirty = false
  #clockStatus = 'stable'
  #persistenceStatus = 'unknown'
  #persistenceFailures = new Map()
  #persistence
  #syncProvider
  #syncUnsubscribe = null
  #syncStatus = 'unknown'
  #syncSequence = 0
  #syncInstanceId = createSessionId()
  #syncGeneration = null
  #remoteGeneration = null
  #remoteSenderId = null
  #remoteSequence = 0
  #remoteSnapshot = null
  #remotePendingFocusSessions = []
  #pauseStartedAtWallMs = null
  #pauseStartedAtMonoMs = null

  constructor({
    config = DEFAULT_TIMER_CONFIG,
    storage,
    lockProvider = createWebLockProvider(),
    clock = systemClock,
    scheduler = systemScheduler,
    syncProvider,
    tickIntervalMs = 250,
    idFactory = createSessionId,
    onListenerError = (error) => console.error('Timer subscriber failed.', error),
  } = {}) {
    this.#config = normalizeTimerConfig(config)
    this.#state = createState(this.#config.initialMode, this.#config)
    this.#persistence = new TimerPersistence(storage)
    this.lockProvider = lockProvider
    this.clock = clock
    this.scheduler = scheduler
    this.#syncProvider = syncProvider ?? createTimerSyncProvider({ storage })
    this.#syncStatus = this.#syncProvider.supported === false ? 'unsupported' : 'available'
    if (!Number.isSafeInteger(tickIntervalMs) || tickIntervalMs < 16 || tickIntervalMs > 10_000) {
      throw new RangeError('tickIntervalMs must be an integer between 16 and 10000 milliseconds.')
    }
    this.tickIntervalMs = tickIntervalMs
    this.idFactory = idFactory
    this.onListenerError = onListenerError
  }

  initialize() {
    if (this.#disposed) {
      return Promise.reject(new TimerTransitionError('This timer service has been disposed.'))
    }
    if (this.#initializePromise) {
      return this.#initializePromise
    }

    this.#initializePromise = this.#initialize()
    return this.#initializePromise
  }

  async #initialize() {
    let lockResult
    try {
      lockResult = await this.lockProvider.acquire()
    } catch (error) {
      lockResult = { acquired: false, reason: 'error', error }
    }

    if (this.#disposed) {
      if (lockResult?.acquired) {
        lockResult.release()
      }
      return null
    }

    if (lockResult?.acquired) {
      this.#lock = lockResult
      this.#controlStatus = 'controller'
    } else {
      this.#controlStatus = 'read-only'
      this.#ownershipReason = lockResult?.reason ?? 'unsupported'
    }

    if (this.#controlStatus === 'controller' && this.#syncStatus !== 'unsupported') {
      try {
        this.#syncGeneration = this.#syncProvider.claimOwnership()
        if (typeof this.#syncGeneration !== 'string' || this.#syncGeneration.length === 0) {
          throw new Error('The synchronization provider did not return an ownership generation.')
        }
      } catch (error) {
        this.#syncStatus = 'degraded'
        this.#pendingEvents.push({
          type: 'syncerror',
          message: error instanceof Error ? error.message : String(error),
        })
      }
    }

    this.#attachSyncProvider()
    if (this.#syncProvider.error) {
      this.#pendingEvents.push({
        type: 'syncerror',
        message: this.#syncProvider.error instanceof Error
          ? this.#syncProvider.error.message
          : String(this.#syncProvider.error),
      })
    }

    const stored = this.#persistence.readState()
    if (!stored.ok) {
      this.#setPersistenceFailure('readTimerState', stored.error)
    } else {
      this.#clearPersistenceFailure('timerStateRead')
      if (stored.value) {
        this.#restoreState(stored.value)
      }
    }

    const pendingFocusSessionsOnRestore = this.#pendingFocusSessions.length > 0
    this.#initialized = true

    if (this.#controlStatus === 'read-only') {
      this.#emit({
        type: 'ownershiperror',
        reason: this.#ownershipReason,
        message: this.#ownershipMessage(),
      })
    } else if (this.#state.status === 'running') {
      this.#resumeRunningState()
      this.#reconcileRestoredTimer()
    }

    if (this.#controlStatus === 'controller' && pendingFocusSessionsOnRestore) {
      this.#flushPendingFocusSessions()
      this.#persistState('pendingFocusSessionsRecovered', { flushPending: false })
    }

    for (const event of this.#pendingEvents) {
      this.#emit(event)
    }
    this.#pendingEvents = []

    if (this.#controlStatus === 'controller' && this.#state.status === 'running') {
      this.#scheduleTick()
    }

    this.#emitState('initialized')
    return this.getSnapshot()
  }

  #restoreState(storedState) {
    this.#config = normalizeTimerConfig(storedState.config)
    this.#state = {
      mode: storedState.mode,
      status: storedState.status,
      phase: storedState.phase,
      durationMs: storedState.durationMs,
      remainingMs: storedState.remainingMs,
      elapsedMs: storedState.elapsedMs,
      completedFocusSessions: storedState.completedFocusSessions ?? 0,
      nextPhase: storedState.nextPhase,
      sessionId: storedState.sessionId ?? null,
      sessionStartedAtWallMs: storedState.sessionStartedAtWallMs ?? null,
      laps: storedState.laps.map((lap) => ({ ...lap })),
    }
    this.#pendingFocusSessions = (storedState.pendingFocusSessions ?? []).map((session) => ({ ...session }))
    this.#pendingFocusSessionsDirty = this.#pendingFocusSessions.length > 0
    this.#savedAtWallMs = storedState.savedAtWallMs

    if (storedState.status !== 'running') {
      return
    }
    this.#restoredRemainingMs = storedState.remainingMs

    const nowWallMs = this.clock.wallNow()
    const wallElapsedMs = nowWallMs - storedState.savedAtWallMs
    if (wallElapsedMs < 0) {
      this.#pendingEvents.push({
        type: 'clockadjusted',
        direction: 'backward',
        message: 'The system clock moved backward while the timer was closed. No extra elapsed time was applied.',
      })
    }

    const elapsedSinceSaveMs = Math.max(0, wallElapsedMs)
    if (
      wallElapsedMs < 0 &&
      storedState.mode === 'pomodoro' &&
      storedState.phase === 'focus' &&
      this.#state.sessionStartedAtWallMs !== null
    ) {
      this.#state.sessionStartedAtWallMs += wallElapsedMs
    }
    if (wallElapsedMs < 0) {
      this.#clockStatus = 'adjusted-backward'
    }

    if (storedState.mode === 'stopwatch') {
      this.#state.elapsedMs += elapsedSinceSaveMs
      this.#runElapsedAtStartMs = this.#state.elapsedMs
      this.#state.remainingMs = null
    } else {
      this.#state.remainingMs = Math.max(0, storedState.remainingMs - elapsedSinceSaveMs)
      this.#state.elapsedMs = this.#state.durationMs - this.#state.remainingMs
      this.#runRemainingAtStartMs = this.#state.remainingMs
      this.#phaseDeadlineWallMs = wallElapsedMs < 0
        ? nowWallMs + this.#state.remainingMs
        : storedState.savedAtWallMs + storedState.remainingMs
    }

    this.#runStartedAtMonoMs = this.clock.monotonicNow()
    this.#runStartedAtWallMs = nowWallMs
    this.#lastClockSample = { wallMs: nowWallMs, monoMs: this.#runStartedAtMonoMs }
    this.#lastCheckpointMonoMs = this.#runStartedAtMonoMs
  }

  #resumeRunningState() {
    if (this.#state.mode === 'stopwatch') {
      this.#runElapsedAtStartMs = this.#state.elapsedMs
    } else {
      this.#runRemainingAtStartMs = this.#state.remainingMs
    }

    const monoMs = this.clock.monotonicNow()
    const wallMs = this.clock.wallNow()
    this.#runStartedAtMonoMs = monoMs
    this.#runStartedAtWallMs = wallMs
    this.#phaseDeadlineWallMs = this.#state.mode === 'stopwatch'
      ? null
      : wallMs + this.#state.remainingMs
    this.#lastClockSample = { wallMs, monoMs }
    this.#lastCheckpointMonoMs = monoMs
  }

  #reconcileRestoredTimer() {
    if (this.#state.status !== 'running' || this.#state.mode === 'stopwatch') {
      return
    }

    if (this.#state.remainingMs > 0) {
      this.#persistState('restore', { flushPending: false })
      return
    }

    const completedAtWallMs = this.#savedAtWallMs + this.#restoredRemainingMs
    this.#completeCurrentPhase(completedAtWallMs, 'restored')
  }

  getSnapshot() {
    this.#assertInitialized()
    this.#updateRunningTime()
    if (this.#controlStatus === 'read-only' && this.#remoteSnapshot) {
      return this.#createSnapshot()
    }
    return freezeSnapshot({
      ...this.#state,
      config: this.#config,
      canControl: this.#controlStatus === 'controller' && !this.#disposed,
      controlStatus: this.#controlStatus,
      ownershipReason: this.#ownershipReason,
      persistenceStatus: this.#persistenceStatus,
      clockStatus: this.#clockStatus,
      pendingFocusSessionCount: this.#pendingFocusSessions.length,
      syncStatus: this.#syncStatus,
    })
  }

  subscribe(listener) {
    if (this.#disposed) {
      throw new TimerTransitionError('Cannot subscribe to a timer service after it has been disposed.')
    }
    this.#assertInitialized()
    if (typeof listener !== 'function') {
      throw new TypeError('subscribe(listener) requires a function.')
    }

    this.#listeners.add(listener)
    this.#notifyListener(listener, {
      type: 'statechange',
      reason: 'snapshot',
      snapshot: this.getSnapshot(),
    })

    return () => this.#listeners.delete(listener)
  }

  setMode(mode) {
    this.#assertControl()
    if (!TIMER_MODES.includes(mode)) {
      throw new TypeError(`Unknown timer mode: ${mode}`)
    }
    this.#updateRunningTime()
    this.#assertStopped('change timer mode')

    this.#state = createState(mode, this.#config, this.#state.completedFocusSessions)
    this.#clearRunAnchors()
    this.#persistState('modeChanged')
    this.#emitState('modeChanged')
    return this.getSnapshot()
  }

  configurePomodoro(settings) {
    this.#assertControl()
    this.#updateRunningTime()
    this.#assertStopped('change Pomodoro settings')
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
      throw new TimerConfigurationError('Pomodoro settings must be an object.')
    }

    this.#config = normalizeTimerConfig({
      ...this.#config,
      pomodoro: { ...this.#config.pomodoro, ...settings },
    })

    if (this.#state.mode === 'pomodoro') {
      this.#state = createPomodoroState(this.#config.pomodoro, this.#state.completedFocusSessions)
    }

    this.#persistState('pomodoroConfigured')
    this.#emitState('pomodoroConfigured')
    return this.getSnapshot()
  }

  setCountdownDuration(durationMs) {
    this.#assertControl()
    this.#updateRunningTime()
    this.#assertStopped('change countdown duration')
    if (this.#state.mode !== 'countdown') {
      throw new TimerTransitionError('Set the timer mode to countdown before changing its duration.')
    }

    this.#config = normalizeTimerConfig({ ...this.#config, countdownDurationMs: validateDuration(durationMs, 'Countdown duration') })
    this.#state = {
      ...createCountdownState(durationMs),
      completedFocusSessions: this.#state.completedFocusSessions,
    }
    this.#persistState('countdownConfigured')
    this.#emitState('countdownConfigured')
    return this.getSnapshot()
  }

  start() {
    this.#assertControl()
    this.#updateRunningTime()
    if (this.#state.status !== 'idle') {
      throw new TimerTransitionError(
        `Cannot start a timer while it is ${this.#state.status}. Resume a paused timer, advance a completed Pomodoro phase, or reset first.`,
      )
    }

    const wallMs = this.clock.wallNow()
    if (this.#state.mode === 'pomodoro' && this.#state.phase === 'focus' && !this.#state.sessionId) {
      this.#state.sessionId = this.idFactory()
      this.#state.sessionStartedAtWallMs = wallMs
    }

    this.#state.status = 'running'
    this.#beginRun(wallMs)
    this.#persistState('started')
    this.#scheduleTick()
    this.#emitState('started')
    return this.getSnapshot()
  }

  pause() {
    this.#assertControl()
    this.#updateRunningTime()
    if (this.#state.status !== 'running') {
      throw new TimerTransitionError(`Cannot pause a timer while it is ${this.#state.status}.`)
    }

    this.#materializeRun()
    this.#state.status = 'paused'
    this.#clearRunAnchors()
    this.#pauseStartedAtWallMs = this.clock.wallNow()
    this.#pauseStartedAtMonoMs = this.clock.monotonicNow()
    this.#cancelTick()
    this.#persistState('paused')
    this.#emitState('paused')
    return this.getSnapshot()
  }

  resume() {
    this.#assertControl()
    if (this.#state.status !== 'paused') {
      throw new TimerTransitionError(`Cannot resume a timer while it is ${this.#state.status}.`)
    }

    const wallMs = this.clock.wallNow()
    const monoMs = this.clock.monotonicNow()
    const clockAdjustment = this.#adjustPausedClock(wallMs, monoMs)
    this.#state.status = 'running'
    this.#beginRun(wallMs, monoMs)
    this.#persistState('resumed')
    this.#scheduleTick()
    if (clockAdjustment) {
      this.#emit(clockAdjustment)
    }
    this.#emitState('resumed')
    return this.getSnapshot()
  }

  reset() {
    this.#assertControl()
    this.#updateRunningTime()
    const completedFocusSessions = this.#state.completedFocusSessions

    if (this.#state.mode === 'pomodoro') {
      const phase = this.#state.phase ?? 'focus'
      const durationMs = getPomodoroDuration(phase, this.#config.pomodoro)
      this.#state = {
        ...this.#state,
        status: 'idle',
        phase,
        durationMs,
        remainingMs: durationMs,
        elapsedMs: 0,
        completedFocusSessions,
        nextPhase: null,
        sessionId: null,
        sessionStartedAtWallMs: null,
        laps: [],
      }
    } else {
      this.#state = createState(this.#state.mode, this.#config, completedFocusSessions)
    }

    this.#clearRunAnchors()
    this.#cancelTick()
    this.#persistState('reset')
    this.#emitState('reset')
    return this.getSnapshot()
  }

  advancePhase() {
    this.#assertControl()
    this.#updateRunningTime()
    if (
      this.#state.mode !== 'pomodoro' ||
      this.#config.pomodoro.transitionMode !== 'manual' ||
      this.#state.status !== 'completed' ||
      !this.#state.nextPhase
    ) {
      throw new TimerTransitionError('A manually completed Pomodoro phase is required before advancing.')
    }

    this.#setPomodoroPhase(this.#state.nextPhase)
    this.#state.status = 'idle'
    this.#state.nextPhase = null
    this.#persistState('phaseAdvanced')
    this.#emitState('phaseAdvanced')
    return this.getSnapshot()
  }

  recordLap() {
    this.#assertControl()
    this.#updateRunningTime()
    if (this.#state.mode !== 'stopwatch' || !['running', 'paused'].includes(this.#state.status)) {
      throw new TimerTransitionError('Laps can only be recorded while the stopwatch is running or paused.')
    }

    const previousLapElapsedMs = this.#state.laps.at(-1)?.elapsedMs ?? 0
    const lap = createLap(
      this.#state.elapsedMs,
      previousLapElapsedMs,
      this.clock.wallNow(),
      this.#state.laps.length + 1,
    )
    this.#state.laps.push(lap)
    this.#persistState('lapRecorded')
    this.#emit({ type: 'laprecorded', lap: { ...lap } })
    this.#emitState('lapRecorded')
    return Object.freeze({ ...lap })
  }

  getCompletedFocusSessions(options) {
    this.#assertInitialized()
    const result = this.#persistence.getCompletedFocusSessions(options)

    const query = options === undefined ? {} : options
    const validQuery =
      query &&
      typeof query === 'object' &&
      !Array.isArray(query) &&
      (query.sinceWallMs === undefined || Number.isFinite(query.sinceWallMs)) &&
      Number.isSafeInteger(query.limit ?? MAX_FOCUS_SESSION_RECORDS) &&
      (query.limit ?? MAX_FOCUS_SESSION_RECORDS) >= 1 &&
      (query.limit ?? MAX_FOCUS_SESSION_RECORDS) <= MAX_FOCUS_SESSION_RECORDS

    if (!validQuery) {
      return result
    }

    const sinceWallMs = query.sinceWallMs
    const limit = query.limit ?? MAX_FOCUS_SESSION_RECORDS
    const pending = this.#pendingFocusSessions.filter(
      (session) => sinceWallMs === undefined || session.completedAtWallMs >= sinceWallMs,
    )
    if (this.#controlStatus === 'read-only' && this.#syncStatus === 'available') {
      pending.push(
        ...this.#remotePendingFocusSessions.filter(
          (session) => sinceWallMs === undefined || session.completedAtWallMs >= sinceWallMs,
        ),
      )
    }

    if (result.ok) {
      this.#clearPersistenceFailure('focusSessionsRead')
    } else {
      this.#setPersistenceFailure('readFocusSessions', result.error)
    }

    const sessionsById = new Map((result.sessions ?? []).map((session) => [session.id, session]))
    for (const session of pending) {
      if (!sessionsById.has(session.id)) {
        sessionsById.set(session.id, session)
      }
    }

    const sessions = [...sessionsById.values()]
      .sort((left, right) => left.completedAtWallMs - right.completedAtWallMs)
      .slice(-limit)
      .map((session) => ({ ...session }))

    if (this.#controlStatus === 'read-only' && this.#syncStatus === 'degraded') {
      return {
        ...result,
        ok: false,
        error: result.error ?? new Error('Pending focus session synchronization is unavailable; results may be incomplete.'),
        sessions,
      }
    }

    return { ...result, sessions }
  }

  getPendingActivityEvents() {
    this.#assertInitialized()
    const result = this.#persistence.getPendingActivityEvents()
    if (!result.ok) {
      this.#setPersistenceFailure('readFocusSessions', result.error)
      return result
    }

    this.#clearPersistenceFailure('focusSessionsRead')
    return {
      ok: true,
      events: Object.freeze(
        result.events.map((event) => Object.freeze({ ...event })),
      ),
    }
  }

  acknowledgeActivityEvent(eventId) {
    this.#assertInitialized()
    if (this.#disposed) {
      return {
        ok: false,
        error: new TimerTransitionError('This timer service has been disposed.'),
      }
    }
    if (this.#controlStatus !== 'controller') {
      return {
        ok: false,
        error: new TimerOwnershipError(this.#ownershipMessage()),
      }
    }

    const result = this.#persistence.acknowledgeActivityEvent(eventId)
    if (!result.ok) {
      this.#setPersistenceFailure('acknowledgeActivityEvent', result.error)
      return result
    }

    this.#clearPersistenceFailure('focusSessionsRead')
    if (this.#pendingFocusSessions.length === 0) {
      this.#clearPersistenceFailure('focusSessionsWrite')
    }
    return result
  }

  checkpoint() {
    this.#assertInitialized()
    if (this.#controlStatus !== 'controller' || this.#disposed) {
      return {
        ok: false,
        error: new TimerOwnershipError(this.#ownershipMessage()),
      }
    }

    this.#updateRunningTime()
    this.#flushPendingFocusSessions()
    const result = this.#persistState('checkpoint', { flushPending: false })
    this.#broadcastSnapshot()
    this.#broadcastPendingFocusSessions()
    return result
  }

  dispose() {
    if (this.#disposed) {
      return
    }

    if (this.#initialized && this.#controlStatus === 'controller') {
      this.checkpoint()
    }

    this.#cancelTick()
    this.#disposed = true
    if (this.#syncUnsubscribe) {
      try {
        this.#syncUnsubscribe()
      } catch (error) {
        this.#emit({ type: 'syncerror', message: error.message })
      }
      this.#syncUnsubscribe = null
    }
    if (this.#syncGeneration) {
      try {
        this.#syncProvider.releaseOwnership(this.#syncGeneration)
      } catch (error) {
        this.#handleSyncError(error, { request: false })
      }
      this.#syncGeneration = null
    }
    try {
      this.#syncProvider.dispose?.()
    } catch (error) {
      this.#emit({ type: 'syncerror', message: error.message })
    }
    if (this.#lock) {
      try {
        this.#lock.release()
      } catch (error) {
        this.#emit({ type: 'ownershiperror', reason: 'releaseFailed', message: error.message })
      }
      this.#lock = null
    }
    this.#controlStatus = 'disposed'
    this.#listeners.clear()
  }

  #beginRun(wallMs, monoMs = this.clock.monotonicNow()) {
    this.#runStartedAtMonoMs = monoMs
    this.#runStartedAtWallMs = wallMs
    this.#pauseStartedAtWallMs = null
    this.#pauseStartedAtMonoMs = null
    this.#phaseDeadlineWallMs = this.#state.mode === 'stopwatch'
      ? null
      : wallMs + this.#state.remainingMs
    if (this.#state.mode === 'stopwatch') {
      this.#runElapsedAtStartMs = this.#state.elapsedMs
      this.#runRemainingAtStartMs = null
    } else {
      this.#runRemainingAtStartMs = this.#state.remainingMs
      this.#runElapsedAtStartMs = null
    }
    this.#lastClockSample = { wallMs, monoMs }
    this.#lastCheckpointMonoMs = monoMs
  }

  #clearRunAnchors() {
    this.#runStartedAtMonoMs = null
    this.#runStartedAtWallMs = null
    this.#phaseDeadlineWallMs = null
    this.#runRemainingAtStartMs = null
    this.#runElapsedAtStartMs = null
    this.#lastClockSample = null
    this.#lastCheckpointMonoMs = null
    this.#pauseStartedAtWallMs = null
    this.#pauseStartedAtMonoMs = null
  }

  #adjustPausedClock(wallMs, monoMs) {
    if (this.#pauseStartedAtWallMs === null || this.#pauseStartedAtMonoMs === null) {
      return
    }

    const pauseWallMs = this.#pauseStartedAtWallMs
    const pauseMonoMs = this.#pauseStartedAtMonoMs
    this.#pauseStartedAtWallMs = null
    this.#pauseStartedAtMonoMs = null
    const wallDelta = wallMs - pauseWallMs
    const monoDelta = monoMs - pauseMonoMs
    const clockDriftMs = wallDelta - monoDelta
    if (Math.abs(clockDriftMs) > CLOCK_DRIFT_THRESHOLD_MS) {
      this.#clockStatus = clockDriftMs < 0 ? 'adjusted-backward' : 'adjusted-forward'
      if (
        this.#state.mode === 'pomodoro' &&
        this.#state.phase === 'focus' &&
        this.#state.sessionStartedAtWallMs !== null
      ) {
        this.#state.sessionStartedAtWallMs += clockDriftMs
      }
      return {
        type: 'clockadjusted',
        direction: clockDriftMs < 0 ? 'backward' : 'forward',
        message: 'A system clock change was detected while the timer was paused.',
      }
    }
    return null
  }

  #materializeRun() {
    if (this.#state.mode === 'stopwatch') {
      this.#state.elapsedMs = this.#currentElapsedMs()
    } else {
      this.#state.remainingMs = this.#currentRemainingMs()
      this.#state.elapsedMs = this.#state.durationMs - this.#state.remainingMs
    }
  }

  #currentElapsedMs() {
    if (this.#state.status !== 'running' || this.#runStartedAtMonoMs === null) {
      return this.#state.elapsedMs
    }

    return this.#runElapsedAtStartMs + Math.max(0, this.clock.monotonicNow() - this.#runStartedAtMonoMs)
  }

  #currentRemainingMs() {
    if (this.#state.status !== 'running' || this.#runStartedAtMonoMs === null) {
      return this.#state.remainingMs
    }

    return Math.max(
      0,
      this.#runRemainingAtStartMs - Math.max(0, this.clock.monotonicNow() - this.#runStartedAtMonoMs),
    )
  }

  #checkClockDrift(now) {
    if (this.#lastClockSample) {
      const wallDelta = now.wallMs - this.#lastClockSample.wallMs
      const monoDelta = now.monoMs - this.#lastClockSample.monoMs
      const clockDriftMs = wallDelta - monoDelta
      if (Math.abs(clockDriftMs) > CLOCK_DRIFT_THRESHOLD_MS) {
        this.#clockStatus = clockDriftMs < 0 ? 'adjusted-backward' : 'adjusted-forward'
        if (this.#phaseDeadlineWallMs !== null) {
          this.#phaseDeadlineWallMs += clockDriftMs
        }
        if (this.#state.mode === 'pomodoro' && this.#state.phase === 'focus' && this.#state.sessionStartedAtWallMs !== null) {
          this.#state.sessionStartedAtWallMs += clockDriftMs
        }
        this.#rebaseRunningAnchors(now)
        this.#lastClockSample = now
        const event = {
          type: 'clockadjusted',
          direction: clockDriftMs < 0 ? 'backward' : 'forward',
          message: 'A system clock change was detected. The active timer continued using monotonic time.',
        }

        if (
          this.#state.mode !== 'stopwatch' &&
          this.#currentRemainingMs() <= 0 &&
          this.#controlStatus === 'controller'
        ) {
          this.#completeCurrentPhase(this.#phaseDeadlineWallMs ?? now.wallMs, 'runtime')
        } else {
          this.#persistState('clockAdjusted')
        }
        this.#emit(event)
        return
      }
    }

    this.#lastClockSample = now
  }

  #updateRunningTime() {
    if (this.#state.status !== 'running' || this.#controlStatus !== 'controller') {
      return
    }

    this.#checkClockDrift({
      wallMs: this.clock.wallNow(),
      monoMs: this.clock.monotonicNow(),
    })
    if (this.#state.status !== 'running') {
      return
    }

    if (this.#state.mode === 'stopwatch') {
      this.#state.elapsedMs = this.#currentElapsedMs()
      return
    }

    this.#state.remainingMs = this.#currentRemainingMs()
    this.#state.elapsedMs = this.#state.durationMs - this.#state.remainingMs
    if (this.#state.remainingMs <= 0 && this.#controlStatus === 'controller') {
      this.#completeCurrentPhase(this.#phaseDeadlineWallMs ?? this.clock.wallNow(), 'runtime')
    }
  }

  #completeCurrentPhase(completedAtWallMs, source) {
    const completedMode = this.#state.mode
    const completedPhase = this.#state.phase
    const completedFocusDurationMs = completedMode === 'pomodoro' && completedPhase === 'focus'
      ? Math.floor(Math.min(this.#state.durationMs, Math.max(0, this.#state.elapsedMs)))
      : null

    this.#state.remainingMs = completedMode === 'stopwatch' ? null : 0
    this.#state.elapsedMs = this.#state.durationMs ?? this.#state.elapsedMs
    this.#cancelTick()
    this.#clearRunAnchors()

    if (completedMode === 'countdown') {
      this.#state.status = 'completed'
      this.#persistState('countdownCompleted')
      this.#emit({ type: 'timercompleted', mode: 'countdown', source, completedAtWallMs })
      this.#emitState('completed')
      return
    }

    if (completedMode !== 'pomodoro') {
      return
    }

    const focusCompletion = completedPhase === 'focus'
      ? this.#completeFocusSession(completedAtWallMs, completedFocusDurationMs)
      : null

    const nextPhase = getNextPomodoroPhase(
      completedPhase,
      this.#state.completedFocusSessions,
      this.#config.pomodoro.sessionsUntilLongBreak,
    )
    this.#state.status = 'completed'
    this.#state.nextPhase = nextPhase

    if (this.#config.pomodoro.transitionMode === 'automatic') {
      this.#setPomodoroPhase(nextPhase)
      this.#state.status = 'idle'
      this.#state.nextPhase = null
    }

    if (focusCompletion?.persistenceFailure) {
      this.#storePersistenceFailure(
        focusCompletion.persistenceFailure.operation,
        focusCompletion.persistenceFailure.error,
      )
    }
    this.#persistState('pomodoroPhaseCompleted', { flushPending: false })
    if (focusCompletion?.persistenceFailure) {
      this.#emitPersistenceFailure(
        focusCompletion.persistenceFailure.operation,
        focusCompletion.persistenceFailure.error,
      )
    }
    if (focusCompletion?.event) {
      this.#emit(focusCompletion.event)
    }
    this.#emit({
      type: 'phasecompleted',
      phase: completedPhase,
      nextPhase,
      transitionMode: this.#config.pomodoro.transitionMode,
      source,
    })
    this.#emitState('phaseCompleted')
  }

  #completeFocusSession(completedAtWallMs, actualDurationMs) {
    const sessionId = this.#state.sessionId
    if (!sessionId) {
      this.#state.completedFocusSessions += 1
      return {
        event: null,
        persistenceFailure: {
          operation: 'recordFocusSession',
          error: new Error('The completed focus session has no session ID and could not be recorded.'),
        },
      }
    }

    const session = {
      id: sessionId,
      phase: 'focus',
      startedAtWallMs: this.#state.sessionStartedAtWallMs ?? completedAtWallMs - this.#state.durationMs,
      completedAtWallMs,
      durationMs: this.#state.durationMs,
      actualDurationMs,
    }
    const stored = this.#persistence.appendFocusSession(session)
    this.#state.completedFocusSessions += 1

    let persistenceFailure = null
    if (!stored.ok) {
      if (!this.#pendingFocusSessions.some((pending) => pending.id === session.id)) {
        this.#pendingFocusSessions.push(session)
      }
      this.#pendingFocusSessionsDirty = true
      persistenceFailure = { operation: 'recordFocusSession', error: stored.error }
    } else {
      this.#clearPersistenceFailure('focusSessionsRead')
      if (this.#pendingFocusSessions.length === 0) {
        this.#clearPersistenceFailure('focusSessionsWrite')
      }
    }

    const event = {
      type: 'focusSessionCompleted',
      session: { ...session },
      persisted: stored.ok && stored.eventPersisted,
      duplicate: stored.ok && !stored.inserted,
    }
    this.#state.sessionId = null
    this.#state.sessionStartedAtWallMs = null
    return { event, persistenceFailure }
  }

  #setPomodoroPhase(phase) {
    this.#state.phase = phase
    this.#state.durationMs = getPomodoroDuration(phase, this.#config.pomodoro)
    this.#state.remainingMs = this.#state.durationMs
    this.#state.elapsedMs = 0
    this.#state.sessionId = null
    this.#state.sessionStartedAtWallMs = null
  }

  #onTick = () => {
    this.#timerHandle = null
    if (this.#disposed || this.#state.status !== 'running' || this.#controlStatus !== 'controller') {
      return
    }

    this.#updateRunningTime()
    if (this.#state.status !== 'running') {
      return
    }

    const monoMs = this.clock.monotonicNow()
    if (
      this.#lastCheckpointMonoMs === null ||
      monoMs - this.#lastCheckpointMonoMs >= CHECKPOINT_INTERVAL_MS
    ) {
      this.#persistState('periodicCheckpoint')
    }

    this.#emitState('tick')
    this.#scheduleTick()
  }

  #rebaseRunningAnchors({ wallMs, monoMs }) {
    this.#materializeRun()
    if (this.#state.mode === 'stopwatch') {
      this.#runElapsedAtStartMs = this.#state.elapsedMs
      this.#runRemainingAtStartMs = null
    } else {
      this.#runRemainingAtStartMs = this.#state.remainingMs
      this.#runElapsedAtStartMs = null
    }
    this.#runStartedAtMonoMs = monoMs
    this.#runStartedAtWallMs = wallMs
  }

  #scheduleTick() {
    if (this.#timerHandle !== null || this.#state.status !== 'running' || this.#controlStatus !== 'controller') {
      return
    }
    this.#timerHandle = this.scheduler.setTimeout(this.#onTick, this.tickIntervalMs)
  }

  #cancelTick() {
    if (this.#timerHandle !== null) {
      this.scheduler.clearTimeout(this.#timerHandle)
      this.#timerHandle = null
    }
  }

  #persistState(reason, { flushPending = true } = {}) {
    if (flushPending) {
      this.#flushPendingFocusSessions()
    }

    const wallMs = this.clock.wallNow()
    const monoMs = this.clock.monotonicNow()
    this.#materializeRun()

    if (this.#state.status === 'running') {
      if (this.#state.mode === 'stopwatch') {
        this.#runElapsedAtStartMs = this.#state.elapsedMs
        this.#runRemainingAtStartMs = null
      } else {
        this.#runRemainingAtStartMs = this.#state.remainingMs
        this.#runElapsedAtStartMs = null
      }
      this.#runStartedAtMonoMs = monoMs
      this.#runStartedAtWallMs = wallMs
      this.#lastClockSample = { wallMs, monoMs }
      this.#lastCheckpointMonoMs = monoMs
    }

    const serializableState = {
      mode: this.#state.mode,
      status: this.#state.status,
      phase: this.#state.phase,
      durationMs: this.#state.durationMs,
      remainingMs: this.#state.remainingMs,
      elapsedMs: this.#state.elapsedMs,
      completedFocusSessions: this.#state.completedFocusSessions,
      nextPhase: this.#state.nextPhase,
      sessionId: this.#state.sessionId,
      sessionStartedAtWallMs: this.#state.sessionStartedAtWallMs,
      laps: this.#state.laps.map((lap) => ({ ...lap })),
      pendingFocusSessions: this.#pendingFocusSessions.map((session) => ({ ...session })),
    }
    const result = this.#persistence.writeState(serializableState, this.#config, wallMs)
    if (result.ok) {
      this.#clearPersistenceFailure('timerStateRead')
      this.#clearPersistenceFailure('timerStateWrite')
    } else {
      this.#setPersistenceFailure(reason, result.error)
    }
    return result
  }

  #flushPendingFocusSessions() {
    const previousCount = this.#pendingFocusSessions.length
    const stillPending = []

    for (const session of this.#pendingFocusSessions) {
      const result = this.#persistence.appendFocusSession(session)
      if (result.ok) {
        this.#clearPersistenceFailure('focusSessionsRead')
      } else {
        stillPending.push(session)
        this.#setPersistenceFailure('recordFocusSession', result.error)
      }
    }

    this.#pendingFocusSessions = stillPending
    if (previousCount > 0 && stillPending.length === 0) {
      this.#clearPersistenceFailure('focusSessionsWrite')
    }
    if (stillPending.length !== previousCount) {
      this.#pendingFocusSessionsDirty = true
      this.#broadcastPendingFocusSessions()
    }
  }

  #setPersistenceFailure(operation, error) {
    this.#storePersistenceFailure(operation, error)
    this.#emitPersistenceFailure(operation, error)
  }

  #storePersistenceFailure(operation, error) {
    const categories = {
      readTimerState: 'timerStateRead',
      readFocusSessions: 'focusSessionsRead',
      recordFocusSession: 'focusSessionsWrite',
      acknowledgeActivityEvent: 'focusSessionsWrite',
    }
    const category = categories[operation] ?? 'timerStateWrite'
    this.#persistenceFailures.set(category, error)
    this.#persistenceStatus = 'degraded'
  }

  #emitPersistenceFailure(operation, error) {
    this.#emit({
      type: 'persistenceerror',
      operation,
      message: error instanceof Error ? error.message : String(error),
    })
  }

  #attachSyncProvider() {
    try {
      this.#syncUnsubscribe = this.#syncProvider.subscribe(
        (message) => this.#handleSyncMessage(message),
        (error) => this.#handleSyncError(error),
      )
    } catch (error) {
      this.#handleSyncError(error)
    }

    if (this.#controlStatus === 'read-only' && this.#syncStatus !== 'unsupported') {
      try {
        const generation = this.#syncProvider.getCurrentGeneration()
        if (generation) {
          this.#requestSync(generation)
        }
      } catch (error) {
        this.#handleSyncError(error)
      }
    }
  }

  #handleSyncMessage(message) {
    if (this.#disposed || !message || typeof message.senderId !== 'string') {
      return
    }

    if (message.type === 'syncRequest') {
      if (
        this.#controlStatus === 'controller' &&
        message.senderId !== this.#syncInstanceId &&
        message.generation === this.#syncGeneration &&
        this.#isCurrentGeneration(message.generation)
      ) {
        this.#broadcastSnapshot()
        this.#broadcastPendingFocusSessions(true)
      }
      return
    }

    if (
      this.#controlStatus !== 'read-only' ||
      message.senderId === this.#syncInstanceId ||
      typeof message.generation !== 'string' ||
      !Number.isSafeInteger(message.sequence) ||
      message.sequence < 1
    ) {
      return
    }

    const validMessage =
      message.type === 'timerSnapshot'
        ? isValidRemoteSnapshot(message.snapshot)
        : message.type === 'pendingFocusSessions' &&
          Array.isArray(message.sessions) &&
          message.sessions.every(isValidFocusSessionRecord)
    if (!validMessage) {
      return
    }

    if (!this.#isCurrentGeneration(message.generation)) {
      return
    }

    const wasDegraded = this.#syncStatus === 'degraded'
    const newGeneration = message.generation !== this.#remoteGeneration
    if (newGeneration) {
      this.#remoteGeneration = message.generation
      this.#remoteSequence = 0
      this.#remotePendingFocusSessions = []
      this.#remoteSnapshot = null
    }
    if (message.sequence <= this.#remoteSequence) {
      return
    }

    this.#remoteSenderId = message.senderId
    this.#remoteSequence = message.sequence
    this.#syncStatus = 'available'

    if (message.type === 'timerSnapshot') {
      const config = normalizeTimerConfig(message.snapshot.config)
      this.#remoteSnapshot = freezeSnapshot({
        ...message.snapshot,
        config,
        canControl: false,
        controlStatus: 'read-only',
        ownershipReason: this.#ownershipReason,
        syncStatus: this.#syncStatus,
        pendingFocusSessionCount: Number.isSafeInteger(message.snapshot.pendingFocusSessionCount)
          ? message.snapshot.pendingFocusSessionCount
          : this.#remotePendingFocusSessions.length,
      })
      this.#emit({ type: 'statechange', reason: 'remoteUpdate' })
      if (newGeneration || wasDegraded) {
        this.#requestSync(message.generation)
      }
      return
    }

    this.#remotePendingFocusSessions = message.sessions.map((session) => ({ ...session }))
    if (this.#remoteSnapshot) {
      this.#remoteSnapshot = freezeSnapshot({
        ...this.#remoteSnapshot,
        pendingFocusSessionCount: this.#remotePendingFocusSessions.length,
        syncStatus: this.#syncStatus,
      })
    }
    this.#emit({ type: 'statechange', reason: 'remoteUpdate' })
  }

  #isCurrentGeneration(generation) {
    try {
      return this.#syncProvider.isCurrentGeneration(generation)
    } catch (error) {
      this.#handleSyncError(error, { request: false })
      return false
    }
  }

  #requestSync(generation) {
    try {
      this.#syncProvider.publish({
        type: 'syncRequest',
        senderId: this.#syncInstanceId,
        generation,
      })
    } catch (error) {
      this.#handleSyncError(error, { request: false })
    }
  }

  #handleSyncError(error, { request = true } = {}) {
    this.#syncStatus = 'degraded'
    this.#remotePendingFocusSessions = []
    if (this.#remoteSnapshot) {
      this.#remoteSnapshot = freezeSnapshot({
        ...this.#remoteSnapshot,
        pendingFocusSessionCount: 0,
        syncStatus: 'degraded',
      })
    }
    const event = {
      type: 'syncerror',
      message: error instanceof Error ? error.message : String(error),
    }
    if (this.#initialized) {
      this.#emit(event)
    } else {
      this.#pendingEvents.push(event)
    }
    if (request && this.#controlStatus === 'read-only' && this.#remoteGeneration) {
      this.#requestSync(this.#remoteGeneration)
    }
  }

  #broadcastSnapshot() {
    if (
      this.#disposed ||
      this.#controlStatus !== 'controller' ||
      this.#syncStatus === 'unsupported' ||
      !this.#syncGeneration ||
      !this.#isCurrentGeneration(this.#syncGeneration)
    ) {
      return
    }

    try {
      this.#syncStatus = 'available'
      this.#syncProvider.publish({
        type: 'timerSnapshot',
        senderId: this.#syncInstanceId,
        generation: this.#syncGeneration,
        sequence: ++this.#syncSequence,
        snapshot: this.#createSnapshot(),
      })
    } catch (error) {
      this.#syncStatus = 'degraded'
      this.#emit({
        type: 'syncerror',
        message: error instanceof Error ? error.message : String(error),
      })
    }
  }

  #broadcastPendingFocusSessions(force = false) {
    if (
      this.#disposed ||
      this.#controlStatus !== 'controller' ||
      this.#syncStatus === 'unsupported' ||
      !this.#syncGeneration ||
      !this.#isCurrentGeneration(this.#syncGeneration) ||
      (!force && !this.#pendingFocusSessionsDirty)
    ) {
      return
    }

    try {
      this.#syncStatus = 'available'
      this.#syncProvider.publish({
        type: 'pendingFocusSessions',
        senderId: this.#syncInstanceId,
        generation: this.#syncGeneration,
        sequence: ++this.#syncSequence,
        sessions: this.#pendingFocusSessions.map((session) => ({
          id: session.id,
          phase: session.phase,
          startedAtWallMs: session.startedAtWallMs,
          completedAtWallMs: session.completedAtWallMs,
          durationMs: session.durationMs,
          actualDurationMs: session.actualDurationMs,
        })),
      })
      this.#pendingFocusSessionsDirty = false
    } catch (error) {
      this.#syncStatus = 'degraded'
      this.#emit({
        type: 'syncerror',
        message: error instanceof Error ? error.message : String(error),
      })
    }
  }

  #clearPersistenceFailure(category) {
    this.#persistenceFailures.delete(category)
    this.#persistenceStatus = this.#persistenceFailures.size === 0 ? 'available' : 'degraded'
  }

  #emitState(reason) {
    this.#emit({ type: 'statechange', reason })
    this.#broadcastSnapshot()
    this.#broadcastPendingFocusSessions()
  }

  #emit(event) {
    if (!this.#initialized) {
      return
    }

    const snapshot = this.#initialized ? this.#createSnapshot() : null
    const completeEvent = Object.freeze({
      ...event,
      ...(snapshot ? { snapshot } : {}),
    })
    for (const listener of this.#listeners) {
      this.#notifyListener(listener, completeEvent)
    }
  }

  #notifyListener(listener, event) {
    try {
      listener(event)
    } catch (error) {
      try {
        this.onListenerError(error, event)
      } catch (reporterError) {
        try {
          console.error('Timer listener error reporter failed.', reporterError, error)
        } catch {
          // Keep listener reporting failures isolated from timer state and dispatch.
        }
      }
    }
  }

  #createSnapshot() {
    if (this.#controlStatus === 'read-only' && this.#remoteSnapshot) {
      return freezeSnapshot({
        ...this.#remoteSnapshot,
        canControl: false,
        controlStatus: 'read-only',
        ownershipReason: this.#ownershipReason,
        syncStatus: this.#syncStatus,
      })
    }

    return freezeSnapshot({
      ...this.#state,
      config: this.#config,
      canControl: this.#controlStatus === 'controller' && !this.#disposed,
      controlStatus: this.#controlStatus,
      ownershipReason: this.#ownershipReason,
      persistenceStatus: this.#persistenceStatus,
      clockStatus: this.#clockStatus,
      pendingFocusSessionCount: this.#pendingFocusSessions.length,
      syncStatus: this.#syncStatus,
    })
  }

  #assertInitialized() {
    if (!this.#initialized) {
      throw new TimerNotInitializedError()
    }
  }

  #assertControl() {
    this.#assertInitialized()
    if (this.#disposed) {
      throw new TimerTransitionError('This timer service has been disposed.')
    }
    if (this.#controlStatus !== 'controller') {
      throw new TimerOwnershipError(this.#ownershipMessage())
    }
  }

  #assertStopped(action) {
    if (this.#state.status === 'running' || this.#state.status === 'paused') {
      throw new TimerTransitionError(`Reset or stop the timer before you ${action}.`)
    }
  }

  #ownershipMessage() {
    if (this.#ownershipReason === 'busy') {
      return 'Another browser tab currently owns the timer controls. Close that tab or reload after it is closed.'
    }
    if (this.#ownershipReason === 'error') {
      return 'Timer ownership could not be established. Reload the page and try again.'
    }
    return 'This browser does not support the Web Locks API required for safe single-tab timer control.'
  }
}
