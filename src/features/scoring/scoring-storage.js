import { ScoringStorageError, ScoringValidationError } from './scoring-errors.js'
import {
  SCORING_SCHEMA_VERSION,
  SCORING_STORAGE_KEY,
  validateScoreRecord,
} from './scoring-validation.js'

function resolveStorage(storage) {
  if (storage !== undefined) {
    if (
      storage === null ||
      typeof storage.getItem !== 'function' ||
      typeof storage.setItem !== 'function'
    ) {
      throw new ScoringStorageError('A compatible storage object is required.')
    }
    return storage
  }

  try {
    if (globalThis.localStorage) {
      return globalThis.localStorage
    }
  } catch (error) {
    throw new ScoringStorageError('Browser storage is unavailable.', { cause: error })
  }

  throw new ScoringStorageError('Browser storage is unavailable.')
}

function validateScoreCollection(scores) {
  if (!Array.isArray(scores)) {
    throw new ScoringValidationError('Stored score history must be an array.')
  }
  const dates = new Set()
  for (const score of scores) {
    validateScoreRecord(score)
    if (dates.has(score.date)) {
      throw new ScoringValidationError(`Stored score for "${score.date}" is duplicated.`)
    }
    dates.add(score.date)
  }
  return scores
}

export class ScoringStorage {
  #storage
  #key

  constructor({ storage, key = SCORING_STORAGE_KEY } = {}) {
    if (typeof key !== 'string' || !key.trim()) {
      throw new ScoringStorageError('Scoring storage key must be a non-empty string.')
    }
    this.#storage = resolveStorage(storage)
    this.#key = key
  }

  load() {
    let serialized
    try {
      serialized = this.#storage.getItem(this.#key)
    } catch (error) {
      throw new ScoringStorageError('Unable to read saved score history.', {
        cause: error,
      })
    }
    if (serialized === null) {
      return []
    }

    let envelope
    try {
      envelope = JSON.parse(serialized)
    } catch (error) {
      throw new ScoringStorageError(
        'Saved score history contains invalid JSON and was left untouched.',
        { cause: error },
      )
    }
    if (
      envelope === null ||
      typeof envelope !== 'object' ||
      Array.isArray(envelope) ||
      envelope.schemaVersion !== SCORING_SCHEMA_VERSION ||
      !Array.isArray(envelope.scores) ||
      Object.keys(envelope).length !== 2 ||
      !Object.hasOwn(envelope, 'schemaVersion') ||
      !Object.hasOwn(envelope, 'scores')
    ) {
      throw new ScoringStorageError(
        'Saved score history has an unsupported or invalid format and was left untouched.',
      )
    }

    try {
      validateScoreCollection(envelope.scores)
    } catch (error) {
      if (!(error instanceof ScoringValidationError)) {
        throw error
      }
      throw new ScoringStorageError(
        'Saved score history contains invalid records and was left untouched.',
        { cause: error },
      )
    }

    return envelope.scores.map((score) => ({
      ...score,
      components: Object.fromEntries(
        Object.entries(score.components).map(([name, value]) => [
          name,
          { ...value, details: { ...value.details } },
        ]),
      ),
      missingData: [...score.missingData],
      config: {
        ...score.config,
        weights: { ...score.config.weights },
      },
    }))
  }

  save(scores) {
    try {
      validateScoreCollection(scores)
    } catch (error) {
      if (!(error instanceof ScoringValidationError)) {
        throw error
      }
      throw new ScoringStorageError('Refusing to save invalid score history.', {
        cause: error,
      })
    }

    try {
      this.#storage.setItem(
        this.#key,
        JSON.stringify({
          schemaVersion: SCORING_SCHEMA_VERSION,
          scores,
        }),
      )
    } catch (error) {
      throw new ScoringStorageError('Unable to save score history.', {
        cause: error,
      })
    }
  }
}
