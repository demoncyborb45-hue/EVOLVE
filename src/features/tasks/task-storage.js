import { TaskStorageError, TaskValidationError } from './task-errors.js'
import { validateTaskCollection } from './task-validation.js'

export const TASKS_STORAGE_KEY = 'evolve.tasks.v1'
export const TASKS_SCHEMA_VERSION = 1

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

  constructor({ storage, key = TASKS_STORAGE_KEY } = {}) {
    if (typeof key !== 'string' || !key.trim()) {
      throw new TaskStorageError('Task storage key must be a non-empty string.')
    }
    this.#storage = resolveStorage(storage)
    this.#key = key
  }

  load() {
    let serialized
    try {
      serialized = this.#storage.getItem(this.#key)
    } catch (error) {
      throw new TaskStorageError('Unable to read saved tasks.', { cause: error })
    }

    if (serialized === null) {
      return []
    }

    let envelope
    try {
      envelope = JSON.parse(serialized)
    } catch (error) {
      throw new TaskStorageError(
        'Saved tasks contain invalid JSON and were left untouched.',
        { cause: error },
      )
    }

    if (
      envelope === null ||
      typeof envelope !== 'object' ||
      Array.isArray(envelope) ||
      envelope.schemaVersion !== TASKS_SCHEMA_VERSION ||
      !Array.isArray(envelope.tasks) ||
      Object.keys(envelope).length !== 2 ||
      !Object.hasOwn(envelope, 'schemaVersion') ||
      !Object.hasOwn(envelope, 'tasks')
    ) {
      throw new TaskStorageError(
        'Saved tasks have an unsupported or invalid format and were left untouched.',
      )
    }

    try {
      validateTaskCollection(envelope.tasks)
    } catch (error) {
      if (!(error instanceof TaskValidationError)) {
        throw error
      }
      throw new TaskStorageError(
        'Saved tasks contain invalid records and were left untouched.',
        { cause: error },
      )
    }

    return envelope.tasks.map((task) => ({ ...task }))
  }

  save(tasks) {
    try {
      validateTaskCollection(tasks)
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
      })
      this.#storage.setItem(this.#key, serialized)
    } catch (error) {
      throw new TaskStorageError('Unable to save tasks.', { cause: error })
    }
  }
}
