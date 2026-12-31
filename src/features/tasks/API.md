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
- `key`: optional storage key. Defaults to `evolve.tasks.v1`.
- `clock`: function returning a non-negative safe integer Unix timestamp in
  milliseconds. Defaults to `Date.now`.
- `idFactory`: function returning a unique safe string ID. Defaults to a
  cryptographically random `task-...` ID. Inject this in deterministic tests.
- `onListenerError`: optional callback receiving `(error, event)` when a
  subscriber throws.

Data is stored as `{ schemaVersion: 1, tasks: [...] }`. Invalid JSON, an
unsupported schema, or semantically invalid records cause `TaskStorageError`;
the service leaves that stored value untouched instead of replacing it with an
empty list. Storage reads/writes that fail also throw `TaskStorageError`.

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
The engine does not subscribe to browser storage events or coordinate
cross-tab locks.

## Errors

Methods throw typed errors with stable `code` values:

- `TaskValidationError` (`TASK_VALIDATION_ERROR`) for invalid fields, IDs, or
  filters.
- `TaskIdentifierError` (`TASK_IDENTIFIER_ERROR`) when an ID cannot be
  generated or collides with an existing ID.
- `TaskNotFoundError` (`TASK_NOT_FOUND`) for update, completion, reopen, or
  deletion of a missing task.
- `TaskStorageError` (`TASK_STORAGE_ERROR`) for unavailable, corrupt, or
  failing persistence.
- `TaskServiceDisposedError` (`TASK_SERVICE_DISPOSED`) for operations after
  disposal.
