# Analytics Calculations Engine API

The analytics feature is synchronous, DOM-independent, and does not import or
mutate the Task, Timer, Goals, Streak, or Scoring engines. It aggregates
provider snapshots and returns immutable results; it does not persist a second
copy of source data.

```js
import { createAnalyticsService } from './features/analytics/index.js'

const analytics = createAnalyticsService({
  timeZone: streaks.getTimeZone(),
  sourceProviders: {
    tasks: () => taskService.getTasks(),
    focusSessions: () => {
      const result = timerService.getCompletedFocusSessions({ limit: 500 })
      if (!result.ok) throw result.error
      return { sessions: result.sessions, historyComplete: false }
    },
    goals: () => goalService.getGoals({ includeArchived: true }),
    streak: ({ startDate, endDate }) => ({
      timeZone: streaks.getTimeZone(),
      summary: streaks.getStreakSummary(),
      activities: streaks.getActivityHistory({ startDate, endDate }),
    }),
    scores: ({ startDate, endDate }) =>
      scoringService.getScoreHistory({ startDate, endDate }),
  },
})

const dashboard = analytics.getAnalytics({ period: 'last7Days' })
const focusSeries = analytics.getTimeSeries({
  metric: 'focusTimeMs',
  period: 'last30Days',
  interval: 'day',
})
```

## Construction and provider contracts

`createAnalyticsService(options)` accepts:

- `sourceProviders`: optional synchronous functions named `tasks`,
  `focusSessions`, `goals`, `streak`, and `scores`.
- `clock`: function returning the current Unix millisecond timestamp.
- `timeZone`: valid IANA timezone; defaults to the browser's resolved timezone,
  falling back to `UTC`.
- `focusTargetMsPerDay`: positive safe integer; defaults to 90 minutes.

Each provider receives a frozen context:
`{ startDate, endDate, asOfDate, timeZone }`. Providers should return the
records needed for the full requested range. Return `null` or `undefined` when
the source is unavailable; return an empty array/object when it is available
but has no records. A thrown provider error becomes `AnalyticsSourceError`
with the source name. Invalid results throw `AnalyticsValidationError`.

Providers may return arrays for simple integration or envelopes when metadata
is needed:

- Tasks: task array, or `{ tasks, snapshotDate?, historyComplete? }`.
  `snapshotDate` declares the calendar date represented by the task states.
  For historical comparisons, optionally include
  `snapshots: [{ snapshotDate, tasks }]`; the service uses only an exact
  period-end match.
  `historyComplete` defaults to `false`, because the Task Engine stores only
  current task state and deleted tasks are not queryable.
- Focus sessions: session array, or `{ sessions, historyComplete? }`. Only
  completed `focus` sessions contribute time. The Timer API query returns at
  most 500 sessions; set `historyComplete` only when the adapter can establish
  that the requested history is complete.
- Goals: goal array, or
  `{ goals, snapshotDate?, progressEvents?, historyComplete? }`.
  Historical state can be supplied as
  `snapshots: [{ snapshotDate, goals }]`; again, only an exact period-end
  snapshot is used.
  `progressEvents` entries require `{ id, goalId, timestamp, previousProgress,
  progress, targetValue }`; each event must have a stable unique ID. Without
  this event history, monthly progress trends are unavailable rather than
  inferred from current goal values.
- Streak: `{ summary, activities }` or `{ summary, activeDays }`, optionally
  with `timeZone` and `historyComplete`. `summary` requires
  `currentStreak`, `longestStreak`, and `totalActiveDays`. Activities require a
  `date` or a `timestamp`; the Streak Engine's activity history already
  includes both. The supplied streak timezone, when present, must match.
- Scores: score array, or `{ scores, historyComplete? }`. Score dates must be
  in the analytics timezone; mismatched score timezones are rejected rather
  than silently combined. Scoring Engine records include `missingData`; those
  fields are surfaced as complete, partial, or unknown score quality. Minimal
  score records without `missingData` are marked unknown, not assumed complete.

Source records are validated and copied into normalized internal records.
Duplicate stable IDs with identical analytics-relevant fields count once;
conflicting duplicates are rejected. Input records and provider arrays are
never changed.

## Periods and calendar rules

Methods accept a period preset string or a custom inclusive range:
`{ startDate: 'YYYY-MM-DD', endDate: 'YYYY-MM-DD' }`. Custom ranges cannot end
in the future and are limited to 3660 calendar days.

| Period | Inclusive boundaries |
| --- | --- |
| `today` | Today in the configured timezone |
| `yesterday` | The preceding local calendar date |
| `last7Days` | Today and the preceding six dates |
| `last30Days` | Today and the preceding 29 dates |
| `currentWeek` | Monday through today (week-to-date) |
| `previousWeek` | The complete Monday-Sunday week immediately before this week |
| `currentMonth` | First of this month through today (month-to-date) |
| `previousMonth` | The complete preceding calendar month |

Week boundaries use Monday. Date arithmetic operates on calendar dates, not
fixed 24-hour durations, so daylight-saving changes do not shift day or week
boundaries. Timestamps are converted with `Intl.DateTimeFormat` using the
configured timezone. Date-only task and goal fields remain calendar dates.
Use the same timezone for Analytics, Streak, and Scoring services.

## Public methods

- `getAnalytics({ period? })` calculates productivity, tasks, focus, goals,
  and streak results while reading each configured provider once.
- `getProductivityOverview({ period? })`
- `getTaskAnalytics({ period? })`
- `getFocusAnalytics({ period? })`
- `getGoalAnalytics({ period? })`
- `getStreakAnalytics({ period? })`
- `comparePeriods({ current, previous })` compares any two supported periods.
  Each provider is read once for the combined date range.
- `getTimeSeries({ metric, period?, interval? })` returns chart points.
  Metrics: `score`, `tasksCompleted`, `focusTimeMs`, `goalProgressDelta`,
  `activeDays`, and `focusTargetAchievement`. Intervals are `day`, `week`, or
  `month`; the default is `day`.
- `getTimeZone()` and `getFocusTargetMsPerDay()` expose normalized settings.

Results include each period's `type`, inclusive `startDate`/`endDate`, `days`,
and `asOfDate`. Missing providers produce `available: false` and `null`
measurements. An available empty source produces valid zero totals and a
`hasData: false` flag where applicable; absent score dates remain `null` in
score chart series instead of being fabricated as zero scores.

### Productivity overview

`productivity` contains `totalScore` (sum of stored daily scores),
`averageScore` (mean of scored dates only), `highestScoringDay`,
`lowestScoringDay`, sorted `dailyScores`, and `scoreChanges`. Each score
change includes the two recorded dates, their calendar-day distance, and the
score delta. Missing score dates do not become zeroes. `completeScoreCount`,
`partialScoreCount`, `unknownScoreCount`, `missingComponents`, and each
daily score's `completeness` flag expose missing component data in persisted
Scoring Engine records; their stored score values remain visible and are not
silently discarded.

### Task analytics

Task totals, pending/completed counts, overdue count, completion percentage,
and priority distribution require a task snapshot whose `snapshotDate` equals
the requested period end. The default snapshot date for an array is today.
Totals describe retained, non-archived tasks created by that period end.
Overdue means an incomplete task whose due date is strictly before the period
end. Empty known datasets have a zero completion percentage.

Daily and weekly completion trends count retained completed-task records by
their `completedAt` local date. Their `historyComplete` value defaults to
false: reopening clears the Task Engine completion timestamp, and deletion
removes the task, so these trends are only the completion records still
available from the provider. Archived records are excluded; deleted records
cannot be recovered by Analytics.

### Focus analytics

Focus totals use `actualDurationMs` from completed focus sessions only.
Results include completed session count, average duration, daily/weekly/monthly
totals, most productive day (earliest day wins ties), and
`focusTargetAchievementPercentage`, capped at 100. The target denominator is
`focusTargetMsPerDay × calendar days in the selected period`.

### Goal analytics

Goal counts and overall progress require a goal snapshot whose `snapshotDate`
matches the period end. Active goals are non-archived goals whose inclusive
date interval includes that end date. Completed and in-progress counts are
calculated within that active set. Overall progress is the unweighted mean of
their capped completion ratios; no active goals yields a known zero.

`completionHistory` uses completion timestamps still present on completed
goal records, including archived goals retained by the provider. This preserves
recorded completions without including archived goals in active counts.
`monthlyProgressTrend` reports the summed net change in goal
completion ratios (percentage points) from deduplicated progress events.
When progress events are not supplied, this trend returns
`available: false`—the engine does not infer changes from current progress.

### Streak analytics

Current, longest, and total active-day counts are passed through from the
Streak Engine's summary. Period active-day count and percentage use distinct
active calendar dates; `calendarHistory` includes every date in the range with
an `active` boolean.

### Period comparisons and time series

`comparePeriods` returns `currentPeriod`, `previousPeriod`, and metrics for
productivity total/average, task completion percentage, completed focus time,
goal progress percentage, and active-day percentage. A metric is unavailable
if either side lacks a trustworthy value. `percentageChange` is `null` when
the previous value is zero; `delta` remains available when both values are.
`scoreQuality` reports complete, partial, and unknown score counts for each
side of the comparison. The combined range is limited to 3660 calendar days.

Time-series points include `key`, clipped inclusive `startDate`/`endDate`, and
`value`. Score buckets contain the mean of recorded scores and `scoreCount`;
unscored buckets use `value: null`. Count and duration metrics use zero for an
available bucket with no events. Score buckets also report the count of
partial/unknown scores; event-series include their provider's
`historyComplete` flag when available. Goal progress deltas are
percentage-point changes, not cross-goal units.

## Historical limitations and data integrity

The Task Engine does not retain deleted tasks or completion/reopen event
history. The Goals Engine retains current progress and clears completion data
when a goal is reopened; it does not retain progress-change events. Therefore
the service marks task/goal state metrics unavailable when their snapshot is
not for the requested period end, and goal progress trends unavailable when
no progress event log is provided. It does not reconstruct unsupported
history.

The Timer API exposes a bounded completed-session query (up to 500 records);
an adapter must disclose whether it returned complete history. Streak activity
records and persisted scoring snapshots provide their own historical dates;
missing score snapshots remain missing. Analytics itself has no storage,
network calls, DOM access, or event subscriptions.

- `AnalyticsValidationError` (`ANALYTICS_VALIDATION_ERROR`) indicates invalid
  options, dates, or source records.
- `AnalyticsSourceError` (`ANALYTICS_SOURCE_ERROR`) indicates a provider
  failure and includes its `source` field.
