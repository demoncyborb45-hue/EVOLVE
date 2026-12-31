import { CalculatorCalculationError } from './calculator-errors.js'
import {
  MAX_FACTORIAL,
  validateExpression,
} from './calculator-validation.js'

const functionNames = new Set([
  'abs',
  'cube',
  'fact',
  'factorial',
  'ln',
  'log10',
  'percent',
  'pow',
  'reciprocal',
  'sin',
  'cos',
  'sqrt',
  'square',
  'tan',
])
const unaryFunctionNames = new Set([
  'abs',
  'cube',
  'fact',
  'factorial',
  'ln',
  'log10',
  'percent',
  'reciprocal',
  'sin',
  'cos',
  'sqrt',
  'square',
  'tan',
])
const trigArgumentLimit = 1_000_000_000_000

function calculationError(message, code = 'CALCULATOR_SYNTAX_ERROR') {
  return new CalculatorCalculationError(message, code)
}

function ensureFinite(value, context = 'Calculation') {
  if (!Number.isFinite(value)) {
    throw calculationError(`${context} produced a non-finite result.`, 'CALCULATOR_OVERFLOW')
  }
  return Object.is(value, -0) ? 0 : value
}

function tokenize(expression) {
  const tokens = []
  let index = 0
  while (index < expression.length) {
    const character = expression[index]
    if (/\s/.test(character)) {
      index += 1
      continue
    }

    const remainder = expression.slice(index)
    const numberMatch = remainder.match(/^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/)
    if (numberMatch) {
      const text = numberMatch[0]
      const value = Number(text)
      if (!Number.isFinite(value)) {
        throw calculationError(
          `Numeric literal "${text}" is outside the supported range.`,
          'CALCULATOR_OVERFLOW',
        )
      }
      if (
        value === 0 &&
        /[1-9]/.test(text.split(/[eE]/, 1)[0])
      ) {
        throw calculationError(
          `Numeric literal "${text}" is too small to represent.`,
          'CALCULATOR_UNDERFLOW',
        )
      }
      tokens.push({ type: 'number', value, position: index })
      index += text.length
      continue
    }

    if (character === 'π' || /[A-Za-z_]/.test(character)) {
      let end = index + 1
      while (end < expression.length && /[A-Za-z0-9_]/.test(expression[end])) {
        end += 1
      }
      tokens.push({
        type: 'identifier',
        value: expression.slice(index, end).toLowerCase(),
        position: index,
      })
      index = end
      continue
    }

    if ('+-*/%^!(),'.includes(character)) {
      tokens.push({ type: character, value: character, position: index })
      index += 1
      continue
    }

    throw calculationError(
      `Unexpected character "${character}" at position ${index}.`,
    )
  }
  tokens.push({ type: 'eof', value: '', position: expression.length })
  return tokens
}

function factorial(value) {
  if (!Number.isInteger(value) || value < 0 || value > MAX_FACTORIAL) {
    throw calculationError(
      `Factorial requires an integer from 0 to ${MAX_FACTORIAL}.`,
      'CALCULATOR_DOMAIN_ERROR',
    )
  }
  let result = 1
  for (let factor = 2; factor <= value; factor += 1) {
    result *= factor
  }
  return ensureFinite(result, 'Factorial')
}

function power(base, exponent, settings) {
  if (Math.abs(exponent) > settings.maxExponentMagnitude) {
    throw calculationError(
      `Exponent magnitude exceeds the configured limit of ${settings.maxExponentMagnitude}.`,
      'CALCULATOR_EXPONENT_LIMIT',
    )
  }
  if (base === 0 && exponent <= 0) {
    throw calculationError(
      'Zero cannot be raised to a zero or negative power.',
      'CALCULATOR_DOMAIN_ERROR',
    )
  }
  if (base < 0 && !Number.isInteger(exponent)) {
    throw calculationError(
      'A negative base requires an integer exponent for a real-valued result.',
      'CALCULATOR_DOMAIN_ERROR',
    )
  }
  return ensureFinite(base ** exponent, 'Exponentiation')
}

function applyFunction(name, args, settings) {
  if (name === 'pow') {
    if (args.length !== 2) {
      throw calculationError('pow() requires exactly two arguments.')
    }
    return power(args[0], args[1], settings)
  }
  if (!unaryFunctionNames.has(name) || args.length !== 1) {
    throw calculationError(`${name}() requires exactly one argument.`)
  }

  const value = args[0]
  switch (name) {
    case 'abs':
      return Math.abs(value)
    case 'square':
      return ensureFinite(value * value, 'Square')
    case 'cube':
      return ensureFinite(value * value * value, 'Cube')
    case 'reciprocal':
      if (value === 0) {
        throw calculationError(
          'Reciprocal is undefined for zero.',
          'CALCULATOR_DIVISION_BY_ZERO',
        )
      }
      return ensureFinite(1 / value, 'Reciprocal')
    case 'percent':
      return ensureFinite(value / 100, 'Percentage')
    case 'fact':
    case 'factorial':
      return factorial(value)
    case 'sqrt':
      if (value < 0) {
        throw calculationError(
          'Square root requires a non-negative value.',
          'CALCULATOR_DOMAIN_ERROR',
        )
      }
      return ensureFinite(Math.sqrt(value), 'Square root')
    case 'ln':
      if (value <= 0) {
        throw calculationError(
          'Natural logarithm requires a positive value.',
          'CALCULATOR_DOMAIN_ERROR',
        )
      }
      return ensureFinite(Math.log(value), 'Natural logarithm')
    case 'log10':
      if (value <= 0) {
        throw calculationError(
          'Base-10 logarithm requires a positive value.',
          'CALCULATOR_DOMAIN_ERROR',
        )
      }
      return ensureFinite(Math.log10(value), 'Base-10 logarithm')
    case 'sin':
    case 'cos':
    case 'tan': {
      if (Math.abs(value) > trigArgumentLimit) {
        throw calculationError(
          `Trigonometric inputs must not exceed ${trigArgumentLimit} in magnitude.`,
          'CALCULATOR_DOMAIN_ERROR',
        )
      }
      const radians =
        settings.angleMode === 'degrees' ? (value * Math.PI) / 180 : value
      if (name === 'sin') return ensureFinite(Math.sin(radians), 'Sine')
      if (name === 'cos') return ensureFinite(Math.cos(radians), 'Cosine')
      if (Math.abs(Math.cos(radians)) < 1e-14) {
        throw calculationError(
          'Tangent is undefined at this angle.',
          'CALCULATOR_DOMAIN_ERROR',
        )
      }
      return ensureFinite(Math.tan(radians), 'Tangent')
    }
    default:
      throw calculationError(`Unknown function "${name}".`)
  }
}

class ExpressionParser {
  #tokens
  #index = 0
  #settings
  #depth = 0

  constructor(tokens, settings) {
    this.#tokens = tokens
    this.#settings = settings
  }

  parse() {
    const result = this.#parseAdditive()
    if (this.#peek().type !== 'eof') {
      throw calculationError(
        `Unexpected token "${this.#peek().value}" at position ${this.#peek().position}.`,
      )
    }
    return ensureFinite(result)
  }

  #peek() {
    return this.#tokens[this.#index]
  }

  #consume(type) {
    if (this.#peek().type !== type) return null
    return this.#tokens[this.#index++]
  }

  #expect(type, message) {
    const token = this.#consume(type)
    if (!token) throw calculationError(message)
    return token
  }

  #nested(callback) {
    this.#depth += 1
    if (this.#depth > this.#settings.maxNestingDepth) {
      this.#depth -= 1
      throw calculationError(
        `Expression nesting exceeds the ${this.#settings.maxNestingDepth} level limit.`,
        'CALCULATOR_NESTING_LIMIT',
      )
    }
    try {
      return callback()
    } finally {
      this.#depth -= 1
    }
  }

  #parseAdditive() {
    let value = this.#parseMultiplicative()
    while (this.#peek().type === '+' || this.#peek().type === '-') {
      const operator = this.#tokens[this.#index++].type
      const right = this.#parseMultiplicative()
      value = ensureFinite(
        operator === '+' ? value + right : value - right,
        'Addition or subtraction',
      )
    }
    return value
  }

  #parseMultiplicative() {
    let value = this.#parseUnary()
    while (['*', '/', '%'].includes(this.#peek().type)) {
      const operator = this.#tokens[this.#index++].type
      const right = this.#parseUnary()
      if ((operator === '/' || operator === '%') && right === 0) {
        throw calculationError(
          operator === '/' ? 'Division by zero is undefined.' : 'Remainder by zero is undefined.',
          'CALCULATOR_DIVISION_BY_ZERO',
        )
      }
      if (operator === '*') value *= right
      else if (operator === '/') value /= right
      else value %= right
      value = ensureFinite(value, 'Multiplication, division, or remainder')
    }
    return value
  }

  #parseUnary() {
    if (this.#peek().type === '+' || this.#peek().type === '-') {
      const operator = this.#tokens[this.#index++].type
      return this.#nested(() => {
        const value = this.#parseUnary()
        return ensureFinite(operator === '-' ? -value : value, 'Unary operation')
      })
    }
    return this.#parsePower()
  }

  #parsePower() {
    const value = this.#parsePostfix()
    if (!this.#consume('^')) return value
    return this.#nested(() =>
      power(value, this.#parseUnary(), this.#settings),
    )
  }

  #parsePostfix() {
    let value = this.#parsePrimary()
    while (this.#consume('!')) {
      value = factorial(value)
    }
    return value
  }

  #parsePrimary() {
    const number = this.#consume('number')
    if (number) return number.value

    const identifier = this.#consume('identifier')
    if (identifier) {
      const name = identifier.value === 'π' ? 'pi' : identifier.value
      if (this.#consume('(')) {
        if (!functionNames.has(name)) {
          throw calculationError(`Unknown function "${name}".`)
        }
        return this.#nested(() => {
          const args = []
          if (!this.#consume(')')) {
            do {
              args.push(this.#parseAdditive())
              if (!this.#consume(',')) break
            } while (true)
            this.#expect(')', `Expected ")" after arguments to ${name}().`)
          }
          return ensureFinite(applyFunction(name, args, this.#settings), name)
        })
      }
      if (name === 'pi') return Math.PI
      if (name === 'e') return Math.E
      throw calculationError(`Unknown constant or function "${name}".`)
    }

    if (this.#consume('(')) {
      return this.#nested(() => {
        const value = this.#parseAdditive()
        this.#expect(')', 'Expected a closing parenthesis.')
        return value
      })
    }

    const token = this.#peek()
    throw calculationError(
      token.type === 'eof'
        ? 'Expression ended where a value was required.'
        : `Expected a number, constant, function, or parenthesis at position ${token.position}.`,
    )
  }
}

export function evaluateExpression(expression, settings) {
  const validated = validateExpression(expression, settings)
  return new ExpressionParser(tokenize(validated), settings).parse()
}
