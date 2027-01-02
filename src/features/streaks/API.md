# Streak Engine API

The streak feature is a synchronous, DOM-independent service. It stores
qualifying activity events and derives active dates, daily summaries, and
streaks. Task, timer, and goals features should call this API when their
qualifying event occurs; the streak engine does not import or control those
features.

```js
import { createStreakService } from './features/streaks/index.js'

const streaks = createStreakService()
const unsubscribe = streaks.subscribe(({ summary }) => {
  renderStreak(summary)
})

streaks.recordActivity({
  sourceType: 'task.completed',
  sourceId: taskCompletionEventId,
})
const summary = streaks.getStreakSummary()

unsubscribe()
streaks.dispose()
```

## Construction and time zone

`createStreakService(options)` accepts:

- `storage`: Storage-compatible object with `getItem` and `setItem`. Defaults
  to `globalThis.localStorage`.
- `key`: optional storage key; defaults to `evolve.streaks.v1`.
- `clock`: function returning the current Unix timestamp in integer
  milliseconds; defaults to `Date.now`.
- `timeZone`: valid IANA time-zone name. Defaults to the browser's resolved
  local time zone, falling back to `UTC`.
- `additionalActivitySources`: optional array of extra qualifying source type
  strings.
- `idFactory`: function returning a unique activity ID; defaults to a
  cryptographically random `activity-...` ID.
- `onListenerError`: optional callback receiving `(error, event)` when a
  subscriber throws.

All timestamps are converted to calendar dates using `Intl.DateTimeFormat`
with the configured IANA time zone. This handles daylight-saving transitions
without treating every local day as 24 hours. Activity records store their
timestamp, not a derived date; creating a service with a different time zone
reclassifies its history according to that zone.

## Qualifying activities and deduplication

The default qualifying source types are:

- `task.completed`
- `focusSession.completed`
- `goal.progress`

Starting or pausing a timer, editing or creating a task, and creating a goal
are not qualifying defaults. Additional types can be enabled with
`additionalActivitySources`, for example
`['journal.entry.completed']`. Only configure types that represent a
qualifying productivity activity.

`recordActivity({ sourceType, sourceId, timestamp? })` records an event.
`timestamp` is optional and defaults to the injected clock. The source ID
identifies the event for deduplication, not necessarily the entity: use a
stable task ID for a one-time completion, a focus session ID for a focus
session, and a unique progress-update event ID if one goal can generate
multiple qualifying updates. Events are deduplicated by the pair
`(sourceType, sourceId)`. A duplicate returns the original activity with
`inserted: false` and does not write storage or notify subscribers.

The result is `{ activity, inserted }`. The activity snapshot contains
`id`, `sourceType`, `sourceId`, `timestamp`, and its derived `date`. Multiple
distinct qualifying activities on one date remain available in history, but
that date counts only once toward streaks and total active days.

## Queries

- `getTimeZone()` returns the configured time zone.
- `getActivityHistory({ startDate, endDate, sourceType? })` returns immutable
  activity snapshots within the inclusive date range, sorted by timestamp.
  Both dates are required `YYYY-MM-DD` values. An optional source type filters
  the records.
- `getDailyActivityStatus(date)` returns
  `{ date, active, activityCount, activities }`.
- `getTodayActivityStatus()` returns the same shape for today's date in the
  configured time zone.
- `getActiveDaysForMonth('YYYY-MM')` returns sorted active date strings.
- `getCalendarSummary('YYYY-MM')` returns one entry per calendar day:
  `{ date, active, activityCount }`.
- `getStreakSummary()` returns:

  ```js
  {
    todayDate,
    todayActive,
    yesterdayActive,
    currentStreak,
    longestStreak,
    totalActiveDays,
    previousActiveDay,
    streakHistory: [{ startDate, endDate, length }]
  }
  ```

- `getCurrentStreak()`, `getLongestStreak()`, `getTotalActiveDays()`, and
  `getPreviousActiveDay()` return the corresponding summary values.

`previousActiveDay` is the most recent active date strictly before today; it
may be older than yesterday. `streakHistory` lists every maximal run of
consecutive active dates, in ascending date order. `totalActiveDays` counts
unique active calendar dates across all saved history.

## Current streak rules

- If today is active, the current streak is the consecutive run ending today.
- Otherwise, if yesterday is active, the current streak is the run ending
  yesterday and is retained for today.
- If neither today nor yesterday is active, the current streak is zero.

The longest streak is calculated across all active dates, including historical
and future-dated records if callers explicitly record them.

## Persistence and lifecycle

Records use the versioned envelope `{ schemaVersion: 1, activities: [...] }`.
Malformed JSON, unsupported schemas, invalid records, duplicate activity IDs,
or duplicate source-event pairs cause `StreakStorageError`; invalid data is
left untouched rather than replaced with an empty history. Storage read/write
failures also throw `StreakStorageError`.

Queries reload the current valid stored records. LocalStorage does not provide
cross-tab transactions, so simultaneous writes can race. History is retained
without automatic pruning; browser storage quota limits may eventually cause
recording to fail explicitly.

`subscribe(listener)` immediately emits
`{ type: 'snapshot', summary }` and then emits
`{ type: 'activityrecorded', activity }` after newly inserted activities.
Duplicate events do not emit. It returns an idempotent unsubscribe function.
`dispose()` is idempotent, clears subscriptions, and makes later operations
throw `StreakServiceDisposedError`.

## Errors

Methods throw typed errors with stable `code` values:

- `StreakValidationError` (`STREAK_VALIDATION_ERROR`) for invalid activities,
  timestamps, dates, time zones, or source types.
- `StreakIdentifierError` (`STREAK_IDENTIFIER_ERROR`) when an activity ID
  cannot be generated or collides with an existing ID.
- `StreakStorageError` (`STREAK_STORAGE_ERROR`) for unavailable, corrupt, or
  failing persistence.
- `StreakServiceDisposedError` (`STREAK_SERVICE_DISPOSED`) for operations
  after disposal.
