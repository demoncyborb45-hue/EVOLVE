import { StreakValidationError } from './streak-errors.js'
import {
  calendarDaysInMonth,
  validateCalendarDate,
} from './streak-validation.js'

export function dateToDayNumber(date) {
  validateCalendarDate(date)
  const [year, month, day] = date.split('-').map(Number)
  const completedYears = year - 1
  let dayOfYear = day - 1

  for (let monthNumber = 1; monthNumber < month; monthNumber += 1) {
    dayOfYear += calendarDaysInMonth(year, monthNumber)
  }

  return (
    completedYears * 365 +
    Math.floor(completedYears / 4) -
    Math.floor(completedYears / 100) +
    Math.floor(completedYears / 400) +
    dayOfYear
  )
}

export function calculateStreakSummary(activeDates, todayDate) {
  if (!Array.isArray(activeDates)) {
    throw new StreakValidationError('activeDates must be an array of YYYY-MM-DD dates.')
  }
  validateCalendarDate(todayDate, 'todayDate')

  const dates = [...new Set(activeDates.map((date) => validateCalendarDate(date)))]
    .sort()
  const activeDayNumbers = new Set(dates.map(dateToDayNumber))
  const todayNumber = dateToDayNumber(todayDate)
  const todayActive = activeDayNumbers.has(todayNumber)
  const yesterdayActive = activeDayNumbers.has(todayNumber - 1)

  let currentStreak = 0
  if (todayActive || yesterdayActive) {
    let dayNumber = todayActive ? todayNumber : todayNumber - 1
    while (activeDayNumbers.has(dayNumber)) {
      currentStreak += 1
      dayNumber -= 1
    }
  }

  const streakHistory = []
  let segmentStart = null
  let segmentEnd = null
  let segmentLength = 0
  let previousNumber = null

  for (let index = 0; index < dates.length; index += 1) {
    const date = dates[index]
    const dayNumber = dateToDayNumber(date)
    if (previousNumber !== null && dayNumber !== previousNumber + 1) {
      streakHistory.push({
        startDate: segmentStart,
        endDate: segmentEnd,
        length: segmentLength,
      })
      segmentStart = null
      segmentLength = 0
    }
    if (segmentStart === null) {
      segmentStart = date
    }
    segmentEnd = date
    segmentLength += 1
    previousNumber = dayNumber
  }
  if (segmentStart !== null) {
    streakHistory.push({
      startDate: segmentStart,
      endDate: segmentEnd,
      length: segmentLength,
    })
  }

  let previousActiveDay = null
  for (const date of dates) {
    if (date < todayDate) {
      previousActiveDay = date
    } else {
      break
    }
  }

  return {
    todayDate,
    todayActive,
    yesterdayActive,
    currentStreak,
    longestStreak: streakHistory.reduce(
      (longest, streak) => Math.max(longest, streak.length),
      0,
    ),
    totalActiveDays: dates.length,
    previousActiveDay,
    streakHistory,
  }
}
