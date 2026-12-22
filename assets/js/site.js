/* MyFy Premier — mobile menu toggle (no external calls) */
(function () {
  var btn = document.querySelector('.hamburger');
  var overlay = document.getElementById('mobile-overlay');
  if (!btn || !overlay) return;

  // Background regions to hide from assistive tech while the modal menu is open.
  // The <header> is deliberately NOT included: it holds the hamburger, which is
  // the menu's close control and must stay operable. main + footer are the
  // background content a screen reader should not be able to wander into.
  var background = [document.getElementById('main-content'), document.querySelector('.site-footer')];

  function focusable() {
    return overlay.querySelectorAll('a, button');
  }

  // aria-modal="true" on the overlay claims dialog behavior, so focus has to
  // actually move into it (and stay trapped there) to match — otherwise a
  // keyboard/screen-reader user can tab into page content hidden behind it.
  function set(open) {
    overlay.classList.toggle('open', open);
    btn.classList.toggle('open', open);
    document.body.classList.toggle('menu-open', open);
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    background.forEach(function (el) {
      if (!el) return;
      if (open) { el.setAttribute('inert', ''); el.setAttribute('aria-hidden', 'true'); }
      else { el.removeAttribute('inert'); el.removeAttribute('aria-hidden'); }
    });
    if (open) {
      var items = focusable();
      if (items.length) items[0].focus();
    } else {
      btn.focus();
    }
  }

  btn.addEventListener('click', function () { set(!overlay.classList.contains('open')); });

  // If the viewport grows past the mobile breakpoint while the overlay is open,
  // CSS hides the hamburger (the only visible control), which would strand the
  // menu open over the desktop layout with scroll still locked. Force-close it.
  window.matchMedia('(min-width: 751px)').addEventListener('change', function (e) {
    if (e.matches && overlay.classList.contains('open')) set(false);
  });
  overlay.querySelectorAll('a').forEach(function (a) {
    a.addEventListener('click', function () { set(false); });
  });
  document.addEventListener('keydown', function (e) {
    if (!overlay.classList.contains('open')) return;
    if (e.key === 'Escape') { set(false); return; }
    if (e.key === 'Tab') {
      var items = focusable();
      if (!items.length) return;
      var first = items[0];
      var last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  });
})();

/* Respect the OS-level "reduce motion" preference (WCAG 2.2.2 Pause, Stop, Hide):
   the home page's hero video autoplays/loops purely for decoration, so users who've
   asked their system for less motion get the static poster frame instead. */
(function () {
  var heroVideo = document.querySelector('video.hero-media');
  if (!heroVideo) return;
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    heroVideo.pause();
    heroVideo.removeAttribute('autoplay');
    heroVideo.removeAttribute('loop');
  }
})();

/* Contact form phone field.
   For a +1 number (the default, and the only kind with JS off) it is kept to
   exactly 10 digits: non-digits are dropped, the 11th digit is refused, and the
   number formats itself as (502) 498-4212. The input's pattern attribute is the
   guard that still works with JS off. For any other country code the field
   takes 4 to 14 digits and is left as typed.
   Reformatting is skipped when the caret is mid-string, since rewriting the value
   there would fling the cursor to the end while someone is correcting a typo. */
(function () {
  var phone = document.getElementById('f-phone');
  if (!phone) return;
  var field = phone.closest ? phone.closest('.phone-field') : null;
  var code = field && field.querySelector('input[name="Country Code"]');
  var US = { pattern: phone.getAttribute('pattern'), title: phone.title, maxLength: phone.maxLength };

  function isNanp() { return !code || code.value === '+1'; }

  function format(digits) {
    if (digits.length <= 3) return digits;
    if (digits.length <= 6) return '(' + digits.slice(0, 3) + ') ' + digits.slice(3);
    return '(' + digits.slice(0, 3) + ') ' + digits.slice(3, 6) + '-' + digits.slice(6);
  }

  phone.addEventListener('input', function () {
    if (!isNanp()) return;
    var atEnd = phone.selectionStart === phone.value.length;
    var digits = phone.value.replace(/\D/g, '').slice(0, 10);
    if (!atEnd) return;
    phone.value = format(digits);
  });

  // A pasted "+1 502.498.4212" or "1-502-498-4212" should land as 10 digits, not fail
  // validation silently. Runs after the paste lands so we can read the merged value.
  phone.addEventListener('paste', function () {
    if (!isNanp()) return;
    setTimeout(function () {
      var digits = phone.value.replace(/\D/g, '');
      if (digits.length === 11 && digits.charAt(0) === '1') digits = digits.slice(1);
      phone.value = format(digits.slice(0, 10));
    }, 0);
  });

  /* The country-code list behind the flag button. The caret's direction is CSS,
     driven by the button's aria-expanded. The countries are fetched the first
     time the list is opened (assets/data/country-codes.json: [{ c, n, d }] =
     ISO code, name, dialling code), so the page does not carry them. */
  var button = field && field.querySelector('.phone-country');
  var panel = field && field.querySelector('.phone-countries');
  if (!button || !panel || !code || !window.fetch) return;

  var search = panel.querySelector('.phone-search');
  var list = panel.querySelector('ul');
  var flag = button.querySelector('.phone-flag');
  var countries = null;
  var selected = 'US';
  var active = -1;

  // "GB" -> the flag emoji, which is the two letters as regional indicators
  function emoji(iso) {
    return String.fromCodePoint(0x1F1E6 + iso.charCodeAt(0) - 65, 0x1F1E6 + iso.charCodeAt(1) - 65);
  }

  function options() { return list.querySelectorAll('li[role="option"]'); }

  function setActive(index) {
    var items = options();
    if (!items.length) { active = -1; return; }
    active = Math.max(0, Math.min(index, items.length - 1));
    for (var i = 0; i < items.length; i++) items[i].classList.toggle('is-active', i === active);
    items[active].scrollIntoView({ block: 'nearest' });
    search.setAttribute('aria-activedescendant', items[active].id);
  }

  function render() {
    var query = search.value.trim().toLowerCase();
    var digits = query.replace(/\D/g, '');
    list.textContent = '';
    search.removeAttribute('aria-activedescendant');
    if (!countries) { addNote('Loading…'); return; }
    var shown = 0;
    countries.forEach(function (country) {
      var match = !query || country.n.toLowerCase().indexOf(query) !== -1 || (digits && country.d.indexOf(digits) === 0);
      if (!match) return;
      var item = document.createElement('li');
      item.setAttribute('role', 'option');
      item.id = 'phone-country-' + country.c;
      item.setAttribute('aria-selected', country.c === selected ? 'true' : 'false');
      item.setAttribute('data-iso', country.c);
      var name = document.createElement('span');
      name.textContent = country.n;
      var dial = document.createElement('span');
      dial.textContent = '+' + country.d;
      item.appendChild(name);
      item.appendChild(dial);
      list.appendChild(item);
      shown++;
    });
    if (!shown) addNote('No match');
    else setActive(0);
  }

  function addNote(text) {
    var note = document.createElement('li');
    note.className = 'phone-empty';
    note.textContent = text;
    list.appendChild(note);
  }

  function choose(iso) {
    var country = null;
    (countries || []).forEach(function (c) { if (c.c === iso) country = c; });
    if (!country) return;
    selected = iso;
    code.value = '+' + country.d;
    button.setAttribute('aria-label', 'Country code: ' + country.n + ' +' + country.d);
    if (iso === 'US') flag.removeAttribute('data-flag');
    else flag.setAttribute('data-flag', emoji(iso));
    if (country.d === '1') {
      phone.setAttribute('pattern', US.pattern);
      phone.title = US.title;
      phone.maxLength = US.maxLength;
      phone.value = format(phone.value.replace(/\D/g, '').slice(0, 10));
    } else {
      phone.setAttribute('pattern', '[\\d\\s().\\-]{4,20}');
      phone.title = 'Enter the phone number without the +' + country.d + ' country code';
      phone.maxLength = 20;
    }
    close(true);
  }

  function open() {
    panel.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    search.value = '';
    render();
    search.focus();
    if (countries) return;
    fetch('assets/data/country-codes.json')
      .then(function (response) { if (!response.ok) throw new Error(); return response.json(); })
      .then(function (data) { countries = data; if (!panel.hidden) render(); })
      .catch(function () { list.textContent = ''; addNote('The list could not be loaded.'); });
  }

  function close(returnFocus) {
    if (panel.hidden) return;
    panel.hidden = true;
    button.setAttribute('aria-expanded', 'false');
    if (returnFocus) phone.focus();
  }

  // Same reason as for the list below: Safari does not focus a button that is
  // clicked, so focus would fall to <main>, the list would close on focusout,
  // and this click would then open it again.
  button.addEventListener('mousedown', function (event) { event.preventDefault(); });
  button.addEventListener('click', function () {
    if (panel.hidden) { open(); return; }
    close(false);
    button.focus();
  });

  search.addEventListener('input', render);
  search.addEventListener('keydown', function (event) {
    if (event.key === 'ArrowDown') { event.preventDefault(); setActive(active + 1); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); setActive(active - 1); }
    else if (event.key === 'Enter') {
      // never submit the form from the search box
      event.preventDefault();
      var items = options();
      if (items[active]) choose(items[active].getAttribute('data-iso'));
    }
  });

  // A press on the list must not take focus from the search box: the page's
  // <main> is focusable (the skip link's target), focus would land there, and
  // the list would close on focusout before the click that chooses a country.
  list.addEventListener('mousedown', function (event) { event.preventDefault(); });

  list.addEventListener('click', function (event) {
    var item = event.target.closest('li[role="option"]');
    if (item) choose(item.getAttribute('data-iso'));
  });

  field.addEventListener('keydown', function (event) {
    if (event.key === 'Escape' && !panel.hidden) { event.stopPropagation(); close(false); button.focus(); }
  });
  document.addEventListener('click', function (event) {
    if (!field.contains(event.target)) close(false);
  });
  field.addEventListener('focusout', function (event) {
    if (event.relatedTarget && !field.contains(event.relatedTarget)) close(false);
  });

  // After a sent message the form is reset: back to the United States
  var form = phone.form;
  if (form) form.addEventListener('reset', function () {
    selected = 'US';
    // a hidden input's value IS its default, so reset() alone leaves it as chosen
    code.value = '+1';
    flag.removeAttribute('data-flag');
    button.setAttribute('aria-label', 'Country code: United States +1');
    phone.setAttribute('pattern', US.pattern);
    phone.title = US.title;
    phone.maxLength = US.maxLength;
  });
})();

/* Contact form: submit in the background and show progress on the button.
   The form's own action/method still work with JS off (a plain POST to
   /v1/contact, which answers with a small page); this sends the same fields
   in the background and asks for JSON, so the visitor stays on the page.
   The button spins from the moment the request leaves until it settles -- success,
   a rejected submission, a network failure, or the timeout -- and is always restored
   in one place (finally), so no outcome can leave it spinning. */
(function () {
  var form = document.querySelector('.contact-form');
  if (!form || !window.fetch || !window.FormData) return;

  var button = form.querySelector('button[type="submit"]');
  var status = form.querySelector('.form-status');
  if (!button || !status) return;

  var endpoint = form.action;
  var TIMEOUT_MS = 20000;

  /* Where the message goes depends on how the page was built (scripts/build.js).
     With a data-token on the form, the action is the email service and the
     token tells it which form this is: who receives the message is the
     service's configuration and is not in the page. The service takes JSON
     with its own short field names. Without a token the form posts to this
     site's own /v1/contact, in the encoding the form itself uses with JS off. */
  var token = form.getAttribute('data-token');
  var SERVICE_FIELDS = {
    'First Name': 'fn', 'Last Name': 'ln', 'Country Code': 'cc',
    'Phone': 'ph', 'email': 'em', 'Message': 'msg', '_honey': '_hp'
  };

  function request() {
    var data = new FormData(form);
    if (!token) return { headers: { Accept: 'application/json' }, body: new URLSearchParams(data) };
    var fields = {};
    data.forEach(function (value, name) {
      if (SERVICE_FIELDS[name] && typeof value === 'string') fields[SERVICE_FIELDS[name]] = value;
    });
    return {
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: token, fields: fields })
    };
  }

  function setLoading(on) {
    button.classList.toggle('is-loading', on);
    button.disabled = on;
    if (on) button.setAttribute('aria-busy', 'true');
    else button.removeAttribute('aria-busy');
  }

  function showStatus(message, isError) {
    status.textContent = message;
    status.classList.toggle('is-error', !!isError);
    status.hidden = !message;
  }

  /* Field problems, shown under the field with the field outlined in red.
     A required field left empty is only reported when the form is submitted:
     visiting a field and leaving it blank says nothing. Content in the wrong
     format (an email address, a phone number) is reported on leaving the
     field as well, and a report goes away as soon as the field is right.
     noValidate hands the reporting to this script; with JS off the browser's
     own validation still applies. */
  form.noValidate = true;
  var MESSAGES = {
    'First Name': { missing: 'Enter a first name.' },
    'Last Name': { missing: 'Enter a last name.' },
    'Phone': { missing: 'Enter a phone number.', format: 'Enter a valid phone number.' },
    'email': { missing: 'Enter an email address.', format: 'Enter an email address like name@example.com.' },
    'Message': { missing: 'Enter a message.' }
  };
  var ICON = '<svg viewBox="0 0 20 20" width="20" height="20" fill="currentColor" aria-hidden="true"><path fill-rule="evenodd" d="M9.5 3a6.5 6.5 0 110 13 6.5 6.5 0 010-13zm0 1a5.5 5.5 0 100 11 5.5 5.5 0 000-11zM10 11v1H9v-1h1zm0-4v3H9V7h1z"/></svg>';
  var checked = Array.prototype.filter.call(form.elements, function (el) { return MESSAGES[el.name]; });

  // '' when the field is fine; `submitting` decides whether empty is a problem
  function problemWith(input, submitting) {
    var text = MESSAGES[input.name];
    if (!input.value.trim()) return submitting && input.required ? text.missing : '';
    return input.checkValidity() ? '' : (text.format || text.missing);
  }

  function report(input, message) {
    var field = input.closest('.field');
    var note = field.querySelector('.field-error');
    if (!message) {
      field.classList.remove('is-invalid');
      input.removeAttribute('aria-invalid');
      input.removeAttribute('aria-describedby');
      if (note) note.remove();
      return;
    }
    if (!note) {
      note = document.createElement('p');
      note.className = 'field-error';
      note.id = input.id + '-error';
      field.appendChild(note);
    }
    note.innerHTML = ICON;
    note.appendChild(document.createTextNode(message));
    field.classList.add('is-invalid');
    input.setAttribute('aria-invalid', 'true');
    input.setAttribute('aria-describedby', note.id);
  }

  /* Pressing the submit button takes focus out of the field being typed in. A
     report added at that moment moves the button down between the press and
     the release, and the click is lost. The submit reports every field
     anyway, so a blur caused by pressing the button reports nothing. */
  var pressingSubmit = false;
  button.addEventListener('pointerdown', function () {
    pressingSubmit = true;
    setTimeout(function () { pressingSubmit = false; }, 600);
  });

  checked.forEach(function (input) {
    input.addEventListener('blur', function () {
      if (pressingSubmit) return;
      // empty on leaving is never reported; an earlier "required" report stays
      // until something is typed
      if (input.value.trim()) report(input, problemWith(input, false));
    });
    input.addEventListener('input', function () {
      if (input.getAttribute('aria-invalid') && !problemWith(input, false)) report(input, '');
    });
  });
  form.addEventListener('reset', function () {
    checked.forEach(function (input) { report(input, ''); });
  });

  form.addEventListener('submit', function (event) {
    event.preventDefault();
    if (button.disabled) return; // a request is already in flight

    var firstBad = null;
    checked.forEach(function (input) {
      var message = problemWith(input, true);
      report(input, message);
      if (message && !firstBad) firstBad = input;
    });
    if (firstBad) {
      firstBad.focus();
      return;
    }

    showStatus('');
    setLoading(true);

    var controller = window.AbortController ? new AbortController() : null;
    var timer = setTimeout(function () { if (controller) controller.abort(); }, TIMEOUT_MS);

    var message = request();
    fetch(endpoint, {
      method: 'POST',
      headers: message.headers,
      body: message.body,
      signal: controller ? controller.signal : undefined
    })
      .then(function (response) {
        return response.json().then(function (data) {
          // 200 only once the email has been handed to SendGrid
          if (!response.ok || data.success !== true) throw new Error('rejected');
        });
      })
      .then(function () {
        form.reset();
        showStatus('Thank you. A Premier specialist will be in touch shortly.');
      })
      .catch(function () {
        // What was typed is left in place so the visitor can simply try again.
        showStatus('We couldn\u2019t send your message. Please try again, or call 502-498-4212 ext 1000.', true);
      })
      .finally(function () {
        clearTimeout(timer);
        setLoading(false);
      });
  });
})();

/* Payment calculator (yacht and RV program pages).
   Illustration only. This computes an ordinary amortised payment from numbers
   the visitor types; it is not an offer, an application, or a decision, and
   nothing here touches the network or records what was entered. The compliance
   wording lives next to the result in the markup, not in here. */
(function () {
  var calc = document.querySelector('[data-calc]');
  if (!calc) return;

  var amount = calc.querySelector('[data-calc-amount]');
  var down = calc.querySelector('[data-calc-down]');
  var term = calc.querySelector('[data-calc-term]');
  var rate = calc.querySelector('[data-calc-rate]');
  var output = calc.querySelector('[data-calc-output]');
  var error = calc.querySelector('[data-calc-error]');
  if (!amount || !term || !rate || !output) return;

  var money = new Intl.NumberFormat('en-US', {
    style: 'currency', currency: 'USD',
    minimumFractionDigits: 2, maximumFractionDigits: 2
  });

  function num(el) {
    if (!el) return 0;
    // People paste "250,000" and "$250,000"; strip anything that is not part of a number.
    var v = parseFloat(String(el.value).replace(/[^0-9.]/g, ''));
    return isFinite(v) ? v : 0;
  }

  function render() {
    var principal = num(amount) - num(down);
    var months = parseInt(term.value, 10);
    var apr = num(rate);

    if (!principal || principal <= 0 || !months) {
      output.textContent = '—';
      error.textContent = num(down) && num(down) >= num(amount)
        ? 'Your down payment is the whole purchase price, so there is nothing to finance.'
        : '';
      return;
    }
    if (!rate.value.trim()) {
      output.textContent = '—';
      error.textContent = 'Enter an APR to see an estimate.';
      return;
    }

    error.textContent = '';
    var r = apr / 100 / 12;
    // A 0% entry is legitimate arithmetic, and the standard formula divides by
    // zero there, so it gets the straight-line case.
    var payment = r === 0
      ? principal / months
      : principal * (r * Math.pow(1 + r, months)) / (Math.pow(1 + r, months) - 1);

    output.textContent = isFinite(payment) ? money.format(payment) : '—';
  }

  [amount, down, term, rate].forEach(function (el) {
    if (!el) return;
    el.addEventListener('input', render);
    el.addEventListener('change', render);
  });

  render();
})();

/* Scroll-reveal for the home page team cards.
   The hidden state is set in the inlined critical CSS, behind
   prefers-reduced-motion, so there is no flash before this runs and people who
   asked for less motion never get hidden content in the first place. If
   IntersectionObserver is unavailable, everything is revealed immediately
   rather than left invisible. */
(function () {
  var items = document.querySelectorAll('.reveal');
  if (!items.length) return;

  function showAll() {
    Array.prototype.forEach.call(items, function (el) { el.classList.add('is-in'); });
  }

  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches ||
      !('IntersectionObserver' in window)) {
    showAll();
    return;
  }

  // Visibility is not optional, the animation is. An observer always calls back
  // once shortly after observe() with the initial state, intersecting or not, so
  // that first callback is proof it works. If none arrives, intersections are not
  // being computed (a background tab at load, an embedded webview) and everything
  // is revealed rather than left permanently blank. The timer is NOT a
  // "reveal after 1.4s" rule: once the observer has proved itself it is cancelled,
  // so someone who scrolls down slowly still sees the cards animate in.
  var safety = setTimeout(showAll, 1400);

  var observer = new IntersectionObserver(function (entries) {
    clearTimeout(safety);
    entries.forEach(function (entry) {
      if (!entry.isIntersecting) return;
      // Stagger by position within the row so they arrive left to right.
      var i = parseInt(entry.target.getAttribute("data-reveal-index"), 10) || 0;
      entry.target.style.transitionDelay = (i * 110) + "ms";
      entry.target.classList.add("is-in");
      observer.unobserve(entry.target);
    });
  }, { threshold: 0.2, rootMargin: "0px 0px -8% 0px" });

  Array.prototype.forEach.call(items, function (el) { observer.observe(el); });
})();

/* ---------------------------------------------------------------------------
   FAQ accordion
   <details> toggles instantly: the browser flips the panel between rendered
   and not rendered, so there is nothing for CSS alone to transition. This
   intercepts the click, keeps the panel in the DOM for the length of the
   animation, and slides height, padding-bottom and opacity together.
   Progressive throughout: with JavaScript off, without the Web Animations
   API, or when the visitor has asked for reduced motion, the native instant
   toggle is left exactly as it is.
--------------------------------------------------------------------------- */
(function () {
  var items = document.querySelectorAll("details.faq-item");
  if (!items.length) return;
  if (typeof document.createElement("div").animate !== "function") return;
  if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

  var DURATION = 280;
  var EASING = "cubic-bezier(.4,0,.2,1)";

  Array.prototype.forEach.call(items, function (item) {
    var panel = item.querySelector(".faq-a");
    var summary = item.querySelector("summary");
    if (!panel || !summary) return;

    var running = null;

    /* Detaches any animation still in flight and drops every inline style this
       module sets, so the next measurement reads the values in site.css. */
    function reset() {
      if (running) {
        running.onfinish = null;
        running.cancel();
        running = null;
      }
      panel.style.overflow = "";
      panel.style.height = "";
      panel.style.paddingBottom = "";
      panel.style.opacity = "";
    }

    function slide(opening, fromHeight) {
      var shut = { height: "0px", paddingBottom: "0px", opacity: 0 };
      var full = {
        height: panel.offsetHeight + "px",
        paddingBottom: window.getComputedStyle(panel).paddingBottom,
        opacity: 1
      };
      var frames = opening ? [shut, full] : [full, shut];
      /* A re-click mid-slide carries on from where the panel actually is,
         rather than snapping to full height first. */
      if (fromHeight !== null) frames[0].height = fromHeight + "px";

      panel.style.overflow = "hidden";
      running = panel.animate(frames, { duration: DURATION, easing: EASING, fill: "forwards" });
      running.onfinish = function () {
        /* Hide first, then release the held end state, so a closing panel
           never flashes back to full height for a frame. */
        if (!opening) item.open = false;
        reset();
      };
    }

    summary.addEventListener("click", function (event) {
      event.preventDefault();
      var height = running ? panel.getBoundingClientRect().height : null;
      reset();
      if (item.open) {
        slide(false, height);   // the panel stays open until the slide finishes
      } else {
        item.open = true;       // it has to be rendered before it can be measured
        slide(true, height);
      }
    });
  });
})();
