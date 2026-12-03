/* PDF import workspace. The shell owns navigation; files live only in this mount. */
(() => {
  'use strict';
  let app, registered = false, serial = 0;
  const definitions = [
    ['invoice_no', 'Invoice number', 'text', false], ['issue_date', 'Issue date', 'date', false],
    ['due_date', 'Due date', 'date', true], ['amount', 'Amount', 'text', false],
    ['reg_number', 'Registration number', 'text', true], ['iban', 'IBAN', 'text', true]
  ];
  const esc = value => app.esc(String(value ?? ''));
  const cleanIban = value => String(value || '').replace(/\s/g, '').toUpperCase();
  const formatIban = value => cleanIban(value).replace(/(.{4})(?=.)/g, '$1 ');
  const validDate = value => /^\d{4}-\d{2}-\d{2}$/.test(value) && Number(value.slice(0, 4)) > 0 && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
  const validAmount = value => /^\d{1,10}(?:\.\d{1,2})?$/.test(String(value).replace(',', '.')) && Number(String(value).replace(',', '.')) > 0;
  function ibanValid(value) {
    const text = cleanIban(value);
    if (!text) return true;
    if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(text)) return false;
    let mod = 0;
    for (const char of text.slice(4) + text.slice(0, 4)) {
      for (const digit of /[A-Z]/.test(char) ? String(char.charCodeAt(0) - 55) : char) mod = (mod * 10 + Number(digit)) % 97;
    }
    return mod === 1;
  }
  function detail(error) {
    const value = error?.detail ?? error?.message;
    return Array.isArray(value) ? value.map(item => `${item.loc?.slice(-1)[0] || 'Invoice'}: ${item.msg || 'Check this value'}`).join(' · ') : String(value || 'Could not reach Orbix. Check your connection and try again.');
  }
  function render(container, ctx) {
    const root = document.createElement('section'), uid = `oxi-${++serial}`;
    root.className = 'oxi';
    container.replaceChildren(root);
    const base = `/companies/${encodeURIComponent(ctx.companyId)}`;
    let alive = true, busy = false, suppliers = [], locations = [], categories = [], history = [];
    let supplierId = '', file = null, result = null, state = 'drop', pageIndex = 0, fieldIndex = 0, wordOffset = 0;
    let templateTaught = false;
    let queue = [], currentIndex = -1, allowLeave = false;
    let pdfWork = Promise.resolve(), previewGeneration = 0, previewTimer;
    const previews = new Map();
    const terminal = item => ['confirmed', 'skipped', 'failed'].includes(item.status);
    const currentItem = () => queue[currentIndex];
    const activeSupplierId = () => currentItem()?.resolvedSupplierId || currentItem()?.supplierId || supplierId;
    let selections = {}, values = {}, acknowledged = {}, errorText = '', noText = false, armed = false, armTimer, zoomed = false;
    let holdTimer, holdResetTimer, holdTarget = null, heldConfirm = false;
    const controller = new AbortController();
    const chosen = () => suppliers.find(row => String(row.supplier_id) === activeSupplierId());
    const currentPage = () => result?.pages?.[pageIndex];
    const selectedWords = key => (result?.pages || []).flatMap(page => (page.words || []).filter(word => (selections[key] || []).includes(word.i)));
    const button = (action, label, primary = false, extra = '') => `<button type="button" class="oxi-button${primary ? ' oxi-button--primary' : ''}" data-action="${action}" ${extra}>${label}</button>`;
    const message = text => { const live = root.querySelector('[data-live]'); if (live) live.textContent = text; };
    // Both extract and render use this lane. Rapid paging never renders PDFs in parallel.
    function pdfTask(task) {
      const run = pdfWork.then(() => {
        if (!alive) throw new DOMException('View closed', 'AbortError');
        return task();
      });
      pdfWork = run.catch(() => {});
      return run;
    }
    function clearPreviews(abortRunning = false) {
      previewGeneration++;
      clearTimeout(previewTimer);
      for (const entry of previews.values()) {
        if (abortRunning || !entry.started) entry.controller.abort();
        if (entry.url) URL.revokeObjectURL(entry.url);
      }
      previews.clear();
    }
    const unfinished = () => queue.some(item => !terminal(item));
    function canDiscard() {
      if (!unfinished()) return true;
      disarm();
      return window.confirm('Discard the unfinished PDFs in this batch? Invoices already confirmed will stay saved.');
    }
    function goTo(id) { if (canDiscard()) { allowLeave = true; app.go(id); } }
    // The shell has no before-leave hook. Capture hash changes before its router,
    // and company/navigation clicks before they reach the shell's handlers.
    function guardHash(event) {
      if (!alive || allowLeave || location.hash === '#/import' || !unfinished()) return;
      if (canDiscard()) { allowLeave = true; return; }
      event.stopImmediatePropagation();
      window.history.replaceState(null, '', '#/import');
      root.querySelector('[data-batch-heading]')?.focus();
    }
    function guardNavigation(event) {
      if (!alive || allowLeave || !unfinished()) return;
      const link = event.target.closest('a[href]');
      const company = event.target.closest('.company__item');
      const changesCompany = company && company.dataset.companyId !== String(ctx.companyId);
      const targetUrl = link ? new URL(link.href, location.href) : null;
      const sameTab = link && (!link.target || link.target === '_self') && !link.hasAttribute('download') && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey;
      const leavesDocument = sameTab && (targetUrl.origin !== location.origin || targetUrl.pathname !== location.pathname || targetUrl.search !== location.search);
      if (!changesCompany && !leavesDocument && !event.target.closest('[data-refresh]')) return;
      if (canDiscard()) { allowLeave = true; return; }
      event.preventDefault(); event.stopImmediatePropagation();
    }
    function guardCompanyForm(event) {
      if (event.target.id !== 'company-form' || !unfinished() || allowLeave) return;
      if (canDiscard()) return;
      event.preventDefault(); event.stopImmediatePropagation();
    }
    function guardUnload(event) {
      if (!allowLeave && unfinished()) { event.preventDefault(); event.returnValue = ''; }
    }
    function cancelHold() { clearTimeout(holdTimer); holdTarget?.classList.remove('is-holding'); holdTarget = null; }
    function beginHold(control) {
      if (busy || !ctx.canWrite || control.disabled) return;
      cancelHold(); clearTimeout(holdResetTimer); heldConfirm = false;
      holdTarget = control; control.classList.add('is-holding');
      holdTimer = setTimeout(() => {
        if (!alive || busy || holdTarget !== control || !control.isConnected) return;
        heldConfirm = true; cancelHold(); confirmInvoice(true);
      }, 700);
    }
    function endHold() { cancelHold(); holdResetTimer = setTimeout(() => { heldConfirm = false; }, 0); }
    function disarm() { cancelHold(); armed = false; clearTimeout(armTimer); const b = root.querySelector('[data-action="confirm"]'); if (b) b.textContent = 'Confirm invoice'; }
    function setBusy(value, text = 'Working… Keep this view open.') {
      busy = value; disarm(); root.setAttribute('aria-busy', String(value));
      const progress = root.querySelector('[data-progress]');
      if (progress) { progress.hidden = !value; progress.textContent = value ? text : ''; }
      root.querySelectorAll('button, input, select').forEach(control => { control.disabled = value; });
      if (!value) {
        const previous = root.querySelector('[data-action="prev-page"]'), next = root.querySelector('[data-action="next-page"]');
        if (previous) previous.disabled = pageIndex === 0;
        if (next) next.disabled = pageIndex >= (result?.pages?.length || 0) - 1;
        syncQueueControls();
        updateWarnings();
      }
    }
    async function request(path, body, method = 'POST') {
      const response = await fetch('/api' + path, { method, credentials: 'same-origin', signal: controller.signal,
        ...(body instanceof FormData ? { body } : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) }) });
      if (response.status === 401) { window.location.assign('/'); throw new Error('Your session has ended.'); }
      const data = await response.json().catch(() => null);
      if (!response.ok) throw Object.assign(new Error(typeof data?.detail === 'string' ? data.detail : `Request failed (${response.status}).`), { status: response.status, detail: data?.detail });
      return data;
    }
    function showError(error) {
      if (!alive || error.name === 'AbortError') return;
      errorText = detail(error);
      noText = Number(error.status) === 422 && /no.{0,30}text|text.{0,30}layer|scanned|OCR/i.test(errorText);
      const box = root.querySelector('[data-error]');
      if (box) {
        box.innerHTML = `${noText ? '<h2>This PDF needs a text layer</h2>' : ''}<p>${esc(errorText)}</p>${noText ? '<p>You can enter this invoice manually instead.</p>' + button('add', 'Open Add invoice', true) : ''}`;
        box.hidden = false;
        box.focus();
      }
    }
    function progressMarkup() {
      const templateReady = result ? !!result.template : !!chosen()?.has_template;
      const teaching = state === 'summary' ? 'complete' : state === 'teach' ? 'current' : state === 'review' && templateTaught ? 'complete' : templateReady || state === 'review' ? 'skipped' : 'upcoming';
      const steps = [
        ['Choose PDF', ['drop', 'reading'].includes(state) ? 'current' : 'complete'],
        ['Teach if needed', teaching],
        ['Review & confirm', state === 'summary' ? 'complete' : state === 'review' ? 'current' : 'upcoming']
      ];
      return `<ol class="oxi-route" role="list" aria-label="Import progress">${steps.map(([label, status], index) => {
        const icon = status === 'complete' ? '<svg class="oxi-route-check" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="m3 8 3 3 7-7"/></svg><span class="oxi-sr">Completed: </span>' : `<span aria-hidden="true">${index + 1}.</span>`;
        const optional = index === 1 ? `<small class="oxi-route-note">${status === 'skipped' ? `Skipped — ${templateReady ? 'template ready' : 'manual review'}` : 'Optional'}</small>` : '';
        return `<li class="oxi-route-step oxi-route-step--${status}${index === 1 ? ' oxi-route-step--optional' : ''}"${status === 'current' ? ' aria-current="step"' : ''}>${icon}<span class="oxi-route-label">${label}</span>${optional}</li>`;
      }).join('')}</ol>`;
    }
    function draw() {
      disarm();
      previewObserver?.disconnect();
      root.innerHTML = `<header class="oxi-head"><h1>Import an invoice</h1><p>${esc(ctx.company?.name || 'Your company')} · From PDF to a checked invoice.</p></header>
        ${state === 'summary' ? '' : progressMarkup()}
        <div class="oxi-error" data-error role="alert" tabindex="-1" hidden></div><p class="oxi-progress" data-progress role="status" hidden></p><p class="oxi-sr" data-live role="status" aria-live="polite"></p>
        <div data-queue>${queueMarkup()}</div>
        <div data-body>${state === 'summary' ? summaryMarkup() : state === 'reading' ? '<p class="oxi-reading" role="status">Reading the next PDF… You can review it as soon as extraction finishes.</p>' : state === 'drop' ? dropMarkup() : workspaceMarkup()}</div>`;
      root.setAttribute('aria-busy', 'false');
      if (state === 'teach' || state === 'review') {
        drawPage(); updateWarnings();
        const scroll = root.querySelector('.oxi-page-scroll');
        if (scroll) previewObserver?.observe(scroll);
      }
      syncQueueControls();
      revealQueueCurrent();
    }
    function supplierMarkup() {
      const selected = suppliers.find(row => String(row.supplier_id) === supplierId);
      return `<fieldset class="oxi-suppliers"><legend>${queue.length ? 'Default supplier for this batch' : 'Who sent these invoices?'}</legend><div class="oxi-chips">${suppliers.map(row => `<button type="button" class="oxi-chip" data-supplier="${esc(row.supplier_id)}" aria-pressed="${String(row.supplier_id) === supplierId}">${esc(row.name)}</button>`).join('')}</div><p class="oxi-note">${!selected ? 'Choose a supplier, or set one for each PDF in the queue.' : selected.has_template ? 'Template ready. Teaching is skipped unless you choose to re-teach.' : 'First import: teach Orbix once, then use the template for the remaining PDFs.'}${queue.length ? ' The batch default applies to waiting PDFs. A tile override can re-read the current PDF.' : ''}</p>${!suppliers.length ? button('setup', 'Add a supplier in Setup') : ''}</fieldset>`;
    }
    function queueMarkup() {
      if (!queue.length) return '';
      const labels = { waiting: 'Waiting', reading: 'Reading', ready: 'Ready to review', confirmed: 'Confirmed', skipped: 'Skipped', failed: 'Failed' };
      return `<section class="oxi-batch" aria-labelledby="${uid}-batch"><div class="oxi-toolbar"><h2 id="${uid}-batch" data-batch-heading tabindex="-1">${state === 'summary' ? 'Batch complete' : currentIndex >= 0 ? `PDF ${currentIndex + 1} of ${queue.length}` : `${queue.length} PDFs in this batch`}</h2>${state !== 'summary' ? button('restart', 'Discard batch') : ''}</div>${state !== 'summary' ? supplierMarkup() : ''}<ol class="oxi-queue" role="list" aria-label="PDF queue">${queue.map((item, index) => {
        const selected = item.resolvedSupplierId || item.supplierId || supplierId;
        const supplier = suppliers.find(row => String(row.supplier_id) === selected);
        return `<li class="oxi-queue-tile oxi-queue-tile--${item.status}"${index === currentIndex ? ' aria-current="step"' : ''}><strong>${esc(item.name)}</strong><span class="oxi-queue-status">${labels[item.status]}${index === currentIndex && state === 'teach' ? ' · Needs teaching' : ''}</span>${item.reason ? `<p>${esc(item.reason)}</p>` : ''}${!terminal(item) ? `<label class="oxi-field">Supplier for PDF ${index + 1}<select data-queue-supplier="${index}" aria-label="Supplier for ${esc(item.name)}"${item.status === 'reading' ? ' disabled' : ''}><option value="">Use batch supplier</option>${suppliers.map(row => `<option value="${esc(row.supplier_id)}"${String(row.supplier_id) === item.supplierId ? ' selected' : ''}>${esc(row.name)}</option>`).join('')}</select></label>${item.resolvedSupplierId ? `<span class="oxi-note">Read as: ${esc(supplier?.name)}</span>` : ''}` : `<span class="oxi-note">${esc(supplier?.name || 'No supplier selected')}</span>`}${item.manual ? button('add', 'Enter manually') : ''}</li>`;
      }).join('')}</ol></section>`;
    }
    function drawQueue() {
      const strip = root.querySelector('[data-queue]');
      if (strip) strip.innerHTML = queueMarkup();
      syncQueueControls();
      revealQueueCurrent();
    }
    function revealQueueCurrent() {
      const strip = root.querySelector('.oxi-queue'), tile = strip?.querySelector('[aria-current="step"]');
      if (tile) strip.scrollLeft = Math.max(0, tile.offsetLeft - (strip.clientWidth - tile.offsetWidth) / 2);
    }
    function syncQueueControls() {
      root.querySelectorAll('[data-queue-supplier]').forEach(control => { control.disabled = busy || !['waiting', 'ready'].includes(queue[Number(control.dataset.queueSupplier)]?.status); });
      const start = root.querySelector('[data-action="start-batch"]');
      if (start) start.disabled = busy || !queue.some(item => item.status === 'waiting');
    }
    function summaryMarkup() {
      const count = status => queue.filter(item => item.status === status).length;
      return `<section class="oxi-summary" aria-label="Batch results"><h2>${count('confirmed')} invoices created</h2><p>${count('skipped')} skipped · ${count('failed')} failed · ${queue.length} PDFs total.</p><p>Confirmed invoices are saved. Skipped and failed PDFs did not create invoices.</p><div class="oxi-actions"><a class="oxi-button oxi-button--primary" href="#/invoices" data-go="invoices">View invoices</a>${button('restart', 'Import another batch')}</div></section><div data-history>${historyMarkup()}</div>`;
    }
    function historyMarkup() {
      return `<section class="oxi-history"><h2>Recent imports</h2>${history.length ? `<ul>${history.slice(0, 20).map(row => `<li><div><strong>${esc(row.file_name || row.invoice_no || `Import ${row.import_id}`)}</strong><span>${esc(row.supplier?.name || row.supplier_name || (typeof row.supplier === 'string' ? row.supplier : ''))} · ${esc(app.fmtDate(row.created_at || row.created_date || ''))}</span></div><span class="oxi-tag">${esc(row.status || 'extracted')}</span></li>`).join('')}</ul>` : '<p>No imports yet. Your PDF history will appear here.</p>'}</section>`;
    }
    function dropMarkup() {
      if (!ctx.canWrite) return '<p class="oxi-note">You have view-only access. An owner or accountant can import invoices.</p>' + historyMarkup();
      if (queue.length) return `<section class="oxi-batch-start"><p>Check each supplier, then read and review one PDF at a time.</p>${button('start-batch', 'Start batch', true)}</section>`;
      return `${supplierMarkup()}<div class="oxi-drop" data-drop><svg viewBox="0 0 64 72" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="M12 3h26l14 14v52H12zM38 3v15h14M22 37h20M22 45h20M22 53h12"/></svg><h2>Drop your PDFs here</h2><p>Up to 10 PDFs per batch, each with selectable text and up to 8 MB.</p><label class="oxi-button oxi-button--primary" for="${uid}-file">Choose PDFs</label><input class="oxi-file" id="${uid}-file" type="file" accept="application/pdf,.pdf" multiple data-file aria-describedby="${uid}-file-help"><p class="oxi-note" id="${uid}-file-help">Choose a batch supplier or override it for each PDF. Nothing becomes an invoice until you confirm.</p></div>${historyMarkup()}`;
    }
    function selectMarkup(name, label, rows) {
      return `<label class="oxi-field">${label}<select name="${name}" required><option value="">Choose ${label.toLowerCase()}</option>${rows.map(row => `<option value="${esc(row[name])}" ${String(values[name]) === String(row[name]) ? 'selected' : ''}>${esc(row.name)}</option>`).join('')}</select></label>`;
    }
    function locationMarkup() {
      const suggestion = result?.location_suggestion || {};
      const candidates = (Array.isArray(suggestion.candidates) ? suggestion.candidates : []).filter(candidate => locations.some(row => String(row.location_id) === String(candidate.location_id)));
      const suggested = candidates.find(row => String(row.location_id) === String(suggestion.location_id));
      const keywords = candidate => (Array.isArray(candidate.keywords_matched) ? candidate.keywords_matched : []).join(', ');
      const note = suggested ? `Suggested location: ${suggested.name}. Matched by: ${keywords(suggested)}. You can change it.` : candidates.length ? 'Several locations matched. Choose the correct location to continue.' : 'No location keywords matched. Choose the location for this invoice.';
      return `<div class="oxi-location"><label class="oxi-field">Location<select name="location_id" required aria-describedby="${uid}-location-note"><option value="">Choose location</option>${locations.map(row => {
        const candidate = candidates.find(item => String(item.location_id) === String(row.location_id));
        return `<option value="${esc(row.location_id)}"${String(values.location_id) === String(row.location_id) ? ' selected' : ''}>${esc(row.name)}${candidate ? esc(` — matched: ${keywords(candidate)}`) : ''}</option>`;
      }).join('')}</select></label><p class="oxi-note" id="${uid}-location-note">${esc(note)}</p>${candidates.length && !suggested ? `<div class="oxi-location-candidates" role="group" aria-label="Locations matching invoice keywords">${candidates.map(candidate => `<button type="button" class="oxi-location-match" data-location="${esc(candidate.location_id)}" aria-pressed="${String(values.location_id) === String(candidate.location_id)}"><strong>${esc(candidate.name)}</strong><span>Matched by: ${esc(keywords(candidate))}</span></button>`).join('')}</div>` : ''}<a class="oxi-text-link" href="#/setup" data-go="setup">Edit location keywords</a></div>`;
    }
    function workspaceMarkup() {
      return `<div class="oxi-toolbar"><p><strong>${esc(chosen()?.name)}</strong> · ${esc(file?.name)}</p>${button('skip', 'Skip this PDF')}</div>
        <div class="oxi-workspace"><section class="oxi-document" aria-label="Invoice PDF"><div class="oxi-pagebar">${button('prev-page', 'Previous page', false, pageIndex === 0 ? 'disabled' : '')}<span>Page ${pageIndex + 1} of ${result.pages.length}</span>${button('next-page', 'Next page', false, pageIndex >= result.pages.length - 1 ? 'disabled' : '')}${button('zoom', zoomed ? 'Fit PDF to width' : 'Enlarge PDF', false, `aria-pressed="${zoomed}"`)}</div>${result.ocr === true ? '<p class="oxi-note" data-ocr-note>Read by OCR, please check every field</p>' : ''}<div class="oxi-page-scroll" tabindex="0" role="region" aria-label="PDF preview. Page Up and Page Down change pages; scroll to inspect an enlarged page."><div class="oxi-page${zoomed ? ' is-zoomed' : ''}" data-page></div></div><div class="oxi-preview-notice" data-preview-notice role="status" aria-live="polite"></div><p class="oxi-note" data-word-note></p></section>
        <aside class="oxi-panel">${state === 'teach' ? teachMarkup() : reviewMarkup()}</aside></div>`;
    }
    function teachMarkup() {
      const [key, label, , optional] = definitions[fieldIndex];
      return `<h2>Teach Orbix where to look</h2><p class="oxi-note">Select the value, rather than its label. Shift-click selects a range on the same line. You can also drag across words. Use arrow keys to move between words; Space selects.</p>
        <ol class="oxi-teach-steps">${definitions.map(([name, text], index) => `<li class="oxi-color-${index}" ${index === fieldIndex ? 'aria-current="step"' : ''}><button type="button" data-field="${index}" aria-label="Teach ${text}"><span><i class="oxi-key" aria-hidden="true"></i> ${text}</span><small>${esc(selectedWords(name).map(word => word.text).join(' ') || 'Not selected')}</small></button></li>`).join('')}</ol>
        <div class="oxi-teach-current oxi-color-${fieldIndex}"><h3>Click the ${label.toLowerCase()}</h3><p>${esc(selectedWords(key).map(word => word.text).join(' ') || 'Select words on the PDF.')}</p></div>
        <div class="oxi-actions">${button('undo', 'Undo this field')}${button('next-field', optional ? 'Next / skip field' : 'Next field')}</div>
        <p class="oxi-note">Saving teaches a reusable supplier template and uploads this PDF again to apply it. No invoice is saved until confirmation.</p>${button('save-template', 'Save template & extract again', true)}<p class="oxi-note">Prefer to type the values?</p>${button('manual-review', 'Review manually')}`;
    }
    function reviewMarkup() {
      return `<h2>Check it against the original</h2><p class="oxi-note">The coloured markers connect each value to the PDF.</p><form data-review>
        ${definitions.map(([key, label, type, optional], index) => `<label class="oxi-field oxi-color-${index}" for="${uid}-${key}"><span><i class="oxi-key" aria-hidden="true"></i>${label}${optional ? ' (optional)' : ''}<small data-status="${key}">${esc(result.fields?.[key]?.status || 'missing')}</small></span><input id="${uid}-${key}" name="${key}" type="${type}" value="${esc(key === 'iban' ? formatIban(values[key]) : values[key])}" ${!optional ? 'required' : ''} ${type === 'date' ? 'min="0001-01-01" max="9999-12-31"' : `maxlength="${key === 'invoice_no' ? 50 : key === 'reg_number' ? 30 : key === 'iban' ? 42 : 20}"`} ${key === 'amount' ? 'inputmode="decimal"' : ''} aria-describedby="${uid}-${key}-hint"><small id="${uid}-${key}-hint">${esc(result.fields?.[key]?.message || '')}${key === 'due_date' ? ' Leave empty: the database computes the date from the supplier’s payment terms.' : ''}</small></label>`).join('')}
        <div class="oxi-selects">${locationMarkup()}${selectMarkup('category_id', 'Category', categories)}</div>
        ${!locations.length || !categories.length ? '<p class="oxi-note">Add an active location and category in Setup before confirming.</p>' + button('setup', 'Open Setup') : ''}
        <div data-warnings></div><label class="oxi-check"><input type="checkbox" name="save_supplier_details" ${values.save_supplier_details ? 'checked' : ''}>Save the reviewed registration number and IBAN to this supplier</label>
        <p class="oxi-note" id="${uid}-confirm-help" data-confirm-help>Hold Confirm or Space to save, or activate Confirm twice within 4 seconds. Enter twice also works. Escape cancels.</p><div class="oxi-actions">${button('confirm', 'Confirm invoice', true, `aria-describedby="${uid}-confirm-help"`)}${button('reject', 'Reject')}</div>
        </form>${button('reteach', 'Re-teach template')}`;
    }
    function drawPage() {
      const page = currentPage(), area = root.querySelector('[data-page]');
      if (!area || !page) return;
      const width = Number(page.width), height = Number(page.height);
      if (!(Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0)) {
        area.innerHTML = '<p>PDF page dimensions are unavailable. You can still review the fields.</p>'; return;
      }
      area.style.aspectRatio = `${width} / ${height}`;
      delete area.dataset.previewKey;
      area.innerHTML = `<div class="oxi-preview-skeleton" data-skeleton aria-hidden="true"><i></i><i></i><i></i><i></i></div><img class="oxi-preview-image" data-preview-image alt="Page ${pageIndex + 1} of the original invoice" hidden><div class="oxi-overlay" data-overlay hidden></div>`;
      // Geometry always uses PDF points from extract, never PNG pixels or X-Scale.
      const words = (page.words || []).filter(word => String(word.text || '').trim() && [word.x0, word.x1, word.y0, word.y1].every(Number.isFinite));
      const shown = state === 'teach' ? words.slice(wordOffset, wordOffset + 1200) : words.filter(word => definitions.some(([key]) => (result.fields?.[key]?.word_ids || []).includes(word.i) && Number(result.fields?.[key]?.page) === Number(page.page)));
      area.querySelector('[data-overlay]').innerHTML = shown.map((word, index) => {
        const color = definitions.findIndex(([key]) => (state === 'teach' ? selections[key] || [] : result.fields?.[key]?.word_ids || []).includes(word.i));
        const style = `left:${Math.max(0, Math.min(100, word.x0 / width * 100))}%;top:${Math.max(0, Math.min(100, word.y0 / height * 100))}%;width:${Math.max(0, Math.min(100, (word.x1 - word.x0) / width * 100))}%;height:${Math.max(0, Math.min(100, (word.y1 - word.y0) / height * 100))}%`;
        return state === 'teach' ? `<button type="button" class="oxi-word ${color >= 0 ? `oxi-color-${color} is-selected` : ''}" style="${style}" data-word="${esc(word.i)}" tabindex="${index ? -1 : 0}" aria-pressed="${color >= 0}" aria-label="${esc(word.text)}" title="${esc(word.text)}"></button>` : `<span class="oxi-mark oxi-color-${Math.max(0, color)}" style="${style}" title="${esc(word.text)}"></span>`;
      }).join('');
      root.querySelector('[data-word-note]').innerHTML = state === 'teach' && words.length > 1200 ? `Showing words ${wordOffset + 1}–${Math.min(wordOffset + 1200, words.length)} of ${words.length}. ${button('more-words', 'Show next words')}` : '';
      updatePreview();
    }
    function previewDpi(area, page) {
      const fitWidth = Math.max(1, area.parentElement.clientWidth);
      const displayedWidth = Math.max(1, area.getBoundingClientRect().width);
      const zoom = Math.max(zoomed ? 2 : 1, displayedWidth / Math.min(fitWidth, Number(page.width) * 96 / 72));
      return Math.max(150, Math.min(250, Math.round(96 * zoom * (window.devicePixelRatio || 1))));
    }
    function prunePreviews(protectedUrl) {
      const ready = [...previews.entries()].filter(([, entry]) => entry.url);
      // Three cached page/dpi pairs for the current File only. No batch thumbnails.
      for (const [key, entry] of ready.slice(0, Math.max(0, ready.length - 3))) {
        if (entry.url === protectedUrl) continue;
        URL.revokeObjectURL(entry.url); previews.delete(key);
      }
    }
    function pagePreview(pageNumber, dpi) {
      const key = `${pageNumber}:${dpi}`;
      const cached = previews.get(key);
      if (cached) { previews.delete(key); previews.set(key, cached); return cached.promise; }
      const generation = previewGeneration, pdfFile = file;
      const entry = { page: pageNumber, dpi, controller: new AbortController(), url: null };
      previews.set(key, entry);
      entry.promise = pdfTask(async () => {
        if (entry.controller.signal.aborted) throw new DOMException('Preview superseded', 'AbortError');
        entry.started = true;
        const body = new FormData();
        body.append('file', pdfFile); body.append('page', String(pageNumber)); body.append('dpi', String(dpi));
        const response = await fetch('/api' + base + '/imports/render', { method: 'POST', credentials: 'same-origin', body, signal: entry.controller.signal });
        if (response.status === 401) { window.location.assign('/'); throw new Error('Your session has ended.'); }
        if (!response.ok) {
          const data = await response.json().catch(() => null);
          throw Object.assign(new Error(typeof data?.detail === 'string' ? data.detail : `Preview failed (${response.status}).`), { detail: data?.detail });
        }
        if (!/^image\/png(?:;|$)/i.test(response.headers.get('Content-Type') || '')) throw new Error('The preview response was not a PNG. Try again.');
        const blob = await response.blob();
        if (!alive || generation !== previewGeneration || entry.controller.signal.aborted) throw new DOMException('Preview superseded', 'AbortError');
        entry.scale = Number(response.headers.get('X-Scale')) || null;
        entry.url = URL.createObjectURL(blob);
        return entry;
      }).catch(error => { if (previews.get(key) === entry) previews.delete(key); throw error; });
      return entry.promise;
    }
    async function updatePreview(retry = false) {
      const area = root.querySelector('[data-page]'), page = currentPage();
      if (!area || !page || !file || !['teach', 'review'].includes(state)) return;
      const image = area.querySelector('[data-preview-image]');
      if (!image) return;
      const dpi = previewDpi(area, page), pageNumber = pageIndex + 1;
      const key = `${pageNumber}:${dpi}`;
      if (!retry && area.dataset.previewKey === key) return;
      area.dataset.previewKey = key;
      for (const [otherKey, entry] of previews) {
        if (otherKey !== key && !entry.url && !entry.started) { entry.controller.abort(); previews.delete(otherKey); }
      }
      const notice = root.querySelector('[data-preview-notice]');
      const isCurrent = () => alive && area === root.querySelector('[data-page]') && area.querySelector('[data-preview-image]') === image && area.dataset.previewKey === key && page === currentPage();
      const reveal = entry => new Promise((resolve, reject) => {
        image.onload = () => {
          if (isCurrent()) {
            image.hidden = false;
            image.dataset.scale = String(entry.scale || '');
            area.querySelector('[data-skeleton]').hidden = true;
            area.querySelector('[data-overlay]').hidden = false;
          }
          resolve();
        };
        image.onerror = () => reject(new Error('The page image could not be displayed. Try the preview again.'));
        image.hidden = false; image.src = entry.url;
      });
      const previous = [...previews.values()].reverse().find(entry => entry.page === pageNumber && entry.url);
      if (previous && !image.getAttribute('src')) {
        image.src = previous.url; image.hidden = false;
        area.querySelector('[data-skeleton]').hidden = true;
        area.querySelector('[data-overlay]').hidden = false;
      }
      area.classList.add('is-loading'); area.setAttribute('aria-busy', 'true');
      notice.textContent = previous ? 'Sharpening the PDF preview…' : 'Loading the PDF preview…';
      try {
        const entry = await pagePreview(pageNumber, dpi);
        if (!isCurrent()) { prunePreviews(); return; }
        await reveal(entry);
        if (!isCurrent()) return;
        area.classList.remove('is-loading'); area.setAttribute('aria-busy', 'false');
        notice.textContent = 'PDF preview ready.';
        prunePreviews(entry.url);
      } catch (error) {
        if (!isCurrent() || error.name === 'AbortError') return;
        area.classList.remove('is-loading'); area.setAttribute('aria-busy', 'false');
        const entry = previews.get(key);
        if (entry?.url) { URL.revokeObjectURL(entry.url); previews.delete(key); }
        notice.innerHTML = `<span>Preview unavailable: ${esc(detail(error))}</span>${button('retry-preview', 'Retry preview')}`;
      }
    }
    function schedulePreview() {
      clearTimeout(previewTimer);
      previewTimer = setTimeout(() => { if (alive) updatePreview(); }, 160);
    }
    function captureValues() {
      const form = root.querySelector('[data-review]');
      if (!form) return;
      for (const [key] of definitions) values[key] = form.elements[key].value.trim();
      values.iban = cleanIban(values.iban);
      values.reg_number = values.reg_number.replace(/\s/g, '');
      values.location_id = form.elements.location_id.value;
      values.category_id = form.elements.category_id.value;
      values.save_supplier_details = form.elements.save_supplier_details.checked;
    }
    function refreshStatuses() {
      const form = root.querySelector('[data-review]');
      if (!form) return;
      definitions.forEach(([key]) => {
        const value = values[key], input = form.elements[key];
        const valid = key === 'amount' ? validAmount(value) : key === 'iban' ? ibanValid(value) : key === 'reg_number' ? /^\d{1,20}$/.test(value)
          : key === 'issue_date' || key === 'due_date' ? validDate(value) && (key !== 'due_date' || value >= values.issue_date)
          : input.validity.valid;
        const status = !value ? 'missing' : valid ? 'ok' : 'invalid';
        root.querySelector(`[data-status="${key}"]`).textContent = status;
        input.setAttribute('aria-invalid', String(status === 'invalid' || (!value && input.required)));
      });
    }
    function warningList() {
      const saved = chosen() || {}, checks = result?.checks || {}, warnings = [];
      for (const [key, label] of [['reg_number', 'Registration number'], ['iban', 'IBAN']]) {
        const normalize = key === 'iban' ? cleanIban : value => String(value || '').replace(/\s/g, '');
        const unchanged = normalize(values[key]) === normalize(result?.fields?.[key]?.value);
        if ((saved[key] && normalize(values[key]) && normalize(saved[key]) !== normalize(values[key])) || (unchanged && checks[`${key}_matches_supplier`] === false)) {
          warnings.push([key, `${label} differs from the supplier’s saved value. This could be a changed or fraudulent invoice. Verify it with the supplier using a trusted contact before proceeding.`]);
        }
      }
      // Amount read with a caveat (repeated label, earlier label used, position only): blocking while the
      // extracted value is still in the field. Typing a different total replaces it, so the caveat no longer applies.
      const amountField = result?.fields?.amount || {};
      const asNumber = value => { const n = Number(String(value ?? '').replace(/\s/g, '').replace(',', '.')); return Number.isFinite(n) ? n : NaN; };
      if (amountField.status === 'ok' && amountField.message && asNumber(values.amount) === asNumber(amountField.value)) {
        warnings.push(['amount', `Amount: ${amountField.message}`]);
      }
      if (checks.duplicate_invoice) warnings.push(['duplicate', 'A duplicate invoice was detected. Check your invoices before continuing. The server will refuse a duplicate even after acknowledgement.']);
      // Scanned pages were read by OCR: one blocking tick for the whole invoice (not reset by edits)
      if (result?.ocr === true) warnings.push(['ocr', 'This invoice was read by OCR, which can misread letters and digits.', 'I have checked every field against the PDF']);
      return warnings;
    }
    function updateWarnings() {
      if (state !== 'review') return;
      const box = root.querySelector('[data-warnings]');
      if (!box) return;
      const warnings = warningList();
      box.innerHTML = warnings.map(([key, text, tick]) => `<label class="oxi-warning"><strong>Check before confirming</strong><span>${esc(text)}</span><span class="oxi-check"><input type="checkbox" data-ack="${key}" ${acknowledged[key] ? 'checked' : ''}>${esc(tick || 'I have checked this warning')}</span></label>`).join('');
      const confirm = root.querySelector('[data-action="confirm"]');
      if (confirm) confirm.disabled = busy || warnings.some(([key]) => !acknowledged[key]);
    }
    function fileProblem(pdf) {
      if (!/\.pdf$/i.test(pdf.name) || (pdf.type && !['application/pdf', 'application/x-pdf'].includes(pdf.type.toLowerCase()))) return 'PDF files only. This file was not uploaded.';
      if (!pdf.size) return 'This file is empty. It was not uploaded.';
      if (pdf.size > 8 * 1024 * 1024) return 'This PDF exceeds 8 MB. It was not uploaded.';
      return '';
    }
    function enqueue(files) {
      if (!ctx.canWrite || busy || !files.length) return;
      if (files.length > 10) { showError(new Error('Choose at most 10 PDFs per batch. No files were uploaded.')); return; }
      if (queue.length && !canDiscard()) return;
      clearPreviews(); file = null; result = null; currentIndex = -1; allowLeave = false;
      queue = files.map(pdf => {
        const reason = fileProblem(pdf);
        return { file: reason ? null : pdf, name: pdf.name, supplierId: '', resolvedSupplierId: '', status: reason ? 'failed' : 'waiting', reason };
      });
      state = queue.some(item => item.status === 'waiting') ? 'drop' : 'summary';
      draw(); root.querySelector('[data-batch-heading]')?.focus();
    }
    function releaseCurrent() {
      clearPreviews();
      if (currentItem() && terminal(currentItem())) currentItem().file = null;
      file = null; result = null; selections = {}; values = {}; acknowledged = {};
      templateTaught = false; zoomed = false; errorText = ''; noText = false;
    }
    async function advanceQueue() {
      if (!alive || busy) return;
      releaseCurrent();
      while (alive) {
        currentIndex = queue.findIndex(item => item.status === 'waiting');
        if (currentIndex < 0) {
          state = 'summary'; draw(); root.querySelector('[data-batch-heading]')?.focus();
          try {
            const rows = await app.api.get(base + '/imports');
            if (alive) { history = rows; const historyArea = root.querySelector('[data-history]'); if (historyArea) historyArea.innerHTML = historyMarkup(); }
          } catch (error) { if (alive) message('Batch complete. Recent import history could not refresh.'); }
          return;
        }
        const item = currentItem();
        item.resolvedSupplierId = item.supplierId || supplierId;
        if (!suppliers.some(row => String(row.supplier_id) === item.resolvedSupplierId)) {
          currentIndex = -1; state = 'drop'; draw(); showError(new Error('Choose a batch supplier or a supplier for every waiting PDF, then start the batch.')); return;
        }
        item.status = 'reading'; state = 'reading'; draw();
        if (await extract(item.file)) return;
        if (!alive) return;
        item.status = 'failed'; item.reason = errorText || 'This PDF could not be read.'; item.manual = noText;
        releaseCurrent();
      }
    }
    async function finishCurrent(status, reason = '') {
      const item = currentItem();
      if (!item || busy) return;
      item.status = status; item.reason = reason;
      await advanceQueue();
    }
    async function extract(nextFile, reextract = false) {
      if (!ctx.canWrite || busy || !chosen() || !nextFile) return false;
      if (nextFile !== file) { clearPreviews(); templateTaught = false; }
      file = nextFile; setBusy(true, 'Reading your PDF…'); message('Reading your PDF…');
      try {
        const body = new FormData(); body.append('file', file); body.append('supplier_id', activeSupplierId());
        const data = await pdfTask(() => request(base + '/imports/extract', body));
        if (!alive) return false;
        if (!Array.isArray(data?.pages) || !data.pages.length) throw new Error('No pages were returned. Try another PDF or use Add invoice.');
        result = data; selections = {}; values = {}; acknowledged = {}; pageIndex = 0; wordOffset = 0; fieldIndex = 0;
        definitions.forEach(([key]) => { values[key] = data.fields?.[key]?.value ?? ''; });
        const suggestedId = data.location_suggestion?.location_id;
        values.location_id = locations.some(row => String(row.location_id) === String(suggestedId)) ? String(suggestedId) : '';
        values.category_id = '';
        state = data.template ? 'review' : 'teach'; errorText = ''; noText = false;
        if (currentItem()) { currentItem().status = 'ready'; currentItem().importId = data.import_id; }
        draw(); message(state === 'teach' ? 'PDF ready. Select the invoice number.' : 'PDF ready for review.');
        root.querySelector('.oxi-panel h2')?.setAttribute('tabindex', '-1'); root.querySelector('.oxi-panel h2')?.focus();
        return true;
      } catch (error) { showError(error); if (reextract) drawQueue(); return false; }
      finally { if (alive) setBusy(false); }
    }
    function pickRange(firstId, lastId, additive) {
      const words = currentPage()?.words || [], first = words.find(word => String(word.i) === String(firstId)), last = words.find(word => String(word.i) === String(lastId));
      if (!first || !last) return;
      const sameLine = word => Math.abs((word.y0 + word.y1) / 2 - (first.y0 + first.y1) / 2) <= Math.max(2, (first.y1 - first.y0) * .65);
      const range = sameLine(last) ? words.filter(word => sameLine(word) && word.x1 >= Math.min(first.x0, last.x0) && word.x0 <= Math.max(first.x1, last.x1)).map(word => word.i) : [last.i];
      const key = definitions[fieldIndex][0];
      selections[key] = [...new Set([...(additive ? selections[key] || [] : []), ...range])];
      // A word belongs to one field at a time.
      definitions.forEach(([other]) => { if (other !== key) selections[other] = (selections[other] || []).filter(id => !selections[key].includes(id)); });
      refreshTeaching();
    }
    function refreshTeaching() {
      const panel = root.querySelector('.oxi-panel'), focused = document.activeElement;
      const focusAction = panel.contains(focused) ? focused.dataset.action : null;
      const focusField = panel.contains(focused) ? focused.dataset.field : null;
      panel.innerHTML = teachMarkup();
      const restore = [...panel.querySelectorAll('button')].find(node => focusAction ? node.dataset.action === focusAction : focusField != null && node.dataset.field === focusField);
      restore?.focus({ preventScroll: true });
      root.querySelectorAll('[data-word]').forEach(node => {
        const color = definitions.findIndex(([key]) => (selections[key] || []).some(id => String(id) === node.dataset.word));
        node.className = 'oxi-word' + (color >= 0 ? ` oxi-color-${color} is-selected` : ''); node.setAttribute('aria-pressed', String(color >= 0));
      });
      message(`${definitions[fieldIndex][1]}: ${selectedWords(definitions[fieldIndex][0]).map(word => word.text).join(' ') || 'Not selected'}`);
    }
    async function confirmInvoice(held = false) {
      if (!alive || busy || !ctx.canWrite || state !== 'review') return;
      captureValues();
      const form = root.querySelector('[data-review]');
      if (!form.reportValidity()) { disarm(); return; }
      if (!locations.some(row => String(row.location_id) === String(values.location_id))) { showError(new Error('Choose an active location before confirming.')); disarm(); return; }
      const amount = String(values.amount).replace(',', '.');
      refreshStatuses();
      if (!validAmount(amount)) { showError(new Error('Enter a total above zero with at most two decimal places.')); disarm(); return; }
      if (!validDate(values.issue_date) || (values.due_date && (!validDate(values.due_date) || values.due_date < values.issue_date))) { showError(new Error('Check the dates. The due date must be on or after the issue date.')); disarm(); return; }
      if (!ibanValid(values.iban)) { showError(new Error('Check the IBAN country code and check digits.')); disarm(); return; }
      if (values.reg_number && !/^\d{1,20}$/.test(values.reg_number)) { showError(new Error('Registration number must be digits only, up to 20.')); disarm(); return; }
      if (warningList().some(([key]) => !acknowledged[key])) { disarm(); return; }
      if (!armed && !held) {
        armed = true; root.querySelector('[data-action="confirm"]').textContent = 'Activate again to save';
        message('Activate Confirm again within four seconds to save this invoice. Escape cancels.'); armTimer = setTimeout(disarm, 4000); return;
      }
      setBusy(true, 'Saving your invoice…');
      try {
        await request(`${base}/imports/${encodeURIComponent(result.import_id)}/confirm`, {
          invoice_no: values.invoice_no, issue_date: values.issue_date, due_date: values.due_date || null, amount: Number(amount),
          location_id: Number(values.location_id), category_id: Number(values.category_id), save_supplier_details: !!values.save_supplier_details,
          reg_number: values.reg_number || null, iban: values.iban || null
        });
        if (!alive) return;
        if (values.save_supplier_details && chosen()) { chosen().reg_number = values.reg_number || null; chosen().iban = values.iban || null; }
        app.toast('Invoice imported', 'ok');
        currentItem().status = 'confirmed'; currentItem().reason = `Invoice ${values.invoice_no} created.`;
      } catch (error) { showError(error); return; }
      finally { if (alive) setBusy(false); }
      if (alive) await advanceQueue();
    }
    root.addEventListener('click', async event => {
      const link = event.target.closest('[data-go]');
      if (link) { event.preventDefault(); goTo(link.dataset.go); return; }
      const control = event.target.closest('button');
      if (!control || busy) return;
      const action = control.dataset.action;
      if (action === 'confirm' && heldConfirm) { heldConfirm = false; event.preventDefault(); return; }
      if (action === 'add' || action === 'setup') { goTo(action); return; }
      if (action === 'retry') { await load(); return; }
      if (!ctx.canWrite) return;
      if (control.dataset.supplier) { supplierId = control.dataset.supplier; errorText = ''; if (queue.length) drawQueue(); else draw(); root.querySelectorAll('[data-supplier]').forEach(node => { if (node.dataset.supplier === supplierId) node.focus(); }); return; }
      if (control.dataset.location) {
        const select = root.querySelector('[name="location_id"]');
        if (select) { select.value = control.dataset.location; select.dispatchEvent(new Event('input', { bubbles: true })); select.dispatchEvent(new Event('change', { bubbles: true })); }
        return;
      }
      if (control.dataset.field != null) { fieldIndex = Number(control.dataset.field); refreshTeaching(); return; }
      if (control.dataset.word != null) {
        if (suppressClick) { suppressClick = false; return; }
        const id = wordAt(event, control).dataset.word;
        const key = definitions[fieldIndex][0], previous = (selections[key] || []).slice(-1)[0];
        pickRange(event.shiftKey && previous != null ? previous : id, id, event.shiftKey); return;
      }
      if (action === 'restart') {
        if (!canDiscard()) return;
        releaseCurrent(); queue.forEach(item => { item.file = null; }); queue = []; currentIndex = -1; state = 'drop'; allowLeave = false; draw(); return;
      }
      if (action === 'start-batch') { await advanceQueue(); return; }
      if (action === 'skip') { await finishCurrent('skipped', 'Skipped without creating an invoice.'); return; }
      if (action === 'retry-preview') { updatePreview(true); return; }
      if (action === 'zoom') { zoomed = !zoomed; root.querySelector('[data-page]').classList.toggle('is-zoomed', zoomed); control.textContent = zoomed ? 'Fit PDF to width' : 'Enlarge PDF'; control.setAttribute('aria-pressed', String(zoomed)); updatePreview(); }
      if (action === 'prev-page' || action === 'next-page') changePage(action === 'next-page' ? 1 : -1);
      if (action === 'more-words') { wordOffset += 1200; if (wordOffset >= (currentPage().words || []).filter(word => String(word.text || '').trim()).length) wordOffset = 0; drawPage(); }
      if (action === 'reteach') { captureValues(); state = 'teach'; fieldIndex = 0; draw(); }
      if (action === 'manual-review') { state = 'review'; draw(); }
      if (action === 'undo') { selections[definitions[fieldIndex][0]] = []; refreshTeaching(); }
      if (action === 'next-field') {
        if (!definitions[fieldIndex][3] && !(selections[definitions[fieldIndex][0]] || []).length) { message('Select this required field first, or choose Review manually.'); return; }
        fieldIndex = Math.min(5, fieldIndex + 1); refreshTeaching();
      }
      if (action === 'save-template') {
        if (definitions.some(([key, , , optional]) => !optional && !selections[key]?.length)) { showError(new Error('Select invoice number, issue date and amount before saving the template.')); return; }
        setBusy(true, 'Saving the supplier template…');
        try {
          await request(`${base}/suppliers/${encodeURIComponent(activeSupplierId())}/templates`, { import_id: result.import_id, fields: Object.fromEntries(definitions.filter(([key]) => selections[key]?.length).map(([key]) => [key, { word_ids: selections[key] }])) });
          if (!alive) return;
          chosen().has_template = true; templateTaught = true; busy = false;
          await extract(file, true);
        } catch (error) { showError(error); }
        finally { if (alive) setBusy(false); }
      }
      if (action === 'confirm') await confirmInvoice();
      if (action === 'reject') {
        setBusy(true);
        try { await request(`${base}/imports/${encodeURIComponent(result.import_id)}/reject`); if (!alive) return; app.toast('Import rejected', 'ok'); currentItem().status = 'skipped'; currentItem().reason = 'Rejected. No invoice created.'; }
        catch (error) { showError(error); return; }
        finally { if (alive) setBusy(false); }
        if (alive) await advanceQueue();
      }
    });
    root.addEventListener('submit', event => { event.preventDefault(); if (!busy && ctx.canWrite && state === 'review') confirmInvoice(); });
    root.addEventListener('input', event => {
      if (event.target.closest('[data-review]') && !event.target.matches('[data-ack]')) {
        // Each warning depends only on its own field: re-ask just that one (the invoice number for duplicates)
        const edited = event.target.name;
        captureValues(); disarm();
        if (edited) delete acknowledged[edited];
        if (edited === 'invoice_no') delete acknowledged.duplicate;
        updateWarnings();
        refreshStatuses();
      }
    });
    root.addEventListener('change', async event => {
      if (event.target.matches('[data-file]')) { const picked = [...(event.target.files || [])]; event.target.value = ''; enqueue(picked); }
      if (event.target.matches('[data-queue-supplier]')) {
        const item = queue[Number(event.target.dataset.queueSupplier)];
        if (item && !busy) {
          const nextSupplier = event.target.value;
          if (item.status === 'waiting') item.supplierId = nextSupplier;
          else if (item === currentItem() && item.status === 'ready') {
            disarm();
            if (!suppliers.some(row => String(row.supplier_id) === (nextSupplier || supplierId))) {
              event.target.value = item.supplierId; showError(new Error('Choose a batch supplier or a supplier for this PDF.')); return;
            }
            if (!window.confirm('Change this PDF’s supplier and read it again? Unsaved review edits and teaching selections for this PDF will be cleared.')) { event.target.value = item.supplierId; return; }
            item.supplierId = nextSupplier; item.status = 'waiting';
            await advanceQueue(); return;
          }
        }
      }
      if (event.target.name === 'location_id') root.querySelectorAll('[data-location]').forEach(node => node.setAttribute('aria-pressed', String(node.dataset.location === event.target.value)));
      if (event.target.dataset.ack) {
        acknowledged[event.target.dataset.ack] = event.target.checked; disarm();
        const confirm = root.querySelector('[data-action="confirm"]');
        if (confirm) confirm.disabled = busy || warningList().some(([key]) => !acknowledged[key]);
      }
    });
    root.addEventListener('focusout', event => { if (event.target.name === 'iban') event.target.value = formatIban(event.target.value); if (event.target.dataset.action === 'confirm') disarm(); });
    root.addEventListener('keydown', event => {
      if (event.key === 'Escape') { disarm(); message('Confirmation cancelled.'); }
      if (event.repeat && event.target.dataset.action === 'confirm' && event.key === 'Enter') event.preventDefault();
      if (event.target.dataset.action === 'confirm' && event.key === ' ') {
        if (event.repeat) event.preventDefault();
        else beginHold(event.target);
      }
      if (!busy && event.target.closest('.oxi-document') && ['PageUp', 'PageDown'].includes(event.key)) {
        event.preventDefault(); event.stopPropagation(); changePage(event.key === 'PageDown' ? 1 : -1); return;
      }
      const word = event.target.closest('[data-word]');
      if (!word || !['ArrowRight', 'ArrowLeft', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
      event.preventDefault();
      const words = [...root.querySelectorAll('[data-word]')], index = words.indexOf(word), next = words[Math.max(0, Math.min(words.length - 1, index + (['ArrowRight', 'ArrowDown'].includes(event.key) ? 1 : -1)))];
      word.tabIndex = -1; next.tabIndex = 0; next.focus();
    });
    root.addEventListener('keyup', event => { if (event.key === ' ' && event.target.dataset.action === 'confirm') endHold(); });
    function changePage(delta) {
      captureValues();
      pageIndex = Math.max(0, Math.min(result.pages.length - 1, pageIndex + delta)); wordOffset = 0;
      drawPage();
      root.querySelector('[data-action="prev-page"]').disabled = pageIndex === 0;
      root.querySelector('[data-action="next-page"]').disabled = pageIndex >= result.pages.length - 1;
      root.querySelector('.oxi-pagebar > span').textContent = `Page ${pageIndex + 1} of ${result.pages.length}`;
      root.querySelector('.oxi-page-scroll').scrollTo({ top: 0, left: 0, behavior: 'instant' });
      message(`Page ${pageIndex + 1} of ${result.pages.length}`);
    }
    // Words can touch (a glued 'nr.10030746' arrives as 'nr.' + '10030746' sharing one edge):
    // a pointer is resolved against the word boxes in PDF points, so the word whose box
    // contains the pointer wins even where sub-pixel rounding lets two buttons overlap.
    // Keyboard activation (no pointer position) keeps the focused button.
    function wordAt(event, node) {
      if (!node || (event.type === 'click' && event.detail === 0)) return node;
      const overlay = node.closest('[data-overlay]'), page = currentPage(), rect = overlay?.getBoundingClientRect();
      if (!rect?.width || !rect.height || !(Number(page?.width) > 0) || !(Number(page?.height) > 0)) return node;
      const x = (event.clientX - rect.left) / rect.width * page.width, y = (event.clientY - rect.top) / rect.height * page.height;
      const hit = (page.words || []).find(word => x >= word.x0 && x < word.x1 && y >= word.y0 && y <= word.y1);
      return (hit && overlay.querySelector(`[data-word="${CSS.escape(String(hit.i))}"]`)) || node;
    }
    let dragStart = null, dragLast = null, suppressClick = false, dragResetTimer;
    root.addEventListener('pointerdown', event => {
      const confirm = event.target.closest('[data-action="confirm"]');
      if (confirm && event.button === 0) { beginHold(confirm); return; }
      const word = event.target.closest('[data-word]');
      if (!ctx.canWrite || busy || !word || event.button !== 0 || event.pointerType === 'touch') return;
      dragStart = wordAt(event, word).dataset.word; dragLast = dragStart; suppressClick = false;
    });
    root.addEventListener('pointerout', event => { if (holdTarget && !holdTarget.contains(event.relatedTarget)) cancelHold(); });
    root.addEventListener('pointermove', event => {
      if (dragStart == null || !event.buttons) return;
      const node = event.target.closest('[data-word]'), word = node && wordAt(event, node);
      if (word && word.dataset.word !== dragLast) { dragLast = word.dataset.word; suppressClick = true; pickRange(dragStart, dragLast, event.shiftKey); }
    });
    const endDrag = () => { dragStart = null; dragLast = null; clearTimeout(dragResetTimer); dragResetTimer = setTimeout(() => { suppressClick = false; }, 0); };
    window.addEventListener('pointerup', endDrag); window.addEventListener('pointercancel', endDrag);
    window.addEventListener('pointerup', endHold); window.addEventListener('pointercancel', endHold);
    ['dragenter', 'dragover'].forEach(type => root.addEventListener(type, event => { if (event.target.closest('[data-drop]')) { event.preventDefault(); root.querySelector('[data-drop]').classList.add('is-over'); } }));
    root.addEventListener('dragleave', event => { if (!root.querySelector('[data-drop]')?.contains(event.relatedTarget)) root.querySelector('[data-drop]')?.classList.remove('is-over'); });
    root.addEventListener('drop', event => { if (!event.target.closest('[data-drop]')) return; event.preventDefault(); root.querySelector('[data-drop]').classList.remove('is-over'); enqueue([...(event.dataTransfer?.files || [])]); });
    const pause = () => { root.classList.add('is-paused'); disarm(); endDrag(); };
    const resume = () => root.classList.remove('is-paused');
    document.addEventListener('orbix:vt-start', pause); document.addEventListener('orbix:vt-end', resume);
    const previewObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(schedulePreview) : null;
    window.addEventListener('resize', schedulePreview, { passive: true });
    window.addEventListener('hashchange', guardHash, true);
    window.addEventListener('beforeunload', guardUnload);
    document.addEventListener('click', guardNavigation, true);
    document.addEventListener('submit', guardCompanyForm, true);
    async function load() {
      root.innerHTML = '<p role="status">Loading import workspace…</p>';
      if (!ctx.companyId) { root.innerHTML = '<h1>Import an invoice</h1><p>Choose a company to begin.</p>'; return; }
      try {
        if (ctx.canWrite) [suppliers, locations, categories, history] = await Promise.all(['suppliers', 'locations', 'categories', 'imports'].map(path => app.api.get(`${base}/${path}`)));
        else history = await app.api.get(base + '/imports');
        if (!alive) return;
        locations = locations.filter(row => row.is_active !== false && row.is_active !== 0);
        draw();
      } catch (error) {
        if (!alive) return;
        root.innerHTML = `<h1>Import an invoice</h1><p role="alert">${esc(detail(error))}</p>${button('retry', 'Try again')}`;
      }
    }
    load();
    return () => {
      alive = false; controller.abort(); clearPreviews(true); previewObserver?.disconnect();
      clearTimeout(armTimer); clearTimeout(dragResetTimer); cancelHold(); clearTimeout(holdResetTimer);
      queue.forEach(item => { item.file = null; }); queue = []; file = null; result = null;
      window.removeEventListener('pointerup', endDrag); window.removeEventListener('pointercancel', endDrag);
      window.removeEventListener('pointerup', endHold); window.removeEventListener('pointercancel', endHold);
      window.removeEventListener('resize', schedulePreview); window.removeEventListener('hashchange', guardHash, true); window.removeEventListener('beforeunload', guardUnload);
      document.removeEventListener('click', guardNavigation, true); document.removeEventListener('submit', guardCompanyForm, true);
      document.removeEventListener('orbix:vt-start', pause); document.removeEventListener('orbix:vt-end', resume);
    };
  }
  function register() {
    if (registered || !window.OrbixApp?.registerView) return;
    app = window.OrbixApp; registered = true;
    app.registerView({ id: 'import', label: 'Import', order: 3, icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 3h8l4 4v14H6zM14 3v5h5M9 14h6m-3-3v6m-3-3 3 3 3-3"/></svg>', render });
    document.removeEventListener('orbix:app-ready', register);
  }
  document.addEventListener('orbix:app-ready', register);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', register, { once: true });
  register();
})();
