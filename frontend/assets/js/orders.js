/* ============================================================
   Souqy — Orders and returns (buyer side)
   Data: GET /api/orders, POST /api/returns, POST /api/returns/:id/photos,
         GET /api/returns (backend/src/server.js + phase2.js).
   The server decides eligibility: own order, paid, inside the return
   window. This page only shows what the server allows.
   ============================================================ */
(function () {
  'use strict';

  var UI = window.SouqyUI;
  var Api = window.SouqyAPI;
  var API = Api.API;
  var Auth = Api.Auth;
  var I = window.Icons;
  var $ = UI.$, esc = UI.esc, money = UI.money;

  var RETURN_DAYS = 14; // backend default: RETURN_WINDOW_DAYS=14
  var MAX_PHOTOS = 5;
  var PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

  var ORDER_STATUS = {
    pending: { label: 'Waiting for payment', cls: 'badge--warning' },
    paid: { label: 'Paid', cls: 'badge--success' },
    cancelled: { label: 'Cancelled', cls: 'badge--dark' }
  };
  var RETURN_STATUS = {
    requested: { label: 'Requested', cls: 'badge--warning' },
    approved: { label: 'Approved — send it back', cls: 'badge--brand-soft' },
    rejected: { label: 'Rejected', cls: 'badge--dark' },
    refund_pending: { label: 'Refund in progress', cls: 'badge--brand-soft' },
    refunded: { label: 'Refunded', cls: 'badge--success' },
    refund_failed: { label: 'Refund failed — we’re retrying', cls: 'badge--danger' }
  };

  function badge(map, status) {
    var st = map[status] || { label: status || 'unknown', cls: '' };
    return '<span class="badge ' + st.cls + '">' + esc(st.label) + '</span>';
  }

  function tabs(active) {
    return '<div class="auth-tabs" style="max-width:320px;margin-bottom:var(--space-3)">' +
      '<a class="' + (active === 'orders' ? 'is-active' : '') + '" href="#/orders" style="display:flex;align-items:center;justify-content:center;text-decoration:none">My orders</a>' +
      '<a class="' + (active === 'returns' ? 'is-active' : '') + '" href="#/returns" style="display:flex;align-items:center;justify-content:center;text-decoration:none">Returns</a>' +
    '</div>';
  }

  function signIn(root, text) {
    root.innerHTML = UI.stateBlock({
      icon: 'lock', title: 'Sign in to see your orders',
      text: text || 'Orders and returns are tied to your Souqy account.',
      actions: [{ label: 'Sign in', href: '#/account', kind: 'primary' }]
    });
  }

  function money0(n) { return money(Number(n || 0)); }

  function dateText(iso) {
    if (!iso) { return ''; }
    var d = new Date(iso);
    if (isNaN(d.getTime())) { return ''; }
    return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) + ' · ' +
      d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  }

  /* ============================================================
     Orders
     ============================================================ */
  function viewOrders(root) {
    document.title = 'Your orders — Souqy';
    if (!Auth.user) { return signIn(root); }

    root.innerHTML =
      '<nav class="breadcrumb" aria-label="Breadcrumb"><a href="#/">Home</a>' + UI.icon('chevron-right') +
        '<span class="breadcrumb__current">Your orders</span></nav>' +
      tabs('orders') +
      '<div data-orders>' +
        '<div class="panel"><div class="sk sk--line sk--w40"></div>' +
          '<div class="sk" style="height:70px;border-radius:var(--radius-lg);margin-top:var(--space-3)"></div>' +
          '<div class="sk" style="height:70px;border-radius:var(--radius-lg);margin-top:var(--space-2)"></div></div>' +
      '</div>';

    var host = $('[data-orders]', root);

    function paint() {
      API.orders().then(function (orders) {
        if (!orders || !orders.length) {
          host.innerHTML = UI.stateBlock({
            icon: 'package', title: 'No orders yet',
            text: 'When you place an order it appears here with its delivery and return options.',
            actions: [{ label: 'Start shopping', href: '#/', kind: 'primary', icon: 'arrow-right' }]
          });
          return;
        }
        host.innerHTML = orders.map(orderHtml).join('');
        bindOrderActions();
      }).catch(function (e) {
        host.innerHTML = UI.stateBlock({
          tone: 'error', icon: 'alert', title: 'Your orders didn’t load', text: UI.errorText(e),
          actions: [{ label: 'Try again', action: 'orders-retry', kind: 'primary', icon: 'refresh' }]
        });
        var btn = $('[data-action="orders-retry"]', host);
        if (btn) { btn.addEventListener('click', function () { viewOrders(root); }); }
      });
    }

    function orderHtml(o) {
      var items = o.items || [];
      var paid = o.status === 'paid';
      return '<section class="panel" style="margin-bottom:var(--space-3)" data-order="' + esc(o.id) + '">' +
        '<div class="panel__head">' +
          '<div><h2 class="panel__title">Order #' + esc(o.id) + '</h2>' +
            '<div class="t-xs subtle">' + esc(dateText(o.created_at)) + ' · ' + items.length + ' item' + (items.length === 1 ? '' : 's') + '</div></div>' +
          '<div class="row" style="gap:var(--space-2)">' + badge(ORDER_STATUS, o.status) +
            '<span class="price" style="font-size:var(--text-md)">' + money0(o.total) + '</span></div>' +
        '</div>' +
        '<div class="stack">' + items.map(function (it) {
          return '<div class="mini-line" data-order-item="' + esc(it.id) + '">' +
            '<div class="mini-line__media">' + UI.icon('package', 20) + '</div>' +
            '<div class="mini-line__title">' +
              '<div class="clamp-2 t-sm strong">' + esc(it.title) + '</div>' +
              '<div class="mini-line__qty">Qty ' + Number(it.qty) + ' · ' + money0(it.price) + ' each</div>' +
            '</div>' +
            '<span class="t-sm strong tabular">' + money0(Number(it.price) * Number(it.qty)) + '</span>' +
            (paid ? '<button class="btn btn--ghost btn--sm" type="button" data-return-item="' + esc(it.id) + '"' +
              ' data-return-title="' + esc(it.title) + '">' + I.svg('refresh', 14) + ' Return</button>' : '') +
          '</div>' +
          (paid ? '<div data-return-slot="' + esc(it.id) + '"></div>' : '');
        }).join('') + '</div>' +
        orderNote(o) +
      '</section>';
    }

    function orderNote(o) {
      if (o.status === 'pending') {
        return '<div class="inline-note" style="margin-top:var(--space-3)">' + UI.icon('clock', 16) +
          '<span>Waiting for payment. If it isn’t paid by ' + esc(dateText(o.expires_at)) +
          ' the order is cancelled and the stock goes back on sale.</span></div>';
      }
      if (o.status === 'paid') {
        return '<div class="t-xs subtle" style="margin-top:var(--space-3)">' +
          'Paid ' + esc(dateText(o.paid_at)) + ' · returns accepted within ' + RETURN_DAYS + ' days of payment.</div>';
      }
      return '<div class="t-xs subtle" style="margin-top:var(--space-3)">This order was cancelled and the items went back on sale.</div>';
    }

    function bindOrderActions() {
      Array.prototype.forEach.call(host.querySelectorAll('[data-return-item]'), function (btn) {
        btn.addEventListener('click', function () {
          var itemId = btn.getAttribute('data-return-item');
          var slot = host.querySelector('[data-return-slot="' + itemId + '"]');
          if (!slot) { return; }
          if (slot.innerHTML) { slot.innerHTML = ''; return; }
          openReturnForm(slot, itemId, btn.getAttribute('data-return-title'));
        });
      });
    }

    paint();
    return null;
  }

  /* ---------------- return request form ---------------- */
  function openReturnForm(slot, itemId, title) {
    slot.innerHTML =
      '<form class="review-form" data-return-form="' + esc(itemId) + '">' +
        '<div class="t-sm strong">Return “' + esc(title) + '”</div>' +
        '<div class="field" style="margin-top:var(--space-2)">' +
          '<label class="field__label" for="return-reason-' + esc(itemId) + '">Why are you returning it?</label>' +
          '<textarea class="textarea" id="return-reason-' + esc(itemId) + '" name="reason" rows="2" maxlength="1000" ' +
            'placeholder="Wrong size, damaged on arrival, not as described…" required></textarea>' +
        '</div>' +
        '<div class="field">' +
          '<label class="field__label" for="return-photos-' + esc(itemId) + '">Photos <span class="subtle" style="font-weight:400">(optional, up to ' + MAX_PHOTOS + ')</span></label>' +
          '<input class="input" id="return-photos-' + esc(itemId) + '" type="file" accept="image/jpeg,image/png,image/webp" multiple>' +
          '<span class="field__hint">JPEG, PNG or WebP. Photos help our team approve the return faster.</span>' +
        '</div>' +
        '<div class="review-form__actions">' +
          '<button class="btn btn--primary" type="submit">Request return</button>' +
          '<button class="btn btn--ghost" type="button" data-return-cancel>Cancel</button>' +
          '<span class="t-xs subtle">Our team reviews every request within 2 working days.</span>' +
        '</div>' +
      '</form>';

    var form = slot.querySelector('[data-return-form]');
    slot.querySelector('[data-return-cancel]').addEventListener('click', function () { slot.innerHTML = ''; });

    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var reasonEl = form.querySelector('[name="reason"]');
      var fileEl = form.querySelector('input[type="file"]');
      var reason = String(reasonEl.value || '').trim();
      if (!reason) {
        reasonEl.classList.add('input--invalid');
        reasonEl.focus();
        UI.toast({ type: 'error', title: 'Tell us why', message: 'A short reason is required for a return.' });
        return;
      }
      var files = Array.prototype.slice.call((fileEl && fileEl.files) || []).slice(0, MAX_PHOTOS);
      var bad = files.filter(function (f) { return PHOTO_TYPES.indexOf(f.type) === -1; });
      if (bad.length) {
        UI.toast({ type: 'error', title: 'That photo type isn’t accepted', message: 'Use JPEG, PNG or WebP.' });
        return;
      }
      var submit = form.querySelector('button[type="submit"]');
      submit.disabled = true;
      submit.textContent = 'Sending…';

      API.requestReturn({
        orderItemId: Number(itemId),
        reason: reason,
        photoCount: files.length,
        photoTypes: files.map(function (f) { return f.type; })
      }).then(function (res) {
        var uploads = res.uploads || [];
        if (!uploads.length || !files.length) { return { keys: [] }; }
        // uploads[n] is the slot the backend created for files[n]
        return Promise.all(uploads.map(function (up, n) {
          return files[n] ? Api.uploadFile(up, files[n]) : null;
        })).then(function (keys) {
          var clean = keys.filter(Boolean);
          if (!clean.length) { return { keys: [] }; }
          return API.returnPhotos(res.id, clean).then(function () { return { keys: clean }; });
        }).catch(function (uploadErr) {
          UI.toast({
            type: 'error', title: 'Return saved, but the photos didn’t upload',
            message: 'Your request is with our team. ' + (uploadErr.message || '')
          });
          return { keys: [] };
        });
      }).then(function () {
        UI.toast({ title: 'Return requested', message: 'Our team will review it and reply by email.' });
        location.hash = '#/returns';
      }).catch(function (err) {
        submit.disabled = false;
        submit.textContent = 'Request return';
        if (err.status === 409) {
          UI.toast({ type: 'error', title: 'This can’t be returned', message: err.message });
        } else if (err.status === 401) {
          UI.toast({ type: 'error', title: 'Please sign in again', message: 'Your session expired.' });
          Auth.logout();
        } else {
          UI.toast({ type: 'error', title: 'The return wasn’t created', message: UI.errorText(err) });
        }
      });
    });
  }

  /* ============================================================
     Returns
     ============================================================ */
  function viewReturns(root) {
    document.title = 'Your returns — Souqy';
    if (!Auth.user) { return signIn(root, 'Returns are tied to the account that placed the order.'); }

    root.innerHTML =
      '<nav class="breadcrumb" aria-label="Breadcrumb"><a href="#/">Home</a>' + UI.icon('chevron-right') +
        '<span class="breadcrumb__current">Returns</span></nav>' +
      tabs('returns') +
      '<div data-returns>' +
        '<div class="panel"><div class="sk sk--line sk--w40"></div>' +
          '<div class="sk" style="height:70px;border-radius:var(--radius-lg);margin-top:var(--space-3)"></div></div>' +
      '</div>';

    var host = $('[data-returns]', root);

    API.returns().then(function (list) {
      if (!list || !list.length) {
        host.innerHTML = UI.stateBlock({
          icon: 'refresh', title: 'No returns',
          text: 'Start a return from an item in your orders. You have ' + RETURN_DAYS + ' days from payment.',
          actions: [{ label: 'Go to my orders', href: '#/orders', kind: 'primary', icon: 'arrow-right' }]
        });
        return;
      }
      host.innerHTML = list.map(function (r) {
        return '<section class="panel" style="margin-bottom:var(--space-3)">' +
          '<div class="panel__head">' +
            '<div><h2 class="panel__title">Return #' + esc(r.id) + '</h2>' +
              '<div class="t-xs subtle">Order #' + esc(r.order_id) + ' · ' + esc(dateText(r.created_at)) + '</div></div>' +
            '<div class="row" style="gap:var(--space-2)">' + badge(RETURN_STATUS, r.status) +
              '<span class="price" style="font-size:var(--text-md)">' + money0(r.refund) + '</span></div>' +
          '</div>' +
          '<div class="t-sm strong">' + esc(r.title || 'Item') + '</div>' +
          '<div class="t-sm muted" style="margin-top:var(--space-1)">' + esc(r.reason || '') + '</div>' +
          (r.team_note ? '<div class="inline-note" style="margin-top:var(--space-2)">' + UI.icon('chat', 16) +
            '<span>Our team: ' + esc(r.team_note) + '</span></div>' : '') +
          returnHint(r.status) +
        '</section>';
      }).join('');
    }).catch(function (e) {
      host.innerHTML = UI.stateBlock({
        tone: 'error', icon: 'alert', title: 'Your returns didn’t load', text: UI.errorText(e),
        actions: [{ label: 'Try again', action: 'returns-retry', kind: 'primary', icon: 'refresh' }]
      });
      var btn = $('[data-action="returns-retry"]', host);
      if (btn) { btn.addEventListener('click', function () { viewReturns(root); }); }
    });
    return null;
  }

  function returnHint(status) {
    var text = {
      requested: 'Waiting for our team to review the request.',
      approved: 'Approved. The courier collects the item from your address.',
      rejected: 'This request was rejected. The note above says why.',
      refund_pending: 'The item arrived and was checked. Your refund is being processed.',
      refunded: 'The refund went back to your original payment method.',
      refund_failed: 'The refund gateway failed. Our team retries it with the same reference, so it can never be paid twice.'
    }[status];
    if (!text) { return ''; }
    return '<div class="t-xs subtle" style="margin-top:var(--space-2)">' + esc(text) + '</div>';
  }

  window.SouqyViews = window.SouqyViews || {};
  window.SouqyViews.orders = viewOrders;
  window.SouqyViews.returns = viewReturns;
})();
