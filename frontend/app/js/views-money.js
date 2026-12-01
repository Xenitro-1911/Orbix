/* Orbix app views: Overview, Invoices, Payments.
   Plugged into the shell via window.OrbixApp.registerView. Real API data only.
   Every server value is escaped with OrbixApp.esc before it reaches innerHTML. */
(function () {
  "use strict";

  var reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
  var HOLD_MS = 700;

  // ---------- Shared helpers ----------

  var A; // window.OrbixApp, set at boot
  var num = function (v) { var n = Number(v); return isFinite(n) ? n : 0; };
  var plural = function (n, w) { return n + " " + w + (n === 1 ? "" : "s"); };
  var themeSwitching = function () { return document.documentElement.hasAttribute("data-vt"); };
  var vtBusy = false;   // theme-switch view transition running: no heavy effects
  document.addEventListener("orbix:vt-start", function () { vtBusy = true; });
  document.addEventListener("orbix:vt-end", function () { vtBusy = false; });
  var still = function () { return reduced.matches || themeSwitching() || vtBusy; };
  var fmtMonth = new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
  var fmtMonS = new Intl.DateTimeFormat("en-GB", { month: "short", timeZone: "UTC" });
  var fmtToday = new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "long" });
  function monthDate(s) { return new Date(String(s).slice(0, 7) + "-01T00:00:00Z"); }
  function errText(e) {
    if (!e) return "Something went wrong. Try again.";
    if (typeof e === "string") return e;
    if (typeof e.detail === "string") return e.detail;
    return e.message || "Something went wrong. Try again.";
  }
  function get(path) { return A.api.get(path); }
  function post(path, body) { return A.api.post(path, body); }

  // Per-render scope: cancels timers/frames and ignores late responses.
  function scope() {
    var s = { alive: true, timers: [], rafs: [] };
    s.later = function (fn, ms) { var t = setTimeout(function () { if (s.alive) fn(); }, ms); s.timers.push(t); return t; };
    s.cleanup = function () {
      s.alive = false;
      s.timers.forEach(clearTimeout);
      s.rafs.forEach(cancelAnimationFrame);
    };
    return s;
  }

  function countUp(s, node, to, fmt) {
    if (still()) { node.textContent = fmt(to); return; }
    var t0 = performance.now();
    (function step(t) {
      var p = Math.min(1, (t - t0) / 800);
      node.textContent = fmt(to * (1 - Math.pow(1 - p, 3)));
      if (p < 1 && s.alive) s.rafs.push(requestAnimationFrame(step));
      else node.textContent = fmt(to);
    })(t0);
  }

  function frame(container, id, title, sub) {
    container.textContent = "";
    var root = document.createElement("section");
    root.className = "vm vm--" + id;
    root.setAttribute("aria-labelledby", "vm-" + id + "-title");
    root.setAttribute("aria-busy", "true");
    root.innerHTML =
      '<header class="vm-head"><h2 class="vm-title" id="vm-' + id + '-title">' + title + "</h2>" +
      '<p class="vm-sub">' + sub + "</p></header>" +
      '<div class="vm-body"><div class="vm-skel" aria-hidden="true"><span></span><span></span><span></span></div>' +
      '<p class="vm-sr">Loading…</p></div>' +
      '<p class="vm-sr" aria-live="polite" data-live></p>';
    container.appendChild(root);
    return root;
  }

  function fail(root, e) {
    root.setAttribute("aria-busy", "false");
    root.querySelector(".vm-body").innerHTML =
      '<div class="vm-empty" role="alert"><h3 class="vm-empty__title">This view could not load</h3>' +
      '<p class="vm-empty__text">' + A.esc(errText(e)) + "</p>" +
      '<button type="button" class="vm-action" data-retry>Try again</button></div>';
    root.querySelector("[data-retry]").addEventListener("click", function () { A.refresh(); });
  }

  function empty(title, text, actions) {
    return '<div class="vm-empty"><svg class="vm-empty__art" viewBox="0 0 120 64" aria-hidden="true">' +
      '<path class="vm-empty__arc" d="M12 58a48 48 0 0 1 96 0"/><circle class="vm-empty__dot" cx="96" cy="26" r="7"/></svg>' +
      '<h3 class="vm-empty__title">' + title + '</h3><p class="vm-empty__text">' + text + "</p>" +
      (actions || "") + "</div>";
  }

  function announce(root, msg) {
    var live = root.querySelector("[data-live]");
    if (!live) return;
    live.textContent = "";
    requestAnimationFrame(function () { live.textContent = msg; });
  }

  // ---------- Icons (one stroke weight, currentColor) ----------

  var SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">';
  var ICON = {
    overview: SVG + '<path d="M4 17a8 8 0 0 1 16 0"/><path d="M12 17l4-5"/><circle cx="12" cy="17" r="1.3" fill="currentColor"/></svg>',
    invoices: SVG + '<path d="M7 3h7l4 4v14H7z"/><path d="M14 3v4h4"/><path d="M10 12h5M10 16h3.5"/></svg>',
    payments: SVG + '<ellipse cx="12" cy="6.5" rx="6" ry="2.5"/><path d="M6 6.5v5c0 1.4 2.7 2.5 6 2.5s6-1.1 6-2.5v-5"/><path d="M6 11.5v5c0 1.4 2.7 2.5 6 2.5s6-1.1 6-2.5v-5"/></svg>',
    bank: SVG + '<path d="M4 10h16L12 4z"/><path d="M6 10v7M10 10v7M14 10v7M18 10v7M4 20h16"/></svg>',
    cash: SVG + '<rect x="3" y="7" width="18" height="10" rx="2"/><circle cx="12" cy="12" r="2.2"/><path d="M6.5 10v4M17.5 10v4"/></svg>',
    card: SVG + '<rect x="3" y="6" width="18" height="12" rx="2"/><path d="M3 10h18M7 15h4"/></svg>',
    other: SVG + '<circle cx="12" cy="12" r="8"/><path d="M12 8v8M9.5 10.5c0-1.2 1.1-2 2.5-2s2.5.8 2.5 2-1.1 1.7-2.5 1.9-2.5.7-2.5 1.9 1.1 2 2.5 2 2.5-.8 2.5-2"/></svg>'
  };
  function methodIcon(m) {
    m = String(m || "").toLowerCase();
    if (m.indexOf("cash") > -1) return ICON.cash;
    if (m.indexOf("card") > -1) return ICON.card;
    if (m.indexOf("bank") > -1 || m.indexOf("transfer") > -1) return ICON.bank;
    return ICON.other;
  }

  // ---------- 1. Overview ----------

  function gauge(fraction, label, kind) {
    var g = Math.round(Math.max(0.04, Math.min(1, fraction)) * 100);
    return '<svg class="vm-gauge vm-gauge--' + kind + '" viewBox="0 0 44 44" aria-hidden="true">' +
      '<circle class="vm-gauge__track" cx="22" cy="22" r="18" pathLength="100"/>' +
      '<circle class="vm-gauge__arc" cx="22" cy="22" r="18" pathLength="100" style="--g:' + g + '"/>' +
      '<text class="vm-gauge__t" x="22" y="26" text-anchor="middle">' + label + "</text></svg>";
  }

  function dueRow(r) {
    var d = num(r.days_left);
    var when = d === 0 ? "Due today" : d === 1 ? "Due tomorrow" : "Due in " + d + " days";
    return '<li class="vm-li">' + gauge(1 - d / 7, d === 0 ? "now" : d + "d", "soon") +
      '<span class="vm-li__who"><strong>' + A.esc(r.invoice_no) + "</strong><span>" + A.esc(r.supplier) + " · " + A.esc(r.location) + "</span></span>" +
      '<span class="vm-li__amt"><strong>' + A.money(num(r.amount)) + "</strong><span>" + when + "</span></span></li>";
  }

  function overRow(r) {
    var d = num(r.days_overdue);
    return '<li class="vm-li">' + gauge(d / 30, d + "d", "over") +
      '<span class="vm-li__who"><strong>' + A.esc(r.invoice_no) + "</strong><span>" + A.esc(r.supplier) + " · " + A.esc(r.location) + "</span></span>" +
      '<span class="vm-li__amt"><strong>' + A.money(num(r.amount)) + '</strong><span class="is-danger">' + plural(d, "day") + " overdue</span></span></li>";
  }

  function sparkline(rows) {
    var pts = rows.slice(-6);
    if (!pts.length) return "";
    var vals = pts.map(function (r) { return num(r.total); });
    var max = Math.max.apply(null, vals) || 1, n = pts.length;
    var xy = vals.map(function (v, i) {
      return [n < 2 ? 50 : (i / (n - 1)) * 100, 34 - (v / max) * 28];
    });
    var line = xy.map(function (p, i) { return (i ? "L" : "M") + p[0].toFixed(1) + " " + p[1].toFixed(1); }).join(" ");
    var last = xy[n - 1];
    return '<div class="vm-spark" aria-hidden="true"><svg viewBox="0 0 100 36" preserveAspectRatio="none">' +
      '<path class="vm-spark__area" d="' + line + " L" + last[0] + " 36 L" + xy[0][0] + ' 36 Z"/>' +
      '<path class="vm-spark__line" d="' + line + '"/></svg>' +
      '<span class="vm-spark__dot" style="left:' + last[0] + "%;top:" + (last[1] / 36 * 100).toFixed(1) + '%"></span>' +
      '<span class="vm-spark__months">' + pts.map(function (r) { return "<span>" + fmtMonS.format(monthDate(r.month_start)) + "</span>"; }).join("") + "</span></div>";
  }

  // Remembered location choice per company (memory first, localStorage as a bonus)
  var ovLoc = {};
  function locKey(cid) { return "orbix-ov-loc-" + cid; }
  function getLocPref(cid) {
    if (ovLoc[cid] !== undefined) return ovLoc[cid];
    var v = "all";
    try { v = localStorage.getItem(locKey(cid)) || "all"; } catch (e) { /* storage blocked */ }
    return (ovLoc[cid] = v);
  }
  function setLocPref(cid, v) {
    ovLoc[cid] = v;
    try { if (v === "all") localStorage.removeItem(locKey(cid)); else localStorage.setItem(locKey(cid), v); } catch (e) { /* storage blocked */ }
  }
  var isActiveLoc = function (l) { return l.is_active !== false && l.is_active !== 0; };

  function renderOverview(container, ctx) {
    var s = scope();
    var root = frame(container, "overview", "Overview", A.esc(ctx.company.name) + " · " + fmtToday.format(new Date()));
    var base = "/companies/" + ctx.companyId;
    var cid = ctx.companyId;
    var loc = getLocPref(cid);
    var locs = [], byLoc = [], ver = 0, orbitEl, dataEl;

    function locName(id) {
      for (var i = 0; i < locs.length; i++) if (String(locs[i].location_id) === String(id)) return locs[i].name;
      return "";
    }
    function qs(extra) {
      var p = [];
      if (extra) p.push(extra);
      if (loc !== "all") p.push("location_id=" + encodeURIComponent(loc));
      return p.length ? "?" + p.join("&") : "";
    }
    function subLine() {
      return A.esc(ctx.company.name) + " · " + fmtToday.format(new Date()) + (loc !== "all" ? " · " + A.esc(locName(loc)) : "");
    }

    // ----- location orbit strip + per-location table -----
    function drawOrbit() {
      if (locs.length < 2) { orbitEl.hidden = true; return; }
      orbitEl.hidden = false;
      var chips = [["all", "All locations"]].concat(locs.map(function (l) { return [String(l.location_id), l.name]; }));
      var shown = byLoc.filter(function (r) { return isActiveLoc(r) || num(r.invoice_count) > 0; });
      var max = shown.reduce(function (m, r) { return Math.max(m, num(r.total_spend)); }, 0) || 1;
      orbitEl.innerHTML =
        '<div class="vm-orbit__strip"><h3 class="vm-orbit__title" id="vm-orbit-h">Location orbit</h3>' +
          '<div class="vm-chips vm-chips--orbit" role="group" aria-labelledby="vm-orbit-h">' +
          chips.map(function (c) {
            var on = loc === c[0];
            return '<button type="button" class="vm-chip vm-chip--loc" data-loc="' + A.esc(c[0]) + '" aria-pressed="' + on + '">' +
              '<span class="vm-orb" aria-hidden="true"></span>' + A.esc(c[1]) + "</button>";
          }).join("") + "</div></div>" +
        (shown.length ? '<section class="vm-panel vm-loctable" aria-labelledby="vm-lt-h">' +
          '<div class="vm-panel__head"><h3 id="vm-lt-h" class="vm-panel__title">By location</h3><span class="vm-panel__count">' + shown.length + "</span></div>" +
          '<table class="vm-ltable"><caption class="vm-sr">Spend by location. Choose a location to filter the overview.</caption>' +
          '<thead><tr><th scope="col">Location</th><th scope="col" class="is-num">Total</th><th scope="col" class="is-num">Unpaid</th><th scope="col" class="is-num">Overdue</th></tr></thead><tbody>' +
          shown.map(function (r) {
            var id = String(r.location_id), on = loc === id, over = num(r.overdue_count);
            return '<tr class="vm-lrow' + (on ? " is-sel" : "") + (isActiveLoc(r) ? "" : " is-off") + '" data-loc="' + A.esc(id) + '">' +
              '<th scope="row"><button type="button" class="vm-lrow__btn" data-loc="' + A.esc(id) + '" aria-pressed="' + on + '">' + A.esc(r.name) + "</button>" +
              (isActiveLoc(r) ? "" : '<span class="vm-lrow__off">Inactive</span>') +
              '<span class="vm-lbar" aria-hidden="true" style="--share:' + (num(r.total_spend) / max).toFixed(3) + '"></span></th>' +
              '<td class="is-num" data-label="Total">' + A.money(num(r.total_spend)) + "</td>" +
              '<td class="is-num" data-label="Unpaid">' + A.money(num(r.unpaid_amount)) + "</td>" +
              '<td class="is-num' + (over ? " is-danger" : "") + '" data-label="Overdue" title="' + A.esc(A.money(num(r.overdue_amount))) + ' overdue">' + over + "</td></tr>";
          }).join("") + "</tbody></table></section>" : "");
    }

    function pickLoc(id, focusSel) {
      if (id === loc) id = "all";            // choosing the active location again clears the filter
      loc = id;
      setLocPref(cid, id);
      root.querySelector(".vm-sub").innerHTML = subLine();
      drawOrbit();
      var again = orbitEl.querySelector(focusSel(id));
      if (again) again.focus({ preventScroll: true });
      announce(root, id === "all" ? "Showing all locations." : "Showing " + locName(id) + ".");
      loadData(false).catch(function () {});
    }

    // ----- data region -----
    function drawData(res) {
      var sum = res[0] || {}, soon = res[1] || [], over = res[2] || [], monthly = res[3] || [];
      dataEl.setAttribute("aria-busy", "false");

      if (loc === "all" && !monthly.length && !num(sum.unpaid_count)) {
        dataEl.innerHTML = empty("No invoices yet",
          "Add the first supplier invoice and Orbix starts tracking due dates, overdue bills and spend.",
          '<div class="vm-empty__actions">' +
          (ctx.canWrite ? '<button type="button" class="vm-action vm-action--primary" data-go="add">Add an invoice</button>' : "") +
          '<button type="button" class="vm-action" data-go="setup">Open setup</button></div>');
        dataEl.querySelectorAll("[data-go]").forEach(function (b) {
          b.addEventListener("click", function () { A.go(b.getAttribute("data-go")); });
        });
        return;
      }

      var overN = num(sum.overdue_count);
      var latest = monthly[monthly.length - 1];
      var latestDate = latest ? monthDate(latest.month_start) : null;
      var now = new Date();
      var isThisMonth = latestDate && latestDate.getUTCFullYear() === now.getFullYear() && latestDate.getUTCMonth() === now.getMonth();
      var change = latest && latest.change != null ? num(latest.change) : null;
      var prevLabel = monthly.length > 1 ? fmtMonS.format(monthDate(monthly[monthly.length - 2].month_start)) : "";
      // Change comes from the LAG column of /spend/monthly
      var spendNote = !latest ? "No spend recorded yet." :
        !isThisMonth ? "No invoices issued yet this month. Last: " + fmtMonth.format(latestDate) + ", " + A.money(num(latest.total)) + "." :
        change == null ? "First month on record." :
        change === 0 ? "Same as " + prevLabel + "." :
        (change > 0 ? "Up " : "Down ") + A.money(Math.abs(change)) + " from " + prevLabel + ".";

      dataEl.innerHTML =
        '<div class="vm-cards">' +
          '<article class="vm-card"><h3 class="vm-card__label">Unpaid</h3>' +
            '<p class="vm-card__value" data-to="' + num(sum.total_unpaid_amount) + '" data-fmt="money">' + A.money(0) + "</p>" +
            '<p class="vm-card__meta">' + plural(num(sum.unpaid_count), "open invoice") + "</p></article>" +
          '<article class="vm-card vm-card--over' + (overN ? " is-hot" : "") + '"><h3 class="vm-card__label">Overdue' +
            (overN ? '<span class="vm-beacon" aria-hidden="true"></span>' : "") + "</h3>" +
            '<p class="vm-card__value" data-to="' + num(sum.overdue_amount) + '" data-fmt="money">' + A.money(0) + "</p>" +
            '<p class="vm-card__meta">' + (overN ? plural(overN, "invoice") + " past the due date" : "Nothing overdue") + "</p></article>" +
          '<article class="vm-card"><h3 class="vm-card__label">Due in 2 days</h3>' +
            '<p class="vm-card__value" data-to="' + num(sum.due_soon_count) + '" data-fmt="int">0</p>' +
            '<p class="vm-card__meta">' + (num(sum.due_soon_count) === 1 ? "invoice to pay" : "invoices to pay") + "</p></article>" +
          '<article class="vm-card"><h3 class="vm-card__label">Paid this month</h3>' +
            '<p class="vm-card__value" data-to="' + num(sum.paid_this_month_amount) + '" data-fmt="money">' + A.money(0) + "</p>" +
            '<p class="vm-card__meta">Recorded payments</p></article>' +
        "</div>" +
        '<div class="vm-ov-grid">' +
          '<section class="vm-panel" aria-labelledby="vm-soon-h"><div class="vm-panel__head"><h3 id="vm-soon-h" class="vm-panel__title">Due this week</h3>' +
            '<span class="vm-panel__count">' + soon.length + "</span></div>" +
            (soon.length ? '<ol class="vm-list">' + soon.map(dueRow).join("") + "</ol>"
              : '<p class="vm-panel__none">Nothing falls due in the next 7 days.</p>') + "</section>" +
          '<section class="vm-panel vm-panel--over" aria-labelledby="vm-over-h"><div class="vm-panel__head"><h3 id="vm-over-h" class="vm-panel__title">Overdue</h3>' +
            '<span class="vm-panel__count">' + over.length + "</span></div>" +
            (over.length ? '<ol class="vm-list">' + over.map(overRow).join("") + "</ol>"
              : '<p class="vm-panel__none">No overdue invoices. Well kept.</p>') + "</section>" +
          '<section class="vm-panel vm-panel--spend" aria-labelledby="vm-spend-h"><div class="vm-panel__head"><h3 id="vm-spend-h" class="vm-panel__title">Spend this month</h3></div>' +
            '<p class="vm-spend__value">' + A.money(isThisMonth ? num(latest.total) : 0) + "</p>" +
            '<p class="vm-spend__delta">' + spendNote + "</p>" +
            sparkline(monthly) +
            '<button type="button" class="vm-link" data-go="invoices">See all invoices</button></section>' +
        "</div>";

      dataEl.querySelectorAll("[data-to]").forEach(function (n) {
        var fmt = n.getAttribute("data-fmt") === "money" ? A.money : function (v) { return String(Math.round(v)); };
        countUp(s, n, num(n.getAttribute("data-to")), fmt);
      });
      dataEl.querySelector("[data-go]").addEventListener("click", function () { A.go("invoices"); });
    }

    function loadData(first) {
      var my = ++ver;
      if (!first) dataEl.setAttribute("aria-busy", "true");
      return Promise.all([
        get(base + "/summary" + qs()),
        get(base + "/invoices/due-soon" + qs("days=7")),
        get(base + "/invoices/overdue" + qs()),
        get(base + "/spend/monthly" + qs())
      ]).then(function (res) {
        if (!s.alive || my !== ver) return;
        drawData(res);
      }, function (e) {
        if (!s.alive || my !== ver) return;
        if (first) throw e;
        dataEl.setAttribute("aria-busy", "false");
        dataEl.innerHTML = '<div class="vm-empty" role="alert"><h3 class="vm-empty__title">This part could not load</h3>' +
          '<p class="vm-empty__text">' + A.esc(errText(e)) + '</p><button type="button" class="vm-action" data-reload>Try again</button></div>';
        dataEl.querySelector("[data-reload]").addEventListener("click", function () { loadData(false).catch(function () {}); });
      });
    }

    // Location lists are optional: if they fail the Overview still works unfiltered
    Promise.all([
      get(base + "/locations").catch(function () { return []; }),
      get(base + "/spend/by-location").catch(function () { return []; })
    ]).then(function (res) {
      if (!s.alive) return;
      locs = (res[0] || []).filter(isActiveLoc);
      byLoc = res[1] || [];
      if (loc !== "all" && !locs.some(function (l) { return String(l.location_id) === loc; })) { loc = "all"; setLocPref(cid, "all"); }
      var body = root.querySelector(".vm-body");
      body.innerHTML = '<div class="vm-orbit" data-orbit hidden></div><div class="vm-data" data-data></div>';
      orbitEl = body.querySelector("[data-orbit]");
      dataEl = body.querySelector("[data-data]");
      root.querySelector(".vm-sub").innerHTML = subLine();
      drawOrbit();
      orbitEl.addEventListener("click", function (e) {
        var chip = e.target.closest(".vm-chip--loc");
        if (chip) {
          var cv = chip.getAttribute("data-loc");
          pickLoc(cv, function (id) { return '.vm-chip--loc[data-loc="' + id + '"]'; });
          return;
        }
        var row = e.target.closest(".vm-lrow");
        if (row) {
          var rv = row.getAttribute("data-loc");
          pickLoc(rv, function (id) { return '.vm-lrow__btn[data-loc="' + id + '"]'; });
        }
      });
      root.setAttribute("aria-busy", "false");
      return loadData(true);
    }).catch(function (e) { if (s.alive) fail(root, e); });

    return s.cleanup;
  }

  // ---------- 2. Invoices ----------

  var STATES = [
    ["all", "All"], ["overdue", "Overdue"], ["due_soon", "Due soon"], ["upcoming", "Upcoming"], ["paid", "Paid"]
  ];
  var STATE_LABEL = { paid: "Paid", overdue: "Overdue", due_soon: "Due soon", upcoming: "Upcoming" };
  var STATE_RANK = { overdue: 0, due_soon: 1, upcoming: 2, paid: 3 };
  var memory = {};   // per company: filters, sort and the row to focus after a refresh

  function daysFrom(iso) {
    var t = new Date(), today = Date.UTC(t.getFullYear(), t.getMonth(), t.getDate());
    var d = new Date(String(iso).slice(0, 10) + "T00:00:00Z").getTime();
    return Math.round((d - today) / 864e5);
  }
  function dueHint(r) {
    if (r.state === "paid") return "Paid";
    var d = daysFrom(r.due_date);
    if (d < 0) return plural(-d, "day") + " late";
    if (d === 0) return "Due today";
    if (d === 1) return "Tomorrow";
    return "In " + d + " days";
  }

  function chipGroup(key, label, items, active) {
    if (items.length < 2 && key !== "state") return "";
    return '<div class="vm-chips" role="group" aria-label="' + label + '">' +
      items.map(function (it) {
        var on = String(active) === String(it[0]);
        return '<button type="button" class="vm-chip" data-filter="' + key + '" data-value="' + A.esc(it[0]) + '" aria-pressed="' + on + '">' +
          A.esc(it[1]) + (it[2] != null ? '<span class="vm-chip__n">' + it[2] + "</span>" : "") + "</button>";
      }).join("") + "</div>";
  }

  // ---------- Invoice dossier (slide-over) ----------

  var COPY_IC = SVG + '<rect x="8.5" y="8.5" width="11" height="11" rx="2.5"/><path d="M15.5 8.5v-2a2 2 0 0 0-2-2h-7a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h2"/></svg>';
  var CHECK_IC = SVG + '<path d="M5.5 12.5l4.5 4.5 8.5-10"/></svg>';
  var CLOSE_IC = SVG + '<path d="M6 6l12 12M18 6L6 18"/></svg>';
  var LINK_IC = SVG + '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/></svg>';

  function groupIban(v) { return String(v || "").replace(/\s/g, "").toUpperCase().replace(/(.{4})(?=.)/g, "$1 "); }
  function dayNum(iso) { return Math.round(new Date(String(iso).slice(0, 10) + "T00:00:00Z").getTime() / 864e5); }
  function todayNum() { var t = new Date(); return Math.round(Date.UTC(t.getFullYear(), t.getMonth(), t.getDate()) / 864e5); }
  function pct(v) { return Math.max(0, Math.min(100, v)); }
  function niceKey(k) { var t = String(k).replace(/[_-]+/g, " ").trim(); return t.charAt(0).toUpperCase() + t.slice(1); }
  function niceVal(v) {
    if (v == null || v === "") return "—";
    if (typeof v === "object") { try { return JSON.stringify(v); } catch (e) { return String(v); } }
    return String(v);
  }
  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(text);
    return new Promise(function (resolve, reject) {
      var ta = document.createElement("textarea");
      ta.value = text; ta.setAttribute("readonly", ""); ta.style.cssText = "position:fixed;top:0;left:0;opacity:0";
      document.body.appendChild(ta); ta.select();
      var ok = false;
      try { ok = document.execCommand("copy"); } catch (e) { ok = false; }
      ta.remove();
      ok ? resolve() : reject(new Error("copy blocked"));
    });
  }

  function copyChip(label, value, shown) {
    if (!value) {
      return '<div class="vm-copy is-none"><span class="vm-copy__label">' + label + '</span><span class="vm-copy__val">Not saved</span></div>';
    }
    return '<button type="button" class="vm-copy" data-copy="' + A.esc(value) + '" data-what="' + A.esc(label) + '" aria-label="Copy ' + A.esc(label) + " " + A.esc(shown) + '">' +
      '<span class="vm-copy__label">' + A.esc(label) + '</span><span class="vm-copy__val">' + A.esc(shown) + "</span>" +
      '<span class="vm-copy__ic" aria-hidden="true">' + COPY_IC + "</span></button>";
  }

  // The invoice's life as a line: issue date at the left, due date as a flag, today (or the payment) as the traveller
  function journeyHtml(inv, pays) {
    var issue = dayNum(inv.issue_date), due = dayNum(inv.due_date), now = todayNum();
    var paid = inv.state === "paid" && pays.length;
    var paidDay = paid ? pays.reduce(function (m, p) { return Math.max(m, dayNum(p.paid_date)); }, -1e9) : null;
    var here = paid ? paidDay : now;
    var end = Math.max(due, here, issue + 1);
    var span = end - issue;
    var dueP = pct((due - issue) / span * 100), hereP = pct((here - issue) / span * 100);
    var onTime = Math.min(hereP, dueP), late = Math.max(0, hereP - dueP);
    var late_ = here > due;
    var summary = paid ? "Paid " + A.fmtDate(pays[0].paid_date) + (paidDay > due ? ", after the due date." : ", on time.")
      : now > due ? "Overdue by " + plural(now - due, "day") + "."
      : now === due ? "Due today." : plural(due - now, "day") + " until the due date.";
    return '<div class="vm-jr' + (late_ ? " is-late" : "") + (paid ? " is-paid" : "") + '" role="img" aria-label="' + A.esc(summary) + '">' +
      '<span class="vm-jr__track"></span>' +
      '<span class="vm-jr__fill" style="--w:' + onTime.toFixed(2) + '%"></span>' +
      (late ? '<span class="vm-jr__late" style="--l:' + dueP.toFixed(2) + "%;--w:" + late.toFixed(2) + '%"></span>' : "") +
      '<span class="vm-jr__due" style="--x:' + dueP.toFixed(2) + '%"><i></i></span>' +
      '<span class="vm-jr__me" style="--x:' + hereP.toFixed(2) + '%"></span></div>' +
      '<p class="vm-jr__sum">' + A.esc(summary) + "</p>";
  }

  function createDossier(s, root, base) {
    var dlg = document.createElement("dialog");
    dlg.className = "vm-dossier";
    dlg.setAttribute("aria-labelledby", "vm-dos-title");
    dlg.innerHTML =
      '<div class="vm-dossier__sheet">' +
        '<header class="vm-dossier__bar"><div class="vm-dossier__id"><span class="vm-dossier__eyebrow">Invoice dossier</span>' +
          '<h2 class="vm-dossier__title" id="vm-dos-title">Invoice</h2></div>' +
          '<button type="button" class="vm-dossier__btn" data-dos-link aria-label="Copy link to this invoice">' + LINK_IC + "</button>" +
          '<button type="button" class="vm-dossier__btn" data-dos-close aria-label="Close dossier" autofocus>' + CLOSE_IC + "</button></header>" +
        '<div class="vm-dossier__scroll" data-dos-body></div>' +
        '<p class="vm-sr" role="status" aria-live="polite" data-dos-live></p></div>';
    root.appendChild(dlg);
    var bodyEl = dlg.querySelector("[data-dos-body]");
    var titleEl = dlg.querySelector("#vm-dos-title");
    var live = dlg.querySelector("[data-dos-live]");
    var current = null, trigger = null, token = 0, closing = false, closeTimer = 0;
    var canModal = typeof dlg.showModal === "function";

    function setHash(id) {
      if (!/^#\/invoices/.test(location.hash)) return;
      var h = id ? "#/invoices/" + id : "#/invoices";
      if (location.hash !== h) { try { history.replaceState(null, "", h); } catch (e) { /* ignore */ } }
    }
    function say(msg) { live.textContent = ""; requestAnimationFrame(function () { live.textContent = msg; }); }

    function skeleton() {
      bodyEl.innerHTML = '<div class="vm-skel vm-skel--dos" aria-hidden="true"><span></span><span></span><span></span></div><p class="vm-sr">Loading invoice…</p>';
    }

    function paint(d) {
      var inv = d.invoice || {}, sup = d.supplier || {}, loc = d.location || {}, cat = d.category || {};
      var pays = d.payments || [], imp = d.import || null;
      titleEl.textContent = inv.invoice_no || "Invoice";
      var paidTotal = pays.reduce(function (t, p) { return t + num(p.amount); }, 0);
      var st = inv.state || "upcoming";
      var terms = sup.payment_terms_days;

      var payHtml = pays.length
        ? '<ol class="vm-dos-pays">' + pays.map(function (p) {
            return '<li class="vm-dos-pay"><span class="vm-dos-pay__ic" aria-hidden="true">' + methodIcon(p.method) + "</span>" +
              '<span class="vm-dos-pay__main"><strong>' + A.esc(A.fmtDate(p.paid_date)) + "</strong><span>" + A.esc(p.method || "Payment") + "</span></span>" +
              '<strong class="vm-dos-pay__amt">' + A.money(num(p.amount)) + "</strong></li>";
          }).join("") + "</ol>" +
          '<p class="vm-dos-note">' + A.money(paidTotal) + " paid of " + A.money(num(inv.amount)) +
          (paidTotal < num(inv.amount) - 0.004 ? " · " + A.money(num(inv.amount) - paidTotal) + " still open" : "") + "</p>"
        : '<p class="vm-dos-note">No payments recorded yet. Pay the invoice from the table with the press-and-hold ring.</p>';

      var impHtml = "";
      if (imp) {
        var conf = imp.confirmed && typeof imp.confirmed === "object" ? Object.keys(imp.confirmed) : [];
        var when = imp.created_at ? A.fmtDate(imp.created_at) + (/T(\d{2}:\d{2})/.exec(String(imp.created_at)) ? " · " + /T(\d{2}:\d{2})/.exec(String(imp.created_at))[1] : "") : "";
        impHtml = '<section class="vm-dos-sec" aria-labelledby="vm-dos-imp"><h3 id="vm-dos-imp" class="vm-dos-h">Import source</h3>' +
          '<dl class="vm-dos-facts vm-dos-facts--1"><div><dt>File</dt><dd>' + A.esc(imp.file_name || "Unnamed file") + "</dd></div>" +
          (when ? "<div><dt>Confirmed</dt><dd>" + A.esc(when) + "</dd></div>" : "") +
          (imp.status ? "<div><dt>Import status</dt><dd>" + A.esc(niceKey(imp.status)) + "</dd></div>" : "") + "</dl>" +
          (conf.length ? '<details class="vm-dos-conf"><summary>Confirmed field values <span>' + conf.length + "</span></summary><dl class=\"vm-dos-conflist\">" +
            conf.map(function (k) { return "<div><dt>" + A.esc(niceKey(k)) + "</dt><dd>" + A.esc(niceVal(imp.confirmed[k])) + "</dd></div>"; }).join("") + "</dl></details>" : "") +
          "</section>";
      }

      bodyEl.innerHTML =
        '<section class="vm-dos-hero is-' + A.esc(st) + '" aria-label="Summary">' +
          '<p class="vm-dos-amt">' + A.money(num(inv.amount)) + "</p>" +
          '<span class="vm-badge is-' + A.esc(st) + '">' + (STATE_LABEL[st] || A.esc(st)) + "</span>" +
          '<p class="vm-dos-when">' + A.esc(dueHint({ state: st, due_date: inv.due_date })) + " · " + A.esc(A.fmtDate(inv.due_date)) + "</p>" +
          journeyHtml(inv, pays) + "</section>" +
        '<section class="vm-dos-sec" aria-labelledby="vm-dos-facts"><h3 id="vm-dos-facts" class="vm-dos-h">The invoice</h3>' +
          '<dl class="vm-dos-facts">' +
            "<div><dt>Issued</dt><dd>" + A.esc(A.fmtDate(inv.issue_date)) + "</dd></div>" +
            "<div><dt>Due</dt><dd>" + A.esc(A.fmtDate(inv.due_date)) + "</dd></div>" +
            "<div><dt>Location</dt><dd>" + A.esc(loc.name || "—") + "</dd></div>" +
            "<div><dt>Category</dt><dd>" + A.esc(cat.name || "—") + "</dd></div>" +
            "<div><dt>Entered by</dt><dd>" + A.esc(niceKey(inv.source || "manual")) + "</dd></div>" +
          "</dl></section>" +
        '<section class="vm-dos-sec" aria-labelledby="vm-dos-sup"><h3 id="vm-dos-sup" class="vm-dos-h">Supplier</h3>' +
          '<p class="vm-dos-sup"><strong>' + A.esc(sup.name || "—") + "</strong>" + (sup.email ? "<span>" + A.esc(sup.email) + "</span>" : "") + "</p>" +
          '<div class="vm-dos-copies">' +
            copyChip("Registration no.", sup.reg_number, String(sup.reg_number || "")) +
            copyChip("IBAN", String(sup.iban || "").replace(/\s/g, "").toUpperCase(), groupIban(sup.iban)) + "</div>" +
          '<p class="vm-dos-note">Payment terms: ' + (terms == null ? "not set" : plural(num(terms), "day")) + " from the issue date.</p></section>" +
        '<section class="vm-dos-sec" aria-labelledby="vm-dos-pay"><h3 id="vm-dos-pay" class="vm-dos-h">Payments</h3>' + payHtml + "</section>" +
        impHtml;
    }

    function load() {
      var my = ++token;
      skeleton();
      get(base + "/invoices/" + encodeURIComponent(current)).then(function (d) {
        if (!s.alive || my !== token) return;
        paint(d || {});
        say("Dossier for " + ((d && d.invoice && d.invoice.invoice_no) || "invoice") + " loaded.");
      }, function (e) {
        if (!s.alive || my !== token) return;
        titleEl.textContent = "Invoice";
        bodyEl.innerHTML = '<div class="vm-dos-err" role="alert"><p><strong>This dossier could not load.</strong></p><p>' + A.esc(errText(e)) +
          '</p><button type="button" class="vm-action" data-dos-retry>Try again</button></div>';
      });
    }

    function open(id, from) {
      id = String(id);
      if (dlg.open && current === id) return;
      current = id;
      if (from) trigger = from;
      closing = false;
      clearTimeout(closeTimer);
      dlg.classList.remove("is-closing");
      setHash(id);
      if (!dlg.open) { if (canModal) dlg.showModal(); else dlg.setAttribute("open", ""); }
      bodyEl.scrollTop = 0;
      load();
    }

    function finish() {
      closing = false;
      dlg.classList.remove("is-closing");
      if (canModal) { try { dlg.close(); } catch (e) { /* already closed */ } } else dlg.removeAttribute("open");
      afterClose();
    }
    function afterClose() {
      token++;
      current = null;
      setHash(null);
      var t = trigger;
      trigger = null;
      if (t && t.isConnected) t.focus({ preventScroll: true });
    }
    function close() {
      if (!dlg.open || closing) return;
      if (still()) { finish(); return; }
      closing = true;
      dlg.classList.add("is-closing");
      closeTimer = setTimeout(finish, 220);
    }

    dlg.addEventListener("cancel", function (e) { e.preventDefault(); close(); });   // Escape
    dlg.addEventListener("click", function (e) {
      if (e.target === dlg) { close(); return; }                                      // the scrim
      var x = e.target.closest("[data-dos-close]");
      if (x) { close(); return; }
      if (e.target.closest("[data-dos-retry]")) { load(); return; }
      var link = e.target.closest("[data-dos-link]");
      var cp = e.target.closest("[data-copy]");
      if (!link && !cp) return;
      var btn = link || cp;
      var text = link ? location.href.split("#")[0] + "#/invoices/" + current : cp.getAttribute("data-copy");
      var what = link ? "Link" : cp.getAttribute("data-what");
      copyText(text).then(function () {
        A.toast(what + " copied.", "ok");
        say(what + " copied to the clipboard.");
        btn.classList.add("is-copied");
        var ic = btn.querySelector(".vm-copy__ic");
        if (ic) ic.innerHTML = CHECK_IC;
        s.later(function () { btn.classList.remove("is-copied"); if (ic) ic.innerHTML = COPY_IC; }, 1800);
      }, function () {
        A.toast("Could not copy. Select the text and copy it by hand.", "error");
      });
    });
    // Only for browsers without a native modal: keep Tab inside the panel
    dlg.addEventListener("keydown", function (e) {
      if (canModal || e.key !== "Tab") return;
      var f = dlg.querySelectorAll("button:not([disabled]), summary, [href], [tabindex]:not([tabindex='-1'])");
      if (!f.length) return;
      var first = f[0], last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    });
    dlg.addEventListener("close", function () { if (current != null) afterClose(); });

    function onHash() {
      var m = /^#\/invoices\/(\d+)\/?$/.exec(location.hash);
      if (m) open(m[1], trigger);
      else if (/^#\/invoices\/?$/.test(location.hash) && dlg.open) close();
    }
    window.addEventListener("hashchange", onHash);

    return {
      open: open,
      destroy: function () {
        window.removeEventListener("hashchange", onHash);
        clearTimeout(closeTimer);
        current = null;
        if (dlg.open && canModal) { try { dlg.close(); } catch (e) { /* ignore */ } }
        dlg.remove();
      }
    };
  }

  function renderInvoices(container, ctx) {
    var s = scope();
    var root = frame(container, "invoices", "Invoices", A.esc(ctx.company.name) +
      (ctx.canWrite ? " · Press and hold the ring to pay" : " · View only"));
    var base = "/companies/" + ctx.companyId;
    var mem = memory[ctx.companyId] || (memory[ctx.companyId] = {
      f: { state: "all", location: "all", supplier: "all", category: "all" }, sort: { key: "due", dir: 1 }, focus: null, group: false
    });
    var rows = [], f = mem.f, opts = {};
    var sort = mem.sort;
    var dossier = { open: function () {}, destroy: function () {} };

    Promise.all([get(base + "/invoices"), get(base + "/locations"), get(base + "/suppliers"), get(base + "/categories")])
      .then(function (res) {
        if (!s.alive) return;
        rows = res[0] || [];
        opts.location = (res[1] || []).map(function (l) { return [l.location_id, l.name]; });
        opts.supplier = (res[2] || []).map(function (x) { return [x.supplier_id, x.name]; });
        opts.category = (res[3] || []).map(function (c) { return [c.category_id, c.name]; });
        root.setAttribute("aria-busy", "false");
        build();
      })
      .catch(function (e) { if (s.alive) fail(root, e); });

    function build() {
      var body = root.querySelector(".vm-body");
      if (!rows.length) {
        body.innerHTML = empty("No invoices yet", "Invoices you add appear here with their due dates and status.",
          ctx.canWrite ? '<div class="vm-empty__actions"><button type="button" class="vm-action vm-action--primary" data-go="add">Add an invoice</button></div>' : "");
        var b = body.querySelector("[data-go]");
        if (b) b.addEventListener("click", function () { A.go("add"); });
        return;
      }
      body.innerHTML =
        '<div class="vm-filters" data-filters></div>' +
        '<p class="vm-count" data-count aria-live="polite"></p>' +
        '<div class="vm-tablewrap"><table class="vm-table">' +
          '<caption class="vm-sr">Invoices. Column headers sort the table.</caption>' +
          "<thead><tr>" +
            th("no", "Invoice") + th("due", "Due") + th("amount", "Amount", "is-num") + th("state", "Status") +
            '<th scope="col" class="vm-th-pay"><span class="vm-sr">Pay</span></th>' +
          "</tr></thead><tbody data-rows></tbody></table></div>";
      dossier = createDossier(s, root, base);
      drawFilters();
      drawRows();
      body.addEventListener("click", onClick);
      wireHold(body.querySelector("[data-rows]"));
      restoreFocus();
      var deep = /^#\/invoices\/(\d+)\/?$/.exec(location.hash);
      if (deep) dossier.open(deep[1], null);
    }

    // After a payment refresh, put focus back where the keyboard user was
    function restoreFocus() {
      if (mem.focus == null) return;
      var target = mem.focus;
      mem.focus = null;
      var el = target === "count" ? null : root.querySelector('.vm-row[data-id="' + target + '"] .vm-hold');
      el = el || root.querySelector("[data-count]");
      if (el) {
        if (!el.hasAttribute("tabindex") && el.tagName !== "BUTTON") el.setAttribute("tabindex", "-1");
        el.focus({ preventScroll: false });
      }
    }

    function th(key, label, cls) {
      return '<th scope="col" class="' + (cls || "") + '" data-th="' + key + '"><button type="button" class="vm-sort" data-sort="' + key + '">' +
        label + '<svg class="vm-sort__i" viewBox="0 0 10 10" aria-hidden="true"><path d="M2 4l3-3 3 3M2 6l3 3 3-3"/></svg></button></th>';
    }

    function drawFilters() {
      var counts = { all: rows.length, overdue: 0, due_soon: 0, upcoming: 0, paid: 0 };
      rows.forEach(function (r) { counts[r.state] = (counts[r.state] || 0) + 1; });
      var all = function (label) { return [["all", label]]; };
      root.querySelector("[data-filters]").innerHTML =
        chipGroup("state", "Status", STATES.map(function (x) { return [x[0], x[1], counts[x[0]] || 0]; }), f.state) +
        chipGroup("location", "Location", all("All locations").concat(opts.location), f.location) +
        chipGroup("supplier", "Supplier", all("All suppliers").concat(opts.supplier), f.supplier) +
        chipGroup("category", "Category", all("All categories").concat(opts.category), f.category) +
        (opts.location.length > 1 ? '<div class="vm-tools"><button type="button" class="vm-toggle" data-group aria-pressed="' + !!mem.group + '">' +
          '<span class="vm-toggle__track" aria-hidden="true"><i></i></span>Group by location</button></div>' : "");
    }

    function visible() {
      var list = rows.filter(function (r) {
        return (f.state === "all" || r.state === f.state) &&
          (f.location === "all" || String(r.location_id) === f.location) &&
          (f.supplier === "all" || String(r.supplier_id) === f.supplier) &&
          (f.category === "all" || String(r.category_id) === f.category);
      });
      var k = sort.key, dir = sort.dir;
      return list.sort(function (a, b) {
        var x, y;
        if (k === "amount") { x = num(a.amount); y = num(b.amount); }
        else if (k === "no") { x = String(a.invoice_no).toLowerCase(); y = String(b.invoice_no).toLowerCase(); }
        else if (k === "state") { x = STATE_RANK[a.state]; y = STATE_RANK[b.state]; }
        else { x = String(a.due_date); y = String(b.due_date); }
        return (x < y ? -1 : x > y ? 1 : num(a.invoice_id) - num(b.invoice_id)) * dir;
      });
    }

    function rowHtml(r) {
      var paid = r.state === "paid";
      var label = A.esc(r.invoice_no) + ", " + A.money(num(r.amount)) + ", " + A.esc(r.supplier);
      var pay = paid ? '<span class="vm-paid" aria-label="Paid">' + ICON.payments + "</span>"
        : ctx.canWrite ? '<button type="button" class="vm-hold" data-pay="' + num(r.invoice_id) + '" aria-label="Pay ' + label +
            '. Press and hold, or press Enter twice."><span class="vm-hold__ring" aria-hidden="true"></span>' +
            '<svg class="vm-hold__i" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 12.5l4 4 8-9"/></svg></button>'
        : '<span class="vm-ro" title="View only">View only</span>';
      return '<tr class="vm-row is-' + A.esc(r.state) + '" data-id="' + num(r.invoice_id) + '">' +
        '<td class="vm-c-no"><button type="button" class="vm-open" data-open="' + num(r.invoice_id) + '" aria-label="Open dossier for ' + label +
          '" aria-haspopup="dialog"><strong>' + A.esc(r.invoice_no) + "</strong></button><span>" + A.esc(r.supplier) + " · " + A.esc(r.location) + " · " + A.esc(r.category) + "</span></td>" +
        '<td class="vm-c-due"><strong>' + A.esc(A.fmtDate(r.due_date)) + "</strong><span>" + dueHint(r) + "</span></td>" +
        '<td class="vm-c-amt is-num">' + A.money(num(r.amount)) + "</td>" +
        '<td class="vm-c-state"><span class="vm-badge is-' + A.esc(r.state) + '">' + (STATE_LABEL[r.state] || A.esc(r.state)) + "</span></td>" +
        '<td class="vm-c-pay">' + pay + "</td></tr>";
    }

    // One header row per location with its subtotals; the row order inside a group follows the sort
    function groupedHtml(list) {
      var groups = [], byId = {};
      list.forEach(function (r) {
        var k = String(r.location_id);
        if (!byId[k]) { byId[k] = { id: k, name: r.location, items: [], total: 0, unpaid: 0 }; groups.push(byId[k]); }
        var g = byId[k];
        g.items.push(r);
        g.total += num(r.amount);
        if (r.state !== "paid") g.unpaid += num(r.amount);
      });
      groups.sort(function (a, b) { return String(a.name).localeCompare(String(b.name)); });
      return groups.map(function (g) {
        return '<tr class="vm-grp"><th scope="colgroup" colspan="5"><span class="vm-grp__name">' + A.esc(g.name) + "</span>" +
          '<span class="vm-grp__meta">' + plural(g.items.length, "invoice") + " · " + A.money(g.total) +
          (g.unpaid ? " · " + A.money(g.unpaid) + " unpaid" : " · all paid") + "</span></th></tr>" + g.items.map(rowHtml).join("");
      }).join("");
    }

    function drawRows() {
      var list = visible();
      var tbody = root.querySelector("[data-rows]");
      tbody.innerHTML = !list.length ? '<tr><td colspan="5" class="vm-none">No invoices match these filters.</td></tr>' :
        mem.group && opts.location.length > 1 ? groupedHtml(list) : list.map(rowHtml).join("");
      var total = list.reduce(function (t, r) { return t + num(r.amount); }, 0);
      root.querySelector("[data-count]").textContent = plural(list.length, "invoice") + " · " + A.money(total);
      root.querySelectorAll("[data-th]").forEach(function (h) {
        var k = h.getAttribute("data-th");
        if (k === sort.key) h.setAttribute("aria-sort", sort.dir > 0 ? "ascending" : "descending");
        else h.removeAttribute("aria-sort");
      });
    }

    // Rows glide to their new place (View Transitions), names only while it runs
    function withTransition(update) {
      var tbody = root.querySelector("[data-rows]");
      if (!document.startViewTransition || still() || tbody.children.length > 60) { update(); return; }
      var name = function () {
        Array.prototype.forEach.call(tbody.children, function (tr) {
          if (tr.dataset.id) tr.style.viewTransitionName = "vm-r-" + tr.dataset.id;
        });
      };
      name();
      var vt = document.startViewTransition(function () { update(); name(); });
      vt.finished.finally(function () {
        Array.prototype.forEach.call(tbody.children, function (tr) { tr.style.viewTransitionName = ""; });
      });
    }

    function onClick(e) {
      var chip = e.target.closest(".vm-chip");
      if (chip) {
        f[chip.getAttribute("data-filter")] = chip.getAttribute("data-value");
        drawFilters();
        withTransition(drawRows);
        var again = root.querySelector('.vm-chip[data-filter="' + chip.getAttribute("data-filter") + '"][aria-pressed="true"]');
        if (again) again.focus();
        return;
      }
      var gt = e.target.closest("[data-group]");
      if (gt) {
        mem.group = !mem.group;
        drawFilters();
        withTransition(drawRows);
        var tg = root.querySelector("[data-group]");
        if (tg) tg.focus();
        return;
      }
      var openRow = e.target.closest(".vm-row");
      if (openRow && !e.target.closest(".vm-c-pay")) {
        dossier.open(openRow.getAttribute("data-id"), openRow.querySelector(".vm-open"));
        return;
      }
      var sb = e.target.closest(".vm-sort");
      if (sb) {
        var k = sb.getAttribute("data-sort");
        sort = mem.sort = { key: k, dir: sort.key === k ? -sort.dir : 1 };
        withTransition(drawRows);
        return;
      }
      if (e.target.closest("[data-go]")) A.go("add");
    }

    // ----- Press-and-hold to pay -----
    function wireHold(tbody) {
      var armed = null, armTimer = 0;

      function find(e) { return e.target.closest && e.target.closest(".vm-hold"); }
      function info(btn) {
        var id = btn.getAttribute("data-pay");
        var r = rows.filter(function (x) { return String(x.invoice_id) === id; })[0];
        return r;
      }
      function start(btn) {
        if (btn.dataset.busy) return;
        btn.classList.add("is-holding");
        btn._t = setTimeout(function () { complete(btn); }, HOLD_MS);
        s.timers.push(btn._t);
      }
      function cancel(btn, quiet) {
        if (!btn || btn.dataset.busy) return;
        clearTimeout(btn._t);
        if (btn.classList.contains("is-holding") && !quiet) announce(root, "Released early. Nothing was paid.");
        btn.classList.remove("is-holding");
      }
      function disarm(msg) {
        if (!armed) return;
        armed.classList.remove("is-armed");
        clearTimeout(armTimer);
        armed = null;
        if (msg) announce(root, msg);
      }

      function complete(btn) {
        var r = info(btn);
        if (!r || btn.dataset.busy) return;
        disarm();
        btn.dataset.busy = "1";
        btn.classList.add("is-holding", "is-sending");
        btn.setAttribute("aria-disabled", "true");
        announce(root, "Paying " + r.invoice_no + "…");
        post("/invoices/" + r.invoice_id + "/pay", { method: "bank transfer" }).then(function () {
          if (!s.alive) return;
          r.state = "paid";
          var tr = btn.closest("tr");
          var apply = function () {
            tr.className = "vm-row is-paid is-just-paid";
            tr.querySelector(".vm-c-state").innerHTML = '<span class="vm-badge is-paid">Paid</span>';
            tr.querySelector(".vm-c-due span").textContent = "Paid";
            tr.querySelector(".vm-c-pay").innerHTML = '<span class="vm-paid" aria-label="Paid">' + ICON.payments + "</span>";
          };
          if (document.startViewTransition && !still()) {
            tr.style.viewTransitionName = "vm-paying";
            var vt = document.startViewTransition(apply);
            vt.finished.finally(function () { tr.style.viewTransitionName = ""; });
          } else apply();
          announce(root, r.invoice_no + " is paid.");
          A.toast(r.invoice_no + " paid · " + A.money(num(r.amount)), "ok");
          // remember the next payable row so focus lands there after the refresh
          var next = tr.nextElementSibling;
          while (next && !next.querySelector(".vm-hold")) next = next.nextElementSibling;
          mem.focus = next ? next.getAttribute("data-id") : "count";
          s.later(function () { A.refresh(); }, still() ? 650 : 900);
        }).catch(function (e) {
          if (!s.alive) return;
          delete btn.dataset.busy;
          btn.removeAttribute("aria-disabled");
          btn.classList.remove("is-holding", "is-sending");
          announce(root, "Payment failed: " + errText(e));
          A.toast(errText(e), "error");
        });
      }

      tbody.addEventListener("pointerdown", function (e) {
        var btn = find(e);
        if (!btn || e.button !== 0) return;
        e.preventDefault();          // no text selection or focus jump while holding
        btn.focus({ preventScroll: true });
        if (btn.setPointerCapture) btn.setPointerCapture(e.pointerId);
        disarm();
        start(btn);
      });
      ["pointerup", "pointercancel", "lostpointercapture"].forEach(function (type) {
        tbody.addEventListener(type, function (e) { var b = find(e); if (b) cancel(b); });
      });
      tbody.addEventListener("contextmenu", function (e) { if (find(e)) e.preventDefault(); });

      tbody.addEventListener("keydown", function (e) {
        var btn = find(e);
        if (!btn || btn.dataset.busy) return;
        var r = info(btn);
        if (e.key === " ") {
          e.preventDefault();
          if (!e.repeat) { disarm(); start(btn); announce(root, "Keep holding Space to pay " + r.invoice_no + "."); }
        } else if (e.key === "Enter") {
          e.preventDefault();
          if (armed === btn) { complete(btn); return; }
          disarm();
          armed = btn;
          btn.classList.add("is-armed");
          announce(root, "Press Enter again to pay " + r.invoice_no + ", " + A.money(num(r.amount)) + ". Escape cancels.");
          armTimer = setTimeout(function () { disarm("Payment not confirmed."); }, 4000);
          s.timers.push(armTimer);
        } else if (e.key === "Escape") {
          if (armed === btn) { e.stopPropagation(); disarm("Payment cancelled."); }
        }
      });
      tbody.addEventListener("keyup", function (e) { var b = find(e); if (b && e.key === " ") cancel(b); });
      tbody.addEventListener("focusout", function (e) {
        var b = find(e);
        if (!b) return;
        cancel(b, true);
        if (armed === b) disarm();
      });
      // The control has no click action: holding is the only way to pay
      tbody.addEventListener("click", function (e) { if (find(e)) e.preventDefault(); });
    }

    return function () { dossier.destroy(); s.cleanup(); };
  }

  // ---------- 3. Payments ----------

  function renderPayments(container, ctx) {
    var s = scope();
    var root = frame(container, "payments", "Payments", A.esc(ctx.company.name) + " · every recorded payment, newest first");

    get("/companies/" + ctx.companyId + "/payments").then(function (list) {
      if (!s.alive) return;
      list = list || [];
      root.setAttribute("aria-busy", "false");
      var body = root.querySelector(".vm-body");
      if (!list.length) {
        body.innerHTML = empty("No payments yet", "Pay an invoice from the Invoices view and the payment lands here.",
          '<div class="vm-empty__actions"><button type="button" class="vm-action" data-go="invoices">Open invoices</button></div>');
        body.querySelector("[data-go]").addEventListener("click", function () { A.go("invoices"); });
        return;
      }

      // Running total in time order (oldest first), shown on each payment
      var chrono = list.slice().sort(function (a, b) {
        return String(a.paid_date).localeCompare(String(b.paid_date)) || num(a.payment_id) - num(b.payment_id);
      });
      var run = 0, running = {};
      chrono.forEach(function (p) { run += num(p.amount); running[p.payment_id] = run; });

      var groups = [], byKey = {};
      list.forEach(function (p) {
        var k = String(p.paid_date).slice(0, 7);
        if (!byKey[k]) { byKey[k] = { key: k, items: [], total: 0 }; groups.push(byKey[k]); }
        byKey[k].items.push(p);
        byKey[k].total += num(p.amount);
      });
      groups.sort(function (a, b) { return a.key < b.key ? 1 : -1; });

      body.innerHTML =
        '<div class="vm-cards vm-cards--pay">' +
          '<article class="vm-card"><h3 class="vm-card__label">Paid in total</h3><p class="vm-card__value" data-to="' + run + '">' + A.money(0) + "</p>" +
            '<p class="vm-card__meta">' + plural(list.length, "payment") + "</p></article>" +
          '<article class="vm-card"><h3 class="vm-card__label">Latest payment</h3><p class="vm-card__value vm-card__value--sm">' +
            A.esc(A.fmtDate(list[0].paid_date)) + '</p><p class="vm-card__meta">' + A.esc(list[0].invoice_no) + " · " + A.money(num(list[0].amount)) + "</p></article>" +
        "</div>" +
        '<div class="vm-timeline">' + groups.map(function (g) {
          var mid = "vm-m-" + A.esc(g.key);
          return '<section class="vm-month" aria-labelledby="' + mid + '">' +
            '<header class="vm-month__head"><h3 class="vm-month__title" id="' + mid + '">' + fmtMonth.format(monthDate(g.key)) + "</h3>" +
            '<p class="vm-month__sum">' + A.money(g.total) + " · " + plural(g.items.length, "payment") + "</p></header>" +
            '<ol class="vm-tl">' + g.items.map(function (p) {
              return '<li class="vm-tl__item"><span class="vm-tl__icon" title="' + A.esc(p.method) + '">' + methodIcon(p.method) + "</span>" +
                '<div class="vm-tl__main"><strong>' + A.esc(p.invoice_no) + "</strong><span>" + A.esc(p.supplier) + "</span></div>" +
                '<div class="vm-tl__amt"><strong>' + A.money(num(p.amount)) + "</strong><span>" + A.esc(A.fmtDate(p.paid_date)) + " · " + A.esc(p.method) + "</span></div>" +
                '<p class="vm-tl__run">Running total ' + A.money(running[p.payment_id]) + "</p></li>";
            }).join("") + "</ol></section>";
        }).join("") + "</div>";

      var v = body.querySelector("[data-to]");
      countUp(s, v, run, A.money);
    }).catch(function (e) { if (s.alive) fail(root, e); });

    return s.cleanup;
  }

  // ---------- Register with the shell ----------

  var booted = false;
  function boot() {
    if (booted) return true;
    A = window.OrbixApp;
    if (!A || typeof A.registerView !== "function") return false;
    booted = true;
    A.registerView({ id: "overview", label: "Overview", order: 1, icon: ICON.overview, render: renderOverview });
    A.registerView({ id: "invoices", label: "Invoices", order: 2, icon: ICON.invoices, render: renderInvoices });
    A.registerView({ id: "payments", label: "Payments", order: 5, icon: ICON.payments, render: renderPayments });
    return true;
  }
  if (!boot()) {
    var tries = 0;
    var retry = function () { if (!boot() && ++tries < 40) setTimeout(retry, 50); };
    document.addEventListener("DOMContentLoaded", retry, { once: true });
    document.addEventListener("orbix:app-ready", boot, { once: true });
  }
})();
