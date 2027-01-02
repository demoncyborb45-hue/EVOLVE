import {
  GoalIdentifierError,
  GoalNotFoundError,
  GoalServiceDisposedError,
  GoalStorageError,
  GoalValidationError,
} from '../features/goals/index.js'
import { escapeHtml } from '../utils/escape-html.js'
import { icon } from './icons.js'

export function summarizeGoals(goals) {
  const completed = goals.reduce((count, goal) => count + Number(goal.completed), 0)
  return { completed, total: goals.length }
}

function renderGoalRow(goal) {
  const id = escapeHtml(goal.id)
  const title = escapeHtml(goal.title)
  const description = escapeHtml(goal.description)
  const category = goal.category === null ? '' : escapeHtml(goal.category)
  const unit = escapeHtml(goal.unit)
  const progress = escapeHtml(String(goal.progress))
  const target = escapeHtml(String(goal.targetValue))
  const percentage = escapeHtml(String(goal.completionPercentage))
  const startDate = escapeHtml(goal.startDate)
  const endDate = escapeHtml(goal.endDate)

  return `
    <article class="goal-item" data-goal-row data-goal-id="${id}">
      <span class="goal-icon">${icon('goals')}</span>
      <div class="goal-main">
        <div data-goal-display>
          <div class="goal-title-row">
            <strong data-goal-title>${title}</strong>
            <span data-goal-percentage>${percentage}%</span>
            <details class="goal-actions">
              <summary class="goal-more" aria-label="More options for ${title}">${icon('more')}</summary>
              <div class="goal-action-menu">
                <button type="button" data-goal-action="progress">Update progress</button>
                <button type="button" data-goal-action="edit">Edit goal</button>
                <button type="button" data-goal-action="delete">Delete goal</button>
              </div>
            </details>
          </div>
          <div class="goal-meta">
            <span data-goal-progress-label>${progress} / ${target} ${unit}</span>
            <span>${startDate} – ${endDate}</span>
            ${category ? `<span>${category}</span>` : ''}
          </div>
          ${description ? `<p class="goal-description">${description}</p>` : ''}
          <div class="progress-track goal-track" role="progressbar" aria-label="${title} completion" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${percentage}">
            <span style="width: ${percentage}%"></span>
          </div>
        </div>
        <form class="goal-form goal-edit-form" data-goal-edit-form hidden>
          <label class="goal-field">Title
            <input name="title" type="text" required maxlength="200" value="${title}" />
          </label>
          <label class="goal-field">Description
            <textarea name="description" rows="2" maxlength="5000">${description}</textarea>
          </label>
          <label class="goal-field">Category
            <input name="category" type="text" maxlength="100" value="${category}" />
          </label>
          <div class="goal-form-grid">
            <label class="goal-field">Target
              <input name="targetValue" type="number" min="0" step="any" required value="${target}" />
            </label>
            <label class="goal-field">Unit
              <input name="unit" type="text" required maxlength="50" value="${unit}" />
            </label>
            <label class="goal-field">Start date
              <input name="startDate" type="date" required value="${startDate}" />
            </label>
            <label class="goal-field">End date
              <input name="endDate" type="date" required value="${endDate}" />
            </label>
          </div>
          <div class="goal-form-actions">
            <button class="button-secondary" type="button" data-goal-action="cancel-edit">Cancel</button>
            <button class="button-primary" type="submit">Save goal</button>
          </div>
        </form>
        <form class="goal-form goal-progress-form" data-goal-progress-form hidden>
          <label class="goal-field">Progress (${unit})
            <input name="progress" type="number" min="0" step="any" required value="${progress}" />
          </label>
          <div class="goal-form-actions">
            <button class="button-secondary" type="button" data-goal-action="cancel-progress">Cancel</button>
            <button class="button-primary" type="submit">Save progress</button>
          </div>
        </form>
      </div>
    </article>
  `
}

export function renderGoalRows(goals) {
  return goals.map(renderGoalRow).join('')
}

export function renderGoalPanel(goals = [], errorMessage = '') {
  const { completed, total } = summarizeGoals(goals)

  return `
    <section class="panel goals-panel" id="goals" data-goals-panel aria-labelledby="goals-title">
      <div class="panel-heading">
        <div><span class="eyebrow">MAKE IT MEANINGFUL</span><h2 id="goals-title">Monthly goals</h2></div>
        <button class="icon-button" type="button" data-goal-create-toggle aria-controls="goal-create-form" aria-expanded="false" aria-label="Add a goal"${errorMessage ? ' disabled' : ''}>${icon('plus')}</button>
      </div>
      <p class="goal-message" data-goal-message role="status" aria-live="polite"${errorMessage ? '' : ' hidden'}>${escapeHtml(errorMessage)}</p>
      <form class="goal-form goal-create-form" id="goal-create-form" data-goal-create-form hidden>
        <label class="goal-field">Title
          <input name="title" type="text" required maxlength="200" autocomplete="off" />
        </label>
        <label class="goal-field">Description
          <textarea name="description" rows="2" maxlength="5000"></textarea>
        </label>
        <label class="goal-field">Category
          <input name="category" type="text" maxlength="100" />
        </label>
        <div class="goal-form-grid">
          <label class="goal-field">Target
            <input name="targetValue" type="number" min="0" step="any" required />
          </label>
          <label class="goal-field">Unit
            <input name="unit" type="text" required maxlength="50" />
          </label>
          <label class="goal-field">Start date
            <input name="startDate" type="date" required />
          </label>
          <label class="goal-field">End date
            <input name="endDate" type="date" required />
          </label>
        </div>
        <p class="goal-form-hint">Dates are inclusive. Choose the target, unit, and date range for this goal.</p>
        <div class="goal-form-actions">
          <button class="button-secondary" type="button" data-goal-create-cancel>Cancel</button>
          <button class="button-primary" type="submit">Add goal</button>
        </div>
      </form>
      <p class="goal-summary" data-goal-summary>${completed} of ${total} goals complete</p>
      <p class="goal-empty" data-goal-empty${total === 0 && !errorMessage ? '' : ' hidden'}>No goals yet. Add one with your own target and date range.</p>
      <div class="goal-list" data-goal-list>${renderGoalRows(goals)}</div>
      <a class="text-link" href="#goals">Explore your goals ${icon('arrowUpRight')}</a>
    </section>
  `
}

export function formatGoalError(error) {
  if (error instanceof GoalValidationError) {
    return error.message
  }
  if (error instanceof GoalStorageError) {
    return `Goal storage is unavailable: ${error.message}`
  }
  if (error instanceof GoalIdentifierError) {
    return `A goal could not be created: ${error.message}`
  }
  if (error instanceof GoalNotFoundError) {
    return 'That goal no longer exists. Reload the goal list and try again.'
  }
  if (error instanceof GoalServiceDisposedError) {
    return error.message
  }
  return error instanceof Error ? error.message : 'The goal operation could not be completed.'
}

function formField(form, name) {
  return typeof form.elements.namedItem === 'function'
    ? form.elements.namedItem(name)
    : form.elements[name]
}

function requiredElement(root, selector) {
  const element = root.querySelector(selector)
  if (!element) {
    throw new Error(`Goal UI is missing ${selector}.`)
  }
  return element
}

function numericField(form, name) {
  const value = formField(form, name).value.trim()
  if (!value) {
    throw new GoalValidationError(`Goal ${name} is required.`)
  }
  return Number(value)
}

export function mountGoalUI(
  root,
  goalService,
  {
    confirmDelete = (message) => globalThis.confirm(message),
    onDataChange = () => {},
  } = {},
) {
  if (typeof onDataChange !== 'function') {
    throw new TypeError('Goal UI onDataChange must be a function.')
  }
  const panel = requiredElement(root, '[data-goals-panel]')
  const refs = {
    createToggle: requiredElement(panel, '[data-goal-create-toggle]'),
    createForm: requiredElement(panel, '[data-goal-create-form]'),
    summary: requiredElement(panel, '[data-goal-summary]'),
    empty: requiredElement(panel, '[data-goal-empty]'),
    list: requiredElement(panel, '[data-goal-list]'),
    message: requiredElement(panel, '[data-goal-message]'),
  }
  let disposed = false
  let unsubscribe = null

  function setMessage(message, isError = false) {
    refs.message.textContent = message
    refs.message.hidden = !message
    refs.message.classList.toggle('is-error', isError)
  }

  function render(goals) {
    const { completed, total } = summarizeGoals(goals)
    refs.list.innerHTML = renderGoalRows(goals)
    refs.summary.textContent = `${completed} of ${total} goals complete`
    refs.empty.hidden = total !== 0
  }

  function showForm(row, selectorToHide, selectorToShow, fieldName) {
    const display = requiredElement(row, '[data-goal-display]')
    const formToHide = row.querySelector(selectorToHide)
    const formToShow = requiredElement(row, selectorToShow)
    if (!formToHide) {
      throw new Error(`Goal UI is missing ${selectorToHide}.`)
    }
    const menu = row.querySelector('details')
    if (menu) {
      menu.open = false
    }
    display.hidden = true
    formToHide.hidden = true
    formToShow.hidden = false
    formField(formToShow, fieldName).focus()
  }

  function closeForms(row) {
    requiredElement(row, '[data-goal-display]').hidden = false
    requiredElement(row, '[data-goal-edit-form]').hidden = true
    requiredElement(row, '[data-goal-progress-form]').hidden = true
  }

  function onClick(event) {
    const createToggle = event.target.closest('[data-goal-create-toggle]')
    if (createToggle && panel.contains(createToggle)) {
      refs.createForm.hidden = !refs.createForm.hidden
      createToggle.setAttribute('aria-expanded', String(!refs.createForm.hidden))
      setMessage('')
      if (!refs.createForm.hidden) {
        formField(refs.createForm, 'title').focus()
      }
      return
    }

    const createCancel = event.target.closest('[data-goal-create-cancel]')
    if (createCancel && panel.contains(createCancel)) {
      refs.createForm.reset()
      refs.createForm.hidden = true
      refs.createToggle.setAttribute('aria-expanded', 'false')
      setMessage('')
      return
    }

    const button = event.target.closest('[data-goal-action]')
    if (!button || !panel.contains(button)) {
      return
    }
    const row = button.closest('[data-goal-row]')
    if (!row) {
      return
    }

    const goalId = row.dataset.goalId
    setMessage('')
    try {
      if (button.dataset.goalAction === 'edit') {
        showForm(row, '[data-goal-progress-form]', '[data-goal-edit-form]', 'title')
      } else if (button.dataset.goalAction === 'progress') {
        showForm(row, '[data-goal-edit-form]', '[data-goal-progress-form]', 'progress')
      } else if (button.dataset.goalAction === 'cancel-edit' || button.dataset.goalAction === 'cancel-progress') {
        closeForms(row)
      } else if (button.dataset.goalAction === 'delete') {
        const title = row.querySelector('[data-goal-title]')?.textContent ?? 'this goal'
        if (confirmDelete(`Delete "${title}"? This cannot be undone.`)) {
          goalService.deleteGoal(goalId)
        }
      }
    } catch (error) {
      setMessage(formatGoalError(error), true)
    }
  }

  function onSubmit(event) {
    const form = event.target
    const isEditForm = form.matches('[data-goal-edit-form]')
    const isProgressForm = form.matches('[data-goal-progress-form]')
    if (form !== refs.createForm && !isEditForm && !isProgressForm) {
      return
    }
    event.preventDefault()
    setMessage('')

    try {
      if (form === refs.createForm) {
        goalService.createGoal({
          title: formField(form, 'title').value,
          description: formField(form, 'description').value,
          category: formField(form, 'category').value.trim() || null,
          targetValue: numericField(form, 'targetValue'),
          unit: formField(form, 'unit').value,
          startDate: formField(form, 'startDate').value,
          endDate: formField(form, 'endDate').value,
        })
        form.reset()
        form.hidden = true
        refs.createToggle.setAttribute('aria-expanded', 'false')
        setMessage('Goal added.')
        return
      }

      const row = form.closest('[data-goal-row]')
      if (!row) {
        throw new Error('The goal being changed could not be found.')
      }
      const goalId = row.dataset.goalId
      if (isEditForm) {
        goalService.updateGoal(goalId, {
          title: formField(form, 'title').value,
          description: formField(form, 'description').value,
          category: formField(form, 'category').value.trim() || null,
          targetValue: numericField(form, 'targetValue'),
          unit: formField(form, 'unit').value,
          startDate: formField(form, 'startDate').value,
          endDate: formField(form, 'endDate').value,
        })
        setMessage('Goal updated.')
      } else {
        goalService.setGoalProgress(goalId, numericField(form, 'progress'))
        setMessage('Goal progress updated.')
      }
    } catch (error) {
      setMessage(formatGoalError(error), true)
    }
  }

  function onGoalEvent(event) {
    if (!disposed) {
      render(event.goals)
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
    unsubscribe = goalService.subscribe(onGoalEvent)
  } catch (error) {
    removeListeners()
    setMessage(`Goals could not be refreshed. ${formatGoalError(error)}`, true)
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
