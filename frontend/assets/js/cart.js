/* ============================================================
   Souqy — Cart drawer, cart page, checkout
   Data: GET /api/cart, PUT /api/cart, POST /api/orders
   (backend/src/server.js). Prices and stock always come from the
   server response, never from anything stored in the browser.
   ============================================================ */
(function () {
  'use strict';

  var UI = window.SouqyUI;
  var Api = window.SouqyAPI;
  var API = Api.API;
  var Auth = Api.Auth;
  var I = window.Icons;
  var $ = UI.$, $$ = UI.$$, esc = UI.esc, money = UI.money;

  var RESERVATION_MIN = 15; // backend default: RESERVATION_MINUTES=15 (backend/src/config.js)

  var state = { items: [], total: 0, status: 'idle', error: null, busy: false };
  var lastFocused = null;
  var pagePaint = null; // set by the cart page so changes repaint it in place

  function lineCount(items) {
    return (items || []).reduce(function (sum, line) { return sum + Number(line.qty || 0); }, 0);
  }

  /* ---------------- data ---------------- */
  function load() {
    if (!Auth.user) {
      state.items = [];
      state.total = 0;
      state.status = 'anonymous';
      return Promise.resolve(state);
    }
    state.status = state.items.length ? 'ready' : 'loading';
    paint();
    return API.cart().then(function (cart) {
      state.items = cart.items || [];
      state.total = Number(cart.total || 0);
      state.status = 'ready';
      state.error = null;
      paint();
      return state;
    }).catch(function (e) {
      state.status = 'error';
      state.error = e;
      paint();
      throw e;
    });
  }

  function lines() {
    return state.items.map(function (line) { return { productId: Number(line.id), qty: Number(line.qty) }; });
  }

  // Every change is written as the whole cart (PUT /api/cart), then re-read so
  // the totals on screen are the ones the server just computed.
  function write(nextLines, opts) {
    if (state.busy) { return Promise.resolve(); }
    state.busy = true;
    opts = opts || {};
    return API.saveCart(nextLines).then(function () {
      return load();
    }).then(function () {
      if (window.Souqy) { window.Souqy.refreshCartCount(); }
      if (opts.toast) { UI.toast({ title: opts.toast }); }
    }).catch(function (e) {
      UI.toast({ type: 'error', title: 'Could not update your cart', message: UI.errorText(e) });
      return load().catch(function () {});
    }).then(function () {
      state.busy = false;
      paint();
    });
  }

  function setQty(id, qty) {
    var next = lines().map(function (l) {
      if (l.productId !== Number(id)) { return l; }
      return { productId: l.productId, qty: Math.min(99, Math.max(1, qty)) };
    });
    // local echo so the stepper feels instant; the server reply replaces it
    state.items = state.items.map(function (line) {
      return Number(line.id) === Number(id) ? Object.assign({}, line, { qty: Math.min(99, Math.max(1, qty)) }) : line;
    });
    state.total = state.items.reduce(function (s, l) { return s + Number(l.price || 0) * Number(l.qty || 0); }, 0);
    paint();
    return write(next);
  }

  function remove(id) {
    var title = (state.items.filter(function (l) { return Number(l.id) === Number(id); })[0] || {}).title;
    var next = lines().filter(function (l) { return l.productId !== Number(id); });
    state.items = state.items.filter(function (l) { return Number(l.id) !== Number(id); });
    state.total = state.items.reduce(function (s, l) { return s + Number(l.price || 0) * Number(l.qty || 0); }, 0);
    paint();
    return write(next, { toast: title ? title + ' removed' : 'Item removed' });
  }

  function add(id, qty) {
    qty = Math.max(1, Number(qty) || 1);
    var existing = lines().filter(function (l) { return l.productId === Number(id); })[0];
    var next = existing
      ? lines().map(function (l) { return l.productId === Number(id) ? { productId: l.productId, qty: Math.min(99, l.qty + qty) } : l; })
      : lines().concat([{ productId: Number(id), qty: Math.min(99, qty) }]);
    return API.saveCart(next).then(function () {
      return load();
    }).then(function () {
      if (window.Souqy) { window.Souqy.refreshCartCount(); }
      var count = lineCount(state.items);
      UI.toast({ title: 'Added to cart', message: count + (count === 1 ? ' item' : ' items') + ' in your cart' });
    }).catch(function (e) {
      UI.toast({ type: 'error', title: 'Could not add to cart', message: UI.errorText(e) });
    });
  }

  /* ---------------- markup ---------------- */
  function mediaHtml(line, size) {
    return '<div class="cart-line__media"' + (size ? ' style="width:' + size + 'px;height:' + size + 'px"' : '') + '>' + UI.media(line) + '</div>';
  }

  function lineHtml(line, opts) {
    opts = opts || {};
    var out = !(line.stock > 0);
    var maxed = Number(line.qty) >= Math.min(99, Number(line.stock) || 0);
    return '<div class="cart-line" data-line="' + esc(line.id) + '">' +
      mediaHtml(line) +
      '<div class="cart-line__body">' +
        '<div class="t-2xs caps subtle">' + esc(line.merchant || 'Souqy') + '</div>' +
        '<a class="cart-line__title clamp-2" href="#/p/' + encodeURIComponent(line.id) + '">' + esc(line.title) + '</a>' +
        '<div class="t-2xs ' + (out ? '' : 'subtle') + '"' + (out ? ' style="color:var(--danger)"' : '') + '>' +
          (out ? 'Out of stock — remove it to continue' : money(line.price) + ' each') +
        '</div>' +
        '<div class="cart-line__foot">' +
          '<div class="qty qty--sm">' +
            '<button class="qty__btn" type="button" data-line-dec="' + esc(line.id) + '" aria-label="Decrease quantity of ' + esc(line.title) + '"' +
              (Number(line.qty) <= 1 ? ' disabled' : '') + '>' + I.svg('minus', { size: 14 }) + '</button>' +
            '<span class="qty__val" aria-live="polite">' + Number(line.qty) + '</span>' +
            '<button class="qty__btn" type="button" data-line-inc="' + esc(line.id) + '" aria-label="Increase quantity of ' + esc(line.title) + '"' +
              (maxed ? ' disabled' : '') + '>' + I.svg('plus', { size: 14 }) + '</button>' +
          '</div>' +
          '<span class="price" style="font-size:var(--text-md)">' + money(Number(line.price) * Number(line.qty)) + '</span>' +
        '</div>' +
      '</div>' +
      '<button class="btn btn--ghost btn--icon btn--sm" type="button" data-line-remove="' + esc(line.id) + '" aria-label="Remove ' + esc(line.title) + '">' +
        I.svg('trash', { size: 16 }) + '</button>' +
    '</div>';
  }

  function emptyHtml(where) {
    return UI.stateBlock({
      tone: 'brand', icon: 'bag', title: 'Your cart is empty',
      text: where === 'page'
        ? 'Add a product and come back — checkout takes about a minute.'
        : 'Browse today’s deals and add something you like.',
      actions: [{ label: 'Start shopping', href: '#/', kind: 'primary', icon: 'arrow-right' }]
    });
  }

  function signInHtml(text) {
    return UI.stateBlock({
      icon: 'lock', title: 'Sign in to continue',
      text: text || 'Your cart is saved in your Souqy account, so it follows you between devices.',
      actions: [{ label: 'Sign in', href: '#/account', kind: 'primary' }]
    });
  }

  function summaryHtml(opts) {
    opts = opts || {};
    var count = lineCount(state.items);
    var total = Number(state.total || 0);
    var blocked = state.items.some(function (l) { return !(l.stock > 0); });
    return '<div class="summary">' +
        '<div class="summary__row"><span>Subtotal (' + count + ' item' + (count === 1 ? '' : 's') + ')</span>' +
          '<span class="strong">' + money(total) + '</span></div>' +
        '<div class="summary__row summary__row--total"><span>Total</span><span class="price">' + money(total) + '</span></div>' +
      '</div>' +
      (blocked ? '<div class="inline-note" style="margin-top:var(--space-2)">' + UI.icon('alert', 16) +
        '<span>One item is out of stock. Remove it before you check out.</span></div>' : '') +
      '<a class="btn btn--primary btn--block btn--lg" href="#/checkout"' + (blocked || !count ? ' aria-disabled="true" style="pointer-events:none;opacity:.5"' : '') + '>' +
        'Go to checkout ' + I.svg('arrow-right', { size: 18 }) + '</a>' +
      '<div class="t-2xs subtle" style="margin-top:var(--space-2);text-align:center">' +
        'Stock is reserved for ' + RESERVATION_MIN + ' minutes after you place the order.</div>';
  }

  /* ---------------- drawer ---------------- */
  function buildDrawer() {
    if ($('#cart-drawer')) { return; }
    var scrim = document.createElement('div');
    scrim.className = 'scrim';
    scrim.id = 'cart-scrim';
    scrim.setAttribute('data-drawer-close', '');

    var drawer = document.createElement('aside');
    drawer.className = 'drawer';
    drawer.id = 'cart-drawer';
    drawer.setAttribute('role', 'dialog');
    drawer.setAttribute('aria-modal', 'true');
    drawer.setAttribute('aria-labelledby', 'cart-title');
    drawer.innerHTML =
      '<div class="drawer__head">' +
        '<div class="row" style="gap:var(--space-2)">' +
          '<span class="drawer__title" id="cart-title">Your cart</span>' +
          '<span class="badge" data-cart-count-label>0</span>' +
        '</div>' +
        '<button class="btn btn--ghost btn--icon btn--sm" type="button" data-drawer-close aria-label="Close cart">' + I.svg('close', { size: 18 }) + '</button>' +
      '</div>' +
      '<div class="drawer__body" data-cart-body></div>' +
      '<div class="drawer__foot" data-cart-foot></div>';

    document.body.appendChild(scrim);
    document.body.appendChild(drawer);
  }

  function renderDrawer() {
    var body = $('[data-cart-body]');
    var foot = $('[data-cart-foot]');
    if (!body || !foot) { return; }
    var label = $('[data-cart-count-label]');
    var count = lineCount(state.items);
    if (label) { label.textContent = count + (count === 1 ? ' item' : ' items'); }

    if (state.status === 'anonymous') {
      body.innerHTML = signInHtml('Your cart lives in your Souqy account. Sign in and everything you added is waiting.');
      foot.innerHTML = '';
      return;
    }
    if (state.status === 'loading') {
      body.innerHTML = '<div class="stack">' +
        [0, 1, 2].map(function () {
          return '<div class="cart-line"><div class="cart-line__media"><div class="sk" style="width:100%;height:100%"></div></div>' +
            '<div class="cart-line__body"><div class="sk sk--line sk--w40"></div>' +
            '<div class="sk sk--line sk--w100" style="margin-top:8px"></div>' +
            '<div class="sk sk--line sk--w85" style="margin-top:8px"></div></div></div>';
        }).join('') + '</div>';
      foot.innerHTML = '';
      return;
    }
    if (state.status === 'error') {
      body.innerHTML = UI.stateBlock({
        tone: 'error', icon: 'alert', title: 'Your cart didn’t load', text: UI.errorText(state.error),
        actions: [{ label: 'Try again', action: 'cart-retry', kind: 'primary', icon: 'refresh' }]
      });
      foot.innerHTML = '';
      return;
    }
    if (!state.items.length) {
      body.innerHTML = emptyHtml('drawer');
      foot.innerHTML = '<div class="summary"><div class="summary__row"><span>Subtotal</span><span class="strong">' + money(0) + '</span></div>' +
        '<a class="btn btn--primary btn--block btn--lg" href="#/" data-drawer-close>Start shopping</a></div>';
      return;
    }

    body.innerHTML = '<div class="stack">' + state.items.map(function (line) { return lineHtml(line); }).join('') + '</div>';
    foot.innerHTML = summaryHtml() +
      '<button class="btn btn--ghost btn--block" type="button" data-drawer-close>Continue shopping</button>';
  }

  function openDrawer() {
    buildDrawer();
    lastFocused = document.activeElement;
    $('#cart-scrim').classList.add('is-open');
    $('#cart-drawer').classList.add('is-open');
    document.body.style.overflow = 'hidden';
    renderDrawer();
    load().catch(function () { /* the drawer shows the error state */ });
    setTimeout(function () {
      var btn = $('#cart-drawer [data-drawer-close]');
      if (btn) { btn.focus(); }
    }, 60);
  }

  function closeDrawer() {
    var drawer = $('#cart-drawer');
    if (!drawer || !drawer.classList.contains('is-open')) { return; }
    drawer.classList.remove('is-open');
    var scrim = $('#cart-scrim');
    if (scrim) { scrim.classList.remove('is-open'); }
    document.body.style.overflow = '';
    if (lastFocused && lastFocused.focus) { lastFocused.focus(); }
  }

  /* ---------------- cart page ---------------- */
  function viewCart(root) {
    document.title = 'Your cart — Souqy';
    root.innerHTML =
      '<nav class="breadcrumb" aria-label="Breadcrumb"><a href="#/">Home</a>' + UI.icon('chevron-right') +
        '<span class="breadcrumb__current">Your cart</span></nav>' +
      '<div class="steps" aria-label="Checkout progress">' +
        '<span class="step is-active"><span class="step__num">1</span><span class="step__label">Cart</span></span>' +
        '<span class="step__line"></span>' +
        '<span class="step"><span class="step__num">2</span><span class="step__label">Delivery</span></span>' +
        '<span class="step__line"></span>' +
        '<span class="step"><span class="step__num">3</span><span class="step__label">Payment</span></span>' +
      '</div>' +
      '<div class="checkout" data-cart-page></div>';

    var host = $('[data-cart-page]', root);

    function paintPage() {
      if (state.status === 'anonymous') { host.innerHTML = '<div style="grid-column:1/-1">' + signInHtml() + '</div>'; return; }
      if (state.status === 'loading') {
        host.innerHTML = '<div class="checkout__main"><div class="panel"><div class="sk sk--line sk--w40"></div>' +
          '<div class="sk" style="height:96px;border-radius:var(--radius-lg);margin-top:var(--space-3)"></div>' +
          '<div class="sk" style="height:96px;border-radius:var(--radius-lg);margin-top:var(--space-2)"></div></div></div>' +
          '<aside class="panel summary-card"><div class="sk sk--line sk--w40"></div>' +
          '<div class="sk sk--line sk--w100" style="margin-top:12px"></div></aside>';
        return;
      }
      if (state.status === 'error') {
        host.innerHTML = '<div style="grid-column:1/-1">' + UI.stateBlock({
          tone: 'error', icon: 'alert', title: 'Your cart didn’t load', text: UI.errorText(state.error),
          actions: [{ label: 'Try again', action: 'cart-retry', kind: 'primary', icon: 'refresh' }]
        }) + '</div>';
        return;
      }
      if (!state.items.length) {
        host.innerHTML = '<div style="grid-column:1/-1">' + emptyHtml('page') + '</div>';
        return;
      }
      var count = lineCount(state.items);
      host.innerHTML =
        '<div class="checkout__main"><section class="panel">' +
          '<div class="panel__head"><h1 class="panel__title">Your cart</h1>' +
            '<span class="badge">' + count + ' item' + (count === 1 ? '' : 's') + '</span></div>' +
          '<div class="stack">' + state.items.map(function (line) { return lineHtml(line); }).join('') + '</div>' +
        '</section></div>' +
        '<aside class="panel summary-card" aria-label="Order summary">' +
          '<div class="panel__head"><h2 class="panel__title">Order summary</h2></div>' +
          summaryHtml() +
        '</aside>';
    }

    state.status = Auth.user ? 'loading' : 'anonymous';
    pagePaint = paintPage;
    paintPage();
    load().then(paintPage).catch(paintPage);
    return null;
  }

  /* ---------------- checkout ---------------- */
  function viewCheckout(root) {
    document.title = 'Checkout — Souqy';
    if (!Auth.user) {
      root.innerHTML = signInHtml('Sign in to check out — your cart and delivery details are tied to your account.');
      return null;
    }

    var user = Auth.user;
    root.innerHTML =
      '<div class="steps" aria-label="Checkout progress">' +
        '<span class="step is-done"><span class="step__num">' + UI.icon('check', 12) + '</span><span class="step__label">Cart</span></span>' +
        '<span class="step__line"></span>' +
        '<span class="step is-active"><span class="step__num">2</span><span class="step__label">Delivery</span></span>' +
        '<span class="step__line"></span>' +
        '<span class="step"><span class="step__num">3</span><span class="step__label">Payment</span></span>' +
      '</div>' +
      '<div class="checkout" data-checkout-root>' +
        '<form class="checkout__main" id="checkout-form" novalidate>' +
          '<section class="panel">' +
            '<div class="panel__head"><h1 class="panel__title">Delivery details</h1></div>' +
            '<div class="form-grid">' +
              '<div class="field span-2">' +
                '<label class="field__label" for="f-name">Full name</label>' +
                '<input class="input" id="f-name" value="' + esc(user.name || '') + '" readonly>' +
                '<span class="field__hint">From your Souqy account</span>' +
              '</div>' +
              '<div class="field span-2">' +
                '<label class="field__label" for="f-phone">Phone number</label>' +
                '<input class="input" id="f-phone" name="phone" inputmode="tel" autocomplete="tel" placeholder="+20 100 000 0000" required>' +
                '<span class="field__hint">The courier calls this number on delivery day.</span>' +
              '</div>' +
              '<div class="field span-2">' +
                '<label class="field__label" for="f-address">Delivery address</label>' +
                '<textarea class="textarea" id="f-address" name="address" rows="3" placeholder="Building, street, apartment, city, landmark" required></textarea>' +
                '<span class="field__hint">Street, building and city, plus a landmark if it helps the courier.</span>' +
              '</div>' +
            '</div>' +
          '</section>' +
          '<section class="panel">' +
            '<div class="panel__head"><h2 class="panel__title">Payment</h2></div>' +
            '<p class="t-sm muted" style="margin:0">After you place the order you go to the payment page. Your items are reserved for ' +
              RESERVATION_MIN + ' minutes; an unpaid order is cancelled and the stock goes back on sale.</p>' +
          '</section>' +
        '</form>' +
        '<aside class="panel summary-card" aria-label="Order summary">' +
          '<div class="panel__head"><h2 class="panel__title">Order summary</h2><span class="badge" data-sum-count></span></div>' +
          '<div class="summary-card__items" data-sum-items><div class="sk sk--line sk--w100"></div>' +
            '<div class="sk sk--line sk--w85" style="margin-top:10px"></div></div></aside>' +
      '</div>';

    var host = $('[data-checkout-root]', root);
    var submitBtn;

    function paintSummary() {
      var itemsHost = $('[data-sum-items]', root);
      var countHost = $('[data-sum-count]', root);
      if (!itemsHost) { return; }
      if (!state.items.length) {
        itemsHost.innerHTML = '';
        if (countHost) { countHost.textContent = '0 items'; }
        host.innerHTML = emptyHtml('page');
        return;
      }
      itemsHost.innerHTML = state.items.map(function (line) {
        return '<div class="mini-line">' +
          '<div class="mini-line__media">' + UI.media(line) + '</div>' +
          '<div class="mini-line__title">' +
            '<div class="clamp-1 t-sm strong">' + esc(line.title) + '</div>' +
            '<div class="mini-line__qty">Qty ' + Number(line.qty) + ' · ' + esc(line.merchant || 'Souqy') + '</div>' +
          '</div>' +
          '<span class="t-sm strong tabular">' + money(Number(line.price) * Number(line.qty)) + '</span>' +
        '</div>';
      }).join('') +
      '<div class="summary" style="margin-top:var(--space-3)">' +
        '<div class="summary__row"><span>Subtotal</span><span class="strong">' + money(state.total) + '</span></div>' +
        '<div class="summary__row summary__row--total"><span>Total</span><span class="price">' + money(state.total) + '</span></div>' +
      '</div>' +
      '<button class="btn btn--primary btn--block btn--lg" type="button" data-place-order style="margin-top:var(--space-3)">' +
        '<span data-place-label>Place order · ' + money(state.total) + '</span></button>' +
      '<div class="t-2xs subtle" style="text-align:center;margin-top:var(--space-2);display:flex;align-items:center;justify-content:center;gap:4px">' +
        UI.icon('shield', 12) + ' Paid through the Souqy payment gateway</div>';

      if (countHost) { countHost.textContent = lineCount(state.items) + ' item' + (lineCount(state.items) === 1 ? '' : 's'); }
      submitBtn = $('[data-place-order]', root);
      if (submitBtn) { submitBtn.addEventListener('click', placeOrder); }
    }

    function fieldError(field, message) {
      field.classList.add('input--invalid');
      field.focus();
      if (field.scrollIntoView) { field.scrollIntoView({ behavior: 'smooth', block: 'center' }); }
      UI.toast({ type: 'error', title: 'A detail is missing', message: message });
    }

    function placeOrder() {
      var phone = $('#f-phone', root);
      var address = $('#f-address', root);
      phone.classList.remove('input--invalid');
      address.classList.remove('input--invalid');
      if (!String(phone.value || '').trim()) { return fieldError(phone, 'Add the phone number the courier should call.'); }
      if (!String(address.value || '').trim()) { return fieldError(address, 'Add the address the order should be delivered to.'); }

      submitBtn.disabled = true;
      $('[data-place-label]', root).textContent = 'Placing your order…';

      API.createOrder(String(address.value).trim(), String(phone.value).trim()).then(function (order) {
        // The backend answers with the gateway URL to send the buyer to.
        window.Souqy.refreshCartCount();
        window.location.href = order.paymentUrl;
      }).catch(function (e) {
        submitBtn.disabled = false;
        $('[data-place-label]', root).textContent = 'Place order · ' + money(state.total);
        if (e.status === 409) {
          UI.toast({ type: 'error', title: 'An item just sold out', message: 'Someone bought the last one while you were checking out. Your cart was updated.' });
          load().then(paintSummary).catch(function () {});
          return;
        }
        if (e.status === 400) {
          UI.toast({ type: 'error', title: 'Your cart is empty', message: 'Add a product before placing an order.' });
          load().then(paintSummary).catch(function () {});
          return;
        }
        if (e.status === 401) {
          UI.toast({ type: 'error', title: 'Please sign in again', message: 'Your session expired.' });
          Auth.logout();
          return;
        }
        UI.toast({ type: 'error', title: 'The order didn’t go through', message: UI.errorText(e) });
      });
    }

    load().then(paintSummary).catch(paintSummary);
    return null;
  }

  /* ---------------- events ---------------- */
  function bind() {
    document.addEventListener('click', function (e) {
      if (e.target.closest('[data-drawer-close]')) { closeDrawer(); return; }

      var dec = e.target.closest('[data-line-dec]');
      if (dec) {
        var id = dec.getAttribute('data-line-dec');
        var line = state.items.filter(function (l) { return String(l.id) === id; })[0];
        if (line) { setQty(id, Number(line.qty) - 1); }
        return;
      }
      var inc = e.target.closest('[data-line-inc]');
      if (inc) {
        var id2 = inc.getAttribute('data-line-inc');
        var line2 = state.items.filter(function (l) { return String(l.id) === id2; })[0];
        if (line2) { setQty(id2, Number(line2.qty) + 1); }
        return;
      }
      var rm = e.target.closest('[data-line-remove]');
      if (rm) { remove(rm.getAttribute('data-line-remove')); return; }

      var retry = e.target.closest('[data-action="cart-retry"]');
      if (retry) { load().catch(function () {}); }
    });

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { closeDrawer(); }
    });

    // the drawer and the cart page both listen; repaint whichever is on screen
    window.addEventListener('souqy:cart', paint);
  }

  function paint() {
    renderDrawer();
    if (pagePaint && $('[data-cart-page]')) { pagePaint(); }
    else { pagePaint = null; }
  }

  window.SouqyCart = {
    state: state,
    load: load,
    add: add,
    setQty: setQty,
    remove: remove,
    openDrawer: openDrawer,
    closeDrawer: closeDrawer,
    count: function () { return lineCount(state.items); },
    viewCart: viewCart,
    viewCheckout: viewCheckout
  };

  if (document.readyState === 'loading') { document.addEventListener('DOMContentLoaded', bind); }
  else { bind(); }
})();
