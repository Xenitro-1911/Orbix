/* Add, Setup and Insights. The shell owns navigation, sessions and API transport. */
(() => {
  'use strict';
  let app, registered = false, sequence = 0;
  const mounted = new WeakMap();
  const esc = value => app.esc(String(value ?? ''));
  const money = value => app.money(Number(value) || 0);
  const companyPath = ctx => `/companies/${encodeURIComponent(String(ctx.companyId))}`;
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
    let termDays = 14, manual = false;
    const lookup = (rows, key, value) => rows.find(row => String(row[key]) === String(value));
    const selectedSupplier = form => lookup(suppliers, 'supplier_id', new FormData(form).get('supplier_id'));
    const select = (name, label, rows, key) => `<div class="oxv-field"><label for="${uid}-${name}">${label}</label><select id="${uid}-${name}" name="${name}" required aria-describedby="${uid}-${name}-error"><option value="">Choose ${label.toLowerCase()}</option>${rows.map(row => `<option value="${esc(row[key])}">${esc(row.name)}</option>`).join('')}</select><p class="oxv-error" id="${uid}-${name}-error" data-error-for="${name}"></p></div>`;

    function terms(form, supplier) {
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
        root.innerHTML = life.header + `<form class="oxv-invoice" novalidate>
          <div class="oxv-invoice-main">
            <fieldset class="oxv-chapter"><legend>Who is it from?</legend><p class="oxv-note">Pick the supplier named on the invoice.</p>
              <div class="oxv-chips" role="group" aria-label="Supplier">${suppliers.map(row => `<label class="oxv-chip"><input type="radio" name="supplier_id" value="${esc(row.supplier_id)}" required aria-describedby="${uid}-supplier-error"><span>${esc(row.name)}</span></label>`).join('')}</div><p class="oxv-error" id="${uid}-supplier-error" data-error-for="supplier_id"></p>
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
        terms(root.querySelector('form'), null);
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
    life.on('input', event => {
      const form = event.target.form;
      if (!form) return;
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
      if (!form) return;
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

    function listMarkup(kind) {
      const rows = lists[kind] || [];
      if (!rows.length) return `<li class="oxv-list-empty">No ${kind} yet. ${ctx.canWrite ? 'Add your first one alongside this list.' : 'An owner or accountant can add them.'}</li>`;
      return rows.map(row => {
        const meta = kind === 'suppliers' ? [row.email, `${row.payment_terms_days} day payment terms`]
          : kind === 'locations' ? [row.address, row.phone, row.is_active === false || row.is_active === 0 ? 'Inactive' : ''] : [];
        return `<li><span class="oxv-list-orbit" aria-hidden="true"></span><div><strong>${esc(row.name)}</strong>${meta.filter(Boolean).map(value => `<span>${esc(value)}</span>`).join('')}</div></li>`;
      }).join('');
    }

    function addForm(kind) {
      if (!ctx.canWrite) return '<p class="oxv-note oxv-readonly">You have view-only access. Ask an owner or accountant to add items.</p>';
      const id = `${uid}-${kind}`;
      return `<form class="oxv-setup-form" data-kind="${kind}" novalidate><fieldset><legend>Add a ${singular[kind]}</legend>
        ${field(id, 'name', 'Name', `type="text" required maxlength="${kind === 'categories' ? 50 : 100}" autocomplete="off"`)}
        ${kind === 'locations' ? field(id, 'address', 'Address (optional)', 'type="text" maxlength="200" autocomplete="street-address"') + field(id, 'phone', 'Phone (optional)', 'type="tel" maxlength="30" autocomplete="tel"') : ''}
        ${kind === 'suppliers' ? field(id, 'email', 'Email (optional)', 'type="email" maxlength="100" autocomplete="email"') + `<div class="oxv-field"><label for="${id}-payment_terms_days">Payment terms, in days</label><div class="oxv-stepper"><button type="button" data-step="-1" aria-label="One day fewer">−</button><input id="${id}-payment_terms_days" type="number" name="payment_terms_days" value="14" min="0" max="2147483647" step="1" required inputmode="numeric" aria-describedby="${id}-payment_terms_days-error"><button type="button" data-step="1" aria-label="One day more">+</button></div><div class="oxv-presets">${[7, 14, 30].map(days => `<button type="button" data-preset="${days}" aria-pressed="${days === 14}">${days} days</button>`).join('')}</div><p class="oxv-error" id="${id}-payment_terms_days-error" data-error-for="payment_terms_days"></p></div>` : ''}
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
      if (button.getAttribute('role') === 'tab') activate(button.dataset.kind);
      if (button.hasAttribute('data-step') || button.hasAttribute('data-preset')) {
        const form = button.form;
        const input = form.elements.payment_terms_days;
        input.value = String(button.hasAttribute('data-preset') ? Number(button.dataset.preset)
          : Math.min(2147483647, Math.max(0, (Number(input.value) || 0) + Number(button.dataset.step))));
        updatePresets(form);
      }
    });
    life.on('input', event => { if (event.target.name === 'payment_terms_days') updatePresets(event.target.form); });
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
      const form = event.target, kind = form.dataset.kind, values = new FormData(form), invalid = {};
      clearErrors(form);
      const name = String(values.get('name') || '').trim();
      if (!name || name.length > (kind === 'categories' ? 50 : 100)) invalid.name = `Enter a name of ${kind === 'categories' ? 50 : 100} characters or fewer.`;
      const payload = { name };
      if (kind === 'locations') {
        payload.address = String(values.get('address') || '').trim() || null;
        payload.phone = String(values.get('phone') || '').trim() || null;
        if (payload.address?.length > 200) invalid.address = 'Use 200 characters or fewer.';
        if (payload.phone?.length > 30) invalid.phone = 'Use 30 characters or fewer.';
      }
      if (kind === 'suppliers') {
        payload.email = String(values.get('email') || '').trim() || null;
        payload.payment_terms_days = Number(values.get('payment_terms_days'));
        if (payload.email && (!form.elements.email.validity.valid || payload.email.length > 100)) invalid.email = 'Enter a valid email address, using 100 characters or fewer.';
        if (values.get('payment_terms_days') === '' || !Number.isInteger(payload.payment_terms_days) || payload.payment_terms_days < 0 || payload.payment_terms_days > 2147483647) invalid.payment_terms_days = 'Use a whole number of days from 0 to 2,147,483,647.';
      }
      if (Object.keys(invalid).length) { errors(form, invalid); return; }
      pending = true;
      let added = false;
      root.querySelectorAll('[role="tab"]').forEach(tab => { tab.disabled = true; });
      const group = form.querySelector('fieldset'), submit = form.querySelector('[type="submit"]');
      group.disabled = true; submit.textContent = 'Adding…'; form.setAttribute('aria-busy', 'true');
      try {
        const row = await app.api.post(`${companyPath(ctx)}/${kind}`, payload);
        if (!life.alive()) return;
        lists[kind].push(row);
        added = true;
        root.querySelector(`[data-list="${kind}"]`).innerHTML = listMarkup(kind);
        root.querySelector(`[data-count="${kind}"]`).textContent = String(lists[kind].length);
        form.reset();
        if (kind === 'suppliers') updatePresets(form);
        app.toast(`${singular[kind][0].toUpperCase() + singular[kind].slice(1)} added`, 'ok');
      } catch (error) { if (life.alive()) { group.disabled = false; serverErrors(form, error); } }
      finally {
        pending = false;
        if (life.alive()) {
          group.disabled = false; submit.textContent = `Add ${singular[kind]}`; form.removeAttribute('aria-busy');
          root.querySelectorAll('[role="tab"]').forEach(tab => { tab.disabled = false; });
          if (added) form.elements.name.focus();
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

  function renderInsights(container, ctx) {
    const life = scope(container, 'See where it goes', ctx), { root, uid } = life;
    const reports = [ ['supplier', 'Spend by supplier', 'spend/by-supplier'],
      ['category', 'Spend by category', 'spend/by-category'], ['monthly', 'Month over month', 'spend/monthly'] ];
    const versions = {};
    root.innerHTML = life.header + '<p class="oxv-intro">A clearer picture of your invoice spend. Every total comes from this company’s invoices.</p><div class="oxv-insights-grid">'
      + reports.map(([key, title]) => `<section class="oxv-report glass ${key === 'monthly' ? 'oxv-report--wide' : ''}" data-report="${key}" aria-labelledby="${uid}-${key}-title"><h2 id="${uid}-${key}-title">${title}</h2><div data-chart-body><p role="status">Loading report…</p></div></section>`).join('') + '</div>';
    async function loadReport(report) {
      const [key, title, path] = report, version = versions[key] = (versions[key] || 0) + 1;
      const body = root.querySelector(`[data-report="${key}"] [data-chart-body]`);
      body.innerHTML = '<p class="oxv-status" role="status">Loading report…</p>';
      try {
        const rows = await app.api.get(`${companyPath(ctx)}/${path}`);
        if (!life.alive() || versions[key] !== version) return;
        body.innerHTML = key === 'monthly' ? monthlyChart(rows, `${uid}-${key}`) : spendChart(rows, title, `${uid}-${key}`);
      } catch (error) {
        if (!life.alive() || versions[key] !== version) return;
        body.innerHTML = `<p class="oxv-error" role="alert">${esc(errorMessage(error))}</p><button type="button" class="oxv-button" data-retry-chart="${key}">Retry this report</button>`;
      }
    }
    life.on('click', event => {
      const button = event.target.closest('[data-retry-chart]');
      if (button) loadReport(reports.find(report => report[0] === button.dataset.retryChart));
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
    if (ctx.companyId) reports.forEach(loadReport);
    else root.innerHTML = life.header + '<p class="oxv-note">Choose a company to see its spend insights.</p>';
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
