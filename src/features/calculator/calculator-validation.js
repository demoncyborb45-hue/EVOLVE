import {
  CalculatorCalculationError,
  CalculatorValidationError,
} from './calculator-errors.js'

export const CALCULATOR_STORAGE_KEY = 'evolve.calculator.history.v1'
export const CALCULATOR_SCHEMA_VERSION = 1
export const MAX_HISTORY_LIMIT = 1000
export const MAX_EXPRESSION_LENGTH = 4096
export const MAX_NESTING_DEPTH = 128
export const MAX_FACTORIAL = 170
export const DEFAULT_CALCULATOR_SETTINGS = Object.freeze({
  angleMode: 'radians',
  precision: 12,
  historyLimit: 100,
  maxExpressionLength: 256,
  maxNestingDepth: 32,
  maxExponentMagnitude: 10_000,
})

const settingKeys = new Set(Object.keys(DEFAULT_CALCULATOR_SETTINGS))
const serviceOptionKeys = new Set(['storage', 'storageKey', 'clock', 'config'])
const historyOptionKeys = new Set(['limit'])
const errorExpression = (message, code) =>
  new CalculatorCalculationError(message, code)

export function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function assertOnlyKeys(value, allowed, label, ErrorType = CalculatorValidationError) {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) {
      throw new ErrorType(`${label} contains an unsupported field: "${key}".`)
    }
  }
}

export function validateCalculatorOptions(options) {
  if (!isRecord(options)) {
    throw new CalculatorValidationError('Calculator service options must be an object.')
  }
  assertOnlyKeys(options, serviceOptionKeys, 'Calculator service options')
  if (options.clock !== undefined && typeof options.clock !== 'function') {
    throw new CalculatorValidationError('clock must be a function returning a timestamp.')
  }
  if (options.storageKey !== undefined) {
    validateStorageKey(options.storageKey)
  }
  return {
    storage: options.storage,
    storageKey: options.storageKey ?? CALCULATOR_STORAGE_KEY,
    clock: options.clock ?? (() => Date.now()),
    settings: normalizeCalculatorSettings(options.config),
  }
}

export function validateStorageKey(key) {
  if (typeof key !== 'string' || !key.trim() || key.length > 256) {
    throw new CalculatorValidationError(
      'storageKey must be a non-empty string of at most 256 characters.',
    )
  }
  return key
}

export function normalizeCalculatorSettings(settings = {}) {
  if (!isRecord(settings)) {
    throw new CalculatorValidationError('Calculator settings must be an object.')
  }
  assertOnlyKeys(settings, settingKeys, 'Calculator settings')
  const normalized = { ...DEFAULT_CALCULATOR_SETTINGS, ...settings }
  if (!['radians', 'degrees'].includes(normalized.angleMode)) {
    throw new CalculatorValidationError('angleMode must be "radians" or "degrees".')
  }
  if (
    !Number.isSafeInteger(normalized.precision) ||
    normalized.precision < 1 ||
    normalized.precision > 21
  ) {
    throw new CalculatorValidationError('precision must be an integer from 1 to 21.')
  }
  if (
    !Number.isSafeInteger(normalized.historyLimit) ||
    normalized.historyLimit < 0 ||
    normalized.historyLimit > MAX_HISTORY_LIMIT
  ) {
    throw new CalculatorValidationError(
      `historyLimit must be an integer from 0 to ${MAX_HISTORY_LIMIT}.`,
    )
  }
  if (
    !Number.isSafeInteger(normalized.maxExpressionLength) ||
    normalized.maxExpressionLength < 1 ||
    normalized.maxExpressionLength > MAX_EXPRESSION_LENGTH
  ) {
    throw new CalculatorValidationError(
      `maxExpressionLength must be an integer from 1 to ${MAX_EXPRESSION_LENGTH}.`,
    )
  }
  if (
    !Number.isSafeInteger(normalized.maxNestingDepth) ||
    normalized.maxNestingDepth < 1 ||
    normalized.maxNestingDepth > MAX_NESTING_DEPTH
  ) {
    throw new CalculatorValidationError(
      `maxNestingDepth must be an integer from 1 to ${MAX_NESTING_DEPTH}.`,
    )
  }
  if (
    !Number.isSafeInteger(normalized.maxExponentMagnitude) ||
    normalized.maxExponentMagnitude < 1 ||
    normalized.maxExponentMagnitude > 1_000_000
  ) {
    throw new CalculatorValidationError(
      'maxExponentMagnitude must be an integer from 1 to 1000000.',
    )
  }
  return Object.freeze(normalized)
}

export function validateExpression(expression, settings) {
  if (typeof expression !== 'string') {
    throw errorExpression(
      'Expression must be a string.',
      'CALCULATOR_INVALID_EXPRESSION',
    )
  }
  if (!expression.trim()) {
    throw errorExpression('Expression cannot be empty.', 'CALCULATOR_SYNTAX_ERROR')
  }
  if (expression.length > settings.maxExpressionLength) {
    throw errorExpression(
      `Expression exceeds the ${settings.maxExpressionLength} character limit.`,
      'CALCULATOR_EXPRESSION_TOO_LONG',
    )
  }
  return expression
}

export function validateClockTimestamp(timestamp) {
  if (
    !Number.isSafeInteger(timestamp) ||
    timestamp < 0 ||
    timestamp > 253402300799999
  ) {
    throw new CalculatorValidationError(
      'clock must return a valid non-negative Unix millisecond timestamp.',
    )
  }
  return timestamp
}

export function validateHistoryOptions(options = {}, historyLimit = MAX_HISTORY_LIMIT) {
  if (!isRecord(options)) {
    throw new CalculatorValidationError('History options must be an object.')
  }
  assertOnlyKeys(options, historyOptionKeys, 'History options')
  const limit = options.limit === undefined
    ? (historyLimit === 0 ? 1 : historyLimit)
    : options.limit
  if (
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > MAX_HISTORY_LIMIT
  ) {
    throw new CalculatorValidationError(
      `History limit must be an integer from 1 to ${MAX_HISTORY_LIMIT}.`,
    )
  }
  return Math.min(limit, historyLimit)
}

export function validateHistoryRecord(record) {
  if (!isRecord(record)) {
    throw new CalculatorValidationError('History record must be an object.')
  }
  assertOnlyKeys(
    record,
    new Set(['expression', 'result', 'formattedResult', 'timestamp']),
    'History record',
  )
  if (
    typeof record.expression !== 'string' ||
    !record.expression.trim() ||
    record.expression.length > MAX_EXPRESSION_LENGTH
  ) {
    throw new CalculatorValidationError('History expression is invalid.')
  }
  if (typeof record.result !== 'number' || !Number.isFinite(record.result)) {
    throw new CalculatorValidationError('History result must be a finite number.')
  }
  if (
    typeof record.formattedResult !== 'string' ||
    !record.formattedResult ||
    record.formattedResult.length > 128
  ) {
    throw new CalculatorValidationError('History formattedResult is invalid.')
  }
  if (
    !Number.isSafeInteger(record.timestamp) ||
    record.timestamp < 0 ||
    record.timestamp > 253402300799999
  ) {
    throw new CalculatorValidationError('History timestamp is invalid.')
  }
  return record
}

export function validateHistoryCollection(records) {
  if (!Array.isArray(records)) {
    throw new CalculatorValidationError('History records must be an array.')
  }
  if (records.length > MAX_HISTORY_LIMIT) {
    throw new CalculatorValidationError(
      `History cannot contain more than ${MAX_HISTORY_LIMIT} records.`,
    )
  }
  for (const record of records) validateHistoryRecord(record)
  return records
}
