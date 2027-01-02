import { TaskStorageError, TaskValidationError } from './task-errors.js'
import {
  validateTaskActivityEvents,
  validateTaskCollection,
} from './task-validation.js'

export const TASKS_STORAGE_KEY = 'evolve.tasks.v2'
export const LEGACY_TASKS_STORAGE_KEY = 'evolve.tasks.v1'
export const TASKS_SCHEMA_VERSION = 2

function resolveStorage(storage) {
  if (storage !== undefined) {
    if (
      storage === null ||
      typeof storage.getItem !== 'function' ||
      typeof storage.setItem !== 'function'
    ) {
      throw new TaskStorageError('A compatible storage object is required.')
    }
    return storage
  }

  try {
    if (globalThis.localStorage) {
      return globalThis.localStorage
    }
  } catch (error) {
    throw new TaskStorageError('Browser storage is unavailable.', { cause: error })
  }

  throw new TaskStorageError('Browser storage is unavailable.')
}

export class TaskStorage {
  #storage
  #key
  #legacyKey

  constructor({ storage, key } = {}) {
    const useDefaultKey = key === undefined
    key ??= TASKS_STORAGE_KEY
    if (typeof key !== 'string' || !key.trim()) {
      throw new TaskStorageError('Task storage key must be a non-empty string.')
    }
    this.#storage = resolveStorage(storage)
    this.#key = key
    this.#legacyKey = useDefaultKey ? LEGACY_TASKS_STORAGE_KEY : null
  }

  load() {
    const serialized = this.#read(this.#key, 'saved tasks')
    if (serialized !== null) {
      return this.#parseAndMigrate(serialized, this.#key)
    }

    if (this.#legacyKey) {
      const legacySerialized = this.#read(this.#legacyKey, 'saved tasks')
      if (legacySerialized !== null) {
        return this.#parseAndMigrate(legacySerialized, this.#legacyKey)
      }
    }

    return { tasks: [], activityEvents: [] }
  }

  save(tasks, activityEvents = []) {
    try {
      validateTaskCollection(tasks)
      validateTaskActivityEvents(activityEvents)
    } catch (error) {
      if (!(error instanceof TaskValidationError)) {
        throw error
      }
      throw new TaskStorageError('Refusing to save invalid task data.', { cause: error })
    }

    let serialized
    try {
      serialized = JSON.stringify({
        schemaVersion: TASKS_SCHEMA_VERSION,
        tasks,
        activityEvents,
      })
      this.#storage.setItem(this.#key, serialized)
    } catch (error) {
      throw new TaskStorageError('Unable to save tasks.', { cause: error })
    }
  }

  #read(key, label) {
    try {
      return this.#storage.getItem(key)
    } catch (error) {
      throw new TaskStorageError(`Unable to read ${label}.`, { cause: error })
    }
  }

  #parseAndMigrate(serialized, sourceKey) {
    let envelope
    try {
      envelope = JSON.parse(serialized)
    } catch (error) {
      throw new TaskStorageError(
        'Saved tasks contain invalid JSON and were left untouched.',
        { cause: error },
      )
    }

    const isRecord =
      envelope !== null &&
      typeof envelope === 'object' &&
      !Array.isArray(envelope)
    const isVersionOne =
      isRecord &&
      envelope.schemaVersion === 1 &&
      Array.isArray(envelope.tasks) &&
      Object.keys(envelope).length === 2 &&
      Object.hasOwn(envelope, 'schemaVersion') &&
      Object.hasOwn(envelope, 'tasks')
    const isVersionTwo =
      isRecord &&
      envelope.schemaVersion === TASKS_SCHEMA_VERSION &&
      Array.isArray(envelope.tasks) &&
      Array.isArray(envelope.activityEvents) &&
      Object.keys(envelope).length === 3 &&
      Object.hasOwn(envelope, 'schemaVersion') &&
      Object.hasOwn(envelope, 'tasks') &&
      Object.hasOwn(envelope, 'activityEvents')

    if (!isVersionOne && !isVersionTwo) {
      throw new TaskStorageError(
        'Saved tasks have an unsupported or invalid format and were left untouched.',
      )
    }

    try {
      validateTaskCollection(envelope.tasks)
      const activityEvents = isVersionTwo ? envelope.activityEvents : []
      validateTaskActivityEvents(activityEvents)

      if (isVersionOne) {
        const tasks = envelope.tasks.map((task) => ({ ...task }))
        this.save(tasks, [])
        return { tasks, activityEvents: [] }
      }

      return {
        tasks: envelope.tasks.map((task) => ({ ...task })),
        activityEvents: envelope.activityEvents.map((event) => ({ ...event })),
      }
    } catch (error) {
      if (error instanceof TaskStorageError) {
        throw error
      }
      if (!(error instanceof TaskValidationError)) {
        throw error
      }
      throw new TaskStorageError(
        `Saved tasks in "${sourceKey}" contain invalid records and were left untouched.`,
        { cause: error },
      )
    }
  }
}
