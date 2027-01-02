import assert from 'node:assert/strict'
import test from 'node:test'

import { renderDashboard } from '../src/components/dashboard.js'
import { mountTaskUI } from '../src/components/task-panel.js'
import { createTaskService } from '../src/features/tasks/index.js'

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

function createForm(kind) {
  const title = new FakeElement()
  const description = new FakeElement()
  return Object.assign(new FakeElement(), {
    kind,
    elements: { title, description },
    matches(selector) {
      return selector === '[data-task-edit-form]' && kind === 'edit'
    },
    reset() {
      title.value = ''
      description.value = ''
    },
    closest(selector) {
      return selector === '[data-task-row]' ? this.row : null
    },
  })
}

function createHarness({ failWrites = false, onDataChange = () => {} } = {}) {
  const storage = new MemoryStorage()
  storage.failWrites = failWrites
  let nextId = 0
  let now = 1_000
  const service = createTaskService({
    storage,
    clock: () => now++,
    idFactory: () => `task-${++nextId}`,
  })
  const selectors = [
    '[data-task-create-toggle]',
    '[data-task-create-form]',
    '[data-task-completed-count]',
    '[data-task-percent]',
    '[data-task-progress]',
    '[data-task-progress-fill]',
    '[data-task-empty]',
    '[data-task-list]',
    '[data-task-message]',
  ]
  const refs = Object.fromEntries(selectors.map((selector) => [selector, new FakeElement()]))
  refs['[data-task-create-form]'] = createForm('create')
  refs['[data-task-create-form]'].hidden = true
  const panel = Object.assign(new FakeElement(), {
    children: refs,
  })
  const rootSelectors = {
    '[data-task-panel]': panel,
    '[data-task-nav-count]': new FakeElement(),
    '[data-task-metric-value]': new FakeElement(),
    '[data-task-metric-caption]': new FakeElement(),
    '[data-task-metric-trend]': new FakeElement(),
    '[data-task-metric-progress]': new FakeElement(),
    '[data-task-metric-progress-fill]': new FakeElement(),
  }
  const root = { querySelector: (selector) => rootSelectors[selector] ?? null }
  const dispose = mountTaskUI(root, service, {
    confirmDelete: () => true,
    onDataChange,
  })

  return { service, panel, refs, rootSelectors, storage, dispose }
}

function click(panel, button, row = null) {
  button.closest = (selector) => selector === '[data-task-row]' ? row : null
  const target = {
    closest(selector) {
      if (
        selector === '[data-task-create-toggle]' &&
        Object.hasOwn(button.dataset ?? {}, 'taskCreateToggle')
      ) {
        return button
      }
      if (
        selector === '[data-task-create-cancel]' &&
        Object.hasOwn(button.dataset ?? {}, 'taskCreateCancel')
      ) {
        return button
      }
      if (selector === '[data-task-action]' && button.dataset?.taskAction) {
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

function createRow(task) {
  const display = new FakeElement()
  const editForm = createForm('edit')
  editForm.hidden = true
  editForm.row = null
  const title = new FakeElement()
  title.textContent = task.title
  const menu = new FakeElement()
  const row = Object.assign(new FakeElement(), {
    dataset: { taskId: task.id },
    children: {
      '[data-task-display]': display,
      '[data-task-edit-form]': editForm,
      '[data-task-title]': title,
      details: menu,
    },
  })
  editForm.row = row
  editForm.elements.title.value = task.title
  editForm.elements.description.value = task.description
  return { row, display, editForm, title, menu }
}

test('dashboard renders persisted tasks, real completion metrics, and escaped task text', () => {
  const storage = new MemoryStorage()
  const service = createTaskService({
    storage,
    clock: () => 1_000,
    idFactory: (() => {
      let id = 0
      return () => `task-${++id}`
    })(),
  })
  const hostileTask = service.createTask({
    title: '<img src=x onerror="alert(1)">',
    description: '<script>unsafe()</script>',
  })
  service.completeTask(hostileTask.id)
  service.createTask({ title: 'Read a chapter' })

  const markup = renderDashboard(
    { displayName: 'Test User', initials: 'TU' },
    { tasks: service.getTasks() },
  )

  assert.ok(markup.includes('&lt;img src=x onerror=&quot;alert(1)&quot;&gt;'))
  assert.ok(markup.includes('&lt;script&gt;unsafe()&lt;/script&gt;'))
  assert.ok(!markup.includes('<img src=x'))
  assert.ok(markup.includes('data-task-completed-count>1 of 2'))
  assert.ok(markup.includes('data-task-metric-value>1 of 2'))
  assert.ok(markup.includes('data-task-nav-count>1</span>'))
  assert.ok(markup.includes('aria-valuenow="50"'))
})

test('task panel creates, completes, edits, deletes, and unsubscribes through the engine', () => {
  const { service, panel, refs, rootSelectors, dispose } = createHarness()
  const toggle = refs['[data-task-create-toggle]']
  toggle.dataset.taskCreateToggle = ''
  click(panel, toggle)
  assert.equal(refs['[data-task-create-form]'].hidden, false)
  assert.equal(toggle.getAttribute('aria-expanded'), 'true')

  const createForm = refs['[data-task-create-form]']
  createForm.elements.title.value = 'Write integration tests'
  createForm.elements.description.value = 'Cover task actions.'
  submit(panel, createForm)

  let [task] = service.getTasks()
  assert.equal(task.title, 'Write integration tests')
  assert.equal(task.description, 'Cover task actions.')
  assert.equal(task.priority, 'medium')
  assert.equal(task.dueDate, null)
  assert.equal(refs['[data-task-completed-count]'].textContent, '0 of 1')
  assert.equal(rootSelectors['[data-task-nav-count]'].textContent, '1')
  assert.ok(refs['[data-task-list]'].innerHTML.includes('Write integration tests'))

  const completeButton = new FakeElement()
  completeButton.dataset.taskAction = 'toggle'
  completeButton.setAttribute('aria-pressed', 'false')
  click(panel, completeButton, createRow(task).row)
  task = service.getTask(task.id)
  assert.equal(task.completed, true)
  assert.equal(refs['[data-task-completed-count]'].textContent, '1 of 1')
  assert.equal(refs['[data-task-percent]'].textContent, '100%')
  assert.equal(rootSelectors['[data-task-nav-count]'].hidden, true)

  const rowRefs = createRow(task)
  const editButton = new FakeElement()
  editButton.dataset.taskAction = 'edit'
  click(panel, editButton, rowRefs.row)
  assert.equal(rowRefs.display.hidden, true)
  assert.equal(rowRefs.editForm.hidden, false)
  assert.equal(rowRefs.menu.open, false)
  rowRefs.editForm.elements.title.value = 'Review integration tests'
  rowRefs.editForm.elements.description.value = 'Keep the task completed.'
  submit(panel, rowRefs.editForm)
  task = service.getTask(task.id)
  assert.equal(task.title, 'Review integration tests')
  assert.equal(task.completed, true)
  assert.ok(refs['[data-task-list]'].innerHTML.includes('Review integration tests'))

  const deleteButton = new FakeElement()
  deleteButton.dataset.taskAction = 'delete'
  click(panel, deleteButton, createRow(task).row)
  assert.deepEqual(service.getTasks(), [])
  assert.equal(refs['[data-task-completed-count]'].textContent, '0 of 0')
  assert.equal(refs['[data-task-empty]'].hidden, false)

  const previousMarkup = refs['[data-task-list]'].innerHTML
  dispose()
  service.createTask({ title: 'Created after unmount' })
  assert.equal(refs['[data-task-list]'].innerHTML, previousMarkup)
  service.dispose()
})

test('task UI forwards its existing subscription events to dashboard refresh', () => {
  let refreshes = 0
  const harness = createHarness({ onDataChange: () => { refreshes += 1 } })
  assert.equal(refreshes, 1)

  harness.service.createTask({ title: 'Refresh dashboard data' })
  assert.equal(refreshes, 2)

  harness.dispose()
  harness.service.createTask({ title: 'No refresh after unmount' })
  assert.equal(refreshes, 2)
  harness.service.dispose()
})

test('task form surfaces validation and storage failures without changing saved tasks', () => {
  const { service, panel, refs, storage, dispose } = createHarness({ failWrites: true })
  const form = refs['[data-task-create-form]']
  form.elements.title.value = ''
  submit(panel, form)
  assert.match(refs['[data-task-message]'].textContent, /Task title cannot be empty/)
  assert.equal(refs['[data-task-message]'].classList['is-error'], true)
  assert.deepEqual(service.getTasks(), [])

  form.elements.title.value = 'Cannot persist'
  submit(panel, form)
  assert.match(refs['[data-task-message]'].textContent, /Task storage is unavailable/)
  assert.deepEqual(service.getTasks(), [])
  assert.equal(storage.getItem('evolve.tasks.v1'), null)
  dispose()
  service.dispose()
})
