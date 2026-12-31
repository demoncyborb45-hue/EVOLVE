import {
  CalculatorStorageError,
  CalculatorValidationError,
} from './calculator-errors.js'
import {
  CALCULATOR_SCHEMA_VERSION,
  MAX_HISTORY_LIMIT,
  validateHistoryCollection,
  validateHistoryRecord,
  validateStorageKey,
} from './calculator-validation.js'

function resolveStorage(storage) {
  if (storage !== undefined) {
    if (
      storage === null ||
      typeof storage.getItem !== 'function' ||
      typeof storage.setItem !== 'function'
    ) {
      throw new CalculatorStorageError('A compatible storage object is required.')
    }
    return storage
  }
  try {
    if (globalThis.localStorage) return globalThis.localStorage
  } catch (error) {
    throw new CalculatorStorageError('Browser storage is unavailable.', {
      cause: error,
    })
  }
  throw new CalculatorStorageError('Browser storage is unavailable.')
}

function cloneRecords(records) {
  return records.map((record) => ({ ...record }))
}

export class CalculatorHistory {
  #storage
  #key

  constructor({ storage, key } = {}) {
    this.#storage = resolveStorage(storage)
    this.#key = validateStorageKey(key)
  }

  load() {
    let serialized
    try {
      serialized = this.#storage.getItem(this.#key)
    } catch (error) {
      throw new CalculatorStorageError('Unable to read calculation history.', {
        cause: error,
      })
    }
    if (serialized === null) return []

    let envelope
    try {
      envelope = JSON.parse(serialized)
    } catch (error) {
      throw new CalculatorStorageError(
        'Calculation history contains invalid JSON and was left untouched.',
        { cause: error },
      )
    }
    if (
      envelope === null ||
      typeof envelope !== 'object' ||
      Array.isArray(envelope) ||
      envelope.schemaVersion !== CALCULATOR_SCHEMA_VERSION ||
      !Array.isArray(envelope.records) ||
      Object.keys(envelope).length !== 2 ||
      !Object.hasOwn(envelope, 'schemaVersion') ||
      !Object.hasOwn(envelope, 'records')
    ) {
      throw new CalculatorStorageError(
        'Calculation history has an unsupported or invalid format and was left untouched.',
      )
    }

    try {
      validateHistoryCollection(envelope.records)
    } catch (error) {
      if (!(error instanceof CalculatorValidationError)) throw error
      throw new CalculatorStorageError(
        'Calculation history contains invalid records and was left untouched.',
        { cause: error },
      )
    }
    return cloneRecords(envelope.records)
  }

  add(record, limit) {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_HISTORY_LIMIT) {
      throw new CalculatorStorageError('History write limit is invalid.')
    }
    try {
      validateHistoryRecord(record)
    } catch (error) {
      if (!(error instanceof CalculatorValidationError)) throw error
      throw new CalculatorStorageError('Refusing to save an invalid calculation.', {
        cause: error,
      })
    }
    const records = [...this.load(), { ...record }].slice(-limit)
    this.save(records)
    return cloneRecords(records)
  }

  list(limit) {
    if (!Number.isSafeInteger(limit) || limit < 0 || limit > MAX_HISTORY_LIMIT) {
      throw new CalculatorStorageError('History query limit is invalid.')
    }
    if (limit === 0) return []
    return this.load().slice(-limit).reverse()
  }

  clear() {
    this.load()
    this.save([])
  }

  trim(limit) {
    if (!Number.isSafeInteger(limit) || limit < 0 || limit > MAX_HISTORY_LIMIT) {
      throw new CalculatorStorageError('History trim limit is invalid.')
    }
    const loaded = this.load()
    const records = limit === 0 ? [] : loaded.slice(-limit)
    if (records.length !== loaded.length) this.save(records)
    return cloneRecords(records)
  }

  save(records) {
    try {
      validateHistoryCollection(records)
    } catch (error) {
      if (!(error instanceof CalculatorValidationError)) throw error
      throw new CalculatorStorageError('Refusing to save invalid calculation history.', {
        cause: error,
      })
    }
    try {
      this.#storage.setItem(
        this.#key,
        JSON.stringify({
          schemaVersion: CALCULATOR_SCHEMA_VERSION,
          records,
        }),
      )
    } catch (error) {
      throw new CalculatorStorageError('Unable to save calculation history.', {
        cause: error,
      })
    }
  }
}
