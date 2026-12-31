export class TaskError extends Error {
  constructor(message, code, options) {
    super(message, options)
    this.name = new.target.name
    this.code = code
  }
}

export class TaskValidationError extends TaskError {
  constructor(message, options) {
    super(message, 'TASK_VALIDATION_ERROR', options)
  }
}

export class TaskIdentifierError extends TaskError {
  constructor(message, options) {
    super(message, 'TASK_IDENTIFIER_ERROR', options)
  }
}

export class TaskNotFoundError extends TaskError {
  constructor(id) {
    super(`Task "${id}" was not found.`, 'TASK_NOT_FOUND')
    this.taskId = id
  }
}

export class TaskStorageError extends TaskError {
  constructor(message, options) {
    super(message, 'TASK_STORAGE_ERROR', options)
  }
}

export class TaskServiceDisposedError extends TaskError {
  constructor() {
    super('This task service has been disposed.', 'TASK_SERVICE_DISPOSED')
  }
}
