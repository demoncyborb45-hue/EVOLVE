import {
  CalculatorCalculationError,
  CalculatorClockError,
  CalculatorValidationError,
} from './calculator-errors.js'
import { CalculatorHistory } from './calculator-history.js'
import { evaluateExpression } from './calculator-parser.js'
import {
  normalizeCalculatorSettings,
  validateCalculatorOptions,
  validateClockTimestamp,
  validateHistoryOptions,
} from './calculator-validation.js'

function trimDecimalZeros(value) {
  if (!value.includes('.')) return value
  return value.replace(/0+$/, '').replace(/\.$/, '')
}

export function formatCalculatorResult(value, precision = 12) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new CalculatorValidationError('Only finite numbers can be formatted.')
  }
  if (!Number.isSafeInteger(precision) || precision < 1 || precision > 21) {
    throw new CalculatorValidationError('precision must be an integer from 1 to 21.')
  }
  if (value === 0 || Object.is(value, -0)) return '0'
  const representation = value.toPrecision(precision)
  const [mantissa, exponent] = representation.split('e')
  const normalizedMantissa = trimDecimalZeros(mantissa)
  return exponent === undefined
    ? normalizedMantissa
    : `${normalizedMantissa}e${Number(exponent)}`
}

function freezeRecord(record) {
  return Object.freeze({ ...record })
}

function freezeSettings(settings) {
  return Object.freeze({ ...settings })
}

export class CalculatorService {
  #clock
  #storage
  #storageKey
  #settings
  #history = null

  constructor(options = {}) {
    const normalized = validateCalculatorOptions(options)
    this.#clock = normalized.clock
    this.#storage = normalized.storage
    this.#storageKey = normalized.storageKey
    this.#settings = normalized.settings
    if (this.#settings.historyLimit > 0) {
      this.#history = this.#createHistory()
      this.#history.trim(this.#settings.historyLimit)
    }
  }

  calculate(expression) {
    let result
    try {
      result = this.evaluate(expression)
    } catch (error) {
      if (!(error instanceof CalculatorCalculationError)) throw error
      return Object.freeze({
        ok: false,
        expression: typeof expression === 'string' ? expression : null,
        error: Object.freeze({ code: error.code, message: error.message }),
      })
    }

    const timestamp = this.#readClock()
    const formattedResult = formatCalculatorResult(
      result,
      this.#settings.precision,
    )
    const record = {
      expression,
      result,
      formattedResult,
      timestamp,
    }
    if (this.#settings.historyLimit > 0) {
      this.#ensureHistory().add(record, this.#settings.historyLimit)
    }
    return Object.freeze({
      ok: true,
      ...record,
    })
  }

  evaluate(expression) {
    return evaluateExpression(expression, this.#settings)
  }

  getHistory(options = {}) {
    const limit = validateHistoryOptions(options, this.#settings.historyLimit)
    if (limit === 0) return Object.freeze([])
    return Object.freeze(
      this.#ensureHistory().list(limit).map(freezeRecord),
    )
  }

  clearHistory() {
    this.#ensureHistory().clear()
    return Object.freeze({ cleared: true })
  }

  getSettings() {
    return freezeSettings(this.#settings)
  }

  updateSettings(settings = {}) {
    if (settings === null || typeof settings !== 'object' || Array.isArray(settings)) {
      throw new CalculatorValidationError('Settings update must be an object.')
    }
    const nextSettings = normalizeCalculatorSettings({
      ...this.#settings,
      ...settings,
    })
    let nextHistory = this.#history
    if (nextSettings.historyLimit > 0) {
      if (nextHistory === null) {
        nextHistory = this.#createHistory()
        nextHistory.load()
      }
      if (nextSettings.historyLimit < this.#settings.historyLimit) {
        nextHistory.trim(nextSettings.historyLimit)
      }
    }
    this.#settings = nextSettings
    this.#history = nextHistory
    return this.getSettings()
  }

  #createHistory() {
    return new CalculatorHistory({
      storage: this.#storage,
      key: this.#storageKey,
    })
  }

  #ensureHistory() {
    if (this.#history === null) {
      this.#history = this.#createHistory()
    }
    return this.#history
  }

  #readClock() {
    let timestamp
    try {
      timestamp = this.#clock()
      return validateClockTimestamp(timestamp)
    } catch (error) {
      throw new CalculatorClockError(
        'Unable to read a valid timestamp from the calculator clock.',
        { cause: error },
      )
    }
  }
}

export function createCalculatorService(options = {}) {
  return new CalculatorService(options)
}
