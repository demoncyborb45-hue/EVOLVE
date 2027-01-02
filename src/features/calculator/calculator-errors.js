export class CalculatorError extends Error {
  constructor(message, code, options = {}) {
    super(message, options)
    this.name = new.target.name
    this.code = code
  }
}

export class CalculatorValidationError extends CalculatorError {
  constructor(message, options) {
    super(message, 'CALCULATOR_VALIDATION_ERROR', options)
  }
}

export class CalculatorCalculationError extends CalculatorError {
  constructor(message, code = 'CALCULATOR_SYNTAX_ERROR', options) {
    super(message, code, options)
  }
}

export class CalculatorStorageError extends CalculatorError {
  constructor(message, options) {
    super(message, 'CALCULATOR_STORAGE_ERROR', options)
  }
}

export class CalculatorClockError extends CalculatorError {
  constructor(message, options) {
    super(message, 'CALCULATOR_CLOCK_ERROR', options)
  }
}
