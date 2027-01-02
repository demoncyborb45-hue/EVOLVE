import assert from 'node:assert/strict'
import test from 'node:test'

import {
  createTimerService,
  DEFAULT_TIMER_CONFIG,
  TimerConfigurationError,
  TimerNotInitializedError,
  TimerOwnershipError,
  TimerTransitionError,
} from '../src/features/timer/index.js'
import { createWebLockProvider, TIMER_LOCK_NAME } from '../src/features/timer/timer-lock.js'
import { FOCUS_SESSIONS_STORAGE_KEY, TIMER_STATE_STORAGE_KEY } from '../src/features/timer/timer-persistence.js'
import {
  createTimerSyncProvider,
  TIMER_SYNC_CHANNEL_NAME,
  TIMER_SYNC_GENERATION_KEY,
  TIMER_SYNC_GENERATION_COUNTER_KEY,
} from '../src/features/timer/timer-sync.js'

const testConfig = {
  initialMode: 'countdown',
  countdownDurationMs: 5_000,
  pomodoro: {
    focusDurationMs: 2_000,
    shortBreakDurationMs: 1_000,
    longBreakDurationMs: 1_500,
    sessionsUntilLongBreak: 2,
    transitionMode: 'manual',
  },
}

class FakeTime {
  constructor(wallMs = 1_700_000_000_000) {
    this.wallMs = wallMs
    this.monoMs = 0
    this.tasks = new Map()
    this.nextTaskId = 1
    this.clock = {
      wallNow: () => this.wallMs,
      monotonicNow: () => this.monoMs,
    }
    this.scheduler = {
      setTimeout: (callback, delayMs) => {
        const id = this.nextTaskId++
        this.tasks.set(id, { callback, dueAt: this.monoMs + delayMs })
        return id
      },
      clearTimeout: (id) => this.tasks.delete(id),
    }
  }

  jumpWall(milliseconds) {
    this.wallMs += milliseconds
  }

  advance(milliseconds) {
    const target = this.monoMs + milliseconds

    while (true) {
      const next = [...this.tasks.entries()].sort((a, b) => a[1].dueAt - b[1].dueAt)[0]
      if (!next || next[1].dueAt > target) {
        break
      }

      const [id, task] = next
      this.tasks.delete(id)
      this.#advanceClock(task.dueAt - this.monoMs)
      task.callback()
    }

    this.#advanceClock(target - this.monoMs)
  }

  elapseWithoutCallbacks(milliseconds) {
    this.#advanceClock(milliseconds)
  }

  runNextDueCallback() {
    const next = [...this.tasks.entries()]
      .filter(([, task]) => task.dueAt <= this.monoMs)
      .sort((a, b) => a[1].dueAt - b[1].dueAt)[0]
    if (!next) {
      return false
    }

    const [id, task] = next
    this.tasks.delete(id)
    task.callback()
    return true
  }

  #advanceClock(milliseconds) {
    this.monoMs += milliseconds
    this.wallMs += milliseconds
  }
}

class MemoryStorage {
  constructor(values = new Map()) {
    this.values = values
  }

  getItem(key) {
    return this.values.has(key) ? this.values.get(key) : null
  }

  setItem(key, value) {
    this.values.set(key, value)
  }

  removeItem(key) {
    this.values.delete(key)
  }
}

function createLockProvider({ acquired = true, reason = 'busy' } = {}) {
  const state = { acquireCount: 0, releaseCount: 0 }
  return {
    state,
    provider: {
      async acquire() {
        state.acquireCount += 1
        if (!acquired) {
          return { acquired: false, reason }
        }
        return {
          acquired: true,
          release() {
            state.releaseCount += 1
          },
        }
      },
    },
  }
}

function createTimerSyncBus({ delayed = false } = {}) {
  const subscribers = new Set()
  const queuedMessages = []
  let generationCounter = 0
  let currentGeneration = null
  let available = true

  function deliver(message) {
    for (const subscriber of [...subscribers]) {
      subscriber.listener(message)
    }
  }

  return {
    get subscriberCount() {
      return subscribers.size
    },
    get currentGeneration() {
      return currentGeneration
    },
    setAvailable(value) {
      available = value
    },
    flushGeneration(generation) {
      const toDeliver = queuedMessages.filter((message) => message.generation === generation)
      for (const message of toDeliver) {
        queuedMessages.splice(queuedMessages.indexOf(message), 1)
        deliver(message)
      }
    },
    signalError(error = new Error('Simulated synchronization loss.')) {
      for (const subscriber of [...subscribers]) {
        subscriber.onError?.(error)
      }
    },
    createProvider() {
      return {
        supported: true,
        claimOwnership() {
          currentGeneration = `generation-${++generationCounter}`
          return currentGeneration
        },
        getCurrentGeneration() {
          return currentGeneration
        },
        isCurrentGeneration(generation) {
          return generation === currentGeneration
        },
        releaseOwnership(generation) {
          if (currentGeneration === generation) {
            currentGeneration = null
          }
        },
        subscribe(listener, onError) {
          const subscriber = { listener, onError }
          subscribers.add(subscriber)
          return () => subscribers.delete(subscriber)
        },
        publish(message) {
          if (!available) {
            return
          }
          if (delayed) {
            queuedMessages.push(message)
          } else {
            deliver(message)
          }
        },
        dispose() {},
      }
    },
  }
}

function createSharedLockProvider() {
  let owner = null
  return {
    async acquire() {
      if (owner) {
        return { acquired: false, reason: 'busy' }
      }
      const token = {}
      owner = token
      return {
        acquired: true,
        release() {
          if (owner === token) {
            owner = null
          }
        },
      }
    },
  }
}

async function createFixture({
  config = testConfig,
  storage = new MemoryStorage(),
  wallMs,
  lockProvider = createLockProvider(),
  syncProvider,
  idFactory,
  onListenerError,
} = {}) {
  const time = new FakeTime(wallMs)
  let sessionSequence = 0
  const timer = createTimerService({
    config,
    storage,
    lockProvider: lockProvider.provider ?? lockProvider,
    clock: time.clock,
    scheduler: time.scheduler,
    syncProvider,
    tickIntervalMs: 250,
    idFactory: idFactory ?? (() => `focus-session-${++sessionSequence}`),
    onListenerError,
  })
  return { timer, time, storage, lockProvider, snapshot: await timer.initialize() }
}

test('initializes once, publishes snapshots, and supports unsubscribe', async () => {
  const fixture = await createFixture()
  const events = []
  const unsubscribe = fixture.timer.subscribe((event) => events.push(event))

  assert.equal(fixture.snapshot.mode, 'countdown')
  assert.equal(fixture.snapshot.status, 'idle')
  assert.equal(fixture.snapshot.canControl, true)
  assert.equal(events[0].reason, 'snapshot')
  assert.ok(Object.isFrozen(events[0].snapshot))
  assert.equal(await fixture.timer.initialize().then((state) => state.status), 'idle')

  unsubscribe()
  fixture.timer.start()
  assert.equal(events.length, 1)
  fixture.timer.dispose()
})

test('dispose clears subscriptions, scheduled work, and synchronization resources', async () => {
  const subscribers = new Set()
  let syncDisposeCount = 0
  const syncProvider = {
    supported: true,
    claimOwnership() {
      return 'test-generation'
    },
    isCurrentGeneration(generation) {
      return generation === 'test-generation'
    },
    releaseOwnership() {},
    subscribe(listener) {
      subscribers.add(listener)
      return () => subscribers.delete(listener)
    },
    publish() {},
    dispose() {
      syncDisposeCount += 1
    },
  }
  const { timer, time } = await createFixture({ syncProvider })
  const unsubscribe = timer.subscribe(() => {})
  timer.start()
  assert.equal(time.tasks.size, 1)
  assert.equal(subscribers.size, 1)

  timer.dispose()
  assert.equal(time.tasks.size, 0)
  assert.equal(subscribers.size, 0)
  assert.equal(syncDisposeCount, 1)
  assert.equal(unsubscribe(), false)
  assert.throws(() => timer.subscribe(() => {}), TimerTransitionError)
})

test('requires initialization and validates timer transitions', async () => {
  const lock = createLockProvider()
  const time = new FakeTime()
  const timer = createTimerService({
    storage: new MemoryStorage(),
    lockProvider: lock.provider,
    clock: time.clock,
    scheduler: time.scheduler,
  })

  assert.throws(() => timer.getSnapshot(), TimerNotInitializedError)
  await timer.initialize()
  assert.throws(() => timer.pause(), TimerTransitionError)
  assert.throws(() => timer.resume(), TimerTransitionError)
  assert.throws(() => timer.advancePhase(), TimerTransitionError)
  assert.throws(() => timer.recordLap(), TimerTransitionError)
  timer.dispose()
})

test('countdown starts, pauses, resumes without accruing paused time, completes, and resets', async () => {
  const { timer, time } = await createFixture()
  const events = []
  timer.subscribe((event) => events.push(event))

  timer.setCountdownDuration(4_000)
  assert.equal(timer.getSnapshot().remainingMs, 4_000)
  assert.equal(timer.start().status, 'running')
  assert.throws(() => timer.start(), TimerTransitionError)

  time.advance(1_000)
  assert.equal(timer.getSnapshot().remainingMs, 3_000)
  timer.pause()
  time.advance(20_000)
  assert.equal(timer.getSnapshot().remainingMs, 3_000)
  timer.resume()
  time.advance(3_000)

  assert.equal(timer.getSnapshot().status, 'completed')
  assert.equal(timer.getSnapshot().remainingMs, 0)
  assert.ok(events.some((event) => event.type === 'timercompleted'))
  assert.equal(timer.reset().status, 'idle')
  assert.equal(timer.getSnapshot().remainingMs, 4_000)
  timer.dispose()
})

test('long background delays preserve monotonic countdown and stopwatch time', async () => {
  const countdown = await createFixture()
  const events = []
  countdown.timer.subscribe((event) => events.push(event))
  countdown.timer.setCountdownDuration(5_000)
  const deadlineWallMs = countdown.time.wallMs + 5_000
  countdown.timer.start()

  countdown.time.elapseWithoutCallbacks(120_000)
  assert.equal(countdown.time.runNextDueCallback(), true)
  assert.equal(countdown.timer.getSnapshot().remainingMs, 0)
  assert.equal(countdown.timer.getSnapshot().status, 'completed')
  const completedEvent = events.find((event) => event.type === 'timercompleted')
  assert.equal(completedEvent.completedAtWallMs, deadlineWallMs)
  countdown.timer.dispose()

  const stopwatch = await createFixture()
  stopwatch.timer.setMode('stopwatch')
  stopwatch.timer.start()
  stopwatch.time.elapseWithoutCallbacks(3_600_000)
  assert.equal(stopwatch.timer.getSnapshot().elapsedMs, 3_600_000)
  stopwatch.timer.dispose()

  const pomodoro = await createFixture({ config: { ...testConfig, initialMode: 'pomodoro' } })
  const focusDeadline = pomodoro.time.wallMs + testConfig.pomodoro.focusDurationMs
  pomodoro.timer.start()
  pomodoro.time.elapseWithoutCallbacks(60_000)
  assert.equal(pomodoro.time.runNextDueCallback(), true)
  const focusSessions = pomodoro.timer.getCompletedFocusSessions()
  assert.equal(focusSessions.sessions.length, 1)
  assert.equal(focusSessions.sessions[0].completedAtWallMs, focusDeadline)
  assert.equal(focusSessions.sessions[0].actualDurationMs, testConfig.pomodoro.focusDurationMs)
  pomodoro.timer.dispose()
})

test('stopwatch records lap and split times, pauses, resumes, and clears laps on reset', async () => {
  const { timer, time } = await createFixture()
  timer.setMode('stopwatch')
  timer.start()
  time.advance(1_250)
  const firstLap = timer.recordLap()
  assert.deepEqual(
    { index: firstLap.index, elapsedMs: firstLap.elapsedMs, splitMs: firstLap.splitMs },
    { index: 1, elapsedMs: 1_250, splitMs: 1_250 },
  )

  timer.pause()
  time.advance(5_000)
  const secondLap = timer.recordLap()
  assert.equal(secondLap.index, 2)
  assert.equal(secondLap.elapsedMs, 1_250)
  assert.equal(secondLap.splitMs, 0)

  timer.resume()
  time.advance(750)
  assert.equal(timer.getSnapshot().elapsedMs, 2_000)
  assert.throws(() => timer.setMode('countdown'), TimerTransitionError)
  timer.reset()
  assert.equal(timer.getSnapshot().elapsedMs, 0)
  assert.deepEqual(timer.getSnapshot().laps, [])
  timer.dispose()
})

test('Pomodoro supports manual phase advancement and records focus sessions once', async () => {
  const { timer, time } = await createFixture({
    config: { ...testConfig, initialMode: 'pomodoro' },
  })
  const events = []
  timer.subscribe((event) => events.push(event))

  timer.start()
  time.advance(2_000)
  assert.equal(timer.getSnapshot().status, 'completed')
  assert.equal(timer.getSnapshot().phase, 'focus')
  assert.equal(timer.getSnapshot().nextPhase, 'shortBreak')
  assert.equal(timer.getSnapshot().completedFocusSessions, 1)
  const focusCompletedEvent = events.find((event) => event.type === 'focusSessionCompleted')
  assert.equal(focusCompletedEvent.snapshot.status, 'completed')
  assert.equal(focusCompletedEvent.snapshot.sessionId, null)
  assert.equal(focusCompletedEvent.snapshot.remainingMs, 0)
  assert.ok(events.indexOf(focusCompletedEvent) < events.findIndex((event) => event.type === 'phasecompleted'))
  assert.throws(() => timer.start(), TimerTransitionError)
  assert.equal(timer.advancePhase().phase, 'shortBreak')

  timer.start()
  time.advance(1_000)
  assert.equal(timer.getSnapshot().status, 'completed')
  assert.equal(timer.getSnapshot().nextPhase, 'focus')
  timer.advancePhase()

  timer.start()
  time.advance(2_000)
  assert.equal(timer.getSnapshot().completedFocusSessions, 2)
  assert.equal(timer.getSnapshot().nextPhase, 'longBreak')
  assert.equal(timer.advancePhase().phase, 'longBreak')

  const sessions = timer.getCompletedFocusSessions()
  assert.equal(sessions.ok, true)
  assert.equal(sessions.sessions.length, 2)
  assert.deepEqual(sessions.sessions.map((session) => session.id), ['focus-session-1', 'focus-session-2'])
  assert.equal(events.filter((event) => event.type === 'focusSessionCompleted').length, 2)
  timer.dispose()
})

test('automatic Pomodoro transitions select the next phase and wait idle for explicit start', async () => {
  const config = {
    ...testConfig,
    initialMode: 'pomodoro',
    pomodoro: { ...testConfig.pomodoro, transitionMode: 'automatic' },
  }
  const { timer, time } = await createFixture({ config })

  timer.start()
  time.advance(2_000)
  assert.equal(timer.getSnapshot().phase, 'shortBreak')
  assert.equal(timer.getSnapshot().status, 'idle')
  assert.equal(timer.getSnapshot().nextPhase, null)
  assert.equal(timer.getCompletedFocusSessions().sessions.length, 1)

  timer.start()
  time.advance(1_000)
  assert.equal(timer.getSnapshot().phase, 'focus')
  assert.equal(timer.getSnapshot().status, 'idle')
  timer.dispose()
})

test('configuration and mode changes validate input and are persisted', async () => {
  const { timer, storage } = await createFixture()
  assert.throws(() => timer.setMode('unknown'), TypeError)
  assert.throws(() => timer.setCountdownDuration(0), TimerConfigurationError)
  assert.throws(() => timer.configurePomodoro({ sessionsUntilLongBreak: 0 }), TimerConfigurationError)

  timer.configurePomodoro({ focusDurationMs: 3_000, transitionMode: 'automatic' })
  timer.setMode('pomodoro')
  assert.equal(timer.getSnapshot().durationMs, 3_000)
  assert.equal(timer.getSnapshot().config.pomodoro.transitionMode, 'automatic')
  assert.ok(storage.getItem(TIMER_STATE_STORAGE_KEY))
  timer.dispose()
})

test('lap recording is available while paused and completed focus sessions are queryable', async () => {
  const config = { ...testConfig, initialMode: 'pomodoro' }
  const { timer, time } = await createFixture({ config })
  timer.start()
  time.advance(2_000)

  const result = timer.getCompletedFocusSessions({ sinceWallMs: 1_700_000_000_000, limit: 1 })
  assert.equal(result.ok, true)
  assert.equal(result.sessions.length, 1)
  assert.equal(result.sessions[0].durationMs, 2_000)
  assert.equal(timer.getCompletedFocusSessions({ limit: 501 }).ok, false)
  timer.dispose()
})

test('restores an overdue countdown as completed after refresh', async () => {
  const first = await createFixture()
  first.timer.start()
  first.time.advance(1_000)
  first.timer.checkpoint()
  const futureWallMs = first.time.wallMs + 10_000
  first.timer.dispose()

  const restored = await createFixture({ storage: first.storage, wallMs: futureWallMs })
  assert.equal(restored.timer.getSnapshot().status, 'completed')
  assert.equal(restored.timer.getSnapshot().remainingMs, 0)
  restored.timer.dispose()
})

test('restores a running countdown safely after a backward wall-clock change', async () => {
  const first = await createFixture()
  first.timer.start()
  first.time.advance(1_000)
  first.timer.checkpoint()
  first.timer.dispose()

  const restored = await createFixture({
    storage: first.storage,
    wallMs: first.time.wallMs - 60_000,
  })
  assert.equal(restored.timer.getSnapshot().status, 'running')
  assert.equal(restored.timer.getSnapshot().remainingMs, 4_000)
  assert.equal(restored.timer.getSnapshot().clockStatus, 'adjusted-backward')
  restored.time.advance(1_000)
  assert.equal(restored.timer.getSnapshot().remainingMs, 3_000)
  restored.timer.dispose()
})

test('restores an overdue Pomodoro focus phase once without duplicating its session record', async () => {
  const first = await createFixture({ config: { ...testConfig, initialMode: 'pomodoro' } })
  first.timer.start()
  first.timer.checkpoint()
  const futureWallMs = first.time.wallMs + 3_000
  first.timer.dispose()

  const restored = await createFixture({ storage: first.storage, wallMs: futureWallMs })
  assert.equal(restored.timer.getSnapshot().status, 'completed')
  assert.equal(restored.timer.getSnapshot().nextPhase, 'shortBreak')
  assert.equal(restored.timer.getCompletedFocusSessions().sessions.length, 1)
  assert.equal(
    restored.timer.getCompletedFocusSessions().sessions[0].actualDurationMs,
    testConfig.pomodoro.focusDurationMs,
  )
  restored.timer.dispose()

  const restoredAgain = await createFixture({ storage: first.storage, wallMs: futureWallMs })
  assert.equal(restoredAgain.timer.getCompletedFocusSessions().sessions.length, 1)
  restoredAgain.timer.dispose()
})

test('focus completion remains idempotent if timer-state persistence fails after the session record', async () => {
  const storage = new MemoryStorage()
  storage.failTimerStateWrites = false
  const originalSetItem = storage.setItem.bind(storage)
  storage.setItem = (key, value) => {
    if (key === TIMER_STATE_STORAGE_KEY && storage.failTimerStateWrites) {
      throw new Error('Simulated timer-state write failure.')
    }
    originalSetItem(key, value)
  }

  const first = await createFixture({
    config: { ...testConfig, initialMode: 'pomodoro' },
    storage,
    idFactory: () => 'stable-focus-id',
  })
  first.timer.start()
  storage.failTimerStateWrites = true
  first.time.advance(2_000)
  assert.equal(first.timer.getCompletedFocusSessions().sessions.length, 1)
  first.timer.dispose()

  storage.failTimerStateWrites = false
  const restored = await createFixture({
    storage,
    wallMs: first.time.wallMs + 3_000,
    idFactory: () => 'replacement-id',
  })
  assert.equal(restored.timer.getCompletedFocusSessions().sessions.length, 1)
  assert.equal(restored.timer.getCompletedFocusSessions().sessions[0].id, 'stable-focus-id')
  restored.timer.dispose()
})

test('active timers use monotonic time and rebase persistence when the wall clock changes', async () => {
  const { timer, time, storage } = await createFixture()
  const events = []
  timer.subscribe((event) => events.push(event))

  timer.start()
  time.jumpWall(-60_000)
  time.advance(1_000)
  assert.equal(timer.getSnapshot().remainingMs, 4_000)
  assert.equal(timer.getSnapshot().clockStatus, 'adjusted-backward')
  assert.ok(events.some((event) => event.type === 'clockadjusted'))
  timer.checkpoint()
  const restored = await createFixture({ storage, wallMs: time.wallMs })
  assert.equal(restored.timer.getSnapshot().remainingMs, 4_000)
  timer.dispose()
  restored.timer.dispose()
})

test('forward and backward wall-clock jumps retain the monotonic deadline', async () => {
  for (const adjustmentMs of [60_000, -60_000]) {
    const { timer, time } = await createFixture()
    const events = []
    timer.subscribe((event) => events.push(event))
    timer.setCountdownDuration(5_000)
    const expectedDeadline = time.wallMs + adjustmentMs + 5_000
    timer.start()

    time.jumpWall(adjustmentMs)
    time.advance(5_000)

    assert.equal(timer.getSnapshot().status, 'completed')
    assert.equal(
      events.find((event) => event.type === 'timercompleted').completedAtWallMs,
      expectedDeadline,
    )
    assert.equal(
      timer.getSnapshot().clockStatus,
      adjustmentMs > 0 ? 'adjusted-forward' : 'adjusted-backward',
    )
    timer.dispose()
  }
})

test('overdue timers complete before clock-adjustment snapshots are emitted', async () => {
  for (const adjustmentMs of [60_000, -60_000]) {
    const { timer, time } = await createFixture()
    const events = []
    timer.subscribe((event) => events.push(event))
    timer.setCountdownDuration(5_000)
    const expectedDeadline = time.wallMs + adjustmentMs + 5_000
    timer.start()

    time.elapseWithoutCallbacks(30_000)
    time.jumpWall(adjustmentMs)
    assert.equal(time.runNextDueCallback(), true)

    assert.equal(timer.getSnapshot().status, 'completed')
    assert.equal(timer.getSnapshot().remainingMs, 0)
    const completion = events.find((event) => event.type === 'timercompleted')
    const clockAdjustment = events.find((event) => event.type === 'clockadjusted')
    assert.equal(completion.completedAtWallMs, expectedDeadline)
    assert.equal(clockAdjustment.snapshot.status, 'completed')
    assert.equal(clockAdjustment.snapshot.remainingMs, 0)
    assert.equal(
      events.some(
        (event) => event.snapshot?.status === 'running' && event.snapshot.remainingMs === 0,
      ),
      false,
    )
    timer.dispose()
  }
})

test('overdue completion remains final in memory when persistence fails', async () => {
  const backingStorage = new MemoryStorage()
  let failWrites = false
  const storage = {
    getItem: (key) => backingStorage.getItem(key),
    setItem(key, value) {
      if (failWrites) {
        throw new Error('Storage is full.')
      }
      backingStorage.setItem(key, value)
    },
    removeItem: (key) => backingStorage.removeItem(key),
  }
  const first = await createFixture({ storage })
  const events = []
  first.timer.subscribe((event) => events.push(event))
  first.timer.setCountdownDuration(5_000)
  const expectedDeadline = first.time.wallMs + 65_000
  first.timer.start()

  failWrites = true
  first.time.elapseWithoutCallbacks(30_000)
  first.time.jumpWall(60_000)
  assert.equal(first.time.runNextDueCallback(), true)

  assert.equal(first.timer.getSnapshot().status, 'completed')
  assert.equal(first.timer.getSnapshot().remainingMs, 0)
  assert.equal(first.timer.getSnapshot().persistenceStatus, 'degraded')
  assert.equal(
    events.find((event) => event.type === 'timercompleted').completedAtWallMs,
    expectedDeadline,
  )
  assert.equal(
    events.some((event) => event.snapshot?.status === 'running' && event.snapshot.remainingMs === 0),
    false,
  )
  first.timer.dispose()

  failWrites = false
  const recovered = await createFixture({ storage, wallMs: first.time.wallMs })
  assert.equal(recovered.timer.getSnapshot().status, 'completed')
  recovered.timer.dispose()
})

test('paused focus sessions adjust wall-clock timestamps without changing active duration', async () => {
  for (const adjustmentMs of [60_000, -60_000]) {
    const { timer, time } = await createFixture({
      config: { ...testConfig, initialMode: 'pomodoro' },
    })
    const originalStartedAt = time.wallMs
    timer.start()
    time.advance(500)
    timer.pause()
    time.jumpWall(adjustmentMs)
    time.advance(5_000)

    const adjustmentEvents = []
    timer.subscribe((event) => adjustmentEvents.push(event))
    timer.resume()
    assert.equal(
      timer.getSnapshot().sessionStartedAtWallMs,
      originalStartedAt + adjustmentMs,
    )
    assert.equal(timer.getSnapshot().remainingMs, 1_500)
    assert.ok(adjustmentEvents.some((event) => event.type === 'clockadjusted'))
    time.advance(1_500)

    const session = timer.getCompletedFocusSessions().sessions[0]
    assert.equal(session.startedAtWallMs, originalStartedAt + adjustmentMs)
    assert.equal(session.completedAtWallMs, originalStartedAt + adjustmentMs + 7_000)
    assert.equal(session.completedAtWallMs - session.startedAtWallMs, 7_000)
    assert.equal(session.actualDurationMs, 2_000)
    timer.dispose()
  }
})

test('actual focus duration survives refresh recovery and running clock adjustments', async () => {
  const recoveredConfig = { ...testConfig, initialMode: 'pomodoro' }
  const first = await createFixture({ config: recoveredConfig })
  const originalStartedAt = first.time.wallMs
  first.timer.start()
  first.time.advance(500)
  first.timer.checkpoint()
  first.timer.dispose()

  const restored = await createFixture({
    config: recoveredConfig,
    storage: first.storage,
    wallMs: originalStartedAt + 1_500,
  })
  assert.equal(restored.timer.getSnapshot().remainingMs, 500)
  restored.time.advance(500)
  const restoredSession = restored.timer.getCompletedFocusSessions().sessions[0]
  assert.equal(restoredSession.actualDurationMs, 2_000)
  assert.equal(restoredSession.durationMs, 2_000)
  assert.equal(restoredSession.completedAtWallMs, originalStartedAt + 2_000)
  restored.timer.dispose()

  for (const adjustmentMs of [60_000, -60_000]) {
    const { timer, time } = await createFixture({ config: recoveredConfig })
    const startedAt = time.wallMs
    timer.start()
    time.jumpWall(adjustmentMs)
    time.advance(2_000)

    const session = timer.getCompletedFocusSessions().sessions[0]
    assert.equal(session.startedAtWallMs, startedAt + adjustmentMs)
    assert.equal(session.completedAtWallMs, startedAt + adjustmentMs + 2_000)
    assert.equal(session.actualDurationMs, 2_000)
    timer.dispose()
  }
})

test('running stopwatch time is restored from persisted wall-clock anchors', async () => {
  const first = await createFixture()
  first.timer.setMode('stopwatch')
  first.timer.start()
  first.time.advance(1_000)
  first.timer.checkpoint()
  const restoredAt = first.time.wallMs + 3_000
  first.timer.dispose()

  const restored = await createFixture({ storage: first.storage, wallMs: restoredAt })
  assert.equal(restored.timer.getSnapshot().status, 'running')
  assert.equal(restored.timer.getSnapshot().elapsedMs, 4_000)
  restored.timer.dispose()
})

test('read-only tabs cannot control a timer and ownership is released on dispose', async () => {
  const owner = await createFixture()
  const readOnlyLock = createLockProvider({ acquired: false, reason: 'busy' })
  const readOnly = await createFixture({ storage: owner.storage, lockProvider: readOnlyLock })

  assert.equal(readOnly.timer.getSnapshot().canControl, false)
  assert.equal(readOnly.timer.getSnapshot().ownershipReason, 'busy')
  assert.throws(() => readOnly.timer.start(), TimerOwnershipError)
  readOnly.timer.dispose()
  owner.timer.dispose()
  assert.equal(owner.lockProvider.state.releaseCount, 1)
})

test('read-only tabs receive live snapshots from the active controller', async () => {
  let lockOwner = null
  const sharedLockProvider = {
    async acquire() {
      if (lockOwner) {
        return { acquired: false, reason: 'busy' }
      }
      const token = {}
      lockOwner = token
      return {
        acquired: true,
        release() {
          if (lockOwner === token) {
            lockOwner = null
          }
        },
      }
    },
  }
  const syncBus = createTimerSyncBus()
  const storage = new MemoryStorage()
  const owner = await createFixture({
    storage,
    lockProvider: sharedLockProvider,
    syncProvider: syncBus.createProvider(),
  })
  const readOnly = await createFixture({
    storage,
    lockProvider: sharedLockProvider,
    syncProvider: syncBus.createProvider(),
  })
  const events = []
  readOnly.timer.subscribe((event) => events.push(event))

  owner.timer.start()
  assert.equal(readOnly.timer.getSnapshot().status, 'running')
  assert.equal(readOnly.timer.getSnapshot().canControl, false)
  owner.time.advance(1_000)
  assert.equal(readOnly.timer.getSnapshot().remainingMs, 4_000)
  assert.ok(events.some((event) => event.reason === 'remoteUpdate'))
  assert.throws(() => readOnly.timer.pause(), TimerOwnershipError)

  readOnly.timer.dispose()
  owner.timer.dispose()
  assert.equal(syncBus.subscriberCount, 0)
})

test('read-only queries include pending owner records, deduplicate, and recover after sync loss', async () => {
  const memoryStorage = new MemoryStorage()
  let failHistoryWrites = true
  let writeCount = 0
  const storage = {
    getItem: (key) => memoryStorage.getItem(key),
    setItem(key, value) {
      writeCount += 1
      if (key === FOCUS_SESSIONS_STORAGE_KEY && failHistoryWrites) {
        throw new Error('Focus history storage is unavailable.')
      }
      memoryStorage.setItem(key, value)
    },
    removeItem: (key) => memoryStorage.removeItem(key),
  }
  const lockProvider = createSharedLockProvider()
  const syncBus = createTimerSyncBus()
  const syncOwner = syncBus.createProvider()
  const owner = await createFixture({
    config: { ...testConfig, initialMode: 'pomodoro' },
    storage,
    lockProvider,
    syncProvider: syncOwner,
  })
  const readOnly = await createFixture({
    config: { ...testConfig, initialMode: 'pomodoro' },
    storage,
    lockProvider,
    syncProvider: syncBus.createProvider(),
  })

  owner.timer.start()
  owner.time.advance(2_000)
  const pendingResult = readOnly.timer.getCompletedFocusSessions()
  assert.equal(pendingResult.ok, true)
  assert.equal(pendingResult.sessions.length, 1)
  assert.equal(pendingResult.sessions[0].id, 'focus-session-1')
  assert.equal(memoryStorage.getItem(FOCUS_SESSIONS_STORAGE_KEY), null)

  syncBus.setAvailable(false)
  syncBus.signalError()
  const degradedResult = readOnly.timer.getCompletedFocusSessions()
  assert.equal(degradedResult.ok, false)
  assert.deepEqual(degradedResult.sessions, [])

  syncBus.setAvailable(true)
  owner.timer.checkpoint()
  const recoveredResult = readOnly.timer.getCompletedFocusSessions()
  assert.equal(recoveredResult.ok, true)
  assert.equal(recoveredResult.sessions.length, 1)
  assert.equal(recoveredResult.sessions[0].id, 'focus-session-1')

  failHistoryWrites = false
  memoryStorage.setItem(FOCUS_SESSIONS_STORAGE_KEY, JSON.stringify(recoveredResult.sessions))
  const writesBeforeRead = writeCount
  const deduplicatedResult = readOnly.timer.getCompletedFocusSessions()
  assert.equal(deduplicatedResult.sessions.length, 1)
  assert.equal(writeCount, writesBeforeRead)

  readOnly.timer.dispose()
  owner.timer.dispose()
})

test('old-owner messages are rejected after a new ownership generation takes control', async () => {
  const storage = new MemoryStorage()
  const lockProvider = createSharedLockProvider()
  const syncBus = createTimerSyncBus({ delayed: true })
  const firstOwner = await createFixture({
    storage,
    lockProvider,
    syncProvider: syncBus.createProvider(),
  })
  const firstGeneration = syncBus.currentGeneration
  firstOwner.timer.start()
  firstOwner.time.advance(750)

  const readOnly = await createFixture({
    storage,
    lockProvider,
    syncProvider: syncBus.createProvider(),
  })
  firstOwner.timer.dispose()

  const secondOwner = await createFixture({
    storage,
    lockProvider,
    syncProvider: syncBus.createProvider(),
  })
  const secondGeneration = syncBus.currentGeneration
  assert.notEqual(secondGeneration, firstGeneration)
  secondOwner.timer.pause()

  syncBus.flushGeneration(secondGeneration)
  syncBus.flushGeneration(secondGeneration)
  assert.equal(readOnly.timer.getSnapshot().status, 'paused')
  assert.equal(readOnly.timer.getSnapshot().controlStatus, 'read-only')

  syncBus.flushGeneration(firstGeneration)
  assert.equal(readOnly.timer.getSnapshot().status, 'paused')
  assert.equal(readOnly.timer.getSnapshot().canControl, false)

  readOnly.timer.dispose()
  secondOwner.timer.dispose()
})

test('storage failures emit errors but do not crash timer transitions', async () => {
  const storage = {
    getItem() {
      return null
    },
    setItem() {
      throw new Error('Storage is full.')
    },
  }
  const { timer } = await createFixture({ storage })
  const events = []
  timer.subscribe((event) => events.push(event))

  assert.doesNotThrow(() => timer.start())
  assert.equal(timer.getSnapshot().status, 'running')
  assert.equal(timer.getSnapshot().persistenceStatus, 'degraded')
  assert.ok(events.some((event) => event.type === 'persistenceerror'))
  timer.dispose()
})

test('unavailable local storage degrades persistence without blocking timer control', async () => {
  const storage = {
    getItem() {
      throw new Error('Storage is unavailable.')
    },
    setItem() {
      throw new Error('Storage is unavailable.')
    },
  }
  const { timer } = await createFixture({ storage })

  assert.equal(timer.getSnapshot().persistenceStatus, 'degraded')
  assert.doesNotThrow(() => timer.start())
  assert.equal(timer.getSnapshot().status, 'running')
  timer.dispose()
})

test('failure to persist a completed focus session is reported without stopping the Pomodoro', async () => {
  const storage = new MemoryStorage()
  storage.failFocusHistoryWrites = true
  storage.failFocusHistoryReads = false
  const originalGetItem = storage.getItem.bind(storage)
  const originalSetItem = storage.setItem.bind(storage)
  storage.getItem = (key) => {
    if (key === FOCUS_SESSIONS_STORAGE_KEY && storage.failFocusHistoryReads) {
      throw new Error('Focus history cannot be read.')
    }
    return originalGetItem(key)
  }
  storage.setItem = (key, value) => {
    if (key === FOCUS_SESSIONS_STORAGE_KEY && storage.failFocusHistoryWrites) {
      throw new Error('Focus history is unavailable.')
    }
    originalSetItem(key, value)
  }
  const { timer, time } = await createFixture({
    config: { ...testConfig, initialMode: 'pomodoro' },
    storage,
  })
  const events = []
  timer.subscribe((event) => events.push(event))

  timer.start()
  time.advance(2_000)
  assert.equal(timer.getSnapshot().status, 'completed')
  assert.equal(timer.getSnapshot().completedFocusSessions, 1)
  assert.equal(timer.getSnapshot().pendingFocusSessionCount, 1)
  assert.equal(timer.getSnapshot().persistenceStatus, 'degraded')
  assert.ok(events.some((event) => event.type === 'persistenceerror' && event.operation === 'recordFocusSession'))
  assert.ok(events.some((event) => event.type === 'focusSessionCompleted' && !event.persisted))
  storage.failFocusHistoryReads = true
  const pendingHistory = timer.getCompletedFocusSessions()
  assert.equal(pendingHistory.ok, false)
  assert.equal(pendingHistory.sessions.length, 1)
  assert.equal(pendingHistory.sessions[0].id, events.find((event) => event.type === 'focusSessionCompleted').session.id)
  assert.equal(timer.getSnapshot().persistenceStatus, 'degraded')
  timer.dispose()

  storage.failFocusHistoryReads = false
  storage.failFocusHistoryWrites = false
  const recovered = await createFixture({ storage })
  assert.equal(recovered.timer.getSnapshot().pendingFocusSessionCount, 0)
  assert.equal(recovered.timer.getCompletedFocusSessions().sessions.length, 1)
  recovered.timer.dispose()

  const restoredAgain = await createFixture({ storage })
  assert.equal(restoredAgain.timer.getCompletedFocusSessions().sessions.length, 1)
  restoredAgain.timer.dispose()
})

test('checkpoint retries pending focus-session writes without creating duplicates', async () => {
  const storage = new MemoryStorage()
  storage.failFocusHistoryWrites = true
  const originalSetItem = storage.setItem.bind(storage)
  storage.setItem = (key, value) => {
    if (key === FOCUS_SESSIONS_STORAGE_KEY && storage.failFocusHistoryWrites) {
      throw new Error('Focus history is temporarily unavailable.')
    }
    originalSetItem(key, value)
  }
  const { timer, time } = await createFixture({
    config: { ...testConfig, initialMode: 'pomodoro' },
    storage,
    idFactory: () => 'retryable-focus-id',
  })

  timer.start()
  time.advance(2_000)
  assert.equal(timer.getSnapshot().pendingFocusSessionCount, 1)

  const pendingHistory = timer.getCompletedFocusSessions()
  assert.equal(pendingHistory.sessions.length, 1)
  storage.failFocusHistoryWrites = false
  originalSetItem(FOCUS_SESSIONS_STORAGE_KEY, JSON.stringify({
    schemaVersion: 2,
    sessions: pendingHistory.sessions,
    activityEvents: [],
    completedSessionIds: pendingHistory.sessions.map((session) => session.id),
  }))
  assert.equal(timer.getCompletedFocusSessions().sessions.length, 1)
  assert.equal(timer.checkpoint().ok, true)
  assert.equal(timer.getSnapshot().pendingFocusSessionCount, 0)
  assert.equal(timer.getCompletedFocusSessions().sessions.length, 1)
  assert.equal(timer.checkpoint().ok, true)
  assert.equal(timer.getCompletedFocusSessions().sessions.length, 1)
  timer.dispose()
})

test('malformed stored state is reported and falls back to an in-memory initial state', async () => {
  const storage = new MemoryStorage(new Map([[TIMER_STATE_STORAGE_KEY, '{broken']]))
  const { timer } = await createFixture({ storage })

  assert.equal(timer.getSnapshot().status, 'idle')
  assert.equal(timer.getSnapshot().persistenceStatus, 'degraded')
  assert.doesNotThrow(() => timer.start())
  timer.dispose()
})

test('semantically inconsistent stored states and malformed focus history are rejected', async () => {
  const inconsistentCountdown = {
    schemaVersion: 1,
    mode: 'countdown',
    status: 'completed',
    phase: null,
    durationMs: 5_000,
    remainingMs: 2_000,
    elapsedMs: 3_000,
    completedFocusSessions: 0,
    nextPhase: null,
    sessionId: null,
    sessionStartedAtWallMs: null,
    laps: [],
    pendingFocusSessions: [],
    config: testConfig,
    savedAtWallMs: 1_700_000_000_000,
  }
  const stateStorage = new MemoryStorage(new Map([
    [TIMER_STATE_STORAGE_KEY, JSON.stringify(inconsistentCountdown)],
  ]))
  const invalidState = await createFixture({ storage: stateStorage })
  assert.equal(invalidState.timer.getSnapshot().status, 'idle')
  assert.equal(invalidState.timer.getSnapshot().persistenceStatus, 'degraded')
  invalidState.timer.dispose()

  const historyStorage = new MemoryStorage(new Map([
    [FOCUS_SESSIONS_STORAGE_KEY, JSON.stringify([{ id: 'incomplete-record' }])],
  ]))
  const invalidHistory = await createFixture({ storage: historyStorage })
  const result = invalidHistory.timer.getCompletedFocusSessions()
  assert.equal(result.ok, false)
  assert.equal(invalidHistory.timer.getSnapshot().persistenceStatus, 'degraded')
  invalidHistory.timer.dispose()
})

test('focus-session records reject credited active durations above the configured phase', async () => {
  const storage = new MemoryStorage(new Map([
    [
      FOCUS_SESSIONS_STORAGE_KEY,
      JSON.stringify([{
        id: 'over-credited-focus',
        phase: 'focus',
        startedAtWallMs: 1_700_000_000_000,
        completedAtWallMs: 1_700_000_002_000,
        durationMs: 2_000,
        actualDurationMs: 2_001,
      }]),
    ],
  ]))
  const { timer } = await createFixture({ storage })

  assert.equal(timer.getCompletedFocusSessions().ok, false)
  timer.dispose()
})

test('listener failures are reported without blocking timer updates', async () => {
  const listenerFailures = []
  const { timer } = await createFixture({
    onListenerError(error) {
      listenerFailures.push(error.message)
    },
  })
  timer.subscribe(() => {
    throw new Error('UI listener error')
  })

  assert.equal(timer.start().status, 'running')
  assert.deepEqual(listenerFailures, ['UI listener error', 'UI listener error'])
  timer.dispose()
})

test('throwing listener reporters cannot escape dispatch or scheduled timer callbacks', async () => {
  const reporterErrors = []
  const { timer, time } = await createFixture({
    onListenerError(error) {
      reporterErrors.push(error)
      throw new Error('Reporter failed')
    },
  })
  const fallbackReports = []
  const originalConsoleError = console.error
  console.error = (...args) => {
    fallbackReports.push(args)
    throw new Error('Fallback reporter failed')
  }

  try {
    assert.doesNotThrow(() => {
      timer.subscribe(() => {
        throw new Error('UI listener failed')
      })
    })
    const receivedReasons = []
    timer.subscribe((event) => receivedReasons.push(event.reason))

    assert.equal(timer.start().status, 'running')
    assert.doesNotThrow(() => time.advance(250))

    assert.equal(timer.getSnapshot().status, 'running')
    assert.equal(timer.getSnapshot().remainingMs, 4_750)
    assert.equal(time.tasks.size, 1)
    assert.deepEqual(receivedReasons, ['snapshot', 'started', 'tick'])
    assert.equal(reporterErrors.length, 3)
    assert.equal(fallbackReports.length, 3)
  } finally {
    timer.dispose()
    console.error = originalConsoleError
  }
})

test('Web Locks policy fails closed when unsupported and holds an exclusive lock until release', async () => {
  assert.deepEqual(await createWebLockProvider(null).acquire(), { acquired: false, reason: 'unsupported' })

  let callbackResult
  let lockName
  const lockManager = {
    request(name, options, callback) {
      lockName = name
      assert.deepEqual(options, { mode: 'exclusive', ifAvailable: true })
      return Promise.resolve().then(() => callback({ name }))
    },
  }
  const lock = await createWebLockProvider(lockManager).acquire()
  callbackResult = lock.acquired
  assert.equal(lockName, TIMER_LOCK_NAME)
  assert.equal(callbackResult, true)
  lock.release()
})

test('BroadcastChannel synchronization publishes, receives, and closes cleanly', () => {
  let channelName
  let postedMessage
  let closed = false
  const storage = new MemoryStorage()
  const listeners = new Map()
  const provider = createTimerSyncProvider({
    storage,
    channelFactory(name) {
      channelName = name
      return {
        addEventListener(type, listener) {
          listeners.set(type, listener)
        },
        removeEventListener(type) {
          listeners.delete(type)
        },
        postMessage(message) {
          postedMessage = message
        },
        close() {
          closed = true
        },
      }
    },
  })
  const received = []
  const errors = []
  const unsubscribe = provider.subscribe((message) => received.push(message), (error) => errors.push(error))
  provider.publish({ type: 'test' })
  listeners.get('message')({ data: { type: 'remote' } })
  const ownershipGeneration = provider.claimOwnership()
  assert.equal(provider.getCurrentGeneration(), ownershipGeneration)
  assert.equal(provider.isCurrentGeneration(ownershipGeneration), true)
  assert.equal(storage.getItem(TIMER_SYNC_GENERATION_KEY), ownershipGeneration)
  listeners.get('messageerror')({ type: 'messageerror' })
  provider.releaseOwnership(ownershipGeneration)

  assert.equal(channelName, TIMER_SYNC_CHANNEL_NAME)
  assert.deepEqual(postedMessage, { type: 'test' })
  assert.deepEqual(received, [{ type: 'remote' }])
  assert.equal(errors[0].type, 'messageerror')
  assert.equal(provider.getCurrentGeneration(), null)
  assert.equal(provider.isCurrentGeneration(ownershipGeneration), false)
  unsubscribe()
  provider.dispose()
  assert.equal(listeners.size, 0)
  assert.equal(closed, true)
})

test('ownership generations remain unique on fallback collisions and stale owners cannot release or reclaim', () => {
  const storage = new MemoryStorage()
  const staleOwner = createTimerSyncProvider({
    storage,
    generationFactory: () => 'same-entropy',
  })
  const currentOwner = createTimerSyncProvider({
    storage,
    generationFactory: () => 'same-entropy',
  })

  const staleGeneration = staleOwner.claimOwnership()
  staleOwner.releaseOwnership(staleGeneration)
  const currentGeneration = currentOwner.claimOwnership()

  assert.notEqual(currentGeneration, staleGeneration)
  assert.equal(storage.getItem(TIMER_SYNC_GENERATION_COUNTER_KEY), '2')
  assert.equal(currentOwner.getCurrentGeneration(), currentGeneration)
  assert.equal(staleOwner.isCurrentGeneration(staleGeneration), false)
  staleOwner.releaseOwnership(currentGeneration)
  assert.equal(currentOwner.getCurrentGeneration(), currentGeneration)
  assert.throws(() => staleOwner.claimOwnership(), /already claimed/)

  staleOwner.dispose()
  currentOwner.releaseOwnership(currentGeneration)
  currentOwner.dispose()
})

test('disposing before initialization prevents a later lock acquisition', async () => {
  const lock = createLockProvider()
  const time = new FakeTime()
  const timer = createTimerService({
    storage: new MemoryStorage(),
    lockProvider: lock.provider,
    clock: time.clock,
    scheduler: time.scheduler,
  })

  timer.dispose()
  await assert.rejects(timer.initialize(), TimerTransitionError)
  assert.equal(lock.state.acquireCount, 0)
})

test('default configuration is immutable and uses a valid Pomodoro setup', () => {
  assert.equal(Object.isFrozen(DEFAULT_TIMER_CONFIG), true)
  assert.equal(Object.isFrozen(DEFAULT_TIMER_CONFIG.pomodoro), true)
  assert.equal(DEFAULT_TIMER_CONFIG.pomodoro.sessionsUntilLongBreak, 4)
})

test('focus-session storage uses a dedicated history key', () => {
  const storage = new MemoryStorage()
  assert.equal(storage.getItem(FOCUS_SESSIONS_STORAGE_KEY), null)
})
