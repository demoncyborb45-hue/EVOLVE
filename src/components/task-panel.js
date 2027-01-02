import {
  TaskIdentifierError,
  TaskNotFoundError,
  TaskServiceDisposedError,
  TaskStorageError,
  TaskValidationError,
} from '../features/tasks/index.js'
import { escapeHtml } from '../utils/escape-html.js'
import { icon } from './icons.js'

export function summarizeTasks(tasks) {
  const completed = tasks.reduce((count, task) => count + Number(task.completed), 0)
  const total = tasks.length
  const remaining = total - completed

  return {
    completed,
    total,
    remaining,
    percent: total === 0 ? 0 : Math.round((completed / total) * 100),
  }
}

function renderTaskRow(task) {
  const title = escapeHtml(task.title)
  const description = escapeHtml(task.description)
  const id = escapeHtml(task.id)
  const completionLabel = task.completed ? 'Mark task incomplete' : 'Mark task complete'

  return `
    <li class="task-row${task.completed ? ' is-complete' : ''}" data-task-row data-task-id="${id}">
      <button class="task-check${task.completed ? ' is-checked' : ''}" type="button" data-task-action="toggle" aria-label="${completionLabel}: ${title}" aria-pressed="${task.completed}">
        ${task.completed ? icon('check') : ''}
      </button>
      <div class="task-copy" data-task-display>
        <strong data-task-title>${title}</strong>
        ${description ? `<small>${description}</small>` : ''}
      </div>
      <details class="task-actions">
        <summary class="task-more" aria-label="More options for ${title}">${icon('more')}</summary>
        <div class="task-action-menu">
          <button type="button" data-task-action="edit">Edit</button>
          <button type="button" data-task-action="delete">Delete</button>
        </div>
      </details>
      <form class="task-form task-edit-form" data-task-edit-form hidden>
        <label class="task-field">Task title
          <input name="title" type="text" maxlength="200" required value="${title}" />
        </label>
        <label class="task-field">Description
          <textarea name="description" maxlength="5000" rows="2">${description}</textarea>
        </label>
        <div class="task-form-actions">
          <button class="button-secondary" type="button" data-task-action="cancel-edit">Cancel</button>
          <button class="button-primary" type="submit">Save task</button>
        </div>
      </form>
    </li>
  `
}

export function renderTaskRows(tasks) {
  return tasks.map(renderTaskRow).join('')
}

export function renderTaskPanel(tasks = [], errorMessage = '') {
  const { completed, total, percent } = summarizeTasks(tasks)

  return `
    <section class="panel tasks-panel" id="tasks" data-task-panel aria-labelledby="tasks-title">
      <div class="panel-heading">
        <div><span class="eyebrow">STAY IN RHYTHM</span><h2 id="tasks-title">Your tasks</h2></div>
        <button class="icon-button" type="button" data-task-create-toggle aria-controls="task-create-form" aria-expanded="false" aria-label="Add a task"${errorMessage ? ' disabled' : ''}>${icon('plus')}</button>
      </div>
      <p class="task-message" data-task-message role="status" aria-live="polite"${errorMessage ? '' : ' hidden'}>${escapeHtml(errorMessage)}</p>
      <form class="task-form task-create-form" id="task-create-form" data-task-create-form hidden>
        <label class="task-field">Task title
          <input name="title" type="text" maxlength="200" required autocomplete="off" />
        </label>
        <label class="task-field">Description
          <textarea name="description" maxlength="5000" rows="2"></textarea>
        </label>
        <div class="task-form-actions">
          <button class="button-secondary" type="button" data-task-create-cancel>Cancel</button>
          <button class="button-primary" type="submit">Add task</button>
        </div>
      </form>
      <div class="task-progress">
        <div class="task-progress-copy">
          <span><strong data-task-completed-count>${completed} of ${total}</strong> completed</span>
          <span data-task-percent>${percent}%</span>
        </div>
        <div class="progress-track" data-task-progress role="progressbar" aria-label="Task completion" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${percent}">
          <span data-task-progress-fill style="width: ${percent}%"></span>
        </div>
      </div>
      <p class="task-empty" data-task-empty${tasks.length === 0 && !errorMessage ? '' : ' hidden'}>No tasks yet. Add one when you’re ready.</p>
      <ul class="task-list" data-task-list>${renderTaskRows(tasks)}</ul>
      <a class="text-link" href="#tasks">Manage your tasks ${icon('arrowUpRight')}</a>
    </section>
  `
}

export function formatTaskError(error) {
  if (error instanceof TaskValidationError) {
    return error.message
  }
  if (error instanceof TaskStorageError) {
    return `Task storage is unavailable: ${error.message}`
  }
  if (error instanceof TaskIdentifierError) {
    return `A task could not be created: ${error.message}`
  }
  if (error instanceof TaskNotFoundError) {
    return 'That task no longer exists. Reload the task list and try again.'
  }
  if (error instanceof TaskServiceDisposedError) {
    return error.message
  }
  return error instanceof Error ? error.message : 'The task operation could not be completed.'
}

function formField(form, name) {
  return typeof form.elements.namedItem === 'function'
    ? form.elements.namedItem(name)
    : form.elements[name]
}

function requiredElement(root, selector) {
  const element = root.querySelector(selector)
  if (!element) {
    throw new Error(`Task UI is missing ${selector}.`)
  }
  return element
}

export function mountTaskUI(
  root,
  taskService,
  {
    confirmDelete = (message) => globalThis.confirm(message),
    onDataChange = () => {},
  } = {},
) {
  if (typeof onDataChange !== 'function') {
    throw new TypeError('Task UI onDataChange must be a function.')
  }
  const panel = requiredElement(root, '[data-task-panel]')
  const refs = {
    createToggle: requiredElement(panel, '[data-task-create-toggle]'),
    createForm: requiredElement(panel, '[data-task-create-form]'),
    completedCount: requiredElement(panel, '[data-task-completed-count]'),
    percent: requiredElement(panel, '[data-task-percent]'),
    progress: requiredElement(panel, '[data-task-progress]'),
    progressFill: requiredElement(panel, '[data-task-progress-fill]'),
    empty: requiredElement(panel, '[data-task-empty]'),
    list: requiredElement(panel, '[data-task-list]'),
    message: requiredElement(panel, '[data-task-message]'),
  }
  const navCount = root.querySelector('[data-task-nav-count]')
  const taskMetric = {
    value: root.querySelector('[data-task-metric-value]'),
    caption: root.querySelector('[data-task-metric-caption]'),
    trend: root.querySelector('[data-task-metric-trend]'),
    progress: root.querySelector('[data-task-metric-progress]'),
    progressFill: root.querySelector('[data-task-metric-progress-fill]'),
  }
  let disposed = false
  let unsubscribe = null

  function setMessage(message, isError = false) {
    refs.message.textContent = message
    refs.message.hidden = !message
    refs.message.classList.toggle('is-error', isError)
  }

  function render(tasks) {
    const summary = summarizeTasks(tasks)
    refs.list.innerHTML = renderTaskRows(tasks)
    refs.completedCount.textContent = `${summary.completed} of ${summary.total}`
    refs.percent.textContent = `${summary.percent}%`
    refs.progress.setAttribute('aria-valuenow', String(summary.percent))
    refs.progressFill.style.width = `${summary.percent}%`
    refs.empty.hidden = summary.total !== 0
    if (navCount) {
      navCount.textContent = String(summary.remaining)
      navCount.hidden = summary.remaining === 0
    }
    if (taskMetric.value) {
      taskMetric.value.textContent = `${summary.completed} of ${summary.total}`
    }
    if (taskMetric.caption) {
      taskMetric.caption.textContent = summary.total === 0
        ? 'No tasks yet'
        : summary.remaining === 0
          ? 'All tasks complete'
          : `${summary.remaining} remaining`
    }
    if (taskMetric.trend) {
      taskMetric.trend.textContent = `${summary.percent}%`
    }
    if (taskMetric.progress) {
      taskMetric.progress.setAttribute('aria-valuenow', String(summary.percent))
    }
    if (taskMetric.progressFill) {
      taskMetric.progressFill.style.width = `${summary.percent}%`
    }
  }

  function openEditor(row) {
    const display = requiredElement(row, '[data-task-display]')
    const form = requiredElement(row, '[data-task-edit-form]')
    const menu = row.querySelector('details')
    if (menu) {
      menu.open = false
    }
    display.hidden = true
    form.hidden = false
    formField(form, 'title').focus()
  }

  function closeEditor(row) {
    const display = requiredElement(row, '[data-task-display]')
    const form = requiredElement(row, '[data-task-edit-form]')
    display.hidden = false
    form.hidden = true
  }

  function onClick(event) {
    const createToggle = event.target.closest('[data-task-create-toggle]')
    if (createToggle && panel.contains(createToggle)) {
      refs.createForm.hidden = !refs.createForm.hidden
      createToggle.setAttribute('aria-expanded', String(!refs.createForm.hidden))
      setMessage('')
      if (!refs.createForm.hidden) {
        formField(refs.createForm, 'title').focus()
      }
      return
    }

    const createCancel = event.target.closest('[data-task-create-cancel]')
    if (createCancel && panel.contains(createCancel)) {
      refs.createForm.reset()
      refs.createForm.hidden = true
      refs.createToggle.setAttribute('aria-expanded', 'false')
      setMessage('')
      return
    }

    const button = event.target.closest('[data-task-action]')
    if (!button || !panel.contains(button)) {
      return
    }

    const row = button.closest('[data-task-row]')
    if (!row) {
      return
    }

    const taskId = row.dataset.taskId
    setMessage('')
    try {
      if (button.dataset.taskAction === 'toggle') {
        if (button.getAttribute('aria-pressed') === 'true') {
          taskService.reopenTask(taskId)
        } else {
          taskService.completeTask(taskId)
        }
      } else if (button.dataset.taskAction === 'edit') {
        openEditor(row)
      } else if (button.dataset.taskAction === 'cancel-edit') {
        closeEditor(row)
      } else if (button.dataset.taskAction === 'delete') {
        const title = row.querySelector('[data-task-title]')?.textContent ?? 'this task'
        if (confirmDelete(`Delete "${title}"? This cannot be undone.`)) {
          taskService.deleteTask(taskId)
        }
      }
    } catch (error) {
      setMessage(formatTaskError(error), true)
    }
  }

  function onSubmit(event) {
    const form = event.target
    if (form !== refs.createForm && !form.matches('[data-task-edit-form]')) {
      return
    }
    event.preventDefault()
    setMessage('')

    try {
      const changes = {
        title: formField(form, 'title').value,
        description: formField(form, 'description').value,
      }
      if (form === refs.createForm) {
        taskService.createTask(changes)
        form.reset()
        form.hidden = true
        refs.createToggle.setAttribute('aria-expanded', 'false')
        setMessage('Task added.')
      } else {
        const row = form.closest('[data-task-row]')
        if (!row) {
          throw new Error('The task being edited could not be found.')
        }
        taskService.updateTask(row.dataset.taskId, changes)
        setMessage('Task updated.')
      }
    } catch (error) {
      setMessage(formatTaskError(error), true)
    }
  }

  function onTaskEvent(event) {
    if (!disposed) {
      render(event.tasks)
      onDataChange()
    }
  }

  function removeListeners() {
    panel.removeEventListener('click', onClick)
    panel.removeEventListener('submit', onSubmit)
  }

  panel.addEventListener('click', onClick)
  panel.addEventListener('submit', onSubmit)

  try {
    unsubscribe = taskService.subscribe(onTaskEvent)
  } catch (error) {
    removeListeners()
    setMessage(`Tasks could not be refreshed. ${formatTaskError(error)}`, true)
  }

  return () => {
    if (disposed) {
      return
    }
    disposed = true
    unsubscribe?.()
    removeListeners()
  }
}
