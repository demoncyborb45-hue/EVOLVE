# Productivity Scoring Engine API

The scoring engine is a synchronous, DOM-independent calculator. It reads
normalized source data through injected providers and does not import or
control the Task, Timer, Goals, or Streak features.

```js
import { createScoringService } from './features/scoring/index.js'

const scoring = createScoringService({
  sourceProviders: {
    tasks: ({ date }) => taskService.getTasks(),
    focusSessions: () => {
      const result = timerService.getCompletedFocusSessions()
      if (!result.ok) throw result.error
      return result.sessions
    },
    goals: ({ month }) => goalService.getGoalsForMonth(month),
    consistency: ({ date }) =>
      streakService.getDailyActivityStatus(date).active,
  },
})

const today = scoring.calculateTodayScore()
renderScore(today)
```

Providers are synchronous functions. Each receives a frozen context:
`{ date, month, timeZone }`. Return an array for task, focus-session, or goal
data; return a boolean or `{ active: boolean }` for consistency. Return `null`
or `undefined` when a source is unavailable. Missing providers are unavailable
as well. Provider exceptions become `ScoringSourceError`; invalid returned
data throws `ScoringValidationError`. An unavailable component contributes
zero points and appears in `missingData`; scores are not renormalized around
missing sources.

## Formula and defaults

Scores are deterministic for a date, configuration, timezone, and provider
data. Component points are rounded to two decimal places; their sum is the
daily score and percentage, with a maximum of 100.

| Component | Default weight | Formula |
| --- | ---: | --- |
| Tasks | 40 | Completed eligible due tasks / scored due tasks |
| Focus sessions | 30 | Credited completed focus duration / 90-minute target |
| Monthly goals | 20 | Sum of eligible goal completion ratios / configured goal cap |
| Consistency | 10 | Full weight for an active day; otherwise zero |

Every component is capped at its configured weight. Custom weights must be
finite, non-negative, and sum to 100. Defaults and other configuration:

```js
{
  weights: {
    tasks: 40,
    focusSessions: 30,
    monthlyGoals: 20,
    consistency: 10,
  },
  focusTargetMs: 5_400_000,
  maxTasksPerDay: 10,
  maxGoalsPerMonth: 5,
}
```

Pass `config` to `createScoringService` to override these values. `weights`
can be partially overridden, but the merged weights must still total 100.
`focusTargetMs` must be a positive safe integer. Both per-day count caps must
be integers from 1 to 1000.

### Task component

Only tasks whose `dueDate` matches the selected date are considered. A task
earlier-created than or on that date is eligible. A task is complete for that
date when it is currently completed and its `completedAt` calendar date is on
or before the selected date; a later completion does not count for an earlier
score. With no due tasks, the component earns zero points (not a free full
allocation). At most `maxTasksPerDay` tasks are scored, selected by oldest
`createdAt` then ID. Task creation alone earns no points. Duplicate task IDs
are deduplicated; conflicting records for one ID are rejected.

### Focus component

Only completed `focus` sessions whose completion date matches the selected
date count. The engine uses `actualDurationMs`, not configured session length,
and caps total credited time at `focusTargetMs`. Incomplete sessions are
ignored. Duplicate session IDs are counted once; conflicting records for the
same ID are rejected. Starting or pausing a timer is not a scored event.

### Monthly-goal component

Goals whose date interval overlaps the selected month are eligible if they
were created before the selected date and whose start date is not in the
future. Up to `maxGoalsPerMonth` goals are scored, selected by oldest creation
timestamp then ID. Each contributes `min(progress / targetValue, 1)` to a
fixed-cap sum divided by `maxGoalsPerMonth`. With the default cap of five, one
fully completed goal contributes four of the 20 points; unused goal slots
contribute zero. Adding zero-progress goals does not increase the score, and
additional goals beyond the cap cannot contribute. Goal creation on the scored
date is excluded; creation itself earns no points. Repeated snapshots or
updates with unchanged progress do not add points; only the current measurable
ratio is used, never the number of update events. Duplicate goal IDs are
deduplicated; conflicting records are rejected.

For accurate historical scores, a goals provider should return progress
snapshots as of the requested date. The current Goals Engine stores current
progress rather than a progress-change log, so returning its live snapshots
cannot reconstruct past progress exactly. The Task Engine likewise exposes
current task state rather than a completion-history log, so reopened tasks or
tasks completed after the selected date cannot always be reconstructed exactly
from its live records.

### Consistency component

The component awards its full configured weight if the Streak provider reports
that the selected date is active, and zero otherwise. Streak length does not
increase the award. Configure the Streak Engine with the same timezone as the
scoring service (or adapt its provider) so both features agree on calendar-day
boundaries.

## Time zone and validation

`timeZone` accepts a valid IANA timezone and defaults to the browser's resolved
local zone, falling back to `UTC`. It can be injected along with `clock` for
deterministic calculations. Timestamps are interpreted using
`Intl.DateTimeFormat` in that zone, including daylight-saving transitions.
Changing the configured zone changes the calendar date assigned to source
timestamps.

Source providers should return:

- Tasks with `id`, `dueDate` (or `null`), `createdAt`, `completed`, and
  `completedAt` (or `null`).
- Focus sessions with `id`, `phase`, `startedAtWallMs`,
  `completedAtWallMs`, `durationMs`, and `actualDurationMs`. Timer API query
  results should be unwrapped by the adapter; only the `sessions` array is
  returned to the provider contract.
- Goals with `id`, `startDate`, `endDate`, `createdAt`, `targetValue`, and
  `progress`.

IDs, dates, timestamps, completion state, duration bounds, and goal
target/progress values are validated before scoring.

## Score and history methods

- `calculateDailyScore('YYYY-MM-DD')` fetches current source data, calculates
  the score, and persists or replaces that date's score.
- `recalculateDailyScore(date)` is an explicit alias for recalculating that
  date after source data changes.
- `calculateTodayScore()` calculates and persists today's score in the
  configured timezone.
- `getDailyScore(date)` returns the persisted immutable score or `null`;
  `getTodayScore()` queries the persisted score for today without recalculating.
- `getScoreHistory({ startDate?, endDate? }?)` returns persisted immutable
  scores, optionally filtered by an inclusive date range. Supply both dates
  or neither.
- `recalculateScores({ startDate, endDate })` recalculates each inclusive date
  and persists the batch atomically. A batch is limited to 3660 days.
- `getConfig()` returns the immutable normalized configuration.
- `getTimeZone()` returns the configured timezone.

Each score has `date`, `timeZone`, `score`, `maxScore: 100`, `percentage`,
`components`, `missingData`, and the configuration used. Each component has
`points`, `maxPoints`, `available`, and explanatory `details`. The score is a
snapshot: call a recalculation method after relevant source data changes.

## Persistence and errors

Score snapshots use the versioned LocalStorage envelope
`{ schemaVersion: 1, scores: [...] }` under `evolve.scoring.v1` by default.
Corrupt JSON, unsupported schemas, duplicate score dates, or invalid records
throw `ScoringStorageError` and are left untouched. Storage failures also
throw explicitly. Recalculating a date replaces that date's previous score;
other dates are preserved.

- `ScoringValidationError` (`SCORING_VALIDATION_ERROR`) indicates invalid
  configuration, dates, or provider data.
- `ScoringSourceError` (`SCORING_SOURCE_ERROR`) identifies a provider that
  threw; its `source` field names the component.
- `ScoringStorageError` (`SCORING_STORAGE_ERROR`) indicates unavailable,
  corrupt, or failing persistence.

LocalStorage does not coordinate simultaneous writes across tabs. Historical
accuracy is also limited by the history available from injected providers.
Stored daily snapshots accumulate until the application removes them; storage
quota failures are surfaced as `ScoringStorageError` rather than silently
discarding a score.
