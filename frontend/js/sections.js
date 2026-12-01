/* Orbix landing page: section content, scroll reveal, "How it works" rail.
   Injects markup into the empty #problem, #how, #features, #pilot, #cta
   sections and #footer from index.html. The live demo and spend charts are
   mounted by js/demo.js into #try and #insights. Colours: tokens only. */
(function () {
  "use strict";

  var reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
  var paused = false; // true while the theme view transition runs

  // ---------- Markup ----------

  var problem = `
    <div class="sx-wrap sx-problem">
      <h2 id="problem-title" class="sx-h2" data-reveal>Invoices pile up. Due dates slip.</h2>
      <div class="sx-problem__grid">
        <div class="sx-problem__lead" data-reveal>
          <p class="sx-lead">Supplier invoices arrive every week. They land in an inbox, on paper, or in a spreadsheet someone updates when there is time.</p>
          <p>Nothing warns you before a date passes. You find out when the reminder, or the late fee, shows up.</p>
        </div>
        <div class="sx-problem__orb" aria-hidden="true"><span data-story-anchor="problem"></span></div>
        <div class="sx-problem__list" data-reveal>
          <h3 class="sx-h3">Where it goes wrong</h3>
          <ul class="sx-plain">
            <li>A due date is missed because nobody saw it coming.</li>
            <li>A late fee arrives with the next invoice.</li>
            <li>Each location keeps its own spreadsheet, and they disagree.</li>
            <li>Nobody can say what last month cost, per supplier.</li>
          </ul>
        </div>
      </div>
    </div>`;

  var steps = [
    ["Add an invoice",
     "Supplier, location, category, amount and issue date. That is the whole form."],
    ["Orbix sets the due date",
     "Leave the due date empty. Orbix fills it from the supplier's payment terms, whether that is 7, 14 or 30 days."],
    ["Get warned before it is late",
     "Invoices due within two days move to Due soon. Once the date passes they show as Overdue, worked out every day, never typed by hand."],
    ["Mark paid, see where money goes",
     "Marking an invoice paid records the payment in the same step. Spend adds up by supplier, category and month."]
  ];

  var how = `
    <div class="sx-wrap sx-how">
      <div class="sx-how__intro" data-reveal>
        <h2 id="how-title" class="sx-h2">Four steps from invoice to paid</h2>
        <p class="sx-lead">You enter what is on the paper. Orbix does the date math and keeps watch.</p>
      </div>
      <div class="sx-steps-wrap">
        <div class="sx-rail" aria-hidden="true"><span class="sx-rail__fill"></span></div>
        <ol class="sx-steps">
          ${steps.map(function (s, i) {
            return `
          <li class="sx-step">
            <span class="sx-step__orb" aria-hidden="true"><span data-story-anchor="how-${i + 1}"></span></span>
            <div class="sx-step__body" data-reveal>
              <h3 class="sx-h3">${s[0]}</h3>
              <p>${s[1]}</p>
            </div>
          </li>`;
          }).join("")}
        </ol>
      </div>
    </div>`;

  // Bento: tile "o" sits in the centre of the grid and holds the orb anchor.
  var features = `
    <div class="sx-wrap sx-features">
      <div class="sx-features__intro" data-reveal>
        <h2 id="features-title" class="sx-h2">One ledger for every location</h2>
        <p class="sx-lead">Built for small companies that buy from many suppliers and cannot afford to miss a date.</p>
      </div>
      <div class="sx-bento">
        <article class="sx-tile sx-tile--a" data-reveal>
          <h3 class="sx-h3">Every company, one login</h3>
          <p>Run more than one company side by side. Suppliers, invoices and reports never mix.</p>
          <div class="sx-tile__ui" aria-hidden="true">
            <span class="sx-chip is-on">Company one</span><span class="sx-chip">Company two</span>
          </div>
        </article>
        <article class="sx-tile sx-tile--b" data-reveal>
          <h3 class="sx-h3">Each location tagged</h3>
          <p>Every invoice belongs to the location that ordered it.</p>
          <div class="sx-tile__ui" aria-hidden="true"><span class="sx-chip is-on">Riverside</span><span class="sx-chip">Hillcrest</span></div>
        </article>
        <article class="sx-tile sx-tile--c" data-reveal>
          <h3 class="sx-h3">Your own categories</h3>
          <p>Named the way your team already talks.</p>
          <div class="sx-tile__ui" aria-hidden="true">
            <span class="sx-chip">Food</span><span class="sx-chip">Packaging</span><span class="sx-chip">Utilities</span><span class="sx-chip">Beverages</span>
          </div>
        </article>
        <article class="sx-tile sx-tile--o">
          <span class="sx-tile__orb" aria-hidden="true"><span data-story-anchor="features"></span></span>
          <h3 class="sx-h3" data-reveal>One source of truth</h3>
          <p data-reveal>One database replaces the spreadsheet each person used to keep.</p>
        </article>
        <article class="sx-tile sx-tile--d" data-reveal>
          <h3 class="sx-h3">Due soon and overdue</h3>
          <p>Two lists answer the morning question: what do we pay today?</p>
          <ul class="sx-states" aria-label="Invoice states">
            <li><span class="sx-dot is-soon" aria-hidden="true"></span><strong>Due soon</strong> due within 2 days</li>
            <li><span class="sx-dot is-over" aria-hidden="true"></span><strong>Overdue</strong> unpaid after the due date</li>
            <li><span class="sx-dot" aria-hidden="true"></span><strong>Upcoming</strong> everything else</li>
          </ul>
          <p class="sx-note">Overdue is worked out from today's date every time, never typed in.</p>
        </article>
        <article class="sx-tile sx-tile--e" data-reveal>
          <h3 class="sx-h3">Spend, three ways</h3>
          <p>By supplier, by category and month over month, with the change from the month before.</p>
          <p class="sx-tile__links"><a href="#try">Try the demo</a><a href="#insights">See the spend charts</a></p>
        </article>
      </div>
      <div id="try" class="sx-slot"></div>
      <div id="insights" class="sx-slot"></div>
    </div>`;

  var pilot = `
    <div class="sx-wrap sx-pilot">
      <div class="sx-pilot__head">
        <span class="sx-pilot__orb" aria-hidden="true"><span data-story-anchor="pilot"></span></span>
        <h2 id="pilot-title" class="sx-h2" data-reveal>Built around real workflows</h2>
      </div>
      <div class="sx-pilot__panel" data-reveal>
        <p class="sx-lead">Picture Northwind Bakery, an invented business we use as an illustrative example: two locations and a steady stream of supplier invoices, on paper and by email.</p>
        <dl class="sx-facts">
          <div><dt>Example</dt><dd>Northwind Bakery (fictional)</dd></div>
          <div><dt>Locations</dt><dd>Two, Riverside and Hillcrest</dd></div>
          <div><dt>Stage</dt><dd>Working prototype</dd></div>
          <div><dt>Results</dt><dd>None claimed</dd></div>
        </dl>
        <p class="sx-note">Northwind Bakery is not a real company. It stands for the kind of week Orbix is built for: many suppliers, different payment terms, one person keeping track. No savings are promised.</p>
      </div>
    </div>`;

  var cta = `
    <div class="sx-wrap">
      <div class="sx-cta">
        <h2 id="cta-title" class="sx-cta__title" data-reveal>See what is due this week</h2>
        <p class="sx-cta__lead" data-reveal>Log in and Orbix shows what to pay, what is late, and where the money went.</p>
        <button type="button" class="sx-cta__button" data-story-anchor="cta" data-open-auth><span class="sx-cta__pill">Log in to Orbix</span></button>
        <p class="sx-cta__note" data-reveal>A course project prototype, running on a local server.</p>
      </div>
    </div>`;

  var footer = `
    <div class="sx-wrap sx-footer">
      <p class="sx-footer__name">Orbix</p>
      <div class="sx-footer__row">
        <div class="sx-footer__about">
          <p>Invoice and payment tracking for small businesses.</p>
          <p class="sx-note">Course project prototype. Not a commercial service.</p>
        </div>
        <nav class="sx-footer__nav" aria-label="Footer">
          <ul class="sx-plain">
            <li><a href="#problem">The problem</a></li>
            <li><a href="#how">How it works</a></li>
            <li><a href="#features">Features</a></li>
            <li><a href="#try">Demo</a></li>
            <li><a href="#pilot">Example</a></li>
            <li><a href="#cta">Log in</a></li>
          </ul>
        </nav>
      </div>
    </div>`;

  // ---------- Injection ----------

  function fill(id, html, labelId) {
    var el = document.getElementById(id);
    if (!el) return;
    el.innerHTML = html;
    el.classList.add(id === "footer" ? "sx-footer-root" : "sx-section");
    if (labelId) el.setAttribute("aria-labelledby", labelId);
  }

  // Scroll reveal: content is visible by default; hidden only once JS runs.
  function reveal() {
    if (!("IntersectionObserver" in window)) return;
    var items = document.querySelectorAll(".sx-section [data-reveal]");
    items.forEach(function (el) {
      var sibs = Array.prototype.filter.call(el.parentElement.children, function (c) {
        return c.hasAttribute("data-reveal");
      });
      el.style.setProperty("--i", String(Math.min(sibs.indexOf(el), 5)));
    });
    document.documentElement.classList.add("sx-js");
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (entry.isIntersecting) {
          entry.target.classList.add("is-in");
          io.unobserve(entry.target);
        }
      });
    }, { rootMargin: "0px 0px -10% 0px", threshold: 0.12 });
    items.forEach(function (el) { io.observe(el); });
  }

  // "How it works" rail: fills as the reading line passes each step.
  // Layout is read on resize only; scroll does one rect read, then writes.
  function rail() {
    var wrap = document.querySelector(".sx-steps-wrap");
    if (!wrap) return;
    var railEl = wrap.querySelector(".sx-rail");
    var fillEl = wrap.querySelector(".sx-rail__fill");
    var items = Array.prototype.slice.call(wrap.querySelectorAll(".sx-step"));
    var half = 32, length = 0, stops = [], ticking = false, last = -1;

    function measure() {
      stops = items.map(function (li) { return li.offsetTop; });
      length = Math.max(0, stops[stops.length - 1] - stops[0]);
      railEl.style.top = stops[0] + half + "px";
      railEl.style.height = length + "px";
      update();
    }
    function update() {
      ticking = false;
      if (paused) return;
      var top = wrap.getBoundingClientRect().top + stops[0] + half;
      var line = window.innerHeight * 0.55;
      var p = length ? Math.min(1, Math.max(0, (line - top) / length)) : 0;
      if (Math.abs(p - last) < 0.001) return;
      last = p;
      fillEl.style.transform = "scaleY(" + p.toFixed(4) + ")";
      var reached = p * length + stops[0] + 1;
      items.forEach(function (li, i) { li.classList.toggle("is-active", stops[i] <= reached); });
    }
    function onScroll() {
      if (!ticking) { ticking = true; requestAnimationFrame(update); }
    }
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", measure, { passive: true });
    if (window.ResizeObserver) new ResizeObserver(measure).observe(wrap);
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(measure);
    measure();
  }

  // index.html should link demo.css/js; load them if it does not.
  function ensureDemoAssets() {
    if (!document.querySelector('link[href$="demo.css"]')) {
      var l = document.createElement("link");
      l.rel = "stylesheet";
      l.href = "/css/demo.css";
      document.head.appendChild(l);
    }
    if (!document.querySelector('script[src$="demo.js"]')) {
      var s = document.createElement("script");
      s.src = "/js/demo.js";
      document.head.appendChild(s);
    }
  }

  function init() {
    fill("problem", problem, "problem-title");
    fill("how", how, "how-title");
    fill("features", features, "features-title");
    fill("pilot", pilot, "pilot-title");
    fill("cta", cta, "cta-title");
    fill("footer", footer, null);

    reveal();
    rail();
    ensureDemoAssets();

    // Tell other scripts (demo, story orb) that the containers now exist.
    document.dispatchEvent(new CustomEvent("orbix:sections-ready"));
  }

  document.addEventListener("orbix:vt-start", function () { paused = true; });
  document.addEventListener("orbix:vt-end", function () { paused = false; window.dispatchEvent(new Event("scroll")); });
  reduced.addEventListener && reduced.addEventListener("change", function () { window.dispatchEvent(new Event("scroll")); });

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
