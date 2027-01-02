import assert from 'node:assert/strict'
import test from 'node:test'

import { renderDashboard } from '../src/components/dashboard.js'
import { formatGoalError, mountGoalUI } from '../src/components/goal-panel.js'
import {
  createGoalService,
  GOALS_STORAGE_KEY,
  GoalStorageError,
} from '../src/features/goals/index.js'

class MemoryStorage {
  #values = new Map()
  failWrites = false

  getItem(key) {
    return this.#values.get(key) ?? null
  }

  setItem(key, value) {
    if (this.failWrites) {
      throw new Error('Storage is full.')
    }
    this.#values.set(key, value)
  }
}

class FakeElement {
  constructor() {
    this.attributes = new Map()
    this.dataset = {}
    this.listeners = new Map()
    this.style = {}
    this.hidden = false
    this.textContent = ''
    this.innerHTML = ''
    this.open = false
    this.focused = false
    this.classList = {
      toggle: (name, force) => {
        this.classList[name] = force
      },
    }
  }

  addEventListener(type, listener) {
    this.listeners.set(type, listener)
  }

  removeEventListener(type, listener) {
    if (this.listeners.get(type) === listener) {
      this.listeners.delete(type)
    }
  }

  querySelector(selector) {
    return this.children?.[selector] ?? null
  }

  contains() {
    return true
  }

  setAttribute(name, value) {
    this.attributes.set(name, String(value))
  }

  getAttribute(name) {
    return this.attributes.get(name) ?? null
  }

  focus() {
    this.focused = true
  }
}

function createForm(kind, fieldNames) {
  const fields = Object.fromEntries(fieldNames.map((name) => [name, new FakeElement()]))
  return Object.assign(new FakeElement(), {
    elements: fields,
    matches(selector) {
      return (
        (selector === '[data-goal-edit-form]' && kind === 'edit') ||
        (selector === '[data-goal-progress-form]' && kind === 'progress')
      )
    },
    reset() {
      for (const field of Object.values(fields)) {
        field.value = ''
      }
    },
    closest(selector) {
      return selector === '[data-goal-row]' ? this.row : null
    },
  })
}

function createHarness({ failWrites = false, onDataChange = () => {} } = {}) {
  const storage = new MemoryStorage()
  storage.failWrites = failWrites
  let nextId = 0
  let now = Date.UTC(2026, 0, 15)
  const service = createGoalService({
    storage,
    clock: () => now++,
    idFactory: () => `goal-${++nextId}`,
  })
  const selectors = [
    '[data-goal-create-toggle]',
    '[data-goal-create-form]',
    '[data-goal-summary]',
    '[data-goal-empty]',
    '[data-goal-list]',
    '[data-goal-message]',
  ]
  const refs = Object.fromEntries(selectors.map((selector) => [selector, new FakeElement()]))
  refs['[data-goal-create-form]'] = createForm('create', [
    'title',
    'description',
    'category',
    'targetValue',
    'unit',
    'startDate',
    'endDate',
  ])
  refs['[data-goal-create-form]'].hidden = true
  const panel = Object.assign(new FakeElement(), { children: refs })
  const root = {
    querySelector: (selector) => selector === '[data-goals-panel]' ? panel : null,
  }
  const dispose = mountGoalUI(root, service, {
    confirmDelete: () => true,
    onDataChange,
  })

  return { service, storage, panel, refs, dispose }
}

function click(panel, button, row = null) {
  button.closest = (selector) => selector === '[data-goal-row]' ? row : null
  const target = {
    closest(selector) {
      if (
        selector === '[data-goal-create-toggle]' &&
        Object.hasOwn(button.dataset ?? {}, 'goalCreateToggle')
      ) {
        return button
      }
      if (
        selector === '[data-goal-create-cancel]' &&
        Object.hasOwn(button.dataset ?? {}, 'goalCreateCancel')
      ) {
        return button
      }
      if (selector === '[data-goal-action]' && button.dataset?.goalAction) {
        return button
      }
      return null
    },
  }
  panel.listeners.get('click')({ target })
}

function submit(panel, form) {
  let defaultPrevented = false
  panel.listeners.get('submit')({
    target: form,
    preventDefault() {
      defaultPrevented = true
    },
  })
  assert.equal(defaultPrevented, true)
}

function createRow(goal) {
  const display = new FakeElement()
  const editForm = createForm('edit', [
    'title',
    'description',
    'category',
    'targetValue',
    'unit',
    'startDate',
    'endDate',
  ])
  editForm.hidden = true
  const progressForm = createForm('progress', ['progress'])
  progressForm.hidden = true
  const title = new FakeElement()
  title.textContent = goal.title
  const menu = new FakeElement()
  const row = Object.assign(new FakeElement(), {
    dataset: { goalId: goal.id },
    children: {
      '[data-goal-display]': display,
      '[data-goal-edit-form]': editForm,
      '[data-goal-progress-form]': progressForm,
      '[data-goal-title]': title,
      details: menu,
    },
  })
  editForm.row = row
  progressForm.row = row
  for (const [name, value] of Object.entries({
    title: goal.title,
    description: goal.description,
    category: goal.category ?? '',
    targetValue: String(goal.targetValue),
    unit: goal.unit,
    startDate: goal.startDate,
    endDate: goal.endDate,
  })) {
    editForm.elements[name].value = value
  }
  progressForm.elements.progress.value = String(goal.progress)
  return { row, display, editForm, progressForm, title, menu }
}

test('dashboard renders persisted goal progress and escapes all goal text', () => {
  const service = createGoalService({
    storage: new MemoryStorage(),
    clock: () => Date.UTC(2026, 0, 15),
    idFactory: () => 'goal-xss',
  })
  const goal = service.createGoal({
    title: '<img src=x onerror="run()">',
    description: '<script>unsafe()</script>',
    category: '<svg onload="run()">',
    targetValue: 4,
    progress: 1,
    unit: '<em>pages</em>',
    startDate: '2026-01-01',
    endDate: '2026-01-31',
  })
  const markup = renderDashboard(
    { displayName: 'Test User', initials: 'TU' },
    { goals: service.getGoals() },
  )

  assert.ok(markup.includes('&lt;img src=x onerror=&quot;run()&quot;&gt;'))
  assert.ok(markup.includes('&lt;script&gt;unsafe()&lt;/script&gt;'))
  assert.ok(markup.includes('&lt;svg onload=&quot;run()&quot;&gt;'))
  assert.ok(markup.includes('&lt;em&gt;pages&lt;/em&gt;'))
  assert.ok(!markup.includes('<img src=x'))
  assert.ok(markup.includes('data-goal-percentage>25%</span>'))
  assert.ok(markup.includes('aria-valuenow="25"'))
  assert.ok(markup.includes(`${goal.startDate} – ${goal.endDate}`))
  assert.ok(!markup.includes('Ship the portfolio refresh'))
})

test('goal initialization failures stay visible and leave invalid saved data untouched', () => {
  const storage = new MemoryStorage()
  storage.setItem('evolve.goals.v1', '{invalid')
  let error
  assert.throws(
    () => createGoalService({ storage }),
    (caught) => {
      error = caught
      return caught instanceof GoalStorageError
    },
  )

  const markup = renderDashboard(
    { displayName: 'Test User', initials: 'TU' },
    { goalError: `Goals are unavailable. ${formatGoalError(error)}` },
  )

  assert.ok(markup.includes('aria-label="Add a goal" disabled'))
  assert.ok(markup.includes('Saved goals contain invalid JSON'))
  assert.ok(markup.includes('data-goal-empty hidden'))
  assert.equal(storage.getItem('evolve.goals.v1'), '{invalid')
})

test('goal panel creates, updates progress, edits, deletes, and unsubscribes through the engine', () => {
  const { service, storage, panel, refs, dispose } = createHarness()
  const toggle = refs['[data-goal-create-toggle]']
  toggle.dataset.goalCreateToggle = ''
  click(panel, toggle)
  assert.equal(refs['[data-goal-create-form]'].hidden, false)

  const createForm = refs['[data-goal-create-form]']
  Object.assign(createForm.elements, {
    title: { value: 'Read books' },
    description: { value: 'A monthly reading goal.' },
    category: { value: 'Learning' },
    targetValue: { value: '4' },
    unit: { value: 'books' },
    startDate: { value: '2026-01-01' },
    endDate: { value: '2026-01-31' },
  })
  submit(panel, createForm)

  let [goal] = service.getGoals()
  assert.equal(goal.progress, 0)
  assert.equal(goal.targetValue, 4)
  assert.equal(goal.unit, 'books')
  assert.equal(goal.startDate, '2026-01-01')
  assert.equal(goal.endDate, '2026-01-31')
  assert.equal(refs['[data-goal-summary]'].textContent, '0 of 1 goals complete')
  assert.ok(refs['[data-goal-list]'].innerHTML.includes('0 / 4 books'))
  assert.equal(JSON.parse(storage.getItem(GOALS_STORAGE_KEY)).goals[0].title, 'Read books')

  let rowRefs = createRow(goal)
  const progressButton = new FakeElement()
  progressButton.dataset.goalAction = 'progress'
  click(panel, progressButton, rowRefs.row)
  assert.equal(rowRefs.display.hidden, true)
  assert.equal(rowRefs.progressForm.hidden, false)
  assert.equal(rowRefs.menu.open, false)
  rowRefs.progressForm.elements.progress.value = '1.5'
  submit(panel, rowRefs.progressForm)
  goal = service.getGoal(goal.id)
  assert.equal(goal.progress, 1.5)
  assert.equal(goal.completionPercentage, 37.5)
  assert.ok(refs['[data-goal-list]'].innerHTML.includes('37.5%'))

  rowRefs = createRow(goal)
  const editButton = new FakeElement()
  editButton.dataset.goalAction = 'edit'
  click(panel, editButton, rowRefs.row)
  assert.equal(rowRefs.display.hidden, true)
  assert.equal(rowRefs.editForm.hidden, false)
  rowRefs.editForm.elements.title.value = 'Read more books'
  rowRefs.editForm.elements.description.value = 'Keep the monthly target.'
  rowRefs.editForm.elements.category.value = ''
  rowRefs.editForm.elements.targetValue.value = '3'
  rowRefs.editForm.elements.unit.value = 'books'
  rowRefs.editForm.elements.startDate.value = '2026-01-02'
  rowRefs.editForm.elements.endDate.value = '2026-02-02'
  submit(panel, rowRefs.editForm)
  goal = service.getGoal(goal.id)
  assert.equal(goal.title, 'Read more books')
  assert.equal(goal.category, null)
  assert.equal(goal.progress, 1.5)
  assert.equal(goal.targetValue, 3)
  assert.equal(goal.completionPercentage, 50)
  assert.ok(refs['[data-goal-list]'].innerHTML.includes('50%'))

  rowRefs = createRow(goal)
  const completeProgressButton = new FakeElement()
  completeProgressButton.dataset.goalAction = 'progress'
  click(panel, completeProgressButton, rowRefs.row)
  rowRefs.progressForm.elements.progress.value = '3'
  submit(panel, rowRefs.progressForm)
  goal = service.getGoal(goal.id)
  assert.equal(goal.completed, true)
  assert.equal(goal.completionPercentage, 100)
  assert.equal(refs['[data-goal-summary]'].textContent, '1 of 1 goals complete')

  const deleteButton = new FakeElement()
  deleteButton.dataset.goalAction = 'delete'
  click(panel, deleteButton, createRow(goal).row)
  assert.deepEqual(service.getGoals(), [])
  assert.equal(refs['[data-goal-summary]'].textContent, '0 of 0 goals complete')
  assert.equal(refs['[data-goal-empty]'].hidden, false)

  const previousMarkup = refs['[data-goal-list]'].innerHTML
  dispose()
  service.createGoal({
    title: 'Created after unmount',
    targetValue: 1,
    unit: 'steps',
    startDate: '2026-01-01',
    endDate: '2026-01-31',
  })
  assert.equal(refs['[data-goal-list]'].innerHTML, previousMarkup)
  service.dispose()
})

test('goal UI forwards its existing subscription events to dashboard refresh', () => {
  let refreshes = 0
  const harness = createHarness({ onDataChange: () => { refreshes += 1 } })
  assert.equal(refreshes, 1)

  harness.service.createGoal({
    title: 'Refresh dashboard data',
    targetValue: 2,
    unit: 'pages',
    startDate: '2026-01-01',
    endDate: '2026-01-31',
  })
  assert.equal(refreshes, 2)

  harness.dispose()
  harness.service.createGoal({
    title: 'No refresh after unmount',
    targetValue: 2,
    unit: 'pages',
    startDate: '2026-01-01',
    endDate: '2026-01-31',
  })
  assert.equal(refreshes, 2)
  harness.service.dispose()
})

test('goal form surfaces validation and storage failures without saving invalid data', () => {
  const { service, storage, panel, refs, dispose } = createHarness({ failWrites: true })
  const form = refs['[data-goal-create-form]']
  Object.assign(form.elements, {
    title: { value: '' },
    description: { value: '' },
    category: { value: '' },
    targetValue: { value: '0' },
    unit: { value: 'pages' },
    startDate: { value: '2026-01-01' },
    endDate: { value: '2026-01-31' },
  })
  submit(panel, form)
  assert.match(refs['[data-goal-message]'].textContent, /Goal title cannot be empty/)
  assert.equal(refs['[data-goal-message]'].classList['is-error'], true)
  assert.deepEqual(service.getGoals(), [])

  Object.assign(form.elements, {
    title: { value: 'Cannot persist' },
    targetValue: { value: '4' },
  })
  submit(panel, form)
  assert.match(refs['[data-goal-message]'].textContent, /Goal storage is unavailable/)
  assert.deepEqual(service.getGoals(), [])
  assert.equal(storage.getItem(GOALS_STORAGE_KEY), null)
  dispose()
  service.dispose()
})
