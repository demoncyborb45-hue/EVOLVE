# Calculator Engine API

The calculator is a synchronous, DOM-independent service. It parses a
restricted mathematical expression grammar; it never evaluates JavaScript or
uses `eval()`/`Function()`. Successful calculations are saved to injected
storage; failed expressions are returned as structured errors and are never
stored.

```js
import { createCalculatorService } from './features/calculator/index.js'

const calculator = createCalculatorService()
const result = calculator.calculate('sqrt(16) + 2^3')

if (result.ok) {
  renderResult(result.formattedResult)
} else {
  renderError(result.error.message)
}
```

## Construction and settings

`createCalculatorService(options)` accepts:

- `storage`: a Storage-compatible object with `getItem`/`setItem`, defaulting
  to browser `localStorage`.
- `storageKey`: optional history key; defaults to `evolve.calculator.history.v1`.
- `clock`: function returning a non-negative safe integer Unix timestamp in
  milliseconds; defaults to `Date.now`.
- `config`: optional settings object.

Settings and defaults:

| Setting | Default | Allowed range |
| --- | --- | --- |
| `angleMode` | `radians` | `radians` or `degrees` |
| `precision` | `12` | 1-21 significant digits for display formatting |
| `historyLimit` | `100` | 0-1000 records; 0 disables recording |
| `maxExpressionLength` | `256` | 1-4096 characters |
| `maxNestingDepth` | `32` | 1-128 nested groups, unary chains, or powers |
| `maxExponentMagnitude` | `10000` | 1-1000000 |

`getSettings()` returns an immutable settings snapshot.
`updateSettings(partialSettings)` validates and applies a partial update. If a
positive history limit is lowered, older entries are removed from storage to
enforce it. Setting the limit to zero stops recording and hides history but
preserves existing records; use `clearHistory()` to delete them explicitly.
Increasing the limit does not recover entries already trimmed by an earlier
limit.

## Expressions and functions

Supported binary operators are `+`, `-`, `*`, `/`, `%` (remainder), and `^`
(right-associative exponentiation). Unary signs, parentheses, decimal and
scientific-notation numbers are supported. Explicit multiplication is
required: use `2*pi`, not `2pi`. Factorial is postfix `!`; modulo is binary
`%`, while percentage is the `percent(value)` function.

Constants are `pi`, `π`, and `e` (case-insensitive for names). Functions:

- `square(x)`, `sqrt(x)`, `cube(x)`, `pow(x, y)`, `reciprocal(x)`
- `percent(x)`, `abs(x)`, `factorial(x)` / `fact(x)`
- `ln(x)`, `log10(x)`, `sin(x)`, `cos(x)`, `tan(x)`

Trigonometric inputs use the configured angle mode. The default is radians;
set `angleMode: 'degrees'` for degrees. Tangent rejects angles at its
mathematical singularities. Trigonometric input magnitude is limited to
1,000,000,000,000 to avoid unreliable argument reduction.

Factorial accepts integers from 0 through 170. Square roots and logarithms
enforce their real-number domains. Zero division/remainder, zero reciprocal,
zero to a non-positive power, negative bases with non-integer exponents,
exponents beyond the configured magnitude, and all non-finite results fail
explicitly. `0^0` is treated as undefined. Numerical results retain JavaScript
number precision; `formattedResult` is rounded only for display.

## Methods and result shapes

- `evaluate(expression)` parses and evaluates without reading the clock or
  writing history. It returns a number and throws a typed calculation error on
  invalid input.
- `calculate(expression)` returns a frozen success result:

  ```js
  {
    ok: true,
    expression: '0.1 + 0.2',
    result: 0.30000000000000004,
    formattedResult: '0.3',
    timestamp: 1760000000000
  }
  ```

  On an invalid expression it returns a frozen failure result:
  `{ ok: false, expression, error: { code, message } }`. It does not include a
  timestamp and does not save the failure. Storage and clock failures throw
  typed errors rather than returning a success-shaped result.
- `getHistory({ limit? } = {})` returns frozen entries, newest calculation
  first, up to the configured limit. A zero configured limit returns `[]`.
- `clearHistory()` validates the existing history before writing an empty
  versioned envelope and returns `{ cleared: true }`.
- `getSettings()` and `updateSettings(partialSettings)` manage configuration.

## Parser, errors, and storage

The parser tokenizes numeric literals, identifiers, operators and
parentheses, then uses recursive descent with explicit precedence:
additive, multiplicative, unary, right-associative exponentiation, postfix
factorial, and primary values/function calls. Function names and argument
counts are allow-listed; no source text is executed.

Calculation error codes include `CALCULATOR_SYNTAX_ERROR`,
`CALCULATOR_DIVISION_BY_ZERO`, `CALCULATOR_DOMAIN_ERROR`,
`CALCULATOR_OVERFLOW`, `CALCULATOR_EXPONENT_LIMIT`,
`CALCULATOR_EXPRESSION_TOO_LONG`, and `CALCULATOR_NESTING_LIMIT`.
`CalculatorValidationError`, `CalculatorClockError`, and
`CalculatorStorageError` expose stable `code` fields.

History is stored as `{ schemaVersion: 1, records: [...] }`. Invalid JSON,
unsupported schemas, or invalid records throw `CalculatorStorageError` and
are left untouched. Reads reload storage; write/read/quota failures are
surfaced explicitly. The service does not provide cross-tab transactions or
settings persistence; callers may persist settings separately if needed.
