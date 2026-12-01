/* Add, Setup and Insights. The shell owns navigation, sessions and API transport. */
(() => {
  'use strict';
  let app, registered = false, sequence = 0;
  const mounted = new WeakMap();
  const addMode = {}, insightLoc = {};   // remembered per company: Add mode, Insights location chip
  const esc = value => app.esc(String(value ?? ''));
  const money = value => app.money(Number(value) || 0);
  const companyPath = ctx => `/companies/${encodeURIComponent(String(ctx.companyId))}`;
  const cleanIban = value => String(value || '').replace(/\s/g, '').toUpperCase();
  const formatIban = value => cleanIban(value).replace(/(.{4})(?=.)/g, '$1 ');
  function validIban(value) {
    const iban = cleanIban(value);
    if (!iban) return true;
    if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(iban)) return false;
    let remainder = 0;
    for (const char of iban.slice(4) + iban.slice(0, 4)) {
      for (const digit of /[A-Z]/.test(char) ? String(char.charCodeAt(0) - 55) : char) remainder = (remainder * 10 + Number(digit)) % 97;
    }
    return remainder === 1;
  }
  function supplierFields(id) {
    return field(id, 'reg_number', 'Registration number (optional)', 'type="text" maxlength="20" inputmode="numeric" autocomplete="off"')
      + field(id, 'iban', 'IBAN (optional)', 'type="text" maxlength="42" autocomplete="off" spellcheck="false" placeholder="EE00 0000 0000 0000 0000"');
  }
  async function patchSupplier(path, payload) {
    const response = await fetch('/api' + path, { method: 'PATCH', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    if (response.status === 401) { window.location.assign('/'); throw new Error('Your session has ended.'); }
    const data = await response.json().catch(() => null);
    if (!response.ok) throw Object.assign(new Error(typeof data?.detail === 'string' ? data.detail : 'Could not update supplier.'), { status: response.status, detail: data?.detail });
    return data;
  }
  // Heavy effects pause while the theme switch runs (the shell announces it)
  let vtBusy = false;
  document.addEventListener('orbix:vt-start', () => { vtBusy = true; });
  document.addEventListener('orbix:vt-end', () => { vtBusy = false; });
  const calm = () => vtBusy || document.documentElement.hasAttribute('data-vt') || window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // JSON request that keeps status, `detail` and a bulk `errors` array (api.post flattens them)
  async function sendJson(method, path, body) {
    let response;
    try {
      response = await fetch('/api' + path, { method, credentials: 'same-origin', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(body) });
    } catch { throw Object.assign(new Error('Could not reach Orbix. Check your connection and try again.'), { status: 0 }); }
    if (response.status === 401) { window.location.assign('/'); throw Object.assign(new Error('Your session has ended.'), { status: 401 }); }
    const data = await response.json().catch(() => null);
    if (!response.ok) {
      const detail = data?.detail;
      const text = typeof detail === 'string' ? detail
        : Array.isArray(detail) ? detail.map(item => `${item?.loc ? item.loc[item.loc.length - 1] + ': ' : ''}${item?.msg || ''}`).join('. ') : '';
      throw Object.assign(new Error(text || 'Orbix could not complete the request.'), { status: response.status, detail, errors: Array.isArray(data?.errors) ? data.errors : [] });
    }
    return data;
  }

  // ---- Spreadsheet-style parsing (dd.mm.yyyy, dd/mm/yyyy, yyyy-mm-dd; comma or dot decimals) ----
  function parseDate(raw) {
    const text = String(raw ?? '').trim();
    let match = /^(\d{4})[-./](\d{1,2})[-./](\d{1,2})$/.exec(text), y, m, d;
    if (match) [y, m, d] = [match[1], match[2], match[3]];
    else if ((match = /^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/.exec(text))) [d, m, y] = [match[1], match[2], match[3]];
    else return null;
    const iso = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    return dateValue(iso) ? iso : null;
  }
  function parseAmount(raw) {
    let text = String(raw ?? '').replace(/[\s  ]/g, '').replace(/^(?:EUR|€)|(?:EUR|€)$/gi, '');
    if (!text) return { why: 'empty' };
    if (/^-/.test(text)) return { why: 'positive' };
    if (!/^\d[\d.,]*$/.test(text)) return { why: 'format' };
    const comma = text.lastIndexOf(','), dot = text.lastIndexOf('.');
    if (comma > -1 && dot > -1) {                       // the later separator is the decimal one
      text = comma > dot ? text.replace(/\./g, '').replace(',', '.') : text.replace(/,/g, '');
    } else if (comma > -1) {
      text = /^\d{1,3}(,\d{3})+$/.test(text) ? text.replace(/,/g, '') : text.replace(',', '.');
    } else if (dot > -1 && /^\d{1,3}(\.\d{3})+$/.test(text)) text = text.replace(/\./g, '');
    const value = amountValue(text);
    if (value) return { value };
    return { why: /^0+(\.0+)?$/.test(text) ? 'positive' : 'format' };
  }

  // ---- Keyword chips editor (locations) ----
  const KW_MIN = 2, KW_MAX_LEN = 60, KW_MAX = 20;
  const kwChip = word => `<span class="oxv-kw-chip" role="listitem" data-kw="${esc(word)}"><span>${esc(word)}</span><button type="button" data-kw-remove aria-label="Remove keyword ${esc(word)}">×</button></span>`;
  function kwEditor(id, list = []) {
    return `<div class="oxv-field oxv-kw" data-kw-editor><label for="${id}-kw">Keywords (optional)</label>
      <div class="oxv-kw-box"><div class="oxv-kw-chips" role="list" aria-label="Keywords" data-kw-chips>${list.map(kwChip).join('')}</div>
      <input id="${id}-kw" class="oxv-kw-input" type="text" maxlength="${KW_MAX_LEN}" autocomplete="off" spellcheck="false" placeholder="Type a word, press Enter" aria-describedby="${id}-kw-hint ${id}-kw-error"></div>
      <p class="oxv-note" id="${id}-kw-hint">Words on an invoice that point to this location, e.g. Paide, Pärnu tn 60</p>
      <p class="oxv-kw-count" data-kw-count aria-live="polite">${list.length} of ${KW_MAX}</p>
      <p class="oxv-error" id="${id}-kw-error" data-error-for="keywords"></p></div>`;
  }
  const kwList = editor => Array.from(editor.querySelectorAll('[data-kw]'), node => node.dataset.kw);
  function kwSync(editor) {
    editor.querySelector('[data-kw-count]').textContent = `${kwList(editor).length} of ${KW_MAX}`;
  }
  function kwError(editor, message) {
    editor.querySelector('[data-error-for="keywords"]').textContent = message || '';
    const input = editor.querySelector('.oxv-kw-input');
    if (message) input.setAttribute('aria-invalid', 'true'); else input.removeAttribute('aria-invalid');
  }
  // Returns false when the word was rejected (an inline message is shown)
  function kwAdd(editor, raw) {
    const word = String(raw).replace(/\s+/g, ' ').trim();
    if (!word) return true;
    if (word.length < KW_MIN || word.length > KW_MAX_LEN) { kwError(editor, `A keyword needs ${KW_MIN} to ${KW_MAX_LEN} characters.`); return false; }
    const existing = Array.from(editor.querySelectorAll('[data-kw]')).find(node => node.dataset.kw.toLowerCase() === word.toLowerCase());
    if (existing) {                                                       // duplicates are ignored, politely
      kwError(editor, '');
      existing.classList.remove('is-dupe'); void existing.offsetWidth; existing.classList.add('is-dupe');
      return true;
    }
    if (kwList(editor).length >= KW_MAX) { kwError(editor, `A location can have at most ${KW_MAX} keywords.`); return false; }
    editor.querySelector('[data-kw-chips]').insertAdjacentHTML('beforeend', kwChip(word));
    kwError(editor, '');
    kwSync(editor);
    return true;
  }
  function kwCommit(editor) {
    const input = editor.querySelector('.oxv-kw-input');
    if (!kwAdd(editor, input.value)) { input.focus(); return false; }
    input.value = '';
    return true;
  }
  function kwReset(editor, list = []) {
    editor.querySelector('[data-kw-chips]').innerHTML = list.map(kwChip).join('');
    editor.querySelector('.oxv-kw-input').value = '';
    kwError(editor, '');
    kwSync(editor);
  }
  function kwKeydown(event) {
    const input = event.target.closest?.('.oxv-kw-input');
    if (!input || event.isComposing) return false;
    const editor = input.closest('[data-kw-editor]');
    if (event.key === 'Enter') {
      event.preventDefault();
      if (kwAdd(editor, input.value)) input.value = '';
      return true;
    }
    if (event.key === 'Backspace' && !input.value) {
      const last = editor.querySelector('[data-kw]:last-child');
      if (last) { event.preventDefault(); const word = last.dataset.kw; last.remove(); kwSync(editor); kwError(editor, ''); editor.querySelector('[data-kw-count]').textContent += ` · removed ${word}`; }
      return true;
    }
    return false;
  }
  function kwInput(event) {
    const input = event.target.closest?.('.oxv-kw-input');
    if (!input || !input.value.includes(',')) return false;               // a comma commits the word before it
    const editor = input.closest('[data-kw-editor]');
    const parts = input.value.split(',');
    const rest = parts.pop();
    let ok = true;
    parts.forEach(part => { if (!kwAdd(editor, part)) ok = false; });
    input.value = ok ? rest : parts.join(',') + (rest ? ',' + rest : '');
    return true;
  }
  function kwClick(event) {
    const remove = event.target.closest?.('[data-kw-remove]');
    if (!remove) return false;
    const editor = remove.closest('[data-kw-editor]');
    const chip = remove.closest('[data-kw]');
    const next = chip.nextElementSibling?.querySelector('[data-kw-remove]') || chip.previousElementSibling?.querySelector('[data-kw-remove]');
    chip.remove();
    kwSync(editor); kwError(editor, '');
    (next || editor.querySelector('.oxv-kw-input')).focus();
    return true;
  }

  const svg = content => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${content}</svg>`;
  const icons = {
    add: svg('<path d="M6 3h8l4 4v14H6zM14 3v5h5M9 14h6M12 11v6"/>'),
    insights: svg('<path d="M4 20V4M4 20h17M8 16v-4M13 16V8M18 16V5"/><path d="m7 8 5-4 5 1 4-3"/>'),
    setup: svg('<path d="M4 6h16M4 12h16M4 18h16"/><circle cx="9" cy="6" r="2"/><circle cx="16" cy="12" r="2"/><circle cx="8" cy="18" r="2"/>')
  };

  function scope(container, title, ctx) {
    if (mounted.has(container)) mounted.get(container)();
    container.replaceChildren();
    const root = document.createElement('div');
    root.className = 'oxv';
    container.appendChild(root);
    let disposed = false;
    const listeners = [];
    const life = {
      root, uid: `oxv-${++sequence}`,
      alive: () => !disposed && root.parentNode === container,
      on(event, handler) {
        root.addEventListener(event, handler);
        listeners.push(() => root.removeEventListener(event, handler));
      },
      header: `<header class="oxv-heading"><h1>${title}</h1><p>${esc(ctx.company?.name || 'Your company')}</p></header>`,
      loading() { root.innerHTML = life.header + '<p class="oxv-status" role="status">Loading your company data…</p>'; },
      fail(error) {
        root.innerHTML = life.header + `<div class="oxv-empty"><h2>We could not load this view</h2><p role="alert">${esc(errorMessage(error))}</p><button class="oxv-button" type="button" data-retry>Try again</button></div>`;
      },
      destroy() {
        if (disposed) return;
        disposed = true;
        listeners.forEach(remove => remove());
        if (mounted.get(container) === life.destroy) mounted.delete(container);
      }
    };
    mounted.set(container, life.destroy);
    return life;
  }

  function statusOf(error) {
    const status = Number(error?.status || error?.statusCode || error?.response?.status);
    if (status) return status;
    // The current shell flattens HTTP errors to Error(message). Keep that contract too.
    const text = String(error?.message || '');
    const code = /\berror (\d{3})\b/i.exec(text);
    if (code) return Number(code[1]);
    if (/already exists|already in use|duplicate/i.test(text)) return 409;
    if (/read.only|role.*allow|permission/i.test(text)) return 403;
    if (/session.*end|log in again/i.test(text)) return 401;
    if (/not found|company.*not.*exist/i.test(text)) return 404;
    if (/must belong|(?:supplier_id|location_id|category_id|invoice_no|issue_date|due_date|amount|payment_terms_days|name|email|address|phone):|due_date.*issue_date/i.test(text)) return 422;
    return 0;
  }
  function detailOf(error) { return error?.detail ?? error?.data?.detail ?? error?.body?.detail ?? error?.response?.data?.detail ?? error?.message; }
  function errorMessage(error) {
    const status = statusOf(error);
    if (status === 401) return 'Your session has expired. Log in again to continue.';
    if (status === 403) return 'Your role does not allow this change. Refresh to check your access.';
    if (status === 404) return 'This company or item is no longer available. Choose a company again or refresh.';
    if (status === 409) return 'An item with that name already exists. Choose a different name.';
    if (status === 422) return 'Check the highlighted fields and try again.';
    return status ? 'Orbix could not complete the request. Your entries are still here; try again shortly.'
      : 'Could not reach Orbix. Check your connection and try again.';
  }

  function dateValue(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) return null;
    const [year, month, day] = value.split('-').map(Number);
    if (year < 1 || year > 9999) return null;
    const result = new Date(0);
    result.setUTCHours(0, 0, 0, 0);
    result.setUTCFullYear(year, month - 1, day);
    return Number.isFinite(result.getTime()) && result.toISOString().slice(0, 10) === value ? result : null;
  }

  function addDays(issue, days) {
    const date = dateValue(issue);
    if (!date || !Number.isInteger(days) || days < 0) return null;
    date.setUTCDate(date.getUTCDate() + days);
    return Number.isFinite(date.getTime()) && date.getUTCFullYear() >= 1 && date.getUTCFullYear() <= 9999
      ? date.toISOString().slice(0, 10) : null;
  }

  function today() {
    const date = new Date();
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  }

  function amountValue(raw) {
    const value = raw.trim().replace(',', '.');
    if (!/^\d{1,10}(?:\.\d{1,2})?$/.test(value)) return null;
    const [whole, fraction = ''] = value.split('.');
    const cents = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
    if (!Number.isSafeInteger(cents) || cents <= 0 || cents > 999999999999) return null;
    return (cents / 100).toFixed(2);
  }

  function field(uid, name, label, options = '') {
    return `<div class="oxv-field"><label for="${uid}-${name}">${label}</label><input id="${uid}-${name}" name="${name}" aria-describedby="${uid}-${name}-error" ${options}><p class="oxv-error" id="${uid}-${name}-error" data-error-for="${name}"></p></div>`;
  }

  function clearErrors(form) {
    form.querySelectorAll('[data-error-for], [data-form-error]').forEach(node => { node.textContent = ''; });
    form.querySelectorAll('[aria-invalid]').forEach(node => node.removeAttribute('aria-invalid'));
  }

  function errors(form, messages, focus = true) {
    let first;
    Object.entries(messages).forEach(([name, message]) => {
      const target = Array.from(form.querySelectorAll('[data-error-for]')).find(node => node.dataset.errorFor === name);
      const controls = Array.from(form.elements).filter(node => node.name === name);
      if (target) target.textContent = message;
      else form.querySelector('[data-form-error]').textContent = message;
      controls.forEach(node => node.setAttribute('aria-invalid', 'true'));
      first ||= controls[0];
    });
    if (focus) (first || form.querySelector('[data-form-error]'))?.focus();
  }

  function serverErrors(form, error, invoice = false) {
    clearErrors(form);
    const status = statusOf(error), detail = detailOf(error);
    if (status === 409) {
      errors(form, invoice ? { invoice_no: 'This supplier already has that invoice number. Check the original or use another number.' }
        : { name: 'That name is already in use for this company. Choose a different name.' });
      return;
    }
    const messages = {};
    if (status === 422 && Array.isArray(detail)) {
      detail.forEach(item => {
        const key = item.loc?.[item.loc.length - 1];
        if (typeof key === 'string' && Array.from(form.elements).some(node => node.name === key)) {
          messages[key] = typeof item.msg === 'string' ? item.msg.replace(/^Value error, /, '') : 'Check this value.';
        }
      });
    } else if (status === 422 && typeof detail === 'string') {
      ['supplier_id', 'location_id', 'category_id'].forEach(key => {
        if (detail.includes(key)) messages[key] = 'Choose an item belonging to this company. Refresh if the list has changed.';
      });
      Array.from(form.elements).forEach(control => {
        if (control.name && detail.includes(control.name + ':')) messages[control.name] = detail;
      });
      if (/due_date.*issue_date/i.test(detail)) messages.due_date = 'The due date must be on or after the issue date.';
    }
    if (!Object.keys(messages).length) messages.form = errorMessage(error);
    errors(form, messages);
  }

  function renderAdd(container, ctx) {
    const life = scope(container, 'Add an invoice', ctx), { root, uid } = life;
    let suppliers = [], locations = [], categories = [], pending = false;
    let termDays = 14, manual = false, mode = addMode[ctx.companyId] === 'many' ? 'many' : 'one';
    const lookup = (rows, key, value) => rows.find(row => String(row[key]) === String(value));
    const selectedSupplier = form => lookup(suppliers, 'supplier_id', new FormData(form).get('supplier_id'));
    const select = (name, label, rows, key) => `<div class="oxv-field"><label for="${uid}-${name}">${label}</label><select id="${uid}-${name}" name="${name}" required aria-describedby="${uid}-${name}-error"><option value="">Choose ${label.toLowerCase()}</option>${rows.map(row => `<option value="${esc(row[key])}">${esc(row.name)}</option>`).join('')}</select><p class="oxv-error" id="${uid}-${name}-error" data-error-for="${name}"></p></div>`;

    function terms(form, supplier) {
      const details = form.querySelector('[data-supplier-details]');
      if (details) details.textContent = supplier ? `Registration: ${supplier.reg_number || 'Not saved'} · IBAN: ${formatIban(supplier.iban) || 'Not saved'}` : 'Choose a supplier to see its saved details.';
      termDays = Number(supplier?.payment_terms_days ?? 14);
      const choices = [...new Set([termDays, 7, 14, 30])];
      form.querySelector('[data-term-options]').innerHTML = choices.map(days => `<label class="oxv-chip"><input type="radio" name="terms" value="${days}" ${days === termDays ? 'checked' : ''}><span>${days === termDays ? 'Supplier · ' : ''}${days} days</span></label>`).join('');
      manual = false;
      form.elements.due_date.value = '';
      preview(form);
    }

    function preview(form) {
      const supplier = selectedSupplier(form);
      const issue = form.elements.issue_date.value;
      const due = form.elements.due_date.value || addDays(issue, Number(supplier?.payment_terms_days ?? 14));
      const calculated = addDays(issue, termDays);
      if (!manual && termDays !== Number(supplier?.payment_terms_days ?? 14)) form.elements.due_date.value = calculated || '';
      const shown = form.elements.due_date.value || due;
      root.querySelector('[data-due-preview]').textContent = shown && dateValue(shown) ? app.fmtDate(shown) : 'Choose a valid date';
      root.querySelector('[data-due-explain]').textContent = form.elements.due_date.value
        ? 'Due date set for this invoice only. Supplier terms stay the same.'
        : `Automatic · issue date + ${Number(supplier?.payment_terms_days ?? 14)} calendar days.`;
      const actualDays = manual && dateValue(shown) && dateValue(issue)
        ? Math.round((dateValue(shown) - dateValue(issue)) / 86400000) : termDays;
      root.querySelector('[data-dial-needle]').style.transform = `rotate(${-120 + Math.max(0, Math.min(actualDays, 60)) * 4}deg)`;
      root.querySelector('[data-dial-value]').textContent = String(actualDays);
      root.querySelector('[data-dial-value]').style.fontSize = String(actualDays).length > 5 ? '0.875rem' : '';
      const dueError = form.querySelector('[data-error-for="due_date"]');
      dueError.textContent = shown && issue && shown < issue ? 'The due date must be on or after the issue date.' : '';
      if (dueError.textContent) form.elements.due_date.setAttribute('aria-invalid', 'true');
      else form.elements.due_date.removeAttribute('aria-invalid');
      form.elements.due_date.min = issue || '0001-01-01';
    }

    // ---------- "Add several": shared defaults + a spreadsheet-like grid ----------
    const MAX_ROWS = 50, COLS = ['no', 'issue', 'amount', 'due'];
    const COL_LABEL = { no: 'Invoice number', issue: 'Issue date', amount: 'Amount', due: 'Due date' };
    const FIELD_COL = { invoice_no: 'no', issue_date: 'issue', amount: 'amount', due_date: 'due' };
    const blankRow = (issue = '') => ({ no: '', issue, amount: '', due: '', touched: {} });
    const freshBulk = () => ({ defaults: { supplier_id: '', location_id: '', category_id: '' }, rows: [blankRow(), blankRow(), blankRow()], submitTried: false, server: {} });
    let bulk = freshBulk(), singleForm = () => '';
    const cents = value => Math.round(Number(value) * 100);

    const modeSwitch = () => `<div class="oxv-mode" role="group" aria-label="How many invoices"><button type="button" data-mode="one" aria-pressed="${mode === 'one'}">One invoice</button><button type="button" data-mode="many" aria-pressed="${mode === 'many'}">Add several</button></div>`;

    function bulkMarkup() {
      return `<form class="oxv-bulk" data-bulk novalidate>
        <fieldset class="oxv-chapter"><legend>Shared by every row</legend><p class="oxv-note">Pick these once. Every invoice below gets the same supplier, location and category.</p>
          <div class="oxv-bulk-defaults">${select('supplier_id', 'Supplier', suppliers, 'supplier_id')}${select('location_id', 'Location', locations, 'location_id')}${select('category_id', 'Category', categories, 'category_id')}</div></fieldset>
        <fieldset class="oxv-chapter"><legend>The invoices</legend>
          <p class="oxv-note" id="${uid}-grid-hint">Type or paste rows from Excel or Sheets: invoice number, issue date, amount, due date. Enter moves down, arrow keys move between cells, Tab on the last cell adds a row. Leave the due date empty to use the supplier's payment terms.</p>
          <div class="oxv-paste-report" role="status" data-paste-report hidden></div>
          <div class="oxv-grid" role="grid" aria-label="Invoices to add" aria-describedby="${uid}-grid-hint">
            <div class="oxv-grid-head" role="row"><span role="columnheader">#</span><span role="columnheader">Invoice no</span><span role="columnheader">Issue date</span><span role="columnheader">Amount</span><span role="columnheader">Due date <small>optional</small></span><span role="columnheader"><span class="sr-only">Remove</span></span></div>
            <div role="rowgroup" data-grid-rows></div>
          </div>
          <button type="button" class="oxv-text-button" data-add-row>Add a row</button>
        </fieldset>
        <div class="oxv-bulk-bar glass"><div class="oxv-bulk-total"><span data-bulk-count>0 invoices</span><strong data-bulk-sum>${esc(money(0))}</strong></div>
          <p class="oxv-error" data-form-error role="alert" tabindex="-1"></p>
          <button class="oxv-button oxv-button--primary" type="submit" data-bulk-submit>Save all invoices</button></div></form>`;
    }

    function rowMarkup(index) {
      const cell = (col, extra, label) => `<div class="oxv-gcell" role="gridcell" data-lab="${label}"><input type="text" data-cell="${index}:${col}" autocomplete="off" spellcheck="false" aria-label="Row ${index + 1}, ${COL_LABEL[col].toLowerCase()}" aria-describedby="${uid}-gm-${index}" ${extra}></div>`;
      return `<div class="oxv-grow" role="row" data-row="${index}"><span class="oxv-gnum" role="rowheader">${index + 1}</span>
        ${cell('no', 'maxlength="50" placeholder="Invoice no"', 'Invoice no')}${cell('issue', 'inputmode="numeric" maxlength="10" placeholder="dd.mm.yyyy"', 'Issue date')}${cell('amount', 'inputmode="decimal" maxlength="16" placeholder="0.00"', 'Amount')}${cell('due', 'inputmode="numeric" maxlength="10" placeholder="Supplier terms"', 'Due date, optional')}
        <button type="button" class="oxv-grm" data-remove="${index}" aria-label="Remove row ${index + 1}">${svg('<path d="M6 6l12 12M18 6 6 18"/>')}</button>
        <p class="oxv-gmsg" id="${uid}-gm-${index}" data-msg></p></div>`;
    }

    const cellInput = (row, col) => root.querySelector(`[data-cell="${row}:${col}"]`);
    function focusCell(row, colIndex, select = true) {
      row = Math.max(0, Math.min(bulk.rows.length - 1, row));
      colIndex = Math.max(0, Math.min(COLS.length - 1, colIndex));
      const input = cellInput(row, COLS[colIndex]);
      if (!input) return;
      input.focus();
      if (select) input.select();
    }
    function drawRows() {
      const holder = root.querySelector('[data-grid-rows]');
      if (!holder) return;
      holder.innerHTML = bulk.rows.map((_, index) => rowMarkup(index)).join('');
      bulk.rows.forEach((row, index) => COLS.forEach(col => { cellInput(index, col).value = row[col]; }));
      paintBulk();
    }

    function validateBulk() {
      const seen = new Map();
      return bulk.rows.map((row, index) => {
        const out = { blank: !row.no.trim() && !row.amount.trim() && !row.due.trim(), err: {}, issue: null, due: null, cents: null };
        if (out.blank) return out;
        const no = row.no.trim();
        if (!no) out.err.no = 'Required.';
        else if (no.length > 50) out.err.no = 'Use 50 characters or fewer.';
        else if (seen.has(no.toLowerCase())) out.err.no = `Same number as row ${seen.get(no.toLowerCase()) + 1}.`;
        else seen.set(no.toLowerCase(), index);
        out.issue = parseDate(row.issue);
        if (!row.issue.trim()) out.err.issue = 'Required.';
        else if (!out.issue) out.err.issue = 'Not a date. Use dd.mm.yyyy or yyyy-mm-dd.';
        const amount = parseAmount(row.amount);
        if (amount.value) out.cents = cents(amount.value);
        else out.err.amount = amount.why === 'empty' ? 'Required.' : amount.why === 'positive' ? 'Must be above zero.' : 'Not an amount. Use digits with at most two decimals.';
        if (row.due.trim()) {
          out.due = parseDate(row.due);
          if (!out.due) out.err.due = 'Not a date. Use dd.mm.yyyy or yyyy-mm-dd.';
          else if (out.issue && out.due < out.issue) out.err.due = 'Due date is before the issue date.';
        }
        return out;
      });
    }

    function paintBulk() {
      const checks = validateBulk();
      const supplier = lookup(suppliers, 'supplier_id', bulk.defaults.supplier_id);
      let total = 0, count = 0, bad = 0;
      checks.forEach((check, index) => {
        const row = bulk.rows[index], node = root.querySelector(`[data-row="${index}"]`);
        if (!node) return;
        const shown = [];
        COLS.forEach(col => {
          const message = bulk.server[index]?.[col] || ((row.touched[col] || bulk.submitTried) ? check.err[col] : '');
          const input = cellInput(index, col);
          if (message) { input.setAttribute('aria-invalid', 'true'); shown.push(`${COL_LABEL[col]}: ${message}`); } else input.removeAttribute('aria-invalid');
        });
        if (bulk.server[index]?._row) shown.push(bulk.server[index]._row);
        node.querySelector('[data-msg]').textContent = shown.join(' ');
        node.classList.toggle('has-error', shown.length > 0);
        node.classList.toggle('is-blank', check.blank);
        const due = cellInput(index, 'due');
        const auto = supplier && check.issue && !row.due.trim() ? addDays(check.issue, Number(supplier.payment_terms_days ?? 14)) : '';
        due.placeholder = auto ? `Auto: ${auto}` : 'Supplier terms';
        if (!check.blank) { count += 1; if (Object.keys(check.err).length) bad += 1; if (check.cents) total += check.cents; }
      });
      root.querySelector('[data-bulk-count]').textContent = `${count} invoice${count === 1 ? '' : 's'}${bad ? ` · ${bad} to fix` : ''}`;
      root.querySelector('[data-bulk-sum]').textContent = money(total / 100);
      return checks;
    }

    function initBulk() {
      const form = root.querySelector('[data-bulk]');
      ['supplier_id', 'location_id', 'category_id'].forEach(name => { form.elements[name].value = bulk.defaults[name]; });
      drawRows();
    }

    function addRow(focus = true) {
      if (bulk.rows.length >= MAX_ROWS) { app.toast(`One batch holds up to ${MAX_ROWS} invoices.`, 'error'); return false; }
      const previous = bulk.rows[bulk.rows.length - 1];
      bulk.rows.push(blankRow(previous ? previous.issue : ''));
      drawRows();
      if (focus) focusCell(bulk.rows.length - 1, 0);
      return true;
    }
    function removeRow(index) {
      bulk.rows.splice(index, 1);
      const shifted = {};
      Object.entries(bulk.server).forEach(([key, value]) => { const n = Number(key); if (n < index) shifted[n] = value; else if (n > index) shifted[n - 1] = value; });
      bulk.server = shifted;
      if (!bulk.rows.length) bulk.rows.push(blankRow());
      drawRows();
      focusCell(Math.min(index, bulk.rows.length - 1), 0);
    }
    const rowBlank = row => !row.no.trim() && !row.amount.trim() && !row.due.trim();

    const cellOf = target => {
      const [row, col] = String(target.dataset?.cell || '').split(':');
      return col ? { row: Number(row), col, ci: COLS.indexOf(col) } : null;
    };
    function gridKeydown(event) {
      const at = cellOf(event.target);
      if (!at || event.isComposing) return;
      const input = event.target, last = bulk.rows.length - 1;
      const moveDown = () => {
        if (at.row < last) { focusCell(at.row + 1, at.ci); return; }
        if (!rowBlank(bulk.rows[at.row]) && addRow(false)) focusCell(at.row + 1, at.ci);
      };
      switch (event.key) {
        case 'Enter': event.preventDefault(); if (event.shiftKey) focusCell(at.row - 1, at.ci); else moveDown(); break;
        case 'ArrowDown': event.preventDefault(); focusCell(at.row + 1, at.ci); break;
        case 'ArrowUp': event.preventDefault(); focusCell(at.row - 1, at.ci); break;
        case 'ArrowLeft':
          if (at.ci > 0 && input.selectionStart === 0 && input.selectionEnd === 0) { event.preventDefault(); focusCell(at.row, at.ci - 1); }
          break;
        case 'ArrowRight':
          if (at.ci < COLS.length - 1 && input.selectionStart === input.value.length && input.selectionEnd === input.value.length) { event.preventDefault(); focusCell(at.row, at.ci + 1); }
          break;
        case 'Tab':
          if (!event.shiftKey && at.row === last && at.ci === COLS.length - 1 && !rowBlank(bulk.rows[at.row]) && bulk.rows.length < MAX_ROWS) {
            event.preventDefault();
            addRow(true);
          }
          break;
        default:
      }
    }

    function gridPaste(event) {
      const at = cellOf(event.target);
      if (!at) return;
      const text = String(event.clipboardData?.getData('text') ?? '').replace(/\r\n?/g, '\n').replace(/\n+$/, '');
      if (!/[\t\n]/.test(text)) return;                                  // one plain value: let the browser paste it
      event.preventDefault();
      let lines = text.split('\n').map(line => line.split('\t'));
      const notes = [];
      const readable = line => line.some(cellText => parseDate(cellText) || parseAmount(cellText).value);
      if (lines.length > 1 && !readable(lines[0]) && readable(lines[1])) { lines = lines.slice(1); notes.push('The header row was skipped.'); }
      let dropped = 0;
      lines.forEach((cells, offset) => {
        const index = at.row + offset;
        if (index >= MAX_ROWS) { dropped += 1; return; }
        while (bulk.rows.length <= index) bulk.rows.push(blankRow(bulk.rows[bulk.rows.length - 1]?.issue || ''));
        cells.forEach((raw, shift) => {
          const col = COLS[at.ci + shift];
          if (!col) return;
          let value = raw.trim();
          if (value && (col === 'issue' || col === 'due')) {
            const iso = parseDate(value);
            if (iso) value = iso; else notes.push(`Row ${index + 1}, ${COL_LABEL[col].toLowerCase()}: "${value}" is not a date.`);
          } else if (value && col === 'amount') {
            const parsed = parseAmount(value);
            if (parsed.value) value = parsed.value; else notes.push(`Row ${index + 1}, amount: "${value}" is not an amount above zero.`);
          }
          bulk.rows[index][col] = value;
          bulk.rows[index].touched[col] = true;
          if (bulk.server[index]) delete bulk.server[index][col];
        });
      });
      if (dropped) notes.push(`A batch holds up to ${MAX_ROWS} invoices, so ${dropped} pasted row${dropped === 1 ? ' was' : 's were'} left out.`);
      drawRows();
      focusCell(at.row, at.ci, false);
      const report = root.querySelector('[data-paste-report]');
      const shown = notes.slice(0, 6);
      report.innerHTML = `<strong>Pasted ${lines.length - dropped} row${lines.length - dropped === 1 ? '' : 's'}.</strong>${notes.length ? ` Check these cells, they are marked below:<ul>${shown.map(note => `<li>${esc(note)}</li>`).join('')}${notes.length > shown.length ? `<li>…and ${notes.length - shown.length} more.</li>` : ''}</ul>` : ' Every cell was understood.'}`;
      report.hidden = false;
    }

    function gridInput(event) {
      const at = cellOf(event.target);
      if (!at) return;
      bulk.rows[at.row][at.col] = event.target.value;
      if (bulk.server[at.row]) delete bulk.server[at.row][at.col];
      paintBulk();
    }
    function gridBlur(event) {
      const at = cellOf(event.target);
      if (!at || !bulk.rows[at.row]) return;
      const row = bulk.rows[at.row];
      row.touched[at.col] = true;
      let value = row[at.col].trim();
      if (value && (at.col === 'issue' || at.col === 'due')) value = parseDate(value) || value;
      if (value && at.col === 'amount') value = parseAmount(value).value || value;
      row[at.col] = value;
      event.target.value = value;
      paintBulk();
    }

    function firstBulkProblem(checks) {
      const index = checks.findIndex((check, i) => !check.blank && (Object.keys(check.err).length || bulk.server[i]));
      if (index < 0) return false;
      const col = COLS.find(name => checks[index].err[name] || bulk.server[index]?.[name]) || 'no';
      focusCell(index, COLS.indexOf(col), false);
      return true;
    }

    async function submitBulk(form) {
      if (pending || !ctx.canWrite) return;
      const banner = form.querySelector('[data-form-error]');
      clearErrors(form);
      bulk.submitTried = true; bulk.server = {};
      const checks = paintBulk();
      const invalid = {};
      ['supplier_id', 'location_id', 'category_id'].forEach((key, index) => {
        bulk.defaults[key] = form.elements[key].value;
        if (!lookup([suppliers, locations, categories][index], key, bulk.defaults[key])) invalid[key] = `Choose a ${['supplier', 'location', 'category'][index]}.`;
      });
      const used = checks.map((check, index) => (check.blank ? -1 : index)).filter(index => index >= 0);
      if (!used.length) { banner.textContent = 'Add at least one invoice row. Nothing has been sent.'; banner.focus(); return; }
      const problems = used.filter(index => Object.keys(checks[index].err).length);
      if (Object.keys(invalid).length || problems.length) {
        const parts = [];
        if (Object.keys(invalid).length) parts.push('the shared supplier, location and category');
        if (problems.length) parts.push(`${problems.length} row${problems.length === 1 ? '' : 's'}`);
        errors(form, invalid, false);
        banner.textContent = `Nothing has been sent. Fix ${parts.join(' and ')}, then save again.`;
        if (Object.keys(invalid).length) form.elements[Object.keys(invalid)[0]].focus(); else firstBulkProblem(checks);
        return;
      }
      const invoices = used.map(index => {
        const row = bulk.rows[index], check = checks[index];
        const item = { supplier_id: Number(bulk.defaults.supplier_id), location_id: Number(bulk.defaults.location_id), category_id: Number(bulk.defaults.category_id),
          invoice_no: row.no.trim(), issue_date: check.issue, amount: (check.cents / 100).toFixed(2) };
        if (check.due) item.due_date = check.due;
        return item;
      });
      pending = true;
      const submit = form.querySelector('[data-bulk-submit]');
      submit.disabled = true; submit.textContent = `Saving ${invoices.length} invoice${invoices.length === 1 ? '' : 's'}…`; form.setAttribute('aria-busy', 'true');
      try {
        const data = await sendJson('POST', `${companyPath(ctx)}/invoices/bulk`, { invoices });
        if (!life.alive()) return;
        const created = Array.isArray(data?.created) ? data.created : [];
        bulk = freshBulk();
        celebrate(created, invoices);
      } catch (error) {
        if (!life.alive()) return;
        const list = error.errors || [];
        if (error.status === 422 && list.length) {
          const fieldErrors = {};
          list.forEach(item => {
            const index = used[item.row];
            const col = FIELD_COL[item.field];
            if (index != null && col) (bulk.server[index] ||= {})[col] = item.message;
            else if (index != null) (bulk.server[index] ||= {})._row = item.message;
            else if (['supplier_id', 'location_id', 'category_id'].includes(item.field)) fieldErrors[item.field] = item.message;
          });
          const rowCount = Object.keys(bulk.server).length;
          errors(form, fieldErrors, false);
          paintBulk();
          banner.textContent = `Nothing was saved. ${list.length} problem${list.length === 1 ? '' : 's'}${rowCount ? ` in ${rowCount} row${rowCount === 1 ? '' : 's'}` : ''} found by the server. Fix the highlighted cells and save again.`;
          if (!firstBulkProblem(paintBulk()) && Object.keys(fieldErrors).length) form.elements[Object.keys(fieldErrors)[0]].focus(); else if (!rowCount) banner.focus();
        } else {
          banner.textContent = `Nothing was saved. ${error.status === 422 && typeof error.detail === 'string' ? error.detail : errorMessage(error)}`;
          banner.focus();
        }
      } finally {
        pending = false;
        if (life.alive() && form.isConnected) { submit.disabled = false; submit.textContent = 'Save all invoices'; form.removeAttribute('aria-busy'); }
      }
    }

    function celebrate(created, sent) {
      const rows = created.length ? created : sent.map(item => ({ invoice_no: item.invoice_no, amount: item.amount, due_date: item.due_date }));
      const total = rows.reduce((sum, item) => sum + (Number(item.amount) || 0), 0);
      root.innerHTML = life.header + `<section class="oxv-confirm oxv-done glass" tabindex="-1" role="status"><div class="oxv-confirm-mark">${svg('<path d="m6 12 4 4 8-9"/>')}</div>
        <h2>${rows.length} invoice${rows.length === 1 ? '' : 's'} saved in one go.</h2>
        <p class="oxv-done-total"><span data-done-sum>${esc(money(total))}</span> in total</p>
        <ol class="oxv-done-list">${rows.slice(0, MAX_ROWS).map((item, index) => `<li style="--i:${Math.min(index, 14)}"><span class="oxv-done-no">${esc(item.invoice_no)}</span><span>${item.due_date ? `Due ${esc(app.fmtDate(item.due_date))}` : ''}</span><strong>${esc(money(item.amount))}</strong></li>`).join('')}</ol>
        <div class="oxv-actions"><button type="button" class="oxv-button oxv-button--primary" data-go="invoices">View invoices</button><button type="button" class="oxv-button" data-another>Add more</button></div></section>`;
      root.querySelector('.oxv-confirm').focus();
      app.toast(`${rows.length} invoice${rows.length === 1 ? '' : 's'} added`, 'ok');
      const sum = root.querySelector('[data-done-sum]');
      if (sum && !calm()) {
        const start = performance.now();
        (function tick(now) {
          if (!life.alive() || !sum.isConnected) return;
          const progress = Math.min(1, (now - start) / 800);
          sum.textContent = money(total * (1 - (1 - progress) ** 3));
          if (progress < 1) requestAnimationFrame(tick); else sum.textContent = money(total);
        })(start);
      }
    }

    function renderPanel() {
      const panel = root.querySelector('[data-panel]');
      if (!panel) return;
      panel.innerHTML = mode === 'one' ? singleForm() : bulkMarkup();
      if (mode === 'one') terms(panel.querySelector('form'), null); else initBulk();
    }

    async function load() {
      life.loading();
      if (!ctx.companyId) {
        root.innerHTML = life.header + '<div class="oxv-empty"><h2>Choose a company first</h2><p>Use the company switcher to choose where this invoice belongs.</p></div>';
        return;
      }
      try {
        [suppliers, locations, categories] = await Promise.all(['suppliers', 'locations', 'categories'].map(name => app.api.get(`${companyPath(ctx)}/${name}`)));
        if (!life.alive()) return;
        locations = locations.filter(row => row.is_active !== false && row.is_active !== 0);
        const missing = [['suppliers', suppliers], ['active locations', locations], ['categories', categories]].filter(([, rows]) => !rows.length).map(([name]) => name);
        if (missing.length) {
          root.innerHTML = life.header + `<div class="oxv-empty"><div class="oxv-empty-icon">${icons.setup}</div><h2>A little setup, then your first invoice</h2><p>Add ${esc(missing.join(', '))} for this company. These keep every invoice connected to the right people and place.</p><button type="button" class="oxv-button oxv-button--primary" data-go="setup">Open Setup</button>${!ctx.canWrite ? '<p class="oxv-note">Ask an owner or accountant to add the missing items.</p>' : ''}</div>`;
          return;
        }
        if (!ctx.canWrite) {
          root.innerHTML = life.header + '<div class="oxv-empty"><h2>You have view-only access</h2><p>An owner or accountant can add invoices. You can still explore reports and existing invoices.</p><button type="button" class="oxv-button" data-go="invoices">View invoices</button></div>';
          return;
        }
        singleForm = () => `<form class="oxv-invoice" novalidate>
          <div class="oxv-invoice-main">
            <fieldset class="oxv-chapter"><legend>Who is it from?</legend><p class="oxv-note">Pick the supplier named on the invoice.</p>
              <div class="oxv-chips" role="group" aria-label="Supplier">${suppliers.map(row => `<label class="oxv-chip"><input type="radio" name="supplier_id" value="${esc(row.supplier_id)}" required aria-describedby="${uid}-supplier-error"><span>${esc(row.name)}</span></label>`).join('')}</div><p class="oxv-error" id="${uid}-supplier-error" data-error-for="supplier_id"></p>
              <p class="oxv-supplier-details" data-supplier-details></p><button class="oxv-text-button" type="button" data-go="import">Import from PDF</button>
              ${field(uid, 'invoice_no', 'Invoice number', 'type="text" required maxlength="50" autocomplete="off" placeholder="As printed on the invoice"')}
            </fieldset>
            <fieldset class="oxv-chapter"><legend>Where does it belong?</legend><div class="oxv-two">${select('location_id', 'Location', locations, 'location_id')}${select('category_id', 'Category', categories, 'category_id')}</div></fieldset>
            <fieldset class="oxv-chapter"><legend>What is the total?</legend>
              <div class="oxv-amount"><label for="${uid}-amount">Invoice amount</label><input id="${uid}-amount" name="amount" type="text" inputmode="decimal" required maxlength="14" autocomplete="off" placeholder="0.00" aria-describedby="${uid}-amount-hint ${uid}-amount-error"><output data-money aria-live="off">${esc(money(0))}</output></div><p id="${uid}-amount-hint" class="oxv-note">Total including tax. Up to two decimal places.</p><p class="oxv-error" id="${uid}-amount-error" data-error-for="amount"></p>
            </fieldset>
          </div>
          <aside class="oxv-schedule glass" aria-label="Payment schedule">
            <h2>Give it a due date</h2>${field(uid, 'issue_date', 'Issue date', `type="date" required min="0001-01-01" max="9999-12-31" value="${today()}"`)}
            <fieldset class="oxv-terms"><legend>Payment terms</legend><div class="oxv-dial" aria-hidden="true"><svg viewBox="0 0 104 104"><circle cx="52" cy="52" r="44"/><path d="M14 74A44 44 0 1 1 90 74"/><line data-dial-needle x1="52" y1="52" x2="52" y2="18"/></svg><span><b data-dial-value>14</b><small>days</small></span></div><div class="oxv-chips oxv-term-options" data-term-options></div><p class="oxv-note">Presets override this invoice only.</p></fieldset>
            ${field(uid, 'due_date', 'Override due date (optional)', 'type="date" min="0001-01-01" max="9999-12-31"')}
            <button type="button" class="oxv-text-button" data-auto-date>Use supplier terms</button>
            <div class="oxv-due"><span>Due on</span><output data-due-preview aria-live="polite" aria-atomic="true"></output><p class="oxv-note" data-due-explain></p></div>
            <p class="oxv-error" data-form-error role="alert" tabindex="-1"></p><button class="oxv-button oxv-button--primary" type="submit">Save invoice</button>
          </aside></form>`;
        root.innerHTML = life.header + modeSwitch() + '<div data-panel></div>';
        renderPanel();
      } catch (error) { if (life.alive()) life.fail(error); }
    }

    life.on('click', event => {
      const button = event.target.closest('button');
      if (!button) return;
      if (button.hasAttribute('data-retry') || button.hasAttribute('data-another')) load();
      if (button.dataset.go) app.go(button.dataset.go);
      if (button.hasAttribute('data-auto-date')) {
        const form = root.querySelector('form');
        terms(form, selectedSupplier(form));
      }
    });
    life.on('click', event => {
      const button = event.target.closest('button');
      if (!button) return;
      if (button.dataset.mode && button.dataset.mode !== mode) {
        mode = addMode[ctx.companyId] = button.dataset.mode;
        root.querySelectorAll('[data-mode]').forEach(node => node.setAttribute('aria-pressed', String(node.dataset.mode === mode)));
        renderPanel();
      }
      if (button.hasAttribute('data-add-row')) addRow(true);
      if (button.hasAttribute('data-remove')) removeRow(Number(button.dataset.remove));
    });
    life.on('keydown', gridKeydown);
    life.on('paste', gridPaste);
    life.on('input', event => { if (event.target.closest?.('[data-grid-rows]')) gridInput(event); });
    life.on('focusout', event => { if (event.target.closest?.('[data-grid-rows]')) gridBlur(event); });
    life.on('change', event => {
      const select = event.target;
      if (!select.matches?.('select') || !select.closest('[data-bulk]')) return;
      bulk.defaults[select.name] = select.value;
      const form = select.form, note = form.querySelector(`[data-error-for="${select.name}"]`);
      if (note) note.textContent = '';
      select.removeAttribute('aria-invalid');
      paintBulk();
    });
    life.on('input', event => {
      const form = event.target.form;
      if (!form || !form.classList.contains('oxv-invoice')) return;
      if (event.target.name === 'amount') {
        const value = amountValue(event.target.value);
        root.querySelector('[data-money]').textContent = value ? money(value) : '—';
      }
      if (event.target.name === 'due_date') {
        if (!event.target.value) { terms(form, selectedSupplier(form)); return; }
        manual = true;
        form.querySelectorAll('[name="terms"]').forEach(radio => { radio.checked = false; });
      }
      if (['due_date', 'issue_date'].includes(event.target.name)) preview(form);
    });
    life.on('change', event => {
      const form = event.target.form;
      if (!form || !form.classList.contains('oxv-invoice')) return;
      if (event.target.name === 'supplier_id') terms(form, selectedSupplier(form));
      if (event.target.name === 'terms') {
        termDays = Number(event.target.value); manual = false;
        form.elements.due_date.value = termDays === Number(selectedSupplier(form)?.payment_terms_days ?? 14)
          ? '' : addDays(form.elements.issue_date.value, termDays) || '';
        preview(form);
      }
    });
    life.on('submit', async event => {
      event.preventDefault();
      if (event.target.matches('[data-bulk]')) { submitBulk(event.target); return; }
      if (pending || !ctx.canWrite) return;
      const form = event.target, values = new FormData(form), invalid = {};
      clearErrors(form);
      ['supplier_id', 'location_id', 'category_id'].forEach((key, index) => {
        if (!lookup([suppliers, locations, categories][index], key, values.get(key))) invalid[key] = `Choose a ${['supplier', 'location', 'category'][index]}.`;
      });
      const invoiceNo = String(values.get('invoice_no') || '').trim();
      const amount = amountValue(String(values.get('amount') || ''));
      const issue = String(values.get('issue_date') || ''), due = String(values.get('due_date') || '');
      if (!invoiceNo || invoiceNo.length > 50) invalid.invoice_no = 'Enter the invoice number, using 50 characters or fewer.';
      if (!amount) invalid.amount = 'Enter an amount above zero, up to 9,999,999,999.99, with at most two decimals.';
      if (!dateValue(issue)) invalid.issue_date = 'Choose a valid issue date.';
      if (due && (!dateValue(due) || due < issue)) invalid.due_date = 'The due date must be on or after the issue date.';
      if (!due && !addDays(issue, Number(selectedSupplier(form)?.payment_terms_days ?? 14))) invalid.due_date = 'Supplier terms exceed the date range. Set a valid override date.';
      if (Object.keys(invalid).length) { errors(form, invalid); return; }
      const payload = { supplier_id: Number(values.get('supplier_id')), location_id: Number(values.get('location_id')),
        category_id: Number(values.get('category_id')), invoice_no: invoiceNo, amount, issue_date: issue, due_date: due || null };
      pending = true;
      const submit = form.querySelector('[type="submit"]');
      submit.disabled = true; submit.textContent = 'Saving invoice…'; form.setAttribute('aria-busy', 'true');
      try {
        const invoice = await app.api.post(`${companyPath(ctx)}/invoices`, payload);
        if (!life.alive()) return;
        root.innerHTML = life.header + `<section class="oxv-confirm glass" tabindex="-1" role="status"><div class="oxv-confirm-mark">${svg('<path d="m6 12 4 4 8-9"/>')}</div><h2>Invoice saved. One less thing to track.</h2><p><strong>${esc(invoice.invoice_no)}</strong> · ${esc(money(invoice.amount))}</p><p>Due ${esc(app.fmtDate(invoice.due_date))}. Orbix will keep it in your invoice list.</p><div class="oxv-actions"><button type="button" class="oxv-button oxv-button--primary" data-another>Add another</button><button type="button" class="oxv-button" data-go="invoices">View invoices</button></div></section>`;
        root.querySelector('.oxv-confirm').focus();
        app.toast('Invoice added', 'ok');
      } catch (error) { if (life.alive()) serverErrors(form, error, true); }
      finally {
        pending = false;
        if (life.alive() && form.isConnected) { submit.disabled = false; submit.textContent = 'Save invoice'; form.removeAttribute('aria-busy'); }
      }
    });
    load();
    return life.destroy;
  }

  function renderSetup(container, ctx) {
    const life = scope(container, 'Make Orbix yours', ctx), { root, uid } = life;
    const kinds = ['locations', 'suppliers', 'categories'];
    const singular = { locations: 'location', suppliers: 'supplier', categories: 'category' };
    let lists = {}, active = 'locations', pending = false;

    const isOff = row => row.is_active === false || row.is_active === 0;
    function locationRow(row) {
      const off = isOff(row), keywords = row.keywords || [];
      const meta = [row.address, row.phone].filter(Boolean).map(value => `<span>${esc(value)}</span>`).join('');
      return `<li class="oxv-loc${off ? ' is-off' : ''}" data-loc-id="${esc(row.location_id)}"><span class="oxv-list-orbit" aria-hidden="true"></span><div><strong>${esc(row.name)}${off ? ' <em class="oxv-off-tag">Inactive</em>' : ''}</strong>${meta}${keywords.length ? `<div class="oxv-kw-view" role="group" aria-label="Keywords for ${esc(row.name)}">${keywords.map(word => `<span class="oxv-kw-pill">${esc(word)}</span>`).join('')}</div>` : ''}${ctx.canWrite ? `<button type="button" class="oxv-text-button" data-edit-loc="${esc(row.location_id)}" aria-expanded="false">Edit location</button><div data-edit-slot></div>` : ''}</div></li>`;
    }
    function locationEditForm(row) {
      const id = `${uid}-loc-${row.location_id}`;
      return `<form class="oxv-loc-edit" data-kind="locations" data-edit-id="${esc(row.location_id)}" novalidate><fieldset><legend>Edit ${esc(row.name)}</legend>
        ${field(id, 'name', 'Name', 'type="text" required maxlength="100" autocomplete="off"')}
        ${field(id, 'address', 'Address (optional)', 'type="text" maxlength="200" autocomplete="off"')}
        ${field(id, 'phone', 'Phone (optional)', 'type="tel" maxlength="30" autocomplete="off"')}
        <label class="oxv-switch"><input type="checkbox" role="switch" name="is_active"><span class="oxv-switch-track" aria-hidden="true"></span><span class="oxv-switch-text"><b>Active</b><small>Inactive locations are hidden from the pickers when you add or import invoices. Their invoices stay.</small></span></label>
        ${kwEditor(id, row.keywords || [])}
        <p data-form-error class="oxv-error" role="alert" tabindex="-1"></p>
        <div class="oxv-actions"><button type="submit" class="oxv-button oxv-button--primary">Save location</button><button type="button" class="oxv-text-button" data-cancel-edit>Cancel</button></div></fieldset></form>`;
    }
    // Map a server error onto the location form (409 name, 422 field or keyword problems)
    function locationErrors(form, error) {
      clearErrors(form);
      const status = statusOf(error), detail = detailOf(error), messages = {};
      const names = ['name', 'address', 'phone', 'keywords'];
      if (status === 409) messages.name = typeof detail === 'string' && detail ? detail : 'A location with this name already exists in this company. Choose a different name.';
      else if (status === 422 && Array.isArray(detail)) {
        detail.forEach(item => {
          const key = (item.loc || []).find(part => names.includes(part));
          if (key) messages[key] = typeof item.msg === 'string' ? item.msg.replace(/^Value error, /, '') : 'Check this value.';
        });
      } else if (status === 422 && typeof detail === 'string') {
        const key = /keyword/i.test(detail) ? 'keywords' : names.find(name => new RegExp(`\\b${name}\\b`, 'i').test(detail));
        messages[key || 'form'] = detail;
      } else if (status === 404) messages.form = 'This location no longer exists. Refresh the page to see the current list.';
      if (!Object.keys(messages).length) messages.form = errorMessage(error);
      errors(form, messages, false);
      const editor = form.querySelector('[data-kw-editor]');
      if (editor && messages.keywords) editor.querySelector('.oxv-kw-input').setAttribute('aria-invalid', 'true');
      const first = names.find(name => messages[name]);
      (first === 'keywords' ? editor?.querySelector('.oxv-kw-input') : first ? form.elements[first] : form.querySelector('[data-form-error]'))?.focus();
    }
    async function submitLocation(form) {
      const editing = form.dataset.editId, values = new FormData(form), invalid = {};
      clearErrors(form);
      const name = String(values.get('name') || '').trim(), address = String(values.get('address') || '').trim(), phone = String(values.get('phone') || '').trim();
      if (!name || name.length > 100) invalid.name = 'Enter a name of 100 characters or fewer.';
      if (address.length > 200) invalid.address = 'Use 200 characters or fewer.';
      if (phone.length > 30) invalid.phone = 'Use 30 characters or fewer.';
      if (Object.keys(invalid).length) { errors(form, invalid); return; }
      const editor = form.querySelector('[data-kw-editor]');
      if (!kwCommit(editor)) return;
      const payload = { name, address: address || null, phone: phone || null, keywords: kwList(editor) };
      if (editing) payload.is_active = form.elements.is_active.checked;
      pending = true;
      let saved = false;
      root.querySelectorAll('[role="tab"]').forEach(tab => { tab.disabled = true; });
      const group = form.querySelector('fieldset'), submit = form.querySelector('[type="submit"]');
      group.disabled = true; submit.textContent = editing ? 'Saving…' : 'Adding…'; form.setAttribute('aria-busy', 'true');
      try {
        const row = editing ? await sendJson('PATCH', `${companyPath(ctx)}/locations/${encodeURIComponent(editing)}`, payload)
          : await sendJson('POST', `${companyPath(ctx)}/locations`, payload);
        if (!life.alive()) return;
        const fresh = { keywords: payload.keywords, ...row };
        saved = true;
        if (editing) {
          const index = lists.locations.findIndex(item => String(item.location_id) === editing);
          lists.locations[index] = { ...lists.locations[index], ...fresh };
          const item = root.querySelector(`[data-loc-id="${CSS.escape(editing)}"]`);
          item.outerHTML = locationRow(lists.locations[index]);
          const again = root.querySelector(`[data-edit-loc="${CSS.escape(editing)}"]`);
          if (again) again.focus();
          app.toast(isOff(fresh) ? 'Location saved. It is now inactive.' : 'Location saved', 'ok');
        } else {
          lists.locations.push(fresh);
          root.querySelector('[data-list="locations"]').innerHTML = listMarkup('locations');
          root.querySelector('[data-count="locations"]').textContent = String(lists.locations.length);
          form.reset();
          kwReset(editor);
          app.toast('Location added', 'ok');
        }
      } catch (error) { if (life.alive()) { group.disabled = false; locationErrors(form, error); } }
      finally {
        pending = false;
        if (life.alive()) {
          root.querySelectorAll('[role="tab"]').forEach(tab => { tab.disabled = false; });
          if (form.isConnected) { group.disabled = false; submit.textContent = editing ? 'Save location' : 'Add location'; form.removeAttribute('aria-busy'); if (saved && !editing) form.elements.name.focus(); }
        }
      }
    }

    function listMarkup(kind) {
      const rows = lists[kind] || [];
      if (!rows.length) return `<li class="oxv-list-empty">No ${kind} yet. ${ctx.canWrite ? 'Add your first one alongside this list.' : 'An owner or accountant can add them.'}</li>`;
      return rows.map(row => {
        if (kind === 'locations') return locationRow(row);
        const meta = kind === 'suppliers' ? [row.email, `${row.payment_terms_days} day payment terms`, row.reg_number ? `Registration: ${row.reg_number}` : '', row.iban ? `IBAN: ${formatIban(row.iban)}` : '']
          : kind === 'locations' ? [row.address, row.phone, row.is_active === false || row.is_active === 0 ? 'Inactive' : ''] : [];
        return `<li><span class="oxv-list-orbit" aria-hidden="true"></span><div><strong>${esc(row.name)}</strong>${meta.filter(Boolean).map(value => `<span>${esc(value)}</span>`).join('')}${kind === 'suppliers' ? `${row.has_template ? '<span class="oxv-template-tag">Template ready</span>' : ''}${ctx.canWrite ? `<button type="button" class="oxv-text-button" data-edit-supplier="${esc(row.supplier_id)}">Edit supplier details</button><div data-edit-slot></div>` : ''}` : ''}</div></li>`;
      }).join('');
    }

    function addForm(kind) {
      if (!ctx.canWrite) return '<p class="oxv-note oxv-readonly">You have view-only access. Ask an owner or accountant to add items.</p>';
      const id = `${uid}-${kind}`;
      return `<form class="oxv-setup-form" data-kind="${kind}" novalidate><fieldset><legend>Add a ${singular[kind]}</legend>
        ${field(id, 'name', 'Name', `type="text" required maxlength="${kind === 'categories' ? 50 : 100}" autocomplete="off"`)}
        ${kind === 'locations' ? field(id, 'address', 'Address (optional)', 'type="text" maxlength="200" autocomplete="street-address"') + field(id, 'phone', 'Phone (optional)', 'type="tel" maxlength="30" autocomplete="tel"') + kwEditor(id) : ''}
        ${kind === 'suppliers' ? field(id, 'email', 'Email (optional)', 'type="email" maxlength="100" autocomplete="email"') + `<div class="oxv-field"><label for="${id}-payment_terms_days">Payment terms, in days</label><div class="oxv-stepper"><button type="button" data-step="-1" aria-label="One day fewer">−</button><input id="${id}-payment_terms_days" type="number" name="payment_terms_days" value="14" min="0" max="2147483647" step="1" required inputmode="numeric" aria-describedby="${id}-payment_terms_days-error"><button type="button" data-step="1" aria-label="One day more">+</button></div><div class="oxv-presets">${[7, 14, 30].map(days => `<button type="button" data-preset="${days}" aria-pressed="${days === 14}">${days} days</button>`).join('')}</div><p class="oxv-error" id="${id}-payment_terms_days-error" data-error-for="payment_terms_days"></p></div>` : ''}
        ${kind === 'suppliers' ? supplierFields(id) : ''}
        <p data-form-error class="oxv-error" role="alert" tabindex="-1"></p><button type="submit" class="oxv-button oxv-button--primary">Add ${singular[kind]}</button></fieldset></form>`;
    }

    function activate(kind, focus = false) {
      active = kind;
      root.querySelectorAll('[role="tab"]').forEach(tab => {
        const selected = tab.dataset.kind === kind;
        tab.setAttribute('aria-selected', String(selected)); tab.tabIndex = selected ? 0 : -1;
        if (selected && focus) tab.focus();
      });
      root.querySelectorAll('[role="tabpanel"]').forEach(panel => { panel.hidden = panel.dataset.kind !== kind; });
    }

    async function load() {
      life.loading();
      if (!ctx.companyId) { root.innerHTML = life.header + '<p class="oxv-note">Choose a company from the company switcher to begin.</p>'; return; }
      try {
        const result = await Promise.all(kinds.map(kind => app.api.get(`${companyPath(ctx)}/${kind}`)));
        if (!life.alive()) return;
        lists = Object.fromEntries(kinds.map((kind, index) => [kind, result[index]]));
        root.innerHTML = life.header + `<p class="oxv-intro">A place for each invoice. Set up your locations, suppliers and categories once.</p><div class="oxv-tabs" role="tablist" aria-label="Company setup">${kinds.map(kind => `<button type="button" role="tab" id="${uid}-tab-${kind}" data-kind="${kind}" aria-controls="${uid}-panel-${kind}" aria-selected="false" tabindex="-1">${kind[0].toUpperCase() + kind.slice(1)} <span data-count="${kind}">${lists[kind].length}</span></button>`).join('')}</div>
          ${kinds.map(kind => `<section class="oxv-setup-panel" id="${uid}-panel-${kind}" data-kind="${kind}" role="tabpanel" aria-labelledby="${uid}-tab-${kind}" hidden><div class="oxv-directory"><h2>${kind[0].toUpperCase() + kind.slice(1)}</h2><ul class="oxv-directory-list" data-list="${kind}">${listMarkup(kind)}</ul></div><div class="oxv-setup-side glass">${addForm(kind)}</div></section>`).join('')}`;
        activate(active);
      } catch (error) { if (life.alive()) life.fail(error); }
    }

    function updatePresets(form) {
      form.querySelectorAll('[data-preset]').forEach(button => button.setAttribute('aria-pressed', String(Number(button.dataset.preset) === Number(form.elements.payment_terms_days.value))));
    }
    life.on('click', event => {
      const button = event.target.closest('button');
      if (!button) return;
      if (button.hasAttribute('data-retry')) load();
      if (button.hasAttribute('data-cancel-edit')) {
        const slot = button.closest('[data-edit-slot]'), opener = slot.previousElementSibling;
        slot.replaceChildren();
        if (opener) { opener.setAttribute('aria-expanded', 'false'); opener.focus(); }
      }
      if (button.hasAttribute('data-edit-loc') && ctx.canWrite && !pending) {
        const slot = button.nextElementSibling;
        if (slot.firstElementChild) { slot.replaceChildren(); button.setAttribute('aria-expanded', 'false'); return; }
        const row = lists.locations.find(item => String(item.location_id) === button.dataset.editLoc);
        if (!row) return;
        slot.innerHTML = locationEditForm(row);
        button.setAttribute('aria-expanded', 'true');
        const form = slot.querySelector('form');
        form.elements.name.value = row.name ?? ''; form.elements.address.value = row.address ?? ''; form.elements.phone.value = row.phone ?? '';
        form.elements.is_active.checked = !isOff(row);
        form.elements.name.focus();
      }
      if (button.hasAttribute('data-edit-supplier') && ctx.canWrite && !pending) {
        const row = lists.suppliers.find(item => String(item.supplier_id) === button.dataset.editSupplier);
        if (!row) return;
        const slot = button.nextElementSibling, id = `${uid}-edit-${row.supplier_id}`;
        slot.innerHTML = `<form class="oxv-supplier-edit" data-kind="suppliers" data-edit-id="${esc(row.supplier_id)}" novalidate><fieldset><legend>Edit ${esc(row.name)}</legend>${field(id, 'email', 'Email (optional)', 'type="email" maxlength="100"')}${field(id, 'payment_terms_days', 'Payment terms, in days', 'type="number" min="0" max="2147483647" required')}${supplierFields(id)}<p data-form-error class="oxv-error" role="alert" tabindex="-1"></p><div class="oxv-actions"><button type="submit" class="oxv-button oxv-button--primary">Save details</button><button type="button" class="oxv-text-button" data-cancel-edit>Cancel</button></div></fieldset></form>`;
        const form = slot.querySelector('form');
        ['email', 'payment_terms_days', 'reg_number', 'iban'].forEach(key => { form.elements[key].value = key === 'iban' ? formatIban(row[key]) : row[key] ?? ''; });
        form.elements.email.focus();
      }
      if (button.getAttribute('role') === 'tab') activate(button.dataset.kind);
      if (button.hasAttribute('data-step') || button.hasAttribute('data-preset')) {
        const form = button.form;
        const input = form.elements.payment_terms_days;
        input.value = String(button.hasAttribute('data-preset') ? Number(button.dataset.preset)
          : Math.min(2147483647, Math.max(0, (Number(input.value) || 0) + Number(button.dataset.step))));
        updatePresets(form);
      }
    });
    life.on('input', event => { if (event.target.name === 'payment_terms_days') updatePresets(event.target.form); else kwInput(event); });
    life.on('click', kwClick);
    life.on('keydown', kwKeydown);
    life.on('focusout', event => { if (event.target.name === 'iban') event.target.value = formatIban(event.target.value); });
    life.on('keydown', event => {
      if (event.target.getAttribute('role') !== 'tab') return;
      let index = kinds.indexOf(active);
      if (event.key === 'ArrowRight') index = (index + 1) % kinds.length;
      else if (event.key === 'ArrowLeft') index = (index + kinds.length - 1) % kinds.length;
      else if (event.key === 'Home') index = 0;
      else if (event.key === 'End') index = kinds.length - 1;
      else return;
      event.preventDefault(); activate(kinds[index], true);
    });
    life.on('submit', async event => {
      event.preventDefault();
      if (pending || !ctx.canWrite) return;
      if (event.target.dataset.kind === 'locations') { submitLocation(event.target); return; }
      const form = event.target, kind = form.dataset.kind, values = new FormData(form), invalid = {};
      clearErrors(form);
      const editing = form.dataset.editId;
      const name = String(values.get('name') || '').trim();
      if (!editing && (!name || name.length > (kind === 'categories' ? 50 : 100))) invalid.name = `Enter a name of ${kind === 'categories' ? 50 : 100} characters or fewer.`;
      const payload = editing ? {} : { name };
      if (kind === 'locations') {
        payload.address = String(values.get('address') || '').trim() || null;
        payload.phone = String(values.get('phone') || '').trim() || null;
        if (payload.address?.length > 200) invalid.address = 'Use 200 characters or fewer.';
        if (payload.phone?.length > 30) invalid.phone = 'Use 30 characters or fewer.';
      }
      if (kind === 'suppliers') {
        payload.email = String(values.get('email') || '').trim() || null;
        payload.payment_terms_days = Number(values.get('payment_terms_days'));
        payload.reg_number = String(values.get('reg_number') || '').replace(/\s/g, '') || null;
        payload.iban = cleanIban(values.get('iban')) || null;
        if (payload.reg_number && !/^\d{1,20}$/.test(payload.reg_number)) invalid.reg_number = 'Use digits only, up to 20.';
        if (!validIban(payload.iban)) invalid.iban = 'Enter a valid IBAN. Check the country code and check digits.';
        if (payload.email && (!form.elements.email.validity.valid || payload.email.length > 100)) invalid.email = 'Enter a valid email address, using 100 characters or fewer.';
        if (values.get('payment_terms_days') === '' || !Number.isInteger(payload.payment_terms_days) || payload.payment_terms_days < 0 || payload.payment_terms_days > 2147483647) invalid.payment_terms_days = 'Use a whole number of days from 0 to 2,147,483,647.';
      }
      if (Object.keys(invalid).length) { errors(form, invalid); return; }
      pending = true;
      let added = false;
      root.querySelectorAll('[role="tab"]').forEach(tab => { tab.disabled = true; });
      const group = form.querySelector('fieldset'), submit = form.querySelector('[type="submit"]');
      group.disabled = true; submit.textContent = editing ? 'Saving…' : 'Adding…'; form.setAttribute('aria-busy', 'true');
      try {
        const row = editing ? await patchSupplier(`${companyPath(ctx)}/suppliers/${encodeURIComponent(editing)}`, payload) : await app.api.post(`${companyPath(ctx)}/${kind}`, payload);
        if (!life.alive()) return;
        if (editing) {
          const index = lists.suppliers.findIndex(item => String(item.supplier_id) === editing);
          lists.suppliers[index] = { ...lists.suppliers[index], ...payload, ...row };
        } else lists[kind].push(row);
        added = true;
        root.querySelector(`[data-list="${kind}"]`).innerHTML = listMarkup(kind);
        root.querySelector(`[data-count="${kind}"]`).textContent = String(lists[kind].length);
        form.reset();
        if (kind === 'suppliers') updatePresets(form);
        app.toast(editing ? 'Supplier details saved' : `${singular[kind][0].toUpperCase() + singular[kind].slice(1)} added`, 'ok');
      } catch (error) { if (life.alive()) { group.disabled = false; serverErrors(form, error); } }
      finally {
        pending = false;
        if (life.alive()) {
          group.disabled = false; submit.textContent = editing ? 'Save details' : `Add ${singular[kind]}`; form.removeAttribute('aria-busy');
          root.querySelectorAll('[role="tab"]').forEach(tab => { tab.disabled = false; });
          if (added && !editing) form.elements.name.focus();
          if (added && editing) Array.from(root.querySelectorAll('[data-edit-supplier]')).find(button => button.dataset.editSupplier === editing)?.focus();
        }
      }
    });
    load();
    return life.destroy;
  }

  const numeric = value => Number.isFinite(Number(value)) ? Number(value) : 0;
  const monthLabel = value => {
    const date = dateValue(String(value).slice(0, 10));
    return date ? new Intl.DateTimeFormat(undefined, { month: 'short', year: 'numeric', timeZone: 'UTC' }).format(date) : String(value);
  };
  const delta = row => row.change == null ? 'First recorded month'
    : `${numeric(row.change) > 0 ? '+' : numeric(row.change) < 0 ? '−' : ''}${money(Math.abs(numeric(row.change)))}`;

  function spendChart(rows, title, id) {
    if (!rows.length) return '<div class="oxv-chart-empty"><p>No invoice spend yet.</p><p class="oxv-note">Add an invoice to start seeing where the money goes.</p></div>';
    const max = rows.reduce((largest, row) => Math.max(largest, numeric(row.total_spend)), 1);
    return `<p class="oxv-report-total">${esc(money(rows.reduce((sum, row) => sum + numeric(row.total_spend), 0)))}</p><p class="oxv-note">All invoices, paid and unpaid. Focus or hover a bar for its invoice count.</p><div class="oxv-tip-slot"><output class="oxv-chart-tip" id="${id}-tip" role="tooltip" hidden></output></div><ol class="oxv-bars" aria-label="${title} legend">${rows.map((row, index) => {
      const tip = `${row.name}: ${money(row.total_spend)} · ${row.invoice_count} invoice${Number(row.invoice_count) === 1 ? '' : 's'}`;
      const length = Math.max(0, numeric(row.total_spend) / max * 500);
      return `<li><div class="oxv-bar-label"><span><i class="oxv-key oxv-series-${index % 3}" aria-hidden="true"></i>${esc(row.name)}</span><strong>${esc(money(row.total_spend))}</strong></div><svg class="oxv-bar" viewBox="0 0 500 18" preserveAspectRatio="none" tabindex="0" role="img" aria-label="${esc(tip)}" aria-describedby="${id}-tip" data-tip="${esc(tip)}"><title>${esc(tip)}</title><rect class="oxv-bar-track" x="0" y="4" width="500" height="10" rx="5"/><rect class="oxv-bar-fill oxv-series-${index % 3}" x="0" y="4" width="${length.toFixed(2)}" height="10" rx="5"/></svg></li>`;
    }).join('')}</ol>`;
  }

  function monthlyChart(rows, id) {
    if (!rows.length) return '<div class="oxv-chart-empty"><p>Your monthly story starts with an invoice.</p><p class="oxv-note">Monthly totals and changes will appear here.</p></div>';
    const points = rows.slice(-12), max = Math.max(...points.map(row => numeric(row.total)), 1);
    const serial = row => Number(String(row.month_start).slice(0, 4)) * 12 + Number(String(row.month_start).slice(5, 7));
    const first = serial(points[0]), span = Math.max(1, serial(points[points.length - 1]) - first);
    const plotted = points.map(row => ({ row, x: points.length === 1 ? 330 : 38 + (serial(row) - first) / span * 584,
      y: 210 - numeric(row.total) / max * 155 }));
    const path = plotted.map((point, index) => `${index && serial(point.row) - serial(plotted[index - 1].row) === 1 ? 'L' : 'M'}${point.x.toFixed(2)} ${point.y.toFixed(2)}`).join(' ');
    const latest = rows[rows.length - 1];
    return `<div class="oxv-month-summary"><p class="oxv-report-total">${esc(money(latest.total))}<small>${esc(monthLabel(latest.month_start))}</small></p><span class="oxv-delta">${esc(delta(latest))}</span></div><p class="oxv-note">Latest ${points.length} recorded month${points.length === 1 ? '' : 's'}. Change compares the previous month with invoices, even across a gap.</p><div class="oxv-tip-slot"><output id="${id}-tip" class="oxv-chart-tip" role="tooltip" hidden></output></div>
      <div class="oxv-chart-scroll" tabindex="0" role="region" aria-label="Monthly spend chart, scroll horizontally on small screens"><svg class="oxv-month-chart" viewBox="0 0 660 265" role="group" aria-label="Monthly invoice spend"><path class="oxv-chart-baseline" d="M30 210H630"/><text class="oxv-axis" x="30" y="32">${esc(money(max))}</text><text class="oxv-axis" x="30" y="232">${esc(money(0))}</text><path class="oxv-month-line" d="${path}"/>${plotted.map(({ row, x, y }, index) => {
        const tip = `${monthLabel(row.month_start)}: ${money(row.total)} · ${delta(row)}`;
        return `<g class="oxv-month-point" tabindex="0" role="img" aria-label="${esc(tip)}" aria-describedby="${id}-tip" data-tip="${esc(tip)}"><title>${esc(tip)}</title><circle class="oxv-point-hit" cx="${x.toFixed(2)}" cy="${y.toFixed(2)}" r="16"/><circle class="oxv-point" cx="${x.toFixed(2)}" cy="${y.toFixed(2)}" r="5"/></g>${points.length < 8 || index % 2 === 0 || index === points.length - 1 ? `<text class="oxv-axis" x="${x.toFixed(2)}" y="256" text-anchor="middle">${esc(monthLabel(row.month_start))}</text>` : ''}`;
      }).join('')}</svg></div><p class="oxv-note oxv-chart-legend"><i class="oxv-key oxv-series-0" aria-hidden="true"></i>Dots: monthly invoice totals. Gaps in the line mean no invoices were recorded for those months.</p>
      <details class="oxv-data"><summary>Read all monthly totals</summary><div class="oxv-chart-scroll" tabindex="0" role="region" aria-label="Monthly spend table"><table><caption class="sr-only">All recorded monthly invoice totals and changes</caption><thead><tr><th scope="col">Month</th><th scope="col">Spend</th><th scope="col">Change</th></tr></thead><tbody>${rows.map(row => `<tr><th scope="row">${esc(monthLabel(row.month_start))}</th><td>${esc(money(row.total))}</td><td><span class="oxv-delta">${esc(delta(row))}</span></td></tr>`).join('')}</tbody></table></div></details>`;
  }

  // By-location: a donut of total spend plus a bar per location (unpaid and overdue shown as text, not colour alone)
  function locationChart(rows, id) {
    const shown = rows.filter(row => row.is_active !== false && row.is_active !== 0 || numeric(row.invoice_count) > 0);
    const total = shown.reduce((sum, row) => sum + numeric(row.total_spend), 0);
    if (!shown.length || total <= 0) return '<div class="oxv-chart-empty"><p>No invoice spend to split by location yet.</p><p class="oxv-note">Once invoices are added, each location gets its share here.</p></div>';
    const max = shown.reduce((largest, row) => Math.max(largest, numeric(row.total_spend)), 1);
    const share = row => numeric(row.total_spend) / total * 100;
    const tipOf = row => `${row.name}: ${money(row.total_spend)} · ${share(row).toFixed(1)}% of spend · ${row.invoice_count} invoice${Number(row.invoice_count) === 1 ? '' : 's'} · unpaid ${money(row.unpaid_amount)} · overdue ${money(row.overdue_amount)} (${numeric(row.overdue_count)})`;
    let offset = 0;
    const gap = shown.filter(row => numeric(row.total_spend) > 0).length > 1 ? 0.7 : 0;
    const segments = shown.map((row, index) => {
      const part = share(row);
      if (part <= 0) return '';
      const start = offset; offset += part;
      return `<circle class="oxv-seg oxv-seg-${index % 6}" cx="60" cy="60" r="44" pathLength="100" stroke-dasharray="${Math.max(0.2, part - gap).toFixed(3)} ${(100 - Math.max(0.2, part - gap)).toFixed(3)}" stroke-dashoffset="${(-start).toFixed(3)}" transform="rotate(-90 60 60)" tabindex="0" role="img" aria-label="${esc(tipOf(row))}" aria-describedby="${id}-tip" data-tip="${esc(tipOf(row))}"><title>${esc(tipOf(row))}</title></circle>`;
    }).join('');
    return `<div class="oxv-tip-slot"><output class="oxv-chart-tip" id="${id}-tip" role="tooltip" hidden></output></div><div class="oxv-donut-wrap"><svg class="oxv-donut" viewBox="0 0 120 120" role="group" aria-label="Share of total spend by location"><circle class="oxv-donut-track" cx="60" cy="60" r="44"/>${segments}<text class="oxv-donut-total" x="60" y="58" text-anchor="middle">${esc(money(total))}</text><text class="oxv-donut-sub" x="60" y="73" text-anchor="middle">all locations</text></svg>
      <ol class="oxv-bars oxv-bars--loc" aria-label="Spend by location">${shown.map((row, index) => {
        const tip = tipOf(row), length = numeric(row.total_spend) / max * 500, unpaid = Math.min(length, numeric(row.unpaid_amount) / max * 500);
        const off = row.is_active === false || row.is_active === 0;
        return `<li><div class="oxv-bar-label"><span><i class="oxv-key oxv-series-${index % 6}" aria-hidden="true"></i>${esc(row.name)}${off ? ' <em class="oxv-off-tag">Inactive</em>' : ''}</span><strong>${esc(money(row.total_spend))} · ${share(row).toFixed(0)}%</strong></div>
          <svg class="oxv-bar" viewBox="0 0 500 18" preserveAspectRatio="none" tabindex="0" role="img" aria-label="${esc(tip)}" aria-describedby="${id}-tip" data-tip="${esc(tip)}"><title>${esc(tip)}</title><rect class="oxv-bar-track" x="0" y="4" width="500" height="10" rx="5"/><rect class="oxv-bar-fill oxv-series-${index % 6}" x="0" y="4" width="${length.toFixed(2)}" height="10" rx="5"/><rect class="oxv-bar-unpaid" x="0" y="8" width="${unpaid.toFixed(2)}" height="2" rx="1"/></svg>
          <p class="oxv-bar-sub">Unpaid ${esc(money(row.unpaid_amount))}${numeric(row.overdue_count) ? ` · <b>Overdue ${esc(money(row.overdue_amount))} (${numeric(row.overdue_count)})</b>` : ' · Nothing overdue'}</p></li>`;
      }).join('')}</ol></div>
      <p class="oxv-note oxv-chart-legend">The thin line inside each bar is the unpaid part of that location's spend. Focus or hover a segment or bar for details.</p>
      <details class="oxv-data"><summary>Read the location table</summary><div class="oxv-chart-scroll" tabindex="0" role="region" aria-label="Spend by location table"><table><caption class="sr-only">Spend by location</caption><thead><tr><th scope="col">Location</th><th scope="col">Invoices</th><th scope="col">Total</th><th scope="col">Unpaid</th><th scope="col">Overdue</th></tr></thead><tbody>${shown.map(row => `<tr><th scope="row">${esc(row.name)}${row.is_active === false || row.is_active === 0 ? ' (inactive)' : ''}</th><td>${esc(numeric(row.invoice_count))}</td><td>${esc(money(row.total_spend))}</td><td>${esc(money(row.unpaid_amount))}</td><td>${esc(money(row.overdue_amount))} (${numeric(row.overdue_count)})</td></tr>`).join('')}</tbody></table></div></details>`;
  }

  function renderInsights(container, ctx) {
    const life = scope(container, 'See where it goes', ctx), { root, uid } = life;
    const reports = [ ['location', 'Spend by location', 'spend/by-location'], ['supplier', 'Spend by supplier', 'spend/by-supplier'],
      ['category', 'Spend by category', 'spend/by-category'], ['monthly', 'Month over month', 'spend/monthly'] ];
    const versions = {};
    let locations = [], chosen = insightLoc[ctx.companyId] || 'all';
    const filtered = key => key !== 'location';                    // the location chart always shows every location
    root.innerHTML = life.header + '<p class="oxv-intro">A clearer picture of your invoice spend. Every total comes from this company’s invoices.</p><div class="oxv-loc-filter" data-loc-filter hidden></div><div class="oxv-insights-grid">'
      + reports.map(([key, title]) => `<section class="oxv-report glass ${key === 'monthly' || key === 'location' ? 'oxv-report--wide' : ''}" data-report="${key}" aria-labelledby="${uid}-${key}-title"><h2 id="${uid}-${key}-title">${title}</h2><div data-chart-body><p role="status">Loading report…</p></div></section>`).join('') + '</div><p class="sr-only" role="status" aria-live="polite" data-insight-live></p>';
    const live = root.querySelector('[data-insight-live]');
    const nameOf = id => (locations.find(row => String(row.location_id) === String(id)) || {}).name || '';
    function chips() {
      const holder = root.querySelector('[data-loc-filter]');
      if (locations.length < 2) { holder.hidden = true; return; }
      holder.hidden = false;
      holder.innerHTML = `<p class="oxv-loc-label" id="${uid}-locf">Show supplier, category and monthly charts for</p><div class="oxv-loc-chips" role="group" aria-labelledby="${uid}-locf">${[['all', 'All locations']].concat(locations.map(row => [String(row.location_id), row.name])).map(([value, label]) => `<button type="button" class="oxv-loc-chip" data-loc-chip="${esc(value)}" aria-pressed="${chosen === value}">${esc(label)}</button>`).join('')}</div>`;
    }
    async function loadReport(report) {
      const [key, title, path] = report, version = versions[key] = (versions[key] || 0) + 1;
      const body = root.querySelector(`[data-report="${key}"] [data-chart-body]`);
      body.innerHTML = '<p class="oxv-status" role="status">Loading report…</p>';
      try {
        const query = filtered(key) && chosen !== 'all' ? `?location_id=${encodeURIComponent(chosen)}` : '';
        const rows = await app.api.get(`${companyPath(ctx)}/${path}${query}`);
        if (!life.alive() || versions[key] !== version) return;
        body.innerHTML = key === 'monthly' ? monthlyChart(rows, `${uid}-${key}`) : key === 'location' ? locationChart(rows, `${uid}-${key}`) : spendChart(rows, title, `${uid}-${key}`);
      } catch (error) {
        if (!life.alive() || versions[key] !== version) return;
        body.innerHTML = `<p class="oxv-error" role="alert">${esc(errorMessage(error))}</p><button type="button" class="oxv-button" data-retry-chart="${key}">Retry this report</button>`;
      }
    }
    life.on('click', event => {
      const button = event.target.closest('[data-retry-chart]');
      if (button) { loadReport(reports.find(report => report[0] === button.dataset.retryChart)); return; }
      const chip = event.target.closest('[data-loc-chip]');
      if (!chip || chip.dataset.locChip === chosen) return;
      chosen = insightLoc[ctx.companyId] = chip.dataset.locChip;
      root.querySelectorAll('[data-loc-chip]').forEach(node => node.setAttribute('aria-pressed', String(node.dataset.locChip === chosen)));
      live.textContent = chosen === 'all' ? 'Showing all locations.' : `Showing ${nameOf(chosen)}.`;
      reports.filter(report => filtered(report[0])).forEach(loadReport);
    });
    function showTip(event) {
      const mark = event.target.closest('[data-tip]');
      if (!mark) return;
      const tip = mark.closest('[data-report]').querySelector('[role="tooltip"]');
      tip.textContent = mark.dataset.tip; tip.hidden = false;
    }
    function hideTip(event) {
      const report = event.target.closest('[data-report]');
      if (!report || (event.relatedTarget && report.contains(event.relatedTarget) && event.relatedTarget.closest?.('[data-tip]'))) return;
      const tip = report.querySelector('[role="tooltip"]');
      if (tip) tip.hidden = true;
    }
    life.on('pointerover', showTip); life.on('focusin', showTip);
    life.on('pointerout', hideTip); life.on('focusout', hideTip);
    life.on('keydown', event => { if (event.key === 'Escape') root.querySelectorAll('[role="tooltip"]').forEach(tip => { tip.hidden = true; }); });
    if (!ctx.companyId) { root.innerHTML = life.header + '<p class="oxv-note">Choose a company to see its spend insights.</p>'; return life.destroy; }
    // Locations are optional for the chips: if they fail the charts still load for all locations
    app.api.get(`${companyPath(ctx)}/locations`).catch(() => []).then(rows => {
      if (!life.alive()) return;
      locations = (rows || []).filter(row => row.is_active !== false && row.is_active !== 0);
      if (chosen !== 'all' && !locations.some(row => String(row.location_id) === chosen)) chosen = insightLoc[ctx.companyId] = 'all';
      chips();
      reports.forEach(loadReport);
    });
    return life.destroy;
  }

  function register() {
    if (registered || !window.OrbixApp?.registerView) return;
    app = window.OrbixApp;
    registered = true;
    app.registerView({ id: 'add', label: 'Add', order: 3, icon: icons.add, render: renderAdd });
    app.registerView({ id: 'insights', label: 'Insights', order: 4, icon: icons.insights, render: renderInsights });
    app.registerView({ id: 'setup', label: 'Setup', order: 6, icon: icons.setup, render: renderSetup });
    document.removeEventListener('orbix:app-ready', register);
  }
  document.addEventListener('orbix:app-ready', register);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', register, { once: true });
  window.addEventListener('load', register, { once: true });
  register();
})();
