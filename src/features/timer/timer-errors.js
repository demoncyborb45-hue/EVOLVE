export class TimerConfigurationError extends Error {
  constructor(message) {
    super(message)
    this.name = 'TimerConfigurationError'
  }
}

export class TimerTransitionError extends Error {
  constructor(message) {
    super(message)
    this.name = 'TimerTransitionError'
  }
}

export class TimerOwnershipError extends Error {
  constructor(message) {
    super(message)
    this.name = 'TimerOwnershipError'
  }
}

export class TimerNotInitializedError extends Error {
  constructor() {
    super('Call and await initialize() before using the timer service.')
    this.name = 'TimerNotInitializedError'
  }
}
