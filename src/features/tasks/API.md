# Task Engine API

The task engine is a synchronous, DOM-independent service. It owns task
validation, CRUD, filtering, sorting, and LocalStorage persistence; UI modules
should render returned snapshots and call service methods rather than keeping a
second copy of task business logic.

```js
import { createTaskService } from './features/tasks/index.js'

const tasks = createTaskService()
const unsubscribe = tasks.subscribe(({ type, tasks: snapshot }) => {
  renderTasks(snapshot)
})

const task = tasks.createTask({
  title: 'Plan the week',
  priority: 'high',
  dueDate: '2025-06-30',
})

tasks.completeTask(task.id)
unsubscribe()
tasks.dispose()
```

## Construction and persistence

`createTaskService(options)` returns a `TaskService`. Options:

- `storage`: Storage-compatible object with `getItem` and `setItem`. Defaults
  to `globalThis.localStorage`.
- `key`: optional storage key. Defaults to `evolve.tasks.v2`. The default
  store imports valid records from `evolve.tasks.v1` when no v2 record exists.
- `clock`: function returning a non-negative safe integer Unix timestamp in
  milliseconds. Defaults to `Date.now`.
- `idFactory`: function returning a unique safe string ID. Defaults to a
  cryptographically random `task-...` ID. Inject this in deterministic tests.
- `activityEventIdFactory`: function returning a unique safe activity event ID.
  Defaults to a cryptographically secure random ID. Inject this in deterministic
  tests.
- `onListenerError`: optional callback receiving `(error, event)` when a
  subscriber throws.

Data is stored in one LocalStorage value as
`{ schemaVersion: 2, tasks: [...], activityEvents: [...] }`. A valid v1
`{ schemaVersion: 1, tasks: [...] }` record is copied to the v2 key with an
empty activity outbox; the v1 value is retained and no historical activity is
inferred from existing completed tasks. The v2 write is a single storage
operation, so an interrupted/failed migration leaves the v1 record available
for retry. Invalid JSON, unsupported schemas, or semantically invalid tasks or
outbox events cause `TaskStorageError`; the invalid value is left untouched.
Storage reads/writes that fail also throw `TaskStorageError`.

The v2 key is separate from the v1 key so an older v1 application cannot
overwrite the v2 record. Writes made by such an older tab remain isolated in
the legacy key and are not merged automatically; a future application-level
version coordinator must address stale-tab visibility.

Each task has this shape:

```js
{
  id: 'task-...',
  title: 'Plan the week',
  description: '',
  priority: 'high', // 'low' | 'medium' | 'high'
  dueDate: '2025-06-30', // valid YYYY-MM-DD date, or null
  createdAt: 1751241600000, // Unix milliseconds
  updatedAt: 1751241600000, // Unix milliseconds
  completed: false,
  completedAt: null // Unix milliseconds while completed
}
```

Dates without times use the calendar-date string `YYYY-MM-DD`, not a UTC
timestamp. Timestamps are Unix milliseconds. `updatedAt` never precedes
`createdAt`; completion sets `completedAt`, and reopening clears it.

## Methods

- `createTask({ title, description?, priority?, dueDate? })` creates and
  returns an immutable task snapshot. Priority defaults to `medium`, and
  omitted description/due date default to `''`/`null`.
- `getTask(id)` returns an immutable task snapshot or `null`.
- `getTasks(options?)` returns an immutable array snapshot. Options:
  - `status`: `all` (default), `pending`, or `completed`.
  - `priority`: exact priority filter.
  - `dueDate`: exact due-date filter.
  - `dueAfter`, `dueBefore`: inclusive due-date range filters. Tasks without a
    due date do not match a due-date filter.
  - `sortBy`: `createdAt` (default), `dueDate`, or `priority`.
  - `sortOrder`: `asc` (default) or `desc`. Tasks without due dates sort last
    in either direction; equal values use creation time and ID as tie-breakers.
  - Priority sorting is `low` to `high` for ascending and `high` to `low` for
    descending.
- `getPendingTasks(options?)` and `getCompletedTasks(options?)` are
  `getTasks` convenience methods with a fixed status.
- `updateTask(id, changes)` edits any provided subset of `title`, `description`,
  `priority`, and `dueDate`. Set `dueDate: null` to clear it. Generated and
  completion fields cannot be edited. An empty or unchanged update is a no-op.
- `completeTask(id)` and `reopenTask(id)` change completion state. Repeating
  the current state is an idempotent no-op.
- Every successful transition from incomplete to complete atomically adds one
  `task.completed` activity event to the stored outbox. Reopening does not
  remove past events; a later completion creates a new event ID. Creation,
  edits, and reopening do not create activity events.
- `getPendingActivityEvents()` returns immutable snapshots of unacknowledged
  events. Each event has `{ eventId, sourceType, entityId, occurredAt }`;
  `occurredAt` is the exact completion timestamp.
- `acknowledgeActivityEvent(eventId)` removes only the matching pending event
  and persists that acknowledgement. It returns `true` when it removed a
  pending event and `false` when the event was already absent. Repeated
  acknowledgements are harmless. Storage failures throw `TaskStorageError`.
- `deleteTask(id)` removes and returns the deleted task snapshot.
- `subscribe(listener)` immediately emits a `{ type: 'snapshot', tasks }`
  event, then emits `{ type, tasks, task }` after create, update, complete, or
  reopen; delete emits `{ type: 'taskdeleted', tasks, taskId }`. It returns an
  idempotent unsubscribe function. Listener exceptions are passed to
  `onListenerError` and do not undo a persisted task operation.
- `dispose()` is idempotent, clears subscriptions, and makes later operations
  throw `TaskServiceDisposedError`. Call it when the owning UI/application
  lifetime ends; unsubscribe individual views when they unmount.

Reads reload the latest valid stored snapshot, so service instances can observe
external storage updates on their next query. LocalStorage does not provide
cross-tab transactions; simultaneous writes by separate tabs can still race.
The engine does not coordinate cross-tab locks. Stale v1 writes cannot
overwrite the separate v2 key, but are not automatically merged.

## Opt-in IndexedDB repository

`IndexedDbTaskRepository` is an independent asynchronous persistence interface
for the existing `tasks` object store. It is constructed with an initialized
shared EVOLVE database handle:

```js
import { openEvolveDatabase } from '../storage/evolve-database.js'
import { IndexedDbTaskRepository } from './index.js'

const database = await openEvolveDatabase()
const repository = new IndexedDbTaskRepository(database)
await repository.create(taskRecord)
const task = await repository.get(taskRecord.id)
const tasks = await repository.list({ status: 'pending' })
await repository.update({ ...task, title: 'Review the roadmap' })
await repository.delete(task.id)
```

`create` and `update` require complete validated task records; `create` rejects
duplicate IDs and `update` rejects missing IDs. `get` returns `null` when
absent. `list(options)` supports the same status, priority, due-date, and sort
filters as `getTasks`. Every method is asynchronous and resolves only after its
IndexedDB transaction completes. Stored records are validated on reads.
Failures are surfaced as `TaskRepositoryError` or database transaction errors.

This repository is not wired into `TaskService`; LocalStorage remains the live
Task authority. It never falls back to LocalStorage. There is no dual-write or
production Task/Goal migration preparation. The public migration APIs remain
default-deny, and the production verification API returns `incomplete` without
reading user storage. The executable preparation protocol and synthetic
authorization exist only under `tests/helpers/`; they are not imported by
production modules. A trusted, controlled legacy-client release boundary is
still required before any production migration review; see the storage API.

## Errors

Methods throw typed errors with stable `code` values:

- `TaskValidationError` (`TASK_VALIDATION_ERROR`) for invalid fields, IDs, or
  filters.
- `TaskIdentifierError` (`TASK_IDENTIFIER_ERROR`) when a task or activity
  event ID cannot be generated or collides with a pending ID.
- `TaskNotFoundError` (`TASK_NOT_FOUND`) for update, completion, reopen, or
  deletion of a missing task.
- `TaskStorageError` (`TASK_STORAGE_ERROR`) for unavailable, corrupt, or
  failing persistence.
- `TaskRepositoryError` (`TASK_REPOSITORY_*`) for repository-specific
  duplicate, missing-record, and invalid-record errors.
- `TaskServiceDisposedError` (`TASK_SERVICE_DISPOSED`) for operations after
  disposal.
