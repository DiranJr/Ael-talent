/**
 * A&L Talent — Seletor de Categorias (múltipla escolha)
 * Grupo acessível de checkboxes em formato de chips, usado em
 * Áreas de Interesse e categorias de CNH.
 *
 * Uso: renderCategoryPicker() gera o HTML, bindCategoryPicker() liga os eventos
 * após a renderização e getCategoryPickerValues() lê a seleção atual.
 */

import { CNH_CATEGORIES, CNH_NONE, categoryKey, DEFAULT_INTEREST_AREAS, mergeOptions } from '../utils/categories.js'

/**
 * @param {Object} options
 * @param {string}   options.id         — id do fieldset
 * @param {string}   options.legend     — título do grupo
 * @param {string}   options.hint       — texto de apoio
 * @param {Array}    options.options    — [{ value, label }]
 * @param {string[]} options.selected   — valores já selecionados
 * @param {string}   options.exclusive  — valor que anula os demais (ex.: "Não possui")
 * @returns {string} HTML
 */
export function renderCategoryPicker({ id, legend, hint = '', options = [], selected = [], exclusive = '' }) {
  const selectedKeys = new Set(selected.map(categoryKey))
  const describedBy = [hint ? `${id}-hint` : '', `${id}-error`].filter(Boolean).join(' ')

  return `
    <fieldset class="category-picker form-group" id="${escHtml(id)}" aria-describedby="${escHtml(describedBy)}">
      <legend class="form-label">${escHtml(legend)}</legend>
      ${hint ? `<div class="form-hint category-picker__hint" id="${escHtml(id)}-hint">${escHtml(hint)}</div>` : ''}
      <div class="category-picker__options">
        ${mergeOptions(options, selected)
          .map(
            (o) => `
          <label class="category-chip">
            <input
              type="checkbox"
              name="${escHtml(id)}-option"
              value="${escHtml(o.value)}"
              ${exclusive && o.value === exclusive ? 'data-exclusive="true"' : ''}
              ${selectedKeys.has(categoryKey(o.value)) ? 'checked' : ''}
            />
            <span>${escHtml(o.label)}</span>
          </label>
        `
          )
          .join('')}
      </div>
      <div class="form-error category-picker__error" id="${escHtml(id)}-error" role="alert"></div>
    </fieldset>
  `
}

/** Seletor de áreas de interesse (lista oficial recebida de /api/filters) */
export function renderInterestAreaPicker({ id, options = [], selected = [] }) {
  return renderCategoryPicker({
    id,
    legend: 'Áreas de Interesse *',
    hint: 'Selecione todas as áreas em que deseja atuar. Clique novamente para desmarcar.',
    options: options.length ? options : DEFAULT_INTEREST_AREAS.map((area) => ({ value: area, label: area })),
    selected,
  })
}

/** Seletor de categorias de CNH, com "Não possuo CNH" exclusivo */
export function renderCnhPicker({ id, selected = [] }) {
  return renderCategoryPicker({
    id,
    legend: 'Possui CNH (Habilitação)?',
    hint: 'Marque todas as categorias da sua habilitação.',
    options: [
      { value: CNH_NONE, label: 'Não possuo CNH' },
      ...CNH_CATEGORIES.map((c) => ({ value: c.value, label: c.value })),
    ],
    selected: selected.length ? selected : [CNH_NONE],
    exclusive: CNH_NONE,
  })
}

/** Valores marcados, ou null se o seletor não estiver na tela */
export function getCategoryPickerValues(id) {
  const root = document.getElementById(id)
  if (!root) return null
  return Array.from(root.querySelectorAll('input[type="checkbox"]:checked')).map((input) => input.value)
}

export function bindCategoryPicker(id) {
  const root = document.getElementById(id)
  if (!root) return

  root.addEventListener('change', (e) => {
    const changed = e.target
    const exclusive = root.querySelector('input[data-exclusive]')

    if (exclusive) {
      const others = Array.from(root.querySelectorAll('input[type="checkbox"]')).filter((i) => i !== exclusive)
      if (changed === exclusive && exclusive.checked) {
        for (const input of others) input.checked = false
      } else {
        // Sem nenhuma outra opção marcada, a exclusiva volta a valer
        exclusive.checked = !others.some((i) => i.checked)
      }
    }

    setCategoryPickerError(id, '')
  })
}

/** Exibe (e leva o foco até) ou limpa a mensagem de erro do grupo */
export function setCategoryPickerError(id, message) {
  const root = document.getElementById(id)
  const error = document.getElementById(`${id}-error`)
  if (!root || !error) return

  error.textContent = message
  root.classList.toggle('has-error', Boolean(message))
  if (message) {
    root.scrollIntoView({ block: 'center' })
    root.querySelector('input[type="checkbox"]')?.focus({ preventScroll: true })
  }
}

function escHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}
