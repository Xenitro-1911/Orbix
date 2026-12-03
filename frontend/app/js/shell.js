/* ==========================================================================
   Orbix app shell

   Contract (other view scripts rely on exactly this):
     window.OrbixApp = {
       registerView({ id, label, order, icon, render(container, ctx) }),
         // render may return a cleanup function (or a promise of one); it is
         // re-called on company change and on refresh(); the container is
         // always cleared first
       go(id), refresh(), toast(message, type "ok"|"error"),
       money(n) -> "€1,234.50", esc(s), fmtDate(s) -> "01 Dec 2026",
       api: { get(path), post(path, body) }   // paths relative to /api
     }
     ctx = { companyId, company:{company_id,name,role}, user, canWrite }
     document events: "orbixapp:company" {companyId}, "orbixapp:view" {id}
     hash routes: #/overview #/invoices #/import #/add #/insights #/payments #/setup #/account
     wheel order (number keys 1-8): overview, invoices, import, add, insights,
       payments, setup, account. The order of these ids is fixed by the shell
       (CANON below); a registerView "order" only places ids the shell does not know.
   ========================================================================== */
(function () {
  "use strict";

  var root = document.documentElement;
  var COMPANY_KEY = "orbix-app-company";
  var reduce = window.matchMedia("(prefers-reduced-motion: reduce)");

  /* ---------- Formatting helpers ---------- */
  var euro = new Intl.NumberFormat("en-IE", { style: "currency", currency: "EUR", minimumFractionDigits: 2 });
  function money(n) {
    var v = typeof n === "number" ? n : parseFloat(n);
    return euro.format(isFinite(v) ? v : 0);
  }
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  var MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  function fmtDate(s) {
    if (!s) return "";
    var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(s));   // calendar date: no time-zone shift
    if (m) return m[3] + " " + MONTHS[Number(m[2]) - 1] + " " + m[1];
    var d = new Date(s);
    if (isNaN(d)) return String(s);
    return String(d.getDate()).padStart(2, "0") + " " + MONTHS[d.getMonth()] + " " + d.getFullYear();
  }

  /* ---------- API ---------- */
  function detailText(data, status) {
    var d = data && data.detail;
    if (typeof d === "string" && d) return d;
    if (Array.isArray(d) && d.length) {
      return d.map(function (x) {
        var field = x && x.loc ? x.loc[x.loc.length - 1] : "";
        return (field && field !== "body" ? field + ": " : "") + (x && x.msg ? x.msg : "");
      }).join(". ");
    }
    if (status === 403) return "Your role in this company is read-only.";
    if (status === 404) return "Not found. It may belong to another company.";
    return "Orbix answered with error " + status + ". Try again in a moment.";
  }

  function request(method, path, body) {
    var init = { method: method, credentials: "same-origin", headers: { "Accept": "application/json" } };
    if (body !== undefined) {
      init.headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(body);
    }
    return fetch("/api" + path, init).then(function (res) {
      if (res.status === 401) {
        location.replace("/");
        throw new Error("Your session has ended. Log in again.");
      }
      return res.text().then(function (text) {
        var data = null;
        try { data = text ? JSON.parse(text) : null; } catch (e) { data = null; }
        if (!res.ok) throw new Error(detailText(data, res.status));
        return data;
      });
    }, function () {
      throw new Error("Could not reach the Orbix server. Check that it is running, then try again.");
    });
  }
  var api = {
    get: function (path) { return request("GET", path); },
    post: function (path, body) { return request("POST", path, body === undefined ? {} : body); }
  };

  /* ---------- Icons (24px, 1.75 stroke, currentColor) ---------- */
  function icon(paths) {
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" ' +
      'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">' + paths + "</svg>";
  }
  var ICONS = {
    import: icon('<path d="M12 4v10M8 10.5l4 4 4-4"/><path d="M4.5 15v3.5h15V15"/>'),
    overview: icon('<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="2.5"/><circle cx="18" cy="6.5" r="1.6" fill="currentColor" stroke="none"/>'),
    invoices: icon('<path d="M7 3.5h7l4 4v13H7z"/><path d="M14 3.5v4h4M10 12h5M10 15.5h5"/>'),
    add: icon('<circle cx="12" cy="12" r="8.5"/><path d="M12 8v8M8 12h8"/>'),
    insights: icon('<path d="M4.5 19.5h15"/><path d="M7.5 16v-5M12 16V7M16.5 16v-3"/>'),
    payments: icon('<rect x="3.5" y="6" width="17" height="12" rx="2"/><path d="M3.5 10h17M7.5 14.5h3"/>'),
    setup: icon('<path d="M5 7h9M18 7h1M5 17h3M12 17h7"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/>'),
    account: icon('<circle cx="12" cy="8.5" r="3.5"/><path d="M5 19.5c1.2-3.3 3.8-5 7-5s5.8 1.7 7 5"/>')
  };

  /* ---------- View registry ---------- */
  var DEFAULTS = [
    ["overview", "Overview"], ["invoices", "Invoices"], ["import", "Import"], ["add", "Add invoice"],
    ["insights", "Insights"], ["payments", "Payments"], ["setup", "Setup"], ["account", "Account"]
  ];
  // Canonical wheel slots. View scripts register with their own (older) order
  // numbers; for these ids the shell's slot always wins, so the wheel order
  // is 1 overview 2 invoices 3 import 4 add 5 insights 6 payments 7 setup 8 account.
  var CANON = {};
  DEFAULTS.forEach(function (d, i) { CANON[d[0]] = i + 1; });
  var views = {};
  DEFAULTS.forEach(function (d) {
    views[d[0]] = { id: d[0], label: d[1], order: CANON[d[0]], icon: ICONS[d[0]], render: null };
  });

  function ordered() {
    return Object.keys(views).map(function (k) { return views[k]; })
      .sort(function (a, b) { return (a.order || 99) - (b.order || 99); });
  }

  function registerView(def) {
    if (!def || !def.id) return;
    var prev = views[def.id] || {};
    views[def.id] = {
      id: def.id,
      label: def.label || prev.label || def.id,
      order: CANON[def.id] || (def.order != null ? def.order : (prev.order != null ? prev.order : 99)),
      icon: def.icon || prev.icon || ICONS.overview,
      render: typeof def.render === "function" ? def.render : null
    };
    if (wheel) wheel.setItems(wheelItems());
    if (ready && state.view === def.id) mount(def.id);   // late registration of the open view
    if (ready && wheel) wheel.spinTo(indexOf(state.view), true);
  }

  function wheelItems() {
    return ordered().map(function (v) { return { id: v.id, label: v.label, icon: v.icon }; });
  }
  function indexOf(id) {
    var list = ordered();
    for (var i = 0; i < list.length; i++) if (list[i].id === id) return i;
    return 0;
  }

  /* ---------- State ---------- */
  var state = { user: null, companies: [], companyId: null, view: null };
  var wheel = null;
  var ready = false;
  var cleanup = null;
  var mountToken = 0;
  var venomBusy = false;
  var vtToken = 0;

  var $ = function (id) { return document.getElementById(id); };
  var body, titleEl, companyLine;

  function activeCompany() {
    for (var i = 0; i < state.companies.length; i++) {
      if (state.companies[i].company_id === state.companyId) return state.companies[i];
    }
    return null;
  }

  function ctx() {
    var c = activeCompany();
    return {
      companyId: c ? c.company_id : null,
      company: c ? { company_id: c.company_id, name: c.name, role: c.role } : null,
      user: state.user,
      canWrite: !!c && c.role !== "viewer"
    };
  }

  /* ---------- Rendering a view ---------- */
  function runCleanup() {
    if (typeof cleanup === "function") {
      try { cleanup(); } catch (e) { /* a view's cleanup must not break the shell */ }
    }
    cleanup = null;
  }

  function stateBlock(cls, heading, text, actionHtml) {
    return '<div class="state ' + cls + '">' +
      '<span class="state__orb" aria-hidden="true"></span>' +
      "<h2>" + esc(heading) + "</h2>" +
      (text ? "<p>" + esc(text) + "</p>" : "") +
      (actionHtml || "") + "</div>";
  }

  function mount(id) {
    var v = views[id];
    var token = ++mountToken;
    runCleanup();
    body.textContent = "";
    body.setAttribute("aria-busy", "true");
    titleEl.textContent = v.label;
    document.title = v.label + " · Orbix";
    var c = activeCompany();
    companyLine.textContent = c ? c.name : "";

    if (!c && id !== "account") {
      body.innerHTML = stateBlock("state--empty", "Create your first company",
        "Invoices, suppliers and reports all belong to a company. Add one to get started.",
        '<button type="button" class="btn btn--primary" data-new-company>New company</button>');
      body.setAttribute("aria-busy", "false");
      return;
    }
    if (!v.render) {
      body.innerHTML = stateBlock("state--soon", v.label + " is coming online",
        "This part of Orbix is still being built. Turn the wheel to another view in the meantime.");
      body.setAttribute("aria-busy", "false");
      return;
    }
    var result;
    try {
      result = v.render(body, ctx());
    } catch (err) {
      showViewError(err);
      return;
    }
    var keep = function (fn) {
      if (typeof fn !== "function") return;
      if (token === mountToken) cleanup = fn;
      else { try { fn(); } catch (e) {} }               // view already left: clean up at once
    };
    if (result && typeof result.then === "function") {
      result.then(keep, function (err) { if (token === mountToken) showViewError(err); })
        .then(function () { if (token === mountToken) body.setAttribute("aria-busy", "false"); });
    } else {
      keep(result);
      body.setAttribute("aria-busy", "false");
    }
  }

  function showViewError(err) {
    body.innerHTML = stateBlock("state--error", "This view could not load",
      (err && err.message) || "Something went wrong.",
      '<button type="button" class="btn btn--ghost" data-refresh>Try again</button>');
    body.setAttribute("aria-busy", "false");
  }

  /* A view that draws its own title owns the heading: with its own h1 the
     shell title goes away; with its own header (h2) the shell h1 stays for
     screen readers only. Always exactly one h1, never a doubled title. */
  var headQueued = false;
  function syncHead() {
    headQueued = false;
    var head = titleEl.parentNode;
    var ownH1 = body.querySelector("h1");
    var ownHeader = !ownH1 && body.querySelector("[data-view-title], .vm-head, .oxv-heading, header h2");
    head.hidden = !!ownH1;
    head.classList.toggle("sr-only", !!ownHeader);
  }
  function queueHead() { if (!headQueued) { headQueued = true; requestAnimationFrame(syncHead); } }

  /* ---------- Switching views (with a wheel-tied transition) ---------- */
  function show(id, source) {
    if (!views[id]) id = "overview";
    var from = state.view;
    var dir = from == null ? 0 : (indexOf(id) >= indexOf(from) ? 1 : -1);
    state.view = id;
    if (wheel && source !== "wheel" && source !== "key") wheel.spinTo(indexOf(id), from == null);

    var animate = from != null && from !== id && !reduce.matches;
    if (animate && typeof document.startViewTransition === "function" && !venomBusy && !root.hasAttribute("data-vt")) {
      var myVt = ++vtToken;
      root.classList.add("vt-view");
      root.setAttribute("data-spin", dir > 0 ? "fwd" : "back");
      var t = document.startViewTransition(function () { mount(id); syncHead(); });
      var done = function () {
        if (myVt !== vtToken) return;          // a newer transition owns the class now
        root.classList.remove("vt-view");
        root.removeAttribute("data-spin");
      };
      t.finished.then(done, done);
      t.ready.catch(function () {});
    } else if (animate && body.animate) {
      mount(id);
      body.animate(
        [{ opacity: 0, transform: "translateY(" + (dir > 0 ? 14 : -14) + "px)" }, { opacity: 1, transform: "none" }],
        { duration: 260, easing: "cubic-bezier(0.23, 1, 0.32, 1)" }
      );
    } else {
      mount(id);
    }
    syncHead();
    document.dispatchEvent(new CustomEvent("orbixapp:view", { detail: { id: id } }));
  }

  var pendingSource = null;
  function go(id) {
    if (!views[id]) return;
    var hash = "#/" + id;
    if (location.hash === hash) {
      if (state.view !== id) show(id, pendingSource || "go");
      pendingSource = null;
      return;
    }
    location.hash = hash;                     // hashchange renders it
  }
  function routeFromHash() {
    var m = /^#\/([\w-]+)/.exec(location.hash);
    return m && views[m[1]] ? m[1] : null;
  }
  window.addEventListener("hashchange", function () {
    if (!ready) return;
    var id = routeFromHash();
    if (!id) {
      history.replaceState(null, "", "#/overview");
      id = "overview";
    }
    if (id !== state.view) show(id, pendingSource || "hash");
    pendingSource = null;
  });

  function refresh() { if (ready && state.view) mount(state.view); }

  /* ---------- Company switcher ---------- */
  var chip, pop, listEl, form, newBtn, nameInput, regInput, errEl, submitBtn;
  var hasPopover = typeof HTMLElement !== "undefined" && HTMLElement.prototype.hasOwnProperty("popover");
  var hasAnchor = !!(window.CSS && CSS.supports && CSS.supports("anchor-name: --x"));

  function setCompany(id, silent) {
    state.companyId = id;
    try { localStorage.setItem(COMPANY_KEY, String(id)); } catch (e) { /* storage blocked */ }
    paintChip();
    if (!silent) {
      document.dispatchEvent(new CustomEvent("orbixapp:company", { detail: { companyId: id } }));
      refresh();
    }
  }

  function roleLabel(r) { r = String(r || "member"); return r.charAt(0).toUpperCase() + r.slice(1); }

  function paintChip() {
    var c = activeCompany();
    $("company-name").textContent = c ? c.name : "No company yet";
    $("company-role").textContent = c ? roleLabel(c.role) : "";
    chip.disabled = false;
    listEl.textContent = "";
    state.companies.forEach(function (co) {
      var li = document.createElement("li");
      var b = document.createElement("button");
      b.type = "button";
      b.className = "company__item";
      b.dataset.companyId = String(co.company_id);
      if (co.company_id === state.companyId) b.setAttribute("aria-current", "true");
      b.innerHTML = '<span class="company__item-name"></span><span class="company__item-role"></span>';
      b.firstChild.textContent = co.name;
      b.lastChild.textContent = roleLabel(co.role);
      li.appendChild(b);
      listEl.appendChild(li);
    });
    if (!state.companies.length) {
      var empty = document.createElement("li");
      empty.className = "company__empty";
      empty.textContent = "You do not belong to a company yet.";
      listEl.appendChild(empty);
    }
  }

  function openPop() {
    if (hasPopover) { try { pop.showPopover(); } catch (e) {} }
    else { pop.classList.add("is-open"); chip.setAttribute("aria-expanded", "true"); placePop(); }
  }
  function closePop() {
    if (hasPopover) { try { pop.hidePopover(); } catch (e) {} }
    else { pop.classList.remove("is-open"); chip.setAttribute("aria-expanded", "false"); }
  }
  function placePop() {
    if (hasAnchor) return;                      // CSS anchor positioning does it
    var r = chip.getBoundingClientRect();
    pop.style.top = Math.round(r.bottom + 8) + "px";
    pop.style.left = Math.round(Math.max(8, Math.min(r.left, window.innerWidth - pop.offsetWidth - 8))) + "px";
  }

  function showForm(on) {
    form.hidden = !on;
    newBtn.setAttribute("aria-expanded", on ? "true" : "false");
    newBtn.hidden = on;
    errEl.textContent = "";
    if (on) nameInput.focus();
    else { form.reset(); nameInput.removeAttribute("aria-invalid"); }
  }

  function wireSwitcher() {
    chip = $("company-chip"); pop = $("company-pop"); listEl = $("company-list");
    form = $("company-form"); newBtn = $("company-new"); nameInput = $("nc-name");
    regInput = $("nc-reg"); errEl = $("nc-error"); submitBtn = $("nc-submit");

    if (hasPopover) {
      pop.addEventListener("toggle", function (e) {
        var open = e.newState === "open";
        chip.setAttribute("aria-expanded", open ? "true" : "false");
        if (open) placePop();
        else showForm(false);
      });
    } else {
      // No popover API: plain toggle, outside click and Escape close it
      chip.removeAttribute("popovertarget");
      chip.addEventListener("click", function () { pop.classList.contains("is-open") ? closePop() : openPop(); });
      document.addEventListener("click", function (e) {
        if (pop.classList.contains("is-open") && !pop.contains(e.target) && !chip.contains(e.target)) closePop();
      });
      document.addEventListener("keydown", function (e) {
        if (e.key === "Escape" && pop.classList.contains("is-open")) { closePop(); chip.focus(); }
      });
    }
    window.addEventListener("resize", function () {
      var open = false;
      try { open = hasPopover ? pop.matches(":popover-open") : pop.classList.contains("is-open"); } catch (e) {}
      if (open) placePop();
    }, { passive: true });

    listEl.addEventListener("click", function (e) {
      var b = e.target.closest && e.target.closest(".company__item");
      if (!b) return;
      var id = Number(b.dataset.companyId);
      closePop();
      chip.focus();
      if (id !== state.companyId) {
        setCompany(id);
        toast("Switched to " + activeCompany().name + ".", "ok");
      }
    });
    newBtn.addEventListener("click", function () { showForm(true); });
    $("nc-cancel").addEventListener("click", function () { showForm(false); newBtn.focus(); });

    form.addEventListener("submit", function (e) {
      e.preventDefault();
      var name = nameInput.value.trim();
      var reg = regInput.value.trim();
      nameInput.removeAttribute("aria-invalid");
      if (!name) {
        errEl.textContent = "Enter a company name.";
        nameInput.setAttribute("aria-invalid", "true");
        nameInput.focus();
        return;
      }
      submitBtn.disabled = true;
      submitBtn.textContent = "Creating…";
      api.post("/companies", { name: name, reg_number: reg || null })
        .then(function (created) {
          return loadSession().then(function () { return created; });
        })
        .then(function (created) {
          closePop();
          setCompany(created.company_id);
          toast(created.name + " is ready. You are its owner.", "ok");
          chip.focus();
        })
        .catch(function (err) {
          errEl.textContent = err.message;
          nameInput.setAttribute("aria-invalid", "true");
          nameInput.focus();
        })
        .then(function () {
          submitBtn.disabled = false;
          submitBtn.textContent = "Create and switch";
        });
    });

    // Empty-state button anywhere in a view
    document.addEventListener("click", function (e) {
      if (e.target.closest && e.target.closest("[data-new-company]")) { openPop(); showForm(true); }
      if (e.target.closest && e.target.closest("[data-refresh]")) refresh();
    });
  }

  /* ---------- Toasts ---------- */
  function toast(message, type) {
    var box = $("toasts");
    if (!box) return;
    var t = document.createElement("div");
    t.className = "toast glass toast--" + (type === "error" ? "error" : "ok");
    if (type === "error") t.setAttribute("role", "alert");
    t.innerHTML = '<span class="toast__dot" aria-hidden="true"></span><span class="toast__text"></span>';
    t.lastChild.textContent = String(message || "");
    box.appendChild(t);
    while (box.children.length > 3) box.removeChild(box.firstChild);
    var timer = 0, left = type === "error" ? 6000 : 4000, started = 0;
    function arm() { started = Date.now(); timer = setTimeout(dismiss, left); }
    function dismiss() {
      t.classList.add("is-leaving");
      setTimeout(function () { t.remove(); }, reduce.matches ? 0 : 200);
    }
    t.addEventListener("pointerenter", function () { clearTimeout(timer); left -= Date.now() - started; });
    t.addEventListener("pointerleave", arm);
    arm();
  }

  /* ---------- Account view (owned by the shell) ---------- */
  views.account.render = function (container) {
    var u = state.user || {};
    var rows = state.companies.map(function (c) {
      var current = c.company_id === state.companyId;
      return '<li class="acct__co' + (current ? " is-current" : "") + '">' +
        '<span class="acct__co-name">' + esc(c.name) + "</span>" +
        '<span class="acct__co-role">' + esc(roleLabel(c.role)) + "</span>" +
        (current ? '<span class="acct__co-tag">Active</span>'
          : '<button type="button" class="btn btn--quiet btn--sm acct__switch" data-company-id="' + c.company_id + '">Switch</button>') +
        "</li>";
    }).join("");
    container.innerHTML =
      '<div class="acct">' +
        '<section class="acct__card glass" aria-labelledby="acct-who">' +
          '<h2 id="acct-who" class="acct__name">' + esc(u.full_name || u.email || "Your account") + "</h2>" +
          '<p class="acct__email">' + (u.full_name ? esc(u.email) : "") + "</p>" +
          (u.is_demo ? '<p class="acct__badge">Demo account</p>' +
            '<p class="acct__note">This is the shared demo login. Anyone with it can see and change this data.</p>' : "") +
          '<button type="button" class="btn btn--ghost acct__logout" data-logout>Log out</button>' +
        "</section>" +
        '<section class="acct__card" aria-labelledby="acct-cos">' +
          '<h2 id="acct-cos" class="acct__h">Companies</h2>' +
          (rows ? '<ul class="acct__list">' + rows + "</ul>"
            : '<p class="acct__note">You do not belong to a company yet.</p>') +
          '<button type="button" class="btn btn--quiet acct__new" data-new-company>New company</button>' +
        "</section>" +
      "</div>";

    function onClick(e) {
      var sw = e.target.closest(".acct__switch");
      if (sw) { setCompany(Number(sw.dataset.companyId)); toast("Switched to " + activeCompany().name + ".", "ok"); return; }
      var out = e.target.closest("[data-logout]");
      if (out) {
        out.disabled = true;
        out.textContent = "Logging out…";
        fetch("/api/auth/logout", { method: "POST", credentials: "same-origin" })
          .then(function () { location.replace("/"); }, function () {
            out.disabled = false;
            out.textContent = "Log out";
            toast("Logging out did not work. Check your connection, then try again.", "error");
          });
      }
    }
    container.addEventListener("click", onClick);
    return function () { container.removeEventListener("click", onClick); };
  };

  /* ---------- Keyboard: number keys pick a view ---------- */
  function typing(el) {
    return el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
  }
  document.addEventListener("keydown", function (e) {
    if (!ready || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
    if (typing(e.target) || document.querySelector("dialog[open]")) return;
    try { if (document.querySelector(":popover-open")) return; } catch (err) { /* no popover support */ }
    if (!/^[1-9]$/.test(e.key)) return;
    var list = ordered();
    var v = list[Number(e.key) - 1];
    if (!v) return;
    e.preventDefault();
    pendingSource = "number";
    go(v.id);
  });

  /* ---------- Session ---------- */
  function loadSession() {
    return api.get("/auth/me").then(function (me) {
      state.user = me.user;
      state.companies = me.companies || [];
      var stored = null;
      try { stored = Number(localStorage.getItem(COMPANY_KEY)); } catch (e) {}
      var ids = state.companies.map(function (c) { return c.company_id; });
      var keep = ids.indexOf(state.companyId) >= 0 ? state.companyId : (ids.indexOf(stored) >= 0 ? stored : (ids[0] || null));
      state.companyId = keep;
      paintChip();
    });
  }

  function boot() {
    body = $("view-body");
    titleEl = $("view-title");
    companyLine = $("view-company");
    wireSwitcher();
    if (window.MutationObserver) new MutationObserver(queueHead).observe(body, { childList: true, subtree: true });

    // Optional signal for view scripts that wait for the shell
    document.dispatchEvent(new CustomEvent("orbix:app-ready"));

    if (window.OrbixWheel) {
      wheel = window.OrbixWheel.create($("wheel"), {
        items: wheelItems(),
        onPick: function (i, source) {
          var v = ordered()[i];
          if (!v) return;
          pendingSource = source;
          go(v.id);
        }
      });
      window.addEventListener("pagehide", function (event) {
        // BFCache retains the scene; a full navigation releases its GPU assets.
        if (!event.persisted && wheel && wheel.destroy) { wheel.destroy(); wheel = null; }
      });
    }

    document.addEventListener("orbix:vt-start", function () { venomBusy = true; });
    document.addEventListener("orbix:vt-end", function () { venomBusy = false; });

    loadSession().then(function () {
      ready = true;
      var id = routeFromHash();
      if (!id) { id = "overview"; history.replaceState(null, "", "#/overview"); }
      show(id, "init");
    }).catch(function (err) {
      body.innerHTML = stateBlock("state--error", "Orbix could not load", err.message,
        '<button type="button" class="btn btn--primary" id="boot-retry">Try again</button>');
      body.setAttribute("aria-busy", "false");
      $("boot-retry").addEventListener("click", function () { location.reload(); });
    });
  }

  window.OrbixApp = Object.assign(window.OrbixApp || {}, {
    registerView: registerView,
    go: function (id) { pendingSource = "go"; go(id); },
    refresh: refresh,
    toast: toast,
    money: money,
    esc: esc,
    fmtDate: fmtDate,
    api: api
  });

  // Deferred scripts run before DOMContentLoaded: wait for it, so wheel.js and
  // the view scripts (loaded after this file) have registered first
  var booted = false;
  function bootOnce() { if (!booted) { booted = true; boot(); } }
  if (document.readyState === "complete") bootOnce();
  else {
    document.addEventListener("DOMContentLoaded", bootOnce);
    window.addEventListener("load", bootOnce);
  }
})();
