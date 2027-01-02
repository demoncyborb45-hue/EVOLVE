# Timer service API

The timer feature is DOM-independent. Create one service per page and await initialization before reading or controlling it:

```js
import { createTimerService } from './features/timer/index.js'

const timer = createTimerService()
const initialSnapshot = await timer.initialize()
const unsubscribe = timer.subscribe((event) => {
  renderTimer(event.snapshot)
})
```

The dashboard keeps presentation in its timer UI adapter and calls this service API for mode changes, configuration, controls, laps, subscriptions, and focus-session queries. The adapter's mount function returns a cleanup callback that unsubscribes and disposes the service; it does not implement timer calculations.

`createTimerService(options)` accepts:

- `config`: timer configuration; defaults to `DEFAULT_TIMER_CONFIG`.
- `storage`: a Storage-compatible object; defaults to `globalThis.localStorage` when available.
- `lockProvider`: an ownership provider; defaults to the Web Locks API provider.
- `syncProvider`: a snapshot transport; defaults to `createTimerSyncProvider()`.
- `clock`, `scheduler`, `tickIntervalMs`, `idFactory`, and `onListenerError`: injectable infrastructure for deterministic tests and host integration.

Completed focus history is stored under `evolve.focusSessions.v2` as
`{ schemaVersion: 2, sessions: [...], activityEvents: [...],
completedSessionIds: [...] }`. Session history retains the most recent 500
records; pending activity events and the completed-session ID ledger are
retained independently of that cap. The ledger prevents a delayed retry from
recreating an acknowledged event after its session has aged out of history.
Both the session and its `focusSession.completed` activity event are written
together in one storage operation. The event uses the session ID as both
`eventId` and `entityId`, and uses `completedAtWallMs` as `occurredAt`.

When the v2 key is absent, valid session records in the legacy raw-array key
`evolve.focusSessions.v1` are copied to the v2 envelope with an empty activity
outbox. The legacy value is retained and no activity is inferred for historical
sessions; their IDs are included in the deduplication ledger. An invalid legacy
value is left untouched; a failed migration is reported and can be retried.
Once v2 exists, it is authoritative and stale v1 writes are not merged.
Unacknowledged events and deduplication IDs are intentionally not capped. The
permanent deduplication ledger grows with every completed session, including
acknowledged and migrated sessions; LocalStorage has finite quota, and each
update rewrites the envelope. Over time, quota exhaustion can prevent new
session and activity-event writes. Such failures are reported through
`persistenceerror` and set `persistenceStatus` to `degraded`; the timer
continues in memory and retries queued sessions during checkpoints and
recovery when timer-state persistence is available. If both history and
timer-state writes fail, queued work may exist only in memory and crash recovery
is not guaranteed. IDs are not pruned because doing so would weaken permanent
duplicate prevention.

## Lifecycle and ownership

Call and await `initialize()` once. It returns the initial snapshot and acquires exclusive timer control where Web Locks are available. If another tab owns the timer, this service is read-only: `canControl` is false and control methods throw `TimerOwnershipError`. Web Locks are required for safe control; unsupported browsers fail closed.

### Provider contracts

`lockProvider.acquire()` returns a promise for either `{ acquired: true, release() }` or `{ acquired: false, reason: 'busy' | 'unsupported' }`; it may reject on provider errors. The service remains read-only if acquisition fails. `release()` is called when a controlling service is disposed.

The default `syncProvider` implements:

```ts
{
  supported: boolean
  error?: Error
  claimOwnership(): string
  getCurrentGeneration(): string | null
  isCurrentGeneration(generation: string): boolean
  releaseOwnership(generation: string): void
  subscribe(listener: (message: object) => void, onError?: (error: unknown) => void): () => void
  publish(message: object): void
  dispose(): void
}
```

The provider uses shared storage for an opaque ownership generation and `BroadcastChannel` for transport. A persistent fencing counter advances while the controller holds the exclusive timer lock; it is not removed on release. Each generation also includes secure random entropy (`crypto.randomUUID()` or `crypto.getRandomValues()`), and claiming fails closed if secure randomness or valid shared storage is unavailable. Each provider instance may claim once, and it can release only its own generation while that generation is still current. `createTimerSyncProvider` also accepts `generationFactory` as a deterministic-test hook; production code should use the secure default. Generation checks reject delayed messages from previous owners; a message never grants control. Synchronization messages contain timer snapshots or the minimal fields needed to share pending focus records (`id`, phase, wall-clock timestamps, and durations). A read-only service returns an incomplete-result error if synchronization is degraded and pending records may be missing.

`subscribe(listener)` immediately calls the listener with a `statechange` event whose reason is `snapshot`, then returns an unsubscribe function. Call that function when the UI no longer needs updates. `dispose()` checkpoints only when this service is the controller, cancels scheduled work, unsubscribes synchronization listeners, disposes the sync provider, releases the generation and Web Lock, then clears subscribers. It does not checkpoint from a read-only tab. Subscribing after disposal throws `TimerTransitionError`.

Read-only tabs receive controller snapshots over `BroadcastChannel` when available. Their snapshots always report `canControl: false`; inbound messages never grant control. `snapshot.syncStatus` is `available`, `unsupported`, or `degraded`.

## State and actions

`getSnapshot()` returns a frozen snapshot containing `mode`, `status`, `phase`, `durationMs`, `remainingMs`, `elapsedMs`, `completedFocusSessions`, `nextPhase`, `sessionId`, `sessionStartedAtWallMs`, `laps`, `config`, `canControl`, `controlStatus`, `ownershipReason`, `persistenceStatus`, `clockStatus`, `pendingFocusSessionCount`, and `syncStatus`.

Control methods return the resulting snapshot unless noted:

- `setMode('pomodoro' | 'countdown' | 'stopwatch')`
- `configurePomodoro({ focusDurationMs, shortBreakDurationMs, longBreakDurationMs, sessionsUntilLongBreak, transitionMode })`
- `setCountdownDuration(durationMs)`
- `start()`, `pause()`, `resume()`, `reset()`
- `advancePhase()` for a manually completed Pomodoro phase
- `recordLap()` returns the recorded lap
- `checkpoint()` persists state and retries queued focus records; returns `{ ok: true }` or `{ ok: false, error }` (including from a read-only or disposed service).
- `getCompletedFocusSessions({ sinceWallMs?, limit? })` returns `{ ok: true, sessions }` on success. For a valid query, a storage or synchronization failure returns `{ ok: false, error, sessions }`, where `sessions` contains any safely available persisted/local/remote pending records, deduplicated by session ID. Invalid options return `{ ok: false, error }` without a `sessions` property. `limit` must be an integer from 1 to 500; `sinceWallMs`, when supplied, must be finite.
- `getPendingActivityEvents()` returns `{ ok: true, events }` with immutable event snapshots, or `{ ok: false, error }` if the outbox cannot be read.
- `acknowledgeActivityEvent(eventId)` removes only that pending event and returns `{ ok: true, acknowledged }`. `acknowledged` is `false` when the event is already absent. Persistence failures return `{ ok: false, error }` and leave the event pending. Only the controller may acknowledge events; read-only instances return an ownership error.
- `dispose()`

Illegal transitions throw `TimerTransitionError`; invalid configuration throws `TimerConfigurationError`. Storage failures are reported through `persistenceerror` and `persistenceStatus`, without stopping in-memory timer operation.

## Pomodoro transition behavior

With `transitionMode: 'manual'`, a completed phase remains `completed` and exposes `nextPhase`; call `advancePhase()` before starting it. With `transitionMode: 'automatic'`, completion selects the next phase immediately and returns the timer to `idle`; the user must still call `start()`. Automatic mode does not silently start a break or focus session.

## Events

Every event includes a frozen `snapshot`. Subscribers should use `statechange` for rendering and may use the specific events for notifications or analytics:

- `statechange`: `reason` is `snapshot`, an action name, `tick`, `initialized`, or `remoteUpdate`.
- `timercompleted`: `mode`, `source`, `completedAtWallMs`.
- `phasecompleted`: `phase`, `nextPhase`, `transitionMode`, `source`.
- `focusSessionCompleted`: `session`, `persisted`, `duplicate`. `persisted` is true only when the matching activity event is currently present in the durable pending outbox when this notification is emitted. It is false for a replay of a migrated historical session (migration does not create events) or a duplicate whose event was already acknowledged. `duplicate` indicates that this completion ID was already recorded, so no new event was added. The snapshot reflects the completed phase transition and has the focus `sessionId` cleared.
- `laprecorded`: `lap`.
- `clockadjusted`: `direction`, `message`.
- `persistenceerror`: `operation`, `message`.
- `ownershiperror`: `reason`, `message`.
- `syncerror`: `message`.

Timer progress is based on monotonic time. Wall-clock timestamps anchor refresh recovery and analytics. Clock changes during an in-page paused focus session adjust its wall-clock start timestamp without changing accumulated active duration. A clock change while the page is closed (including while paused) cannot be distinguished perfectly from real elapsed time without an external time source.

For completed focus-session records, `durationMs` is the configured phase length. `actualDurationMs` is the timer-credited active elapsed time: pause intervals and delayed callback time after the deadline are excluded, and completed full-length sessions ordinarily equal `durationMs`. On recovery of a persisted running timer, wall-clock time since its last checkpoint is credited as running time; a clock change while the page is closed cannot be separated from elapsed time. `startedAtWallMs` and `completedAtWallMs` are wall-clock timestamps and their difference may include paused time or clock corrections. These fields describe timer progress, not measured attention or time spent actively viewing the page.
