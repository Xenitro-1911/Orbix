/* Orbix "Try Orbix" live demo + spend insights.
   Local sample data only: no network calls, nothing saved. Rules mirror the
   database: amount > 0 (2 decimals), due_date >= issue_date, invoice number
   unique per supplier, due date from supplier terms when left empty, and
   overdue = unpaid AND due_date < today (always calculated). */
(function () {
  "use strict";

  var DAY = 864e5, MAX_OPEN = 12;
  var EASE = "cubic-bezier(0.23, 1, 0.32, 1)";
  var reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
  var paused = false; // theme view transition in progress
  var kpiLive = false; // KPIs count up only once they scroll into view
  var still = function () { return reduced.matches || paused; };

  // Dates are whole days since 1970 (UTC) so DST never shifts them.
  var T0 = (function () { var n = new Date(); return Math.round(Date.UTC(n.getFullYear(), n.getMonth(), n.getDate()) / DAY); })();
  var eur = new Intl.NumberFormat("en-IE", { style: "currency", currency: "EUR" });
  var money = function (v) { return eur.format(v); };
  function df(o) { return new Intl.DateTimeFormat("en-GB", Object.assign({ timeZone: "UTC" }, o)); }
  var fDay = df({ day: "numeric", month: "short" });
  var fFull = df({ weekday: "short", day: "numeric", month: "short", year: "numeric" });
  var fMon = df({ month: "short", year: "numeric" });
  var fMonS = df({ month: "short" });
  var dt = function (i) { return new Date(i * DAY); };
  var iso = function (i) { return dt(i).toISOString().slice(0, 10); };
  function fromIso(s) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || "");
    return m ? Math.round(Date.UTC(+m[1], m[2] - 1, +m[3]) / DAY) : null;
  }
  var monthOf = function (i) { var x = dt(i); return x.getUTCFullYear() * 12 + x.getUTCMonth(); };
  var plural = function (n, w) { return n + " " + w + (n === 1 ? "" : "s"); };
  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return "&#" + c.charCodeAt(0) + ";"; }); }

  // ---------- Sample data: fictional suppliers. The first 7 rows match the SQL
  // seed; the older paid rows are extra sample history for the monthly chart. ----------

  var SUP = [null,
    { name: "Metro Food Wholesale", terms: 14, cat: 1 },
    { name: "Fresh Produce Co", terms: 7, cat: 1 },
    { name: "Nordic Packaging", terms: 30, cat: 2 },
    { name: "City Utilities", terms: 14, cat: 3 },
    { name: "Beverage Depot", terms: 14, cat: 4 }];
  var CAT = [null, "Food", "Packaging", "Utilities", "Beverages"];
  var LOC = [null, "Riverside", "Hillcrest"];
  // [supplier, location, invoice no, issue date (days from today), amount, paid]
  var SEED = [
    [1, 1, "INV-1001", -20, 842.5], [2, 2, "INV-1002", -9, 310], [3, 1, "NP-221", -29, 560],
    [4, 1, "CU-7781", -13, 420.75], [5, 2, "BD-310", -5, 975],
    [1, 2, "INV-1000", -50, 790, 1], [2, 1, "INV-0990", -40, 295.4, 1],
    [1, 1, "INV-0951", -168, 712.3, 1], [3, 1, "NP-198", -160, 540, 1], [4, 1, "CU-7702", -150, 388.2, 1],
    [1, 2, "INV-0962", -138, 655.8, 1], [5, 2, "BD-277", -128, 910, 1], [2, 1, "INV-0968", -120, 268.75, 1],
    [4, 1, "CU-7735", -108, 402.1, 1], [1, 1, "INV-0975", -98, 801.4, 1], [3, 2, "NP-207", -90, 560, 1],
    [5, 1, "BD-291", -78, 1020.5, 1], [2, 2, "INV-0983", -70, 312.6, 1], [4, 1, "CU-7759", -62, 415.9, 1]];

  var S, R = {}, rows = {};

  function reset() {
    S = { off: 0, inv: [], pay: [], seq: 0 };
    SEED.forEach(function (r) {
      var s = SUP[r[0]], issue = T0 + r[3];
      var v = { id: ++S.seq, sup: r[0], loc: r[1], cat: s.cat, no: r[2], issue: issue, due: issue + s.terms,
                amount: r[4], paid: !!r[5], shown: !r[5] };
      if (v.paid) { v.paidOn = v.due - 1; S.pay.push({ inv: v, date: v.paidOn, method: S.seq % 3 ? "bank transfer" : "cash" }); }
      S.inv.push(v);
    });
    S.pay.sort(function (a, b) { return b.date - a.date; });
  }
  var now = function () { return T0 + S.off; };

  function stateOf(v) {
    if (v.paid) return "paid";
    var n = now();
    return v.due < n ? "overdue" : v.due <= n + 2 ? "soon" : "upcoming";
  }
  function badge(v, st) {
    var k = v.due - now();
    if (st === "paid") return "Paid " + fDay.format(dt(v.paidOn));
    if (st === "overdue") return "Overdue · " + plural(-k, "day");
    if (st === "soon") return k === 0 ? "Due today" : k === 1 ? "Due tomorrow" : "Due in 2 days";
    return "Upcoming · " + plural(k, "day");
  }

  // ---------- Small motion helpers ----------

  function countTo(el, to, fmt) {
    var from = el._v == null ? 0 : el._v;
    el._v = to;
    if (el._raf) cancelAnimationFrame(el._raf);
    if (still() || from === to) { el.textContent = fmt(to); return; }
    var t0 = performance.now();
    function step(t) {
      var p = Math.min(1, (t - t0) / 700);
      if (paused) p = 1;
      el.textContent = fmt(from + (to - from) * (1 - Math.pow(1 - p, 3)));
      el._raf = p < 1 ? requestAnimationFrame(step) : 0;
    }
    el._raf = requestAnimationFrame(step);
  }

  function anim(el, frames, opts) {
    if (still() || !el.animate) return null;
    return el.animate(frames, Object.assign({ duration: 420, easing: EASE }, opts));
  }

  // Odometer-style date: each changed part slides out and the new one in.
  function setDate(slots, idx, dir) {
    var parts = idx == null ? ["–", "", "", ""] : fFull.formatToParts(dt(idx)).filter(function (p) {
      return p.type !== "literal";
    }).map(function (p) { return p.value; });
    slots.forEach(function (slot, i) {
      var text = parts[i] || "";
      var cur = slot._cur;
      if (cur && cur.textContent === text) return;
      var next = document.createElement("span");
      next.className = "dm-slot__in";
      next.textContent = text;
      slot.appendChild(next);
      slot._cur = next;
      if (cur) {
        var a = anim(cur, [{ transform: "none", opacity: 1 }, { transform: "translateY(" + (-70 * dir) + "%)", opacity: 0 }],
                     { duration: 260, delay: i * 45, fill: "forwards" });
        if (a) a.onfinish = function () { cur.remove(); }; else cur.remove();
      }
      anim(next, [{ transform: "translateY(" + 70 * dir + "%)", opacity: 0 }, { transform: "none", opacity: 1 }],
           { duration: 460, delay: i * 45, fill: "backwards" });
    });
    // drop any stale leftovers from rapid changes
    slots.forEach(function (slot) {
      while (slot.children.length > 2) slot.removeChild(slot.firstChild);
    });
  }

  var liveTimer;
  function say(msg, delay) {
    clearTimeout(liveTimer);
    liveTimer = setTimeout(function () { R.live.textContent = msg; }, delay || 0);
  }

  // ---------- Demo markup ----------

  function supOptions() {
    return SUP.map(function (s, i) { return s ? '<option value="' + i + '">' + s.name + "</option>" : ""; }).join("");
  }
  function kpi(key, label) {
    return '<div class="dm-kpi dm-kpi--' + key + '"><dt>' + label + '</dt><dd><span class="dm-kpi__v" data-k="' + key +
      '">€0.00</span><span class="dm-kpi__n" data-n="' + key + '"></span></dd></div>';
  }
  var slots = '<span class="dm-slot"></span> <span class="dm-slot"></span> <span class="dm-slot"></span> <span class="dm-slot"></span>';

  var DEMO = `
<div class="dm" data-ui>
<div class="dm__head">
<div>
<h3 id="try-title" class="dm__title">Try Orbix</h3>
<p class="dm__sub">A working mini version on sample data. It runs in your browser; nothing is saved or sent.</p>
</div>
<div class="dm__tools">
<span class="dm__sample">Sample data</span>
<button type="button" class="dm-btn dm-btn--quiet" data-reset>Reset demo</button>
</div>
</div>
<dl class="dm-kpis">${kpi("unpaid", "Unpaid")}${kpi("over", "Overdue")}${kpi("soon", "Due in 2 days")}${kpi("paid", "Paid this month")}</dl>
<div class="dm-tt">
<label class="dm-tt__label" for="dm-tt">Time travel</label>
<input class="dm-tt__range" type="range" id="dm-tt" min="0" max="30" step="1" value="0" aria-describedby="dm-tt-hint">
<span class="dm-tt__out" aria-hidden="true" data-tt-out></span>
<p id="dm-tt-hint" class="dm-hint">Move the calendar up to 30 days ahead and watch invoices turn due soon, then overdue.</p>
</div>
<div class="dm-grid">
<section class="dm-card dm-list" aria-labelledby="dm-list-title">
<h4 id="dm-list-title" class="dm-card__title">Open invoices</h4>
<ul class="dm-rows" data-rows></ul>
</section>
<section class="dm-card dm-add" aria-labelledby="dm-add-title">
<h4 id="dm-add-title" class="dm-card__title">Add invoice</h4>
<form class="dm-form" novalidate data-form>
<div class="dm-field"><label for="dm-sup">Supplier</label><select id="dm-sup" name="sup">${supOptions()}</select></div>
<div class="dm-field"><label for="dm-loc">Location</label><select id="dm-loc" name="loc"><option value="1">Riverside</option><option value="2">Hillcrest</option></select></div>
<div class="dm-field"><label for="dm-no">Invoice number</label><input id="dm-no" name="no" maxlength="50" autocomplete="off" placeholder="INV-1003" aria-describedby="dm-no-err"><p class="dm-err" id="dm-no-err"></p></div>
<div class="dm-field"><label for="dm-amt">Amount (€)</label><input id="dm-amt" name="amt" inputmode="decimal" autocomplete="off" placeholder="120.50" aria-describedby="dm-amt-err"><p class="dm-err" id="dm-amt-err"></p></div>
<div class="dm-field"><label for="dm-issue">Issue date</label><input id="dm-issue" name="issue" type="date" aria-describedby="dm-issue-err"><p class="dm-err" id="dm-issue-err"></p></div>
<div class="dm-field"><label for="dm-due">Due date (optional)</label><input id="dm-due" name="due" type="date" aria-describedby="dm-due-hint dm-due-err"><p class="dm-hint" id="dm-due-hint">Leave empty to use the payment terms.</p><p class="dm-err" id="dm-due-err"></p></div>
<fieldset class="dm-terms">
<legend>Payment terms</legend>
<div class="dm-seg">
<label><input type="radio" name="terms" value="7"><span>7 days</span></label>
<label><input type="radio" name="terms" value="14" checked><span>14 days</span></label>
<label><input type="radio" name="terms" value="30"><span>30 days</span></label>
</div>
<p class="dm-hint" data-terms-hint></p>
</fieldset>
<div class="dm-due">
<span class="dm-due__label">Due date</span>
<span class="dm-due__value" aria-hidden="true">${slots}</span>
<span class="dm-due__how" data-due-how></span>
<span class="dm-sr" aria-live="polite" data-due-sr></span>
</div>
<button type="submit" class="dm-btn dm-btn--primary">Add invoice</button>
</form>
</section>
<section class="dm-card dm-log" aria-labelledby="dm-log-title">
<h4 id="dm-log-title" class="dm-card__title">Payments</h4>
<ol class="dm-pays" data-pays></ol>
</section>
</div>
<p class="dm-sr" aria-live="polite" data-live></p>
</div>`;

  // ---------- Demo rendering ----------

  function rowEl(v) {
    var li = document.createElement("li");
    li.className = "dm-row";
    li.innerHTML =
      '<div class="dm-row__who"><span class="dm-row__no">' + esc(v.no) + '</span><span class="dm-row__meta">' +
      esc(SUP[v.sup].name) + " · " + LOC[v.loc] + "</span></div>" +
      '<div class="dm-row__amt"><span class="dm-row__sum">' + money(v.amount) + '</span><span class="dm-row__due">Due ' +
      fDay.format(dt(v.due)) + "</span></div>" +
      '<span class="dm-badge"><span class="dm-badge__pulse" aria-hidden="true"></span><span class="dm-badge__t"></span></span>' +
      '<button type="button" class="dm-btn dm-pay">Mark paid</button>';
    var btn = li.querySelector(".dm-pay");
    btn.setAttribute("aria-label", "Mark " + v.no + " paid");
    btn.addEventListener("click", function () { pay(v, li); });
    return li;
  }

  function updateRow(v, li) {
    var st = stateOf(v), prev = li.dataset.state;
    li.dataset.state = st;
    li.querySelector(".dm-badge__t").textContent = badge(v, st);
    var btn = li.querySelector(".dm-pay");
    btn.setAttribute("aria-disabled", String(v.paid));
    btn.setAttribute("aria-label", v.paid ? v.no + " is paid" : "Mark " + v.no + " paid");
    btn.textContent = v.paid ? "Paid" : "Mark paid";
    if (prev && prev !== st && (st === "overdue" || st === "soon")) {
      anim(li.querySelector(".dm-badge__pulse"), [{ transform: "scale(1)", opacity: 0.5 }, { transform: "scale(1.6)", opacity: 0 }],
           { duration: 900, iterations: 2, easing: "ease-out" });
    }
  }

  function renderRows(newId) {
    var list = S.inv.filter(function (v) { return v.shown; })
      .sort(function (a, b) { return a.due - b.due || a.id - b.id; });
    list.forEach(function (v, i) {
      var li = rows[v.id] || (rows[v.id] = rowEl(v));
      if (R.rows.children[i] !== li) R.rows.insertBefore(li, R.rows.children[i] || null);
      updateRow(v, li);
    });
    if (newId && rows[newId]) {
      anim(rows[newId], [{ opacity: 0, transform: "translateY(-10px) scale(0.98)" }, { opacity: 1, transform: "none" }], { duration: 480 });
      rows[newId].classList.add("is-new");
      setTimeout(function () { rows[newId] && rows[newId].classList.remove("is-new"); }, 1600);
    }
  }

  function renderKpis() {
    var n = now(), k = { unpaid: [0, 0], over: [0, 0], soon: [0, 0], paid: [0, 0] };
    S.inv.forEach(function (v) {
      if (v.paid) return;
      var st = stateOf(v);
      k.unpaid[0] += v.amount; k.unpaid[1]++;
      if (st === "overdue") { k.over[0] += v.amount; k.over[1]++; }
      if (st === "soon") { k.soon[0] += v.amount; k.soon[1]++; }
    });
    S.pay.forEach(function (p) {
      if (p.date <= n && monthOf(p.date) === monthOf(n)) { k.paid[0] += p.inv.amount; k.paid[1]++; }
    });
    Object.keys(k).forEach(function (key) {
      var to = Math.round(k[key][0] * 100) / 100;
      if (kpiLive) countTo(R.k[key], to, money);
      else { R.k[key]._v = to; R.k[key].textContent = money(to); }
      R.n[key].textContent = key === "paid" ? plural(k[key][1], "payment") : plural(k[key][1], "invoice");
    });
    R.root.querySelector(".dm-kpi--over").classList.toggle("is-hot", k.over[1] > 0);
    return k;
  }

  function renderLog(fresh) {
    R.pays.innerHTML = S.pay.slice(0, 5).map(function (p) {
      return '<li class="dm-payrow"><span class="dm-payrow__who">' + esc(p.inv.no) + " · " + esc(SUP[p.inv.sup].name) +
        '</span><span class="dm-payrow__amt">' + money(p.inv.amount) + '</span><span class="dm-payrow__meta">' +
        fDay.format(dt(p.date)) + " · " + p.method + "</span></li>";
    }).join("");
    if (fresh && R.pays.firstChild) {
      anim(R.pays.firstChild, [{ opacity: 0, transform: "translateY(-14px)" }, { opacity: 1, transform: "none" }], { duration: 520, delay: 120 });
    }
  }

  // The amount "travels" from the row into the payments log.
  function fly(fromEl) {
    if (still()) return;
    var a = fromEl.getBoundingClientRect(), b = R.pays.getBoundingClientRect(), box = R.root.getBoundingClientRect();
    if (b.top > window.innerHeight || b.bottom < 0) return;
    var chip = document.createElement("span");
    chip.className = "dm-fly";
    chip.textContent = fromEl.textContent;
    chip.style.left = (a.left - box.left) + "px";
    chip.style.top = (a.top - box.top) + "px";
    R.root.appendChild(chip);
    var dx = b.left - a.left + 12, dy = b.top - a.top + 8;
    var f = anim(chip, [
      { transform: "translate(0,0) scale(1)", opacity: 1 },
      { transform: "translate(" + dx * 0.5 + "px," + (dy * 0.5 - 40) + "px) scale(1.08)", opacity: 1, offset: 0.55 },
      { transform: "translate(" + dx + "px," + dy + "px) scale(0.9)", opacity: 0 }], { duration: 760, easing: "cubic-bezier(0.77, 0, 0.175, 1)" });
    if (f) f.onfinish = function () { chip.remove(); }; else chip.remove();
  }

  function pay(v, li) {
    if (v.paid) return;
    v.paid = true;
    v.paidOn = now();
    S.pay.unshift({ inv: v, date: v.paidOn, method: "bank transfer" });
    function done() {
      li.classList.remove("is-paying");
      updateRow(v, li);
      renderKpis();
      renderLog(true);
      say(v.no + " marked paid. " + money(v.amount) + " moved to payments.");
    }
    if (still()) return done();
    li.classList.add("is-paying");
    fly(li.querySelector(".dm-row__sum"));
    setTimeout(done, 460);
  }

  function renderTime() {
    var n = now(), txt = (S.off ? "+" + plural(S.off, "day") + " · " : "Today · ") + fFull.format(dt(n));
    R.ttOut.textContent = txt;
    R.tt.setAttribute("aria-valuetext", txt);
    R.tt.style.setProperty("--p", String(S.off / 30));
  }

  // ---------- Form ----------

  function calc() {
    var f = R.form.elements, issue = fromIso(f.issue.value), manual = fromIso(f.due.value);
    var termsEl = R.form.querySelector('input[name="terms"]:checked');
    var terms = termsEl ? +termsEl.value : 14;
    return { issue: issue, manual: manual, terms: terms, due: manual != null ? manual : issue != null ? issue + terms : null };
  }

  function renderDue() {
    var c = calc(), prev = R.dueIdx;
    R.dueIdx = c.due;
    setDate(R.slots, c.due, prev != null && c.due != null && c.due < prev ? -1 : 1);
    var how = c.issue == null ? "Pick an issue date first." :
      c.manual != null ? (c.manual < c.issue ? "Before the issue date: not allowed." : "Set by hand.") :
      "Issue date + " + c.terms + " days.";
    R.dueHow.textContent = how;
    R.dueHow.classList.toggle("is-bad", c.manual != null && c.issue != null && c.manual < c.issue);
    R.dueSr.textContent = c.due == null ? "" : "Due date " + fFull.format(dt(c.due)) + ". " + how;
  }

  function syncTerms() {
    var s = SUP[+R.form.elements.sup.value];
    R.form.querySelector('input[name="terms"][value="' + s.terms + '"]').checked = true;
    R.termsHint.textContent = s.name + " default: " + s.terms + " days.";
    renderDue();
  }

  function setErr(name, msg) {
    var input = R.form.elements[name], p = R.form.querySelector("#dm-" + name + "-err");
    if (msg) input.setAttribute("aria-invalid", "true"); else input.removeAttribute("aria-invalid");
    p.textContent = msg || "";
  }

  function submit(e) {
    e.preventDefault();
    var f = R.form.elements, c = calc(), sup = +f.sup.value, no = f.no.value.trim();
    var raw = f.amt.value.trim().replace(",", "."), amt = Number(raw), err = {};
    var open = S.inv.filter(function (v) { return v.shown && !v.paid; }).length;

    if (!no) err.no = "Enter the invoice number printed on the invoice.";
    else if (S.inv.some(function (v) { return v.sup === sup && v.no.toLowerCase() === no.toLowerCase(); }))
      err.no = no + " already exists for " + SUP[sup].name + ". Invoice numbers are unique per supplier.";
    else if (open >= MAX_OPEN) err.no = "The demo holds " + MAX_OPEN + " open invoices. Mark some paid or reset the demo.";
    if (!raw || !isFinite(amt) || amt <= 0) err.amt = "Enter an amount above 0, for example 120.50.";
    else if (!/^\d+(\.\d{1,2})?$/.test(raw)) err.amt = "Use at most two decimals, for example 120.50.";
    else if (amt >= 1e10) err.amt = "Enter an amount below 10,000,000,000.";
    if (c.issue == null) err.issue = "Pick the date printed on the invoice.";
    else if (c.manual != null && c.manual < c.issue)
      err.due = "The due date can't be before the issue date (" + fDay.format(dt(c.issue)) + "). Pick a later date or leave it empty.";

    ["no", "amt", "issue", "due"].forEach(function (k) { setErr(k, err[k]); });
    var first = ["no", "amt", "issue", "due"].filter(function (k) { return err[k]; })[0];
    if (first) {
      f[first].focus();
      anim(R.form, [{ transform: "translateX(0)" }, { transform: "translateX(-5px)" }, { transform: "translateX(5px)" }, { transform: "translateX(0)" }], { duration: 260 });
      return;
    }

    var v = { id: ++S.seq, sup: sup, loc: +f.loc.value, cat: SUP[sup].cat, no: no, issue: c.issue, due: c.due,
              amount: Math.round(amt * 100) / 100, paid: false, shown: true };
    S.inv.push(v);
    renderRows(v.id);
    renderKpis();
    charts(true);
    say(no + " added, due " + fFull.format(dt(v.due)) + ". " + badge(v, stateOf(v)) + ".");
    f.no.value = ""; f.amt.value = ""; f.due.value = "";
    renderDue();
  }

  // ---------- Spend insights (SVG charts) ----------

  var INS = `
<div class="ins">
<div class="ins__head">
<h3 id="insights-title" class="ins__title">Where the money goes</h3>
<p class="ins__sub">Totals from every invoice in the demo above, paid or not. Add an invoice and they update.</p>
<span class="dm__sample">Sample data</span>
</div>
<div class="ins__grid">
<figure class="ins-card" data-chart="sup"><figcaption class="ins-card__cap"><span>By supplier</span><span class="ins-card__total" data-total></span></figcaption><div class="ins-chart"></div></figure>
<figure class="ins-card" data-chart="cat"><figcaption class="ins-card__cap"><span>By category</span><span class="ins-card__total" data-total></span></figcaption><div class="ins-chart"></div></figure>
<figure class="ins-card ins-card--wide" data-chart="month"><figcaption class="ins-card__cap"><span>Month over month</span><span class="ins-card__delta" data-delta></span></figcaption><div class="ins-chart"></div>
<p class="ins-foot">Change = this month minus the previous month, the same way the report query uses LAG.</p></figure>
</div>
</div>`;

  var seen = false;

  function group(key, label) {
    var m = {};
    S.inv.forEach(function (v) {
      var k = key(v);
      m[k] = m[k] || { label: label(v), v: 0, n: 0 };
      m[k].v += v.amount; m[k].n++;
    });
    return Object.keys(m).map(function (k) { return m[k]; }).sort(function (a, b) { return b.v - a.v; });
  }

  function months() {
    var m = {};
    S.inv.forEach(function (v) { var k = monthOf(v.issue); m[k] = (m[k] || 0) + v.amount; });
    var keys = Object.keys(m).map(Number).sort(function (a, b) { return a - b; });
    return keys.map(function (k, i) {
      var total = Math.round(m[k] * 100) / 100, prev = i ? Math.round(m[keys[i - 1]] * 100) / 100 : null;
      return { idx: Math.round(Date.UTC(Math.floor(k / 12), k % 12, 1) / DAY), v: total, prev: prev,
               change: prev == null ? null : Math.round((total - prev) * 100) / 100 };
    });
  }

  function delta(ch) { return (ch > 0 ? "+" : ch < 0 ? "−" : "±") + money(Math.abs(ch)); }

  function barChart(card, data, W) {
    var box = card.querySelector(".ins-chart"), rowH = 46, H = data.length * rowH;
    var max = Math.max.apply(null, data.map(function (d) { return d.v; })) || 1;
    var old = card._scale || {};
    box.innerHTML = '<svg class="ins-svg" viewBox="0 0 ' + W + " " + H + '" width="' + W + '" height="' + H +
      '" role="group" aria-label="' + card.querySelector("figcaption span").textContent + ', sample data">' +
      data.map(function (d, i) {
        return '<g class="ins-mark" tabindex="' + (i ? -1 : 0) + '" role="img" transform="translate(0 ' + i * rowH + ')" aria-label="' +
          esc(d.label) + ": " + money(d.v) + ", " + plural(d.n, "invoice") + '">' +
          '<text class="ins-lbl" x="0" y="14">' + esc(d.label) + '</text>' +
          '<text class="ins-val" x="' + W + '" y="14" text-anchor="end">' + money(d.v) + "</text>" +
          '<rect class="ins-track" x="0" y="22" width="' + W + '" height="12"/>' +
          '<rect class="ins-fill" x="0" y="22" width="' + W + '" height="12" style="--i:' + i + ";transform:scaleX(" +
          (old[d.label] || 0) + ')"/></g>';
      }).join("") + '</svg><div class="ins-tip" role="presentation" aria-hidden="true"></div>';
    var scale = {};
    data.forEach(function (d) { scale[d.label] = seen ? d.v / max : 0; });
    card._scale = scale;
    var fills = box.querySelectorAll(".ins-fill");
    requestAnimationFrame(function () {
      requestAnimationFrame(function () {
        data.forEach(function (d, i) { fills[i].style.transform = "scaleX(" + scale[d.label] + ")"; });
      });
    });
    var total = data.reduce(function (s, d) { return s + d.v; }, 0);
    if (seen) countTo(card.querySelector("[data-total]"), Math.round(total * 100) / 100, money);
  }

  function lineChart(card, data, W) {
    var box = card.querySelector(".ins-chart"), H = 220;
    var pl = 12, pr = 12, pt = 28, pb = 30, n = data.length;
    var max = Math.max.apply(null, data.map(function (d) { return d.v; })) * 1.15 || 1;
    var x = function (i) { return n < 2 ? W / 2 : pl + i * (W - pl - pr) / (n - 1); };
    var y = function (v) { return pt + (1 - v / max) * (H - pt - pb); };
    var line = data.map(function (d, i) { return (i ? "L" : "M") + x(i).toFixed(1) + " " + y(d.v).toFixed(1); }).join(" ");
    var area = line + " L" + x(n - 1).toFixed(1) + " " + (H - pb) + " L" + x(0).toFixed(1) + " " + (H - pb) + " Z";
    var reveal = card._drawn || !seen ? "" : " is-drawing";
    box.innerHTML = '<svg class="ins-svg' + reveal + '" viewBox="0 0 ' + W + " " + H + '" width="' + W + '" height="' + H +
      '" role="group" aria-label="Spend per month, sample data">' +
      '<defs><clipPath id="ins-clip"><rect class="ins-clip' + reveal + '" x="0" y="0" width="' + W + '" height="' + H + '"/></clipPath></defs>' +
      '<rect class="ins-base" x="0" y="' + (H - pb) + '" width="' + W + '" height="2"/>' +
      '<g clip-path="url(#ins-clip)"><path class="ins-area" d="' + area + '"/><path class="ins-line" d="' + line + '"/></g>' +
      data.map(function (d, i) {
        var label = fMon.format(dt(d.idx)) + ": " + money(d.v) + (d.change == null ? ", no previous month" :
          ", " + (d.change >= 0 ? "up " : "down ") + money(Math.abs(d.change)) + " from " + fMonS.format(dt(data[i - 1].idx)));
        return '<text class="ins-lbl" x="' + x(i).toFixed(1) + '" y="' + (H - 8) + '" text-anchor="middle">' + fMonS.format(dt(d.idx)) + "</text>" +
          '<g class="ins-mark ins-pt" tabindex="' + (i === n - 1 ? 0 : -1) + '" role="img" aria-label="' + label + '">' +
          '<circle class="ins-hit" cx="' + x(i).toFixed(1) + '" cy="' + y(d.v).toFixed(1) + '" r="16"/>' +
          '<circle class="ins-dot" cx="' + x(i).toFixed(1) + '" cy="' + y(d.v).toFixed(1) + '" r="5" style="--i:' + i + '"/></g>';
      }).join("") + '</svg><div class="ins-tip" role="presentation" aria-hidden="true"></div>';
    if (seen) card._drawn = true;
    var lastPt = data[n - 1];
    card.querySelector("[data-delta]").textContent = !lastPt ? "" : fMon.format(dt(lastPt.idx)) + " · " + money(lastPt.v) +
      (lastPt.change == null ? "" : " · " + delta(lastPt.change) + " vs " + fMonS.format(dt(data[n - 2].idx)));
  }

  function charts(force) {
    if (!R.ins) return;
    var cards = R.ins.querySelectorAll(".ins-card");
    // read every width before any write (no layout thrash)
    var w = Array.prototype.map.call(cards, function (c) { return c.querySelector(".ins-chart").clientWidth; });
    barChart(cards[0], group(function (v) { return v.sup; }, function (v) { return SUP[v.sup].name; }), Math.max(220, w[0]));
    barChart(cards[1], group(function (v) { return v.cat; }, function (v) { return CAT[v.cat]; }), Math.max(220, w[1]));
    if (force || cards[2]._w !== w[2]) lineChart(cards[2], months(), Math.max(260, w[2]));
    cards[2]._w = w[2];
  }

  // Tooltips and arrow-key navigation, delegated per chart card.
  function wireCharts() {
    function show(mark) {
      var card = mark.closest(".ins-chart"), tip = card.querySelector(".ins-tip");
      var r = mark.getBoundingClientRect(), b = card.getBoundingClientRect();
      tip.textContent = mark.getAttribute("aria-label");
      var isPt = mark.classList.contains("ins-pt");
      var left = Math.min(Math.max(8, r.left - b.left + (isPt ? r.width / 2 : Math.min(r.width, 160))), b.width - 8);
      tip.style.transform = "translate(" + left.toFixed(0) + "px," + (r.top - b.top - 8).toFixed(0) + "px) translate(-50%, -100%)";
      tip.classList.add("is-on");
      mark.classList.add("is-hot");
    }
    function hide(mark) {
      var tip = mark.closest(".ins-chart").querySelector(".ins-tip");
      tip.classList.remove("is-on");
      mark.classList.remove("is-hot");
    }
    R.ins.addEventListener("pointerover", function (e) { var m = e.target.closest(".ins-mark"); if (m) show(m); });
    R.ins.addEventListener("pointerout", function (e) { var m = e.target.closest(".ins-mark"); if (m && !m.contains(e.relatedTarget)) hide(m); });
    R.ins.addEventListener("focusin", function (e) { var m = e.target.closest(".ins-mark"); if (m) show(m); });
    R.ins.addEventListener("focusout", function (e) { var m = e.target.closest(".ins-mark"); if (m) hide(m); });
    R.ins.addEventListener("keydown", function (e) {
      var m = e.target.closest && e.target.closest(".ins-mark");
      if (!m) return;
      if (e.key === "Escape") return hide(m);
      var keys = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1, Home: -99, End: 99 };
      if (!(e.key in keys)) return;
      e.preventDefault();
      var all = Array.prototype.slice.call(m.ownerSVGElement.querySelectorAll(".ins-mark"));
      var i = Math.min(all.length - 1, Math.max(0, all.indexOf(m) + keys[e.key]));
      all.forEach(function (el, j) { el.setAttribute("tabindex", j === i ? "0" : "-1"); });
      all[i].focus();
    });
  }

  // ---------- Mount ----------

  function renderAll(withCharts) {
    renderTime();
    renderRows();
    renderKpis();
    renderLog(false);
    if (withCharts) charts(true);
  }

  function mount() {
    var tryEl = document.getElementById("try"), insEl = document.getElementById("insights");
    if (!tryEl || tryEl.dataset.mounted) return !!tryEl;
    tryEl.dataset.mounted = "1";
    tryEl.setAttribute("aria-labelledby", "try-title");
    tryEl.setAttribute("role", "region");
    tryEl.innerHTML = DEMO;
    reset();

    var root = tryEl.querySelector(".dm");
    R = {
      root: root, rows: root.querySelector("[data-rows]"), pays: root.querySelector("[data-pays]"),
      tt: root.querySelector("#dm-tt"), ttOut: root.querySelector("[data-tt-out]"), live: root.querySelector("[data-live]"),
      form: root.querySelector("[data-form]"), termsHint: root.querySelector("[data-terms-hint]"),
      slots: Array.prototype.slice.call(root.querySelectorAll(".dm-slot")),
      dueHow: root.querySelector("[data-due-how]"), dueSr: root.querySelector("[data-due-sr]"), k: {}, n: {}
    };
    root.querySelectorAll("[data-k]").forEach(function (el) { R.k[el.dataset.k] = el; });
    root.querySelectorAll("[data-n]").forEach(function (el) { R.n[el.dataset.n] = el; });

    var issueTouched = false;
    R.form.elements.issue.value = iso(now());

    R.tt.addEventListener("input", function () {
      S.off = +R.tt.value;
      if (!issueTouched) { R.form.elements.issue.value = iso(now()); renderDue(); }
      renderTime(); renderRows();
      var k = renderKpis();
      say("Viewing " + fFull.format(dt(now())) + ": " + plural(k.over[1], "invoice") + " overdue, " + k.soon[1] + " due soon.", 700);
    });
    R.form.addEventListener("submit", submit);
    R.form.elements.sup.addEventListener("change", syncTerms);
    R.form.addEventListener("change", function (e) {
      if (e.target.name === "issue") issueTouched = true;
      if (e.target.name === "terms" || e.target.name === "issue" || e.target.name === "due") renderDue();
    });
    R.form.addEventListener("input", function (e) {
      if (e.target.getAttribute("aria-invalid")) setErr(e.target.name, "");
      if (e.target.type === "date") renderDue();
    });
    root.querySelector("[data-reset]").addEventListener("click", function () {
      reset();
      rows = {};
      R.rows.innerHTML = "";
      R.tt.value = "0";
      issueTouched = false;
      R.form.reset();
      R.form.elements.issue.value = iso(now());
      ["no", "amt", "issue", "due"].forEach(function (k) { setErr(k, ""); });
      syncTerms();
      renderAll(true);
      say("Demo reset to the sample data.");
    });

    if (insEl) {
      insEl.setAttribute("role", "region");
      insEl.setAttribute("aria-labelledby", "insights-title");
      insEl.innerHTML = INS;
      R.ins = insEl.querySelector(".ins");
      wireCharts();
      var start = function () {
        if (seen) return;
        seen = true;
        R.ins.classList.add("is-seen");
        charts(true);
      };
      if ("IntersectionObserver" in window) {
        var io = new IntersectionObserver(function (es) {
          if (es.some(function (e) { return e.isIntersecting; })) { io.disconnect(); start(); }
        }, { threshold: 0.2 });
        io.observe(R.ins);
      } else seen = true;
      if (window.ResizeObserver) {
        var raf = 0, lastW = 0;
        new ResizeObserver(function (es) {
          var w = Math.round(es[0].contentRect.width);
          if (w === lastW) return;
          lastW = w;
          cancelAnimationFrame(raf);
          raf = requestAnimationFrame(function () { charts(false); });
        }).observe(R.ins);
      }
    }

    syncTerms();
    renderAll(true);
    var startKpis = function () {
      kpiLive = true;
      Object.keys(R.k).forEach(function (key) { R.k[key]._v = 0; });
      renderKpis();
    };
    if ("IntersectionObserver" in window) {
      var kio = new IntersectionObserver(function (es) {
        if (es.some(function (e) { return e.isIntersecting; })) { kio.disconnect(); startKpis(); }
      }, { threshold: 0.5 });
      kio.observe(root.querySelector(".dm-kpis"));
    } else kpiLive = true;
    return true;
  }

  document.addEventListener("orbix:vt-start", function () { paused = true; });
  document.addEventListener("orbix:vt-end", function () { paused = false; });

  function boot() {
    if (!mount()) document.addEventListener("orbix:sections-ready", mount, { once: true });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
