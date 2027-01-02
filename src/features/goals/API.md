# Monthly Goals Engine API

The goals feature is a synchronous, DOM-independent service. It owns goal
validation, progress and completion rules, month queries, sorting, and
LocalStorage persistence. UI code should render returned snapshots and call
these methods instead of duplicating goal calculations.

```js
import { createGoalService } from './features/goals/index.js'

const goals = createGoalService()
const unsubscribe = goals.subscribe(({ goals: snapshot }) => {
  renderGoals(snapshot)
})

const goal = goals.createGoal({
  title: 'Read 3 books',
  category: 'Learning',
  targetValue: 3,
  unit: 'books',
  startDate: '2026-01-01',
  endDate: '2026-01-31',
})

goals.incrementGoalProgress(goal.id)
unsubscribe()
goals.dispose()
```

## Construction and persistence

`createGoalService(options)` returns a goal service. Options:

- `storage`: Storage-compatible object with `getItem` and `setItem`. Defaults
  to `globalThis.localStorage`.
- `key`: optional storage key. Defaults to `evolve.goals.v2`. The default
  store imports valid records from `evolve.goals.v1` when no v2 record exists.
- `clock`: function returning a non-negative safe integer Unix timestamp in
  milliseconds. Defaults to `Date.now`.
- `idFactory`: function returning a unique safe string ID. Defaults to a
  cryptographically random `goal-...` ID. Inject it in deterministic tests.
- `activityEventIdFactory`: function returning a unique safe activity event ID.
  Defaults to a cryptographically secure random ID. Inject this in deterministic
  tests.
- `onListenerError`: optional callback receiving `(error, event)` when a
  subscriber throws.

Data is stored in one LocalStorage value as
`{ schemaVersion: 2, goals: [...], activityEvents: [...] }`. A valid v1
`{ schemaVersion: 1, goals: [...] }` record is copied to the v2 key with an
empty activity outbox; the v1 value is retained and no historical activity is
inferred from existing goals. The v2 write is a single storage operation, so
an interrupted/failed migration leaves the v1 record available for retry.
Invalid JSON, unsupported schemas, duplicate IDs, or semantically invalid goal
or outbox records cause `GoalStorageError`; invalid stored data is left
untouched rather than replaced with an empty collection. Storage read/write
failures also throw `GoalStorageError`.

The v2 key is separate from the v1 key so an older v1 application cannot
overwrite the v2 record. Writes made by such an older tab remain isolated in
the legacy key and are not merged automatically. LocalStorage does not provide
cross-tab transactions: simultaneous current-version writes or concurrent
first-use migrations may race. An application-level version coordinator and
lock are still required for full stale-tab and multi-tab protection.

Each stored goal has these fields:

```js
{
  id: 'goal-...',
  title: 'Read 3 books',
  description: '',
  category: 'Learning', // string or null
  targetValue: 3,
  progress: 1,
  unit: 'books',
  startDate: '2026-01-01', // valid YYYY-MM-DD
  endDate: '2026-01-31', // valid YYYY-MM-DD, inclusive
  createdAt: 1767225600000, // Unix milliseconds
  updatedAt: 1767225600000,
  completed: false,
  completedAt: null, // Unix milliseconds while completed
  archived: false,
  archivedAt: null // Unix milliseconds while archived
}
```

Public goal snapshots also include a derived `completionPercentage` from 0
through 100, rounded to two decimal places. It is not stored separately.
`targetValue` must be finite and greater than zero; progress must be finite and
non-negative. Progress above the target is capped at the target. Reaching the
target automatically completes the goal; falling below it automatically
reopens the goal and clears `completedAt`. Decrementing below zero is clamped
to zero. Changing a target preserves progress up to the new target and updates
completion accordingly.

`startDate` and `endDate` are inclusive calendar dates, independent of
timezone; the start cannot be after the end. Month queries use interval
overlap, so a goal spanning a month boundary appears in each month it overlaps.
The current month is determined in UTC from the injected clock.

## Methods

- `createGoal({ title, targetValue, unit, startDate, endDate, description?,
  category?, progress? })` creates and returns an immutable snapshot.
  Description defaults to `''`, category to `null`, and progress to `0`.
- `getGoal(id)` returns an immutable snapshot or `null`.
- `getGoals(options?)` returns immutable snapshots. Options:
  - `status`: `all` (default), `pending`, or `completed`.
  - `category`: exact category string, or `null` for uncategorized goals.
  - `includeArchived`: include archived goals; defaults to `false`.
  - `sortBy`: `createdAt` (default), `progress`, or `endDate`.
  - `sortOrder`: `asc` (default) or `desc`. Progress sorting uses completion
    percentage; ties use creation timestamp and ID.
- `getPendingGoals(options?)` and `getCompletedGoals(options?)` are
  `getGoals` convenience methods with a fixed status.
- `getGoalsForMonth('YYYY-MM', options?)` returns goals whose inclusive date
  interval overlaps any day in that month.
- `getCurrentMonthGoals(options?)` queries the current UTC month.
- `updateGoal(id, changes)` edits any subset of `title`, `description`,
  `category`, `targetValue`, `unit`, `startDate`, and `endDate`. Use
  `category: null` to clear a category. Progress and completion fields must be
  changed through the progress methods.
- `setGoalProgress(id, value)` sets progress; values over the target are capped.
- `incrementGoalProgress(id, amount = 1)` adds a positive amount, capped at the
  target. `decrementGoalProgress(id, amount = 1)` subtracts a positive amount,
  floored at zero.
- `completeGoal(id)` sets progress to the target.
- `reopenGoal(id, progress = 0)` sets progress below the target (zero by
  default); pass a lower value to retain some progress.
- Every persisted progress mutation whose resulting progress exceeds its prior
  value atomically adds one `goal.progress-increased` activity event. The
  event has `{ eventId, sourceType, entityId, occurredAt, progressBefore,
  progressAfter }`. `occurredAt` is the exact mutation timestamp. Decreases,
  target-only edits, creation (including nonzero initial progress), deletion,
  and archival do not create activity.
- `getPendingActivityEvents()` returns immutable snapshots of unacknowledged
  events.
- `acknowledgeActivityEvent(eventId)` removes only the matching pending event
  and persists that acknowledgement. It returns `true` when it removed a
  pending event and `false` when the event was already absent. Repeated
  acknowledgements are harmless. Storage failures throw `GoalStorageError`.
- `deleteGoal(id)` deletes and returns the deleted snapshot.
- `archiveGoal(id)` and `restoreGoal(id)` archive or restore one goal.
- `archiveGoalsBefore('YYYY-MM')` archives non-archived goals whose `endDate`
  is before the first day of that month; returns the archived snapshots.
  Archiving does not delete goals. Use `includeArchived: true` to retrieve
  them, including from month queries.
- `subscribe(listener)` immediately emits `{ type: 'snapshot', goals }`, then
  emits events with a `goals` snapshot after changes. Event types are
  `goalcreated`, `goalupdated`, `goalprogress`, `goalcompleted`,
  `goalreopened`, `goaldeleted`, `goalarchived`, `goalrestored`, and
  `goalsarchived`. Single-goal events include `goal`; deletion includes
  `goalIds`; bulk archival includes `goalIds`. It returns an idempotent
  unsubscribe function.
- `dispose()` is idempotent, clears subscriptions, and makes later operations
  throw `GoalServiceDisposedError`.
- `calculateCompletionPercentage(progress, targetValue)` is also exported as
  a pure helper for callers that need to format an independently held value.

Reads reload the latest valid stored snapshot, so service instances can observe
external storage updates on their next query.

## Opt-in IndexedDB repository

`IndexedDbGoalRepository` is an independent asynchronous persistence interface
for the existing `goals` object store. It is constructed with an initialized
shared EVOLVE database handle:

```js
import { openEvolveDatabase } from '../storage/evolve-database.js'
import { IndexedDbGoalRepository } from './index.js'

const database = await openEvolveDatabase()
const repository = new IndexedDbGoalRepository(database)
await repository.create(goalRecord)
const goal = await repository.get(goalRecord.id)
const goals = await repository.list({ status: 'pending' })
const februaryGoals = await repository.listForMonth('2027-02')
await repository.update({ ...goal, progress: 2 })
await repository.delete(goal.id)
```

`create` and `update` require complete validated goal records; `create`
rejects duplicate IDs and `update` rejects missing IDs. `get` returns `null`
when absent. `list(options)` supports the same status, category, archive, and
sort filters as `getGoals`; `listForMonth` applies the existing inclusive
month-overlap rule. Every method resolves only after its IndexedDB transaction
completes. Stored records are validated on reads. Failures are surfaced as
`GoalRepositoryError` or database transaction errors.

This repository is not wired into `GoalService`; LocalStorage remains the live
Goal authority. It never falls back to LocalStorage. There is no dual-write or
production Task/Goal migration preparation. The public migration APIs remain
default-deny, and the production verification API returns `incomplete` without
reading user storage. The executable preparation protocol and synthetic
authorization exist only under `tests/helpers/`; they are not imported by
production modules. A trusted, controlled legacy-client release boundary is
still required before any production migration review; see the storage API.

## Errors

Methods throw typed errors with stable `code` values:

- `GoalValidationError` (`GOAL_VALIDATION_ERROR`) for invalid values, IDs,
  dates, or filters.
- `GoalIdentifierError` (`GOAL_IDENTIFIER_ERROR`) when a goal or activity
  event ID cannot be generated or collides with a pending ID.
- `GoalNotFoundError` (`GOAL_NOT_FOUND`) for operations on a missing goal.
- `GoalStorageError` (`GOAL_STORAGE_ERROR`) for unavailable, corrupt, or
  failing persistence.
- `GoalRepositoryError` (`GOAL_REPOSITORY_*`) for repository-specific
  duplicate, missing-record, and invalid-record errors.
- `GoalServiceDisposedError` (`GOAL_SERVICE_DISPOSED`) for operations after
  disposal.
