/* ==========================================================================
   Orbix login dialog: window.Orbix.openAuth()

   Logs in against the backend: POST /api/auth/login sets an httpOnly session
   cookie, GET /api/auth/me tells us who is logged in. Any [data-open-auth]
   element opens the dialog. When a session already exists, the nav "Log in"
   button becomes "Open app".
   ========================================================================== */
(function () {
  "use strict";

  var APP_URL = "/app/";
  var DEMO_EMAIL = "demo@orbix.app";     // public demo account, by design
  var DEMO_PASSWORD = "orbix2026";

  var dialog = null;
  var lastFocus = null;
  var loggedIn = false;

  var FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])';

  // Turn an error response body into one readable sentence.
  function errorText(status, body) {
    var d = body && body.detail;
    if (typeof d === "string" && d) return d;
    if (Array.isArray(d) && d.length) {            // FastAPI validation errors
      return d.map(function (x) { return x && x.msg; }).filter(Boolean).join(". ") || "Check your email and password.";
    }
    if (status === 401) return "That email and password do not match. Check them and try again.";
    if (status === 429) return "Too many attempts. Wait a minute, then try again.";
    return "Orbix could not log you in (error " + status + "). Try again in a moment.";
  }

  function build() {
    dialog = document.createElement("dialog");
    dialog.className = "auth-dialog";
    dialog.setAttribute("aria-labelledby", "auth-title");
    dialog.setAttribute("aria-describedby", "auth-lead");
    dialog.innerHTML =
      '<div class="auth-panel glass">' +
        '<button type="button" class="auth-close" data-auth-close aria-label="Close login">' +
          '<svg viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M3 3l10 10M13 3L3 13" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>' +
        "</button>" +
        '<h2 class="auth-panel__title" id="auth-title">Log in to Orbix</h2>' +
        '<p class="auth-panel__lead" id="auth-lead">See what is due, what is overdue, and what you paid.</p>' +
        '<form class="auth-form" novalidate>' +
          '<div class="field">' +
            '<label for="auth-email">Email</label>' +
            '<input id="auth-email" name="email" type="email" autocomplete="username" inputmode="email" required spellcheck="false" aria-describedby="auth-error">' +
          "</div>" +
          '<div class="field">' +
            '<label for="auth-password">Password</label>' +
            '<input id="auth-password" name="password" type="password" autocomplete="current-password" required aria-describedby="auth-error">' +
          "</div>" +
          '<p class="auth-error" id="auth-error" role="alert" aria-live="assertive"></p>' +
          '<button type="submit" class="btn btn--primary">Log in</button>' +
          '<button type="button" class="btn btn--ghost" data-auth-demo>Try the demo</button>' +
        "</form>" +
        '<p class="auth-note">The demo account is public and holds sample data only.</p>' +
      "</div>";
    document.body.appendChild(dialog);

    var form = dialog.querySelector("form");
    var email = dialog.querySelector("#auth-email");
    var password = dialog.querySelector("#auth-password");
    var error = dialog.querySelector("#auth-error");
    var panel = dialog.querySelector(".auth-panel");
    var submit = form.querySelector('[type="submit"]');
    var demo = form.querySelector("[data-auth-demo]");
    var pending = false;

    function setPending(on, label) {
      pending = on;
      submit.disabled = on;
      demo.disabled = on;
      form.setAttribute("aria-busy", String(on));
      submit.textContent = label || "Log in";
    }

    function login() {
      var em = email.value.trim();
      var pw = password.value;
      email.removeAttribute("aria-invalid");
      password.removeAttribute("aria-invalid");
      error.textContent = "";

      if (!em || !pw) {
        showError(!em ? email : password, "Enter your email and password to log in.");
        return;
      }

      setPending(true, "Logging in…");
      fetch("/api/auth/login", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json", "Accept": "application/json" },
        body: JSON.stringify({ email: em, password: pw })
      }).then(function (res) {
        if (res.ok) {
          setPending(true, "Opening Orbix…");
          window.location.assign(APP_URL);
          return;
        }
        return res.json().catch(function () { return null; }).then(function (body) {
          setPending(false);
          showError(res.status === 401 ? password : email, errorText(res.status, body));
        });
      }).catch(function () {
        setPending(false);
        showError(email, "Could not reach the Orbix server. Check that it is running, then try again.");
      });
    }

    form.addEventListener("submit", function (e) {
      e.preventDefault();
      if (!pending) login();
    });

    // Fill the public demo account and log in with it
    demo.addEventListener("click", function () {
      if (pending) return;
      email.value = DEMO_EMAIL;
      password.value = DEMO_PASSWORD;
      login();
    });

    function showError(field, msg) {
      error.textContent = msg;
      field.setAttribute("aria-invalid", "true");
      field.focus();
      panel.classList.remove("is-shaking");
      void panel.offsetWidth;            // restart the shake
      panel.classList.add("is-shaking");
    }

    // ESC: animate out instead of the instant native close
    dialog.addEventListener("cancel", function (e) { e.preventDefault(); close(); });

    // Backdrop click: the dialog element itself is only hit outside the panel
    dialog.addEventListener("click", function (e) {
      if (e.target === dialog) close();
    });
    dialog.addEventListener("click", function (e) {
      if (e.target.closest && e.target.closest("[data-auth-close]")) close();
    });

    // Focus trap: Tab and Shift+Tab cycle inside the panel
    dialog.addEventListener("keydown", function (e) {
      if (e.key !== "Tab") return;
      var items = Array.prototype.filter.call(dialog.querySelectorAll(FOCUSABLE), function (el) {
        return el.offsetParent !== null || el === document.activeElement;
      });
      if (!items.length) return;
      var first = items[0], last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    });
  }

  function openAuth() {
    // Already logged in: no need for the dialog
    if (loggedIn) { window.location.assign(APP_URL); return; }
    if (!dialog) build();
    if (dialog.open) return;
    lastFocus = document.activeElement;
    dialog.classList.remove("is-closing");
    var error = dialog.querySelector("#auth-error");
    error.textContent = "";
    if (typeof dialog.showModal === "function") dialog.showModal();
    else dialog.setAttribute("open", "");
    dialog.querySelector("#auth-email").focus();
  }

  function close() {
    if (!dialog || !dialog.open || dialog.classList.contains("is-closing")) return;
    var reduce = window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches;
    var done = function () {
      dialog.classList.remove("is-closing");
      if (typeof dialog.close === "function") dialog.close();
      else dialog.removeAttribute("open");
      if (lastFocus && lastFocus.focus) lastFocus.focus();
    };
    if (reduce) { done(); return; }
    dialog.classList.add("is-closing");
    setTimeout(done, 180);   // matches the exit animation in glass.css
  }

  // Existing session: swap the nav "Log in" button for an "Open app" link
  function checkSession() {
    fetch("/api/auth/me", { credentials: "same-origin", headers: { "Accept": "application/json" } })
      .then(function (res) {
        if (!res.ok) return;
        loggedIn = true;
        var navBtn = document.querySelector(".site-nav [data-open-auth]");
        if (!navBtn) return;
        var link = document.createElement("a");
        link.className = navBtn.className;
        link.href = APP_URL;
        link.textContent = "Open app";
        navBtn.replaceWith(link);
      })
      .catch(function () { /* server unreachable: keep "Log in" */ });
  }

  // One delegated listener, so buttons added later by other scripts work too
  document.addEventListener("click", function (e) {
    var trigger = e.target.closest && e.target.closest("[data-open-auth]");
    if (!trigger) return;
    e.preventDefault();
    openAuth();
  });

  window.Orbix = Object.assign(window.Orbix || {}, { openAuth: openAuth });

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", checkSession);
  else checkSession();
})();
