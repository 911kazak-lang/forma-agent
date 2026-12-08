export const ui = {
  data: null, language: 'ru', page: 'agent', drafts: new Map(), view: {},
  streams: new Map(), contexts: new Map(), approvals: null, sending: new Set()
};

export const t = (key, values = {}) => {
  const value = ui.dictionary?.[ui.language]?.[key] || ui.dictionary?.en?.['error.internal'] || 'Forma Agent';
  return value.replace(/\{(\w+)\}/g, (_, name) => values[name] ?? '—');
};

export function h(tag, attrs = {}, ...children) {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) {
    if (value == null || value === false) continue;
    if (name.startsWith('on') && typeof value === 'function') element.addEventListener(name.slice(2), value);
    else if (name === 'class') element.className = value;
    else if (name === 'checked' || name === 'selected' || name === 'disabled') element[name] = value === true;
    else element.setAttribute(name, value === true ? '' : String(value));
  }
  for (const child of children.flat(Infinity)) {
    if (child != null && child !== false) element.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  if (tag === 'select' && attrs.value != null) element.value = attrs.value;
  return element;
}

export const button = (key, action, attrs = {}, icon = '') => h('button', { type: 'button', onclick: action, ...attrs },
  icon && h('span', { class: 'glyph', 'aria-hidden': 'true' }, icon), t(key));

export const field = (key, input, hint = '') => h('label', { class: 'field' },
  h('span', {}, t(key)), input, hint && h('small', {}, hint));

export const option = (value, key) => h('option', { value }, t(key));
export const input = (attrs = {}) => h('input', { autocomplete: 'off', ...attrs });
export const valueOf = (form, id) => form.querySelector('#' + id)?.value ?? '';
export const activeTask = () => ui.data.tasks.find(task => task.id === ui.data.activeTask);
export const count = value => new Intl.NumberFormat(ui.language).format(value);
export const money = value => new Intl.NumberFormat(ui.language, {
  currency: 'USD', style: 'currency', minimumFractionDigits: 2, maximumFractionDigits: 6
}).format(value);
export const date = value => new Intl.DateTimeFormat(ui.language, { dateStyle: 'short', timeStyle: 'short' }).format(value);

export function errorText(error) {
  return t('error.' + (error?.code || 'internal'), error?.details);
}

export async function invoke(method, args) {
  const result = await window.forma.invoke(method, args);
  if (!result.ok) throw result.error;
  return result.value;
}

export function toast(key, args = {}, error = false) {
  const target = document.querySelector('#notices');
  const notice = h('div', { class: error ? 'toast error' : 'toast', role: error ? 'alert' : 'status' }, t(key, args));
  target.replaceChildren(notice);
  setTimeout(() => notice.remove(), error ? 9000 : 3100);
}

export function fail(error) { toast('error.' + (error?.code || 'internal'), error?.details, true); }

export async function work(event, task) {
  event?.preventDefault();
  const control = event?.submitter || (event?.currentTarget?.tagName === 'BUTTON' ? event.currentTarget : null);
  if (control?.disabled) return;
  if (control) control.disabled = true;
  try { return await task(); }
  catch (error) { fail(error); }
  finally { if (control) control.disabled = false; }
}

export function languages(suffix = '') {
  return h('div', { class: 'segments', role: 'group', 'aria-label': t('nav.language') },
    ['ru', 'en'].map(code => h('button', {
      id: 'locale-' + code + suffix, type: 'button', lang: code, title: t('lang.' + code),
      'aria-pressed': String(ui.language === code), onclick: event => work(event, () => ui.setLocale(code))
    }, code.toUpperCase())));
}

export function heading(title, intro, ...actions) {
  return h('section', { class: 'page-heading' }, h('div', {}, h('h1', {}, t(title)), intro && h('p', {}, t(intro))),
    actions.length > 0 && h('div', { class: 'actions' }, actions));
}

export function detailsLine(key, value) {
  return h('div', { class: 'metric' }, h('dt', {}, t(key)), h('dd', {}, value));
}

export function modal({ title, content, confirm = 'common.save', cancel = 'common.cancel', danger = false, submit, onCancel }) {
  const dialog = document.querySelector('#modal');
  if (dialog.open) dialog.close();
  const cancelCurrent = () => {
    dialog.close();
    onCancel?.();
  };
  dialog.oncancel = onCancel ? event => {
    event.preventDefault();
    cancelCurrent();
  } : null;
  const form = h('form', {
    class: 'dialog-body',
    onsubmit: async event => work(event, async () => {
      if (submit) await submit(form);
      if (dialog.open && dialog.firstElementChild === form) dialog.close();
    })
  }, h('h2', {}, t(title)), content, h('div', { class: 'actions dialog-actions' },
    button(cancel, cancelCurrent), h('button', { type: 'submit', class: danger ? 'danger' : 'primary' }, t(confirm))));
  dialog.replaceChildren(form);
  dialog.showModal();
}

export function outputBlock(text, label, attrs = {}) {
  return h('pre', { class: 'output', role: 'log', 'aria-label': t(label), tabindex: '0', ...attrs }, text || '');
}
