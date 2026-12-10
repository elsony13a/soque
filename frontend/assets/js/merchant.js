/* ============================================================
   Souqy — Seller centre
   Data: /api/merchant/* (backend/src/server.js + phase2.js).
   A user cannot make themselves a merchant: they apply, an admin
   approves, and only then does the Cognito group exist. This page
   follows that order exactly.
   ============================================================ */
(function () {
  'use strict';

  var UI = window.SouqyUI;
  var Api = window.SouqyAPI;
  var API = Api.API;
  var Auth = Api.Auth;
  var I = window.Icons;
  var $ = UI.$, $$ = UI.$$, esc = UI.esc, money = UI.money;

  var TABS = [
    { key: 'overview', label: 'Overview', icon: 'chart' },
    { key: 'products', label: 'Products', icon: 'tag' },
    { key: 'orders', label: 'Orders', icon: 'package' },
    { key: 'returns', label: 'Returns', icon: 'refresh' }
  ];

  var PRODUCT_STATUS = {
    approved: { label: 'Live', cls: 'badge--success' },
    pending: { label: 'Awaiting review', cls: 'badge--warning' },
    rejected: { label: 'Rejected', cls: 'badge--dark' }
  };
  var RETURN_STATUS = {
    requested: { label: 'Requested', cls: 'badge--warning' },
    approved: { label: 'Approved', cls: 'badge--brand-soft' },
    rejected: { label: 'Rejected', cls: 'badge--dark' },
    refund_pending: { label: 'Refund in progress', cls: 'badge--brand-soft' },
    refunded: { label: 'Refunded', cls: 'badge--success' },
    refund_failed: { label: 'Refund failed', cls: 'badge--danger' }
  };

  function badge(map, status) {
    var st = map[status] || { label: status || '', cls: '' };
    return '<span class="badge ' + st.cls + '">' + esc(st.label) + '</span>';
  }

  function dateText(iso) {
    if (!iso) { return ''; }
    var d = new Date(iso);
    if (isNaN(d.getTime())) { return ''; }
    return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) + ' · ' +
      d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  }

  function num(n) { return Number(n || 0).toLocaleString('en-US', { maximumFractionDigits: 2 }); }

  /* ---------------- shell ---------------- */
  function shell(root, opts) {
    var tab = opts.tab || 'overview';
    var store = opts.storeName || 'Your store';
    var user = Auth.user || {};
    var initials = String(store).replace(/[^A-Za-z\u0600-\u06FF ]/g, '').trim().slice(0, 2).toUpperCase() || 'SQ';

    root.innerHTML =
      '<div class="shell">' +
        '<aside class="sidebar">' +
          '<a class="brand" href="#/">' +
            '<span class="brand__mark">' + I.svg('bag', { size: 20 }) + '</span>' +
            '<span class="brand__name">Souqy<span>.</span></span>' +
          '</a>' +
          '<span class="sidebar__group">Seller centre</span>' +
          '<nav class="sidebar__nav" aria-label="Seller dashboard">' +
            TABS.map(function (t) {
              return '<a class="sidebar__link' + (t.key === tab ? ' is-active' : '') + '" href="#/sell' + (t.key === 'overview' ? '' : '/' + t.key) + '">' +
                I.svg(t.icon, { size: 18 }) + ' ' + esc(t.label) +
                (t.key === tab ? '' : '') + '</a>';
            }).join('') +
            '<span class="sidebar__group">Account</span>' +
            '<a class="sidebar__link" href="#/account">' + I.svg('user', { size: 18 }) + ' Account</a>' +
            '<a class="sidebar__link" href="#/orders">' + I.svg('package', { size: 18 }) + ' My purchases</a>' +
          '</nav>' +
          '<div class="sidebar__foot">' +
            '<div class="store-card">' +
              '<span class="seller__avatar" style="background:var(--brand-500)">' + esc(initials) + '</span>' +
              '<div class="grow"><div class="store-card__name">' + esc(store) + '</div>' +
                '<div class="store-card__sub">' + esc(user.email || '') + '</div></div>' +
            '</div>' +
            '<a class="sidebar__link" href="#/" style="margin-top:8px">' + I.svg('logout', { size: 18 }) + ' Back to storefront</a>' +
          '</div>' +
        '</aside>' +
        '<div class="merchant-main">' +
          '<div class="merchant-top">' +
            '<div class="row" style="gap:var(--space-2)">' +
              '<a class="btn btn--ghost btn--icon btn--sm" href="#/" aria-label="Back to storefront">' + I.svg('chevron-left', { size: 18 }) + '</a>' +
              '<div><div class="t-xs subtle">Seller centre</div>' +
                '<div class="t-sm strong">' + esc((TABS.filter(function (t) { return t.key === tab; })[0] || TABS[0]).label) + '</div></div>' +
            '</div>' +
            '<div class="row" style="gap:var(--space-2)">' +
              '<a class="btn btn--ghost btn--sm" href="#/account">' + I.svg('user', { size: 16 }) + ' Account</a>' +
            '</div>' +
          '</div>' +
          '<div class="merchant-body" data-merchant-body></div>' +
        '</div>' +
      '</div>';
    I.hydrate(root);
    return $('[data-merchant-body]', root);
  }

  function centered(root, html) {
    root.innerHTML = '<div style="max-width:720px;margin:var(--space-6) auto">' + html + '</div>';
    return root;
  }

  /* ---------------- entry ---------------- */
  function view(root, tab) {
    tab = tab || 'overview';
    document.title = 'Seller centre — Souqy';

    if (!Auth.user) {
      return centered(root, UI.stateBlock({
        icon: 'store', title: 'Sign in to sell on Souqy',
        text: 'A seller account is approved by our team. Sign in to apply, or to open your dashboard if you already sell here.',
        actions: [{ label: 'Sign in', href: '#/account', kind: 'primary' }]
      }));
    }

    if (!Auth.user.merchant) { return applicationFlow(root); }
    return dashboard(root, tab);
  }

  /* ---------------- merchant application ---------------- */
  function applicationFlow(root) {
    root.innerHTML = '<div style="max-width:640px;margin:var(--space-5) auto"><div class="panel">' +
      '<div class="panel__head"><h1 class="panel__title">Sell on Souqy</h1></div>' +
      '<div class="sk sk--line sk--w40"></div><div class="sk sk--line sk--w100" style="margin-top:12px"></div>' +
      '</div></div>';
    var host = root.firstElementChild.firstElementChild;

    API.merchantApplication().then(function (app) {
      if (app && app.status === 'pending') {
        host.innerHTML =
          '<div class="panel__head"><h1 class="panel__title">Application received</h1>' + badge({ pending: { label: 'Pending', cls: 'badge--warning' } }, 'pending') + '</div>' +
          '<p class="t-sm muted">We’re reviewing <span class="strong">' + esc(app.store_name) + '</span>, submitted ' + esc(dateText(app.created_at)) + '.</p>' +
          '<div class="inline-note" style="margin-top:var(--space-3)">' + I.svg('clock', 16) +
            '<span>Applications are reviewed by our team. When yours is approved you get the seller role — sign out and back in to see the dashboard.</span></div>' +
          '<a class="btn btn--secondary btn--block" href="#/" style="margin-top:var(--space-3)">Back to the storefront</a>';
        return;
      }
      if (app && app.status === 'approved') {
        host.innerHTML =
          '<div class="panel__head"><h1 class="panel__title">You’re approved</h1>' +
            badge({ approved: { label: 'Approved', cls: 'badge--success' } }, 'approved') + '</div>' +
          '<p class="t-sm muted">Your store <span class="strong">' + esc(app.store_name) + '</span> is approved, but this session’s token doesn’t carry the seller role yet.</p>' +
          '<div class="inline-note" style="margin-top:var(--space-3)">' + I.svg('lock', 16) +
            '<span>Sign out and sign in again to load the seller role, then the dashboard opens.</span></div>' +
          '<button class="btn btn--primary btn--block" type="button" data-signout style="margin-top:var(--space-3)">Sign out</button>';
        host.querySelector('[data-signout]').addEventListener('click', function () {
          Auth.logout();
          location.hash = '#/account';
        });
        return;
      }

      var rejected = app && app.status === 'rejected';
      host.innerHTML =
        '<div class="panel__head"><h1 class="panel__title">' + (rejected ? 'Apply again' : 'Become a seller') + '</h1>' +
          (rejected ? badge({ rejected: { label: 'Rejected', cls: 'badge--dark' } }, 'rejected') : '') + '</div>' +
        (rejected && app.review_comment ? '<div class="inline-note" style="margin-bottom:var(--space-3)">' + I.svg('alert', 16) +
          '<span>Our team: ' + esc(app.review_comment) + '</span></div>' : '') +
        '<p class="t-sm muted" style="margin-bottom:var(--space-3)">Tell us about your business. Our team reviews every application, and approved sellers list products that are reviewed before they go live.</p>' +
        '<form data-apply-form>' +
          '<div class="field"><label class="field__label" for="m-store">Store name</label>' +
            '<input class="input" id="m-store" name="storeName" maxlength="80" placeholder="ElSony Store" required></div>' +
          '<div class="field" style="margin-top:var(--space-2)"><label class="field__label" for="m-info">What do you sell?</label>' +
            '<textarea class="textarea" id="m-info" name="businessInfo" rows="3" maxlength="1000" placeholder="Product types, where you ship from, years in business" required></textarea></div>' +
          '<div class="field" style="margin-top:var(--space-2)"><label class="field__label" for="m-reg">Commercial registration number</label>' +
            '<input class="input" id="m-reg" name="commercialReg" maxlength="60" placeholder="e.g. 123456" required>' +
            '<span class="field__hint">Your Egyptian commercial register number.</span></div>' +
          '<button class="btn btn--primary btn--block" type="submit" style="margin-top:var(--space-3)">Submit application</button>' +
        '</form>';

      var form = host.querySelector('[data-apply-form]');
      form.addEventListener('submit', function (e) {
        e.preventDefault();
        var body = {
          storeName: form.querySelector('[name="storeName"]').value.trim(),
          businessInfo: form.querySelector('[name="businessInfo"]').value.trim(),
          commercialReg: form.querySelector('[name="commercialReg"]').value.trim()
        };
        var missing = Object.keys(body).filter(function (k) { return !body[k]; });
        if (missing.length) {
          missing.forEach(function (k) { form.querySelector('[name="' + k + '"]').classList.add('input--invalid'); });
          UI.toast({ type: 'error', title: 'A few details are missing', message: 'Store name, what you sell and your commercial registration are all required.' });
          return;
        }
        var btn = form.querySelector('button[type="submit"]');
        btn.disabled = true;
        btn.textContent = 'Submitting…';
        API.applyMerchant(body).then(function () {
          UI.toast({ title: 'Application sent', message: 'Our team reviews it and replies by email.' });
          view(root, tab);
        }).catch(function (err) {
          btn.disabled = false;
          btn.textContent = 'Submit application';
          if (err.status === 409) {
            UI.toast({ type: 'error', title: 'You already applied', message: err.message });
            view(root, tab);
            return;
          }
          UI.toast({ type: 'error', title: 'The application wasn’t sent', message: UI.errorText(err) });
        });
      });
    }).catch(function (e) {
      host.innerHTML = UI.stateBlock({
        tone: 'error', icon: 'alert', title: 'We couldn’t check your application', text: UI.errorText(e),
        actions: [{ label: 'Try again', action: 'app-retry', kind: 'primary', icon: 'refresh' }]
      });
      var btn = host.querySelector('[data-action="app-retry"]');
      if (btn) { btn.addEventListener('click', function () { view(root, tab); }); }
    });
    return null;
  }

  /* ---------------- dashboard ---------------- */
  function dashboard(root, tab) {
    var host = shell(root, { tab: tab, storeName: (Auth.user && Auth.user.storeName) || 'Your store' });
    host.innerHTML = '<div class="sk sk--line sk--w40"></div>' +
      '<div class="kpi-grid" style="margin-top:var(--space-3)">' +
        [0, 1, 2, 3].map(function () { return '<div class="kpi"><div class="sk sk--line sk--w40"></div><div class="sk" style="height:26px;margin-top:10px;border-radius:6px"></div></div>'; }).join('') +
      '</div>' +
      '<div class="panel" style="margin-top:var(--space-3)"><div class="sk sk--line sk--w40"></div>' +
        '<div class="sk" style="height:60px;border-radius:var(--radius-lg);margin-top:var(--space-3)"></div></div>';

    Promise.all([
      API.merchantProducts(),
      API.merchantOrders(),
      API.merchantReturns(),
      API.merchantApplication().catch(function () { return null; })
    ]).then(function (res) {
      var data = { products: res[0] || [], orders: res[1] || [], returns: res[2] || [], application: res[3] };
      var storeName = (data.application && data.application.store_name) || 'Your store';
      host = shell(root, { tab: tab, storeName: storeName });
      if (tab === 'products') { renderProducts(host, data, root); }
      else if (tab === 'orders') { renderOrders(host, data); }
      else if (tab === 'returns') { renderReturns(host, data, root); }
      else { renderOverview(host, data, root); }
    }).catch(function (e) {
      host.innerHTML = UI.stateBlock({
        tone: 'error', icon: 'alert', title: 'Your dashboard didn’t load', text: UI.errorText(e),
        actions: [{ label: 'Try again', action: 'dash-retry', kind: 'primary', icon: 'refresh' }]
      });
      var btn = host.querySelector('[data-action="dash-retry"]');
      if (btn) { btn.addEventListener('click', function () { dashboard(root, tab); }); }
    });
    return null;
  }

  function revenueOf(orders) {
    return orders.reduce(function (s, o) { return s + Number(o.price || 0) * Number(o.qty || 0); }, 0);
  }

  function renderOverview(host, data, root) {
    var revenue = revenueOf(data.orders);
    var orderIds = data.orders.map(function (o) { return String(o.id); }).filter(function (v, i, a) { return a.indexOf(v) === i; });
    var units = data.orders.reduce(function (s, o) { return s + Number(o.qty || 0); }, 0);
    var pendingProducts = data.products.filter(function (p) { return p.status === 'pending'; });
    var rejected = data.products.filter(function (p) { return p.status === 'rejected'; });
    var lowStock = data.products.filter(function (p) { return p.status === 'approved' && p.active && Number(p.stock) < 10; });
    var openReturns = data.returns.filter(function (r) { return r.status === 'requested'; });
    var storeName = (data.application && data.application.store_name) ||
      ((Auth.user && Auth.user.name) ? Auth.user.name + '’s store' : 'Your store');

    // revenue per day for the last 7 days, from the paid orders the API returned
    var days = [];
    for (var i = 6; i >= 0; i--) {
      var d = new Date();
      d.setDate(d.getDate() - i);
      days.push({ key: d.toISOString().slice(0, 10), label: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getDay()], value: 0 });
    }
    data.orders.forEach(function (o) {
      var key = String(o.created_at || '').slice(0, 10);
      var hit = days.filter(function (x) { return x.key === key; })[0];
      if (hit) { hit.value += Number(o.price || 0) * Number(o.qty || 0); }
    });
    var maxDay = Math.max.apply(null, days.map(function (d) { return d.value; }).concat([1]));

    host.innerHTML =
      '<div class="row-between wrap" style="gap:var(--space-3)">' +
        '<div><h1 class="page-title">' + esc(storeName) + '</h1>' +
          '<p class="page-sub">Live numbers from your products, orders and returns.</p></div>' +
        '<div class="row" style="gap:var(--space-2)">' +
          '<a class="btn btn--primary" href="#/sell/products">' + I.svg('plus', 16) + ' Add product</a>' +
        '</div>' +
      '</div>' +

      '<div class="kpi-grid">' +
        '<div class="kpi"><span class="kpi__label">Revenue (paid orders)</span>' +
          '<span class="kpi__value">' + money(revenue) + '</span>' +
          '<span class="kpi__delta">' + units + ' item' + (units === 1 ? '' : 's') + ' sold</span></div>' +
        '<div class="kpi"><span class="kpi__label">Orders</span>' +
          '<span class="kpi__value">' + orderIds.length + '</span>' +
          '<span class="kpi__delta">Last ' + data.orders.length + ' order lines</span></div>' +
        '<div class="kpi"><span class="kpi__label">Products</span>' +
          '<span class="kpi__value">' + data.products.filter(function (p) { return p.status === 'approved' && p.active; }).length + '</span>' +
          '<span class="kpi__delta">' + pendingProducts.length + ' awaiting review</span></div>' +
        '<div class="kpi"><span class="kpi__label">Open returns</span>' +
          '<span class="kpi__value">' + openReturns.length + '</span>' +
          '<span class="kpi__delta">' + data.returns.length + ' total</span></div>' +
      '</div>' +

      '<div class="two-col">' +
        '<div class="panel">' +
          '<div class="panel__head"><h2 class="panel__title">Revenue, last 7 days</h2>' +
            '<span class="badge">' + money(revenue) + ' total</span></div>' +
          (revenue ? '<div class="chart">' + days.map(function (d) {
            return '<div class="chart__col" title="' + esc(d.label) + ': ' + money(d.value) + '">' +
              '<div class="chart__bar" style="height:' + Math.max(2, Math.round((d.value / maxDay) * 100)) + '%"></div>' +
              '<span class="chart__label">' + esc(d.label) + '</span></div>';
          }).join('') + '</div>'
          : UI.stateBlock({ icon: 'chart', title: 'No paid orders yet', text: 'Your sales chart fills in as orders are paid.' })) +
        '</div>' +
        '<div class="panel">' +
          '<div class="panel__head"><h2 class="panel__title">Needs attention</h2></div>' +
          '<div class="stack">' +
            attention(pendingProducts.length ? 'warning' : 'brand', 'clock',
              pendingProducts.length + ' product' + (pendingProducts.length === 1 ? '' : 's') + ' awaiting review',
              pendingProducts.length ? 'Our team reviews new listings before they go live.' : 'Nothing waiting on our team.',
              pendingProducts.length ? '#/sell/products' : '') +
            attention(openReturns.length ? 'danger' : 'brand', 'refresh',
              openReturns.length + ' open return request' + (openReturns.length === 1 ? '' : 's'),
              openReturns.length ? 'You can add a note for our team, but they decide.' : 'No open returns.',
              openReturns.length ? '#/sell/returns' : '') +
            attention(lowStock.length ? 'warning' : 'brand', 'package',
              lowStock.length + ' item' + (lowStock.length === 1 ? '' : 's') + ' low on stock',
              lowStock.length ? lowStock.slice(0, 2).map(function (p) { return p.title; }).join(' · ') : 'Stock levels look fine.',
              lowStock.length ? '#/sell/products' : '') +
            (rejected.length ? attention('danger', 'alert', rejected.length + ' listing' + (rejected.length === 1 ? '' : 's') + ' rejected',
              'Open the product to read the reviewer’s note.', '#/sell/products') : '') +
          '</div>' +
        '</div>' +
      '</div>' +

      '<div class="panel" style="margin-top:var(--space-3)">' +
        '<div class="panel__head"><h2 class="panel__title">Your products</h2>' +
          '<a class="section__link" href="#/sell/products">Manage all ' + I.svg('chevron-right', 14) + '</a></div>' +
        productsTable(data.products.slice(0, 6), { compact: true }) +
      '</div>';
    I.hydrate(host);
  }

  function attention(tone, icon, title, sub, href) {
    var bg = tone === 'warning' ? 'var(--warning-soft);color:var(--warning)'
      : tone === 'danger' ? 'var(--danger-soft);color:var(--danger)'
      : 'var(--brand-50);color:var(--brand-700)';
    return '<div class="attention">' +
      '<span class="attention__icon" style="background:' + bg + '">' + I.svg(icon, { size: 16 }) + '</span>' +
      '<div class="grow"><div class="t-sm strong">' + esc(title) + '</div><div class="t-xs muted">' + esc(sub) + '</div></div>' +
      (href ? '<a class="btn btn--ghost btn--sm" href="' + esc(href) + '">View</a>' : '') +
    '</div>';
  }

  function productsTable(products, opts) {
    opts = opts || {};
    if (!products.length) {
      return UI.stateBlock({
        icon: 'tag', title: 'No products yet',
        text: 'Add your first product. It goes live after our team reviews it.',
        actions: [{ label: 'Add product', href: '#/sell/products', kind: 'primary', icon: 'plus' }]
      });
    }
    return '<div style="overflow-x:auto"><table class="table">' +
      '<thead><tr><th>Product</th><th>Status</th><th class="table__num">Price</th><th class="table__num">Stock</th><th></th></tr></thead>' +
      '<tbody>' + products.map(function (p) {
        return '<tr data-product-row="' + esc(p.id) + '">' +
          '<td><div class="row" style="gap:var(--space-2)">' +
            '<span class="mini-line__media" style="width:38px;height:38px;position:relative">' + UI.media(p) + '</span>' +
            '<div><div class="cell-strong clamp-1" style="max-width:260px">' + esc(p.title) + '</div>' +
              '<div class="t-2xs subtle">#' + esc(p.id) + (p.active ? '' : ' · paused') + '</div>' +
              (p.reviewComment ? '<div class="t-2xs" style="color:var(--danger)">' + esc(p.reviewComment) + '</div>' : '') +
            '</div></div></td>' +
          '<td>' + badge(PRODUCT_STATUS, p.status) + '</td>' +
          '<td class="table__num">' + money(p.price) + '</td>' +
          '<td class="table__num">' + Number(p.stock) + '</td>' +
          '<td class="table__num">' + (opts.compact ? '' :
            '<button class="btn btn--ghost btn--icon btn--sm" type="button" data-edit-product="' + esc(p.id) + '" aria-label="Edit ' + esc(p.title) + '">' +
              I.svg('edit', 16) + '</button>') +
          '</td>' +
        '</tr>';
      }).join('') + '</tbody></table></div>';
  }

  /* ---------------- products tab ---------------- */
  function renderProducts(host, data, root) {
    var categories = window.Souqy.categories || [];
    host.innerHTML =
      '<div class="row-between wrap" style="gap:var(--space-3)">' +
        '<div><h1 class="page-title">Products</h1>' +
          '<p class="page-sub">New listings and edits to a title, description or photo go to our team for review before they go live.</p></div>' +
        '<button class="btn btn--primary" type="button" data-new-product>' + I.svg('plus', 16) + ' Add product</button>' +
      '</div>' +
      '<div data-product-form></div>' +
      '<div class="panel" style="margin-top:var(--space-3)">' +
        '<div class="panel__head"><h2 class="panel__title">All products</h2>' +
          '<span class="badge">' + data.products.length + ' total</span></div>' +
        productsTable(data.products) +
      '</div>';

    function refresh() { dashboard(root, 'products'); }

    $('[data-new-product]', host).addEventListener('click', function () {
      productForm($('[data-product-form]', host), null, categories, refresh);
    });
    $$('[data-edit-product]', host).forEach(function (btn) {
      btn.addEventListener('click', function () {
        var id = btn.getAttribute('data-edit-product');
        var product = data.products.filter(function (p) { return String(p.id) === id; })[0];
        productForm($('[data-product-form]', host), product, categories, refresh);
      });
    });
    I.hydrate(host);
  }

  function productForm(slot, product, categories, onDone) {
    var isEdit = !!product;
    var p = product || {};
    slot.innerHTML =
      '<section class="panel" style="margin-top:var(--space-3)" data-form-panel>' +
        '<div class="panel__head">' +
          '<h2 class="panel__title">' + (isEdit ? 'Edit “' + esc(p.title) + '”' : 'New product') + '</h2>' +
          '<button class="btn btn--ghost btn--icon btn--sm" type="button" data-form-close aria-label="Close">' + I.svg('close', 16) + '</button>' +
        '</div>' +
        '<form data-product-form-el>' +
          '<div class="form-grid">' +
            '<div class="field span-2"><label class="field__label" for="p-title">Title</label>' +
              '<input class="input" id="p-title" name="title" maxlength="200" value="' + esc(p.title || '') + '" required></div>' +
            '<div class="field span-2"><label class="field__label" for="p-desc">Description</label>' +
              '<textarea class="textarea" id="p-desc" name="description" rows="3" maxlength="4000">' + esc(p.description || '') + '</textarea></div>' +
            (isEdit ? '' :
            '<div class="field"><label class="field__label" for="p-cat">Category</label>' +
              '<select class="select" id="p-cat" name="categoryId">' +
                '<option value="">No category</option>' +
                categories.map(function (c) { return '<option value="' + esc(c.id) + '">' + esc(c.name) + '</option>'; }).join('') +
              '</select></div>') +
            '<div class="field"><label class="field__label" for="p-price">Price (' + esc((window.CFG || {}).CURRENCY || 'EGP') + ')</label>' +
              '<input class="input" id="p-price" name="price" type="number" min="1" step="0.01" value="' + (p.price != null ? esc(p.price) : '') + '" required></div>' +
            (isEdit ? '' :
            '<div class="field"><label class="field__label" for="p-old">Was price <span class="subtle" style="font-weight:400">(optional)</span></label>' +
              '<input class="input" id="p-old" name="oldPrice" type="number" min="0" step="0.01" placeholder="Shows a discount badge"></div>') +
            '<div class="field"><label class="field__label" for="p-stock">Stock</label>' +
              '<input class="input" id="p-stock" name="stock" type="number" min="0" step="1" value="' + (p.stock != null ? esc(p.stock) : '0') + '" required></div>' +
            '<div class="field span-2"><label class="field__label" for="p-image">Photo</label>' +
              '<input class="input" id="p-image" name="image" type="file" accept="image/jpeg,image/png,image/webp">' +
              '<span class="field__hint">JPEG, PNG or WebP, up to 5 MB. Uploaded to a private bucket and published when our team approves the listing.</span></div>' +
            (isEdit ?
            '<div class="field span-2"><label class="row" style="gap:var(--space-2);font-size:var(--text-sm)">' +
              '<input type="checkbox" name="active"' + (p.active ? ' checked' : '') + '> Visible to buyers when approved</label></div>' : '') +
          '</div>' +
          '<div class="row" style="gap:var(--space-2);margin-top:var(--space-3)">' +
            '<button class="btn btn--primary" type="submit">' + (isEdit ? 'Save changes' : 'Submit for review') + '</button>' +
            '<span class="t-xs subtle">' + (isEdit
              ? 'Changing the title, description or photo sends the listing back for review. Price and stock update immediately.'
              : 'Your product stays hidden until our team approves it.') + '</span>' +
          '</div>' +
        '</form>' +
      '</section>';

    var form = $('[data-product-form-el]', slot);
    $('[data-form-close]', slot).addEventListener('click', function () { slot.innerHTML = ''; });
    if (slot.scrollIntoView) { slot.scrollIntoView({ behavior: 'smooth', block: 'start' }); }

    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var btn = form.querySelector('button[type="submit"]');
      var title = form.querySelector('[name="title"]').value.trim();
      var price = Number(form.querySelector('[name="price"]').value);
      if (!title || !(price > 0)) {
        UI.toast({ type: 'error', title: 'Title and price are required', message: 'A price above zero, and a title buyers can search for.' });
        return;
      }
      var fileEl = form.querySelector('[name="image"]');
      var file = fileEl && fileEl.files && fileEl.files[0];
      btn.disabled = true;
      var label = btn.textContent;
      btn.textContent = file ? 'Uploading photo…' : 'Saving…';

      var upload = file
        ? API.uploadUrl(file.type).then(function (up) {
            if (!up || !up.url) { throw new Error('Storage is not configured on this server (MEDIA_BUCKET).'); }
            return Api.uploadFile(up, file);
          })
        : Promise.resolve(null);

      upload.then(function (key) {
        if (isEdit) {
          var body = {
            price: price,
            stock: Number(form.querySelector('[name="stock"]').value) || 0,
            active: !!form.querySelector('[name="active"]').checked
          };
          // only send the fields that need a new review when they really changed
          if (title !== p.title) { body.title = title; }
          var desc = form.querySelector('[name="description"]').value.trim();
          if (desc !== String(p.description || '')) { body.description = desc; }
          if (key) { body.imageKey = key; }
          return API.updateProduct(p.id, body).then(function (res) {
            UI.toast({
              title: 'Saved',
              message: res && res.status === 'pending' ? 'The listing is back in review until our team approves the change.' : 'Your product was updated.'
            });
          });
        }
        var createBody = {
          title: title,
          description: form.querySelector('[name="description"]').value.trim(),
          price: price,
          stock: Number(form.querySelector('[name="stock"]').value) || 0
        };
        var cat = form.querySelector('[name="categoryId"]');
        if (cat && cat.value) { createBody.categoryId = Number(cat.value); }
        var oldPrice = form.querySelector('[name="oldPrice"]');
        if (oldPrice && Number(oldPrice.value) > 0) { createBody.oldPrice = Number(oldPrice.value); }
        if (key) { createBody.imageKey = key; }
        return API.createProduct(createBody).then(function () {
          UI.toast({ title: 'Sent for review', message: 'Our team reviews new listings before they go live.' });
        });
      }).then(function () {
        onDone();
      }).catch(function (err) {
        btn.disabled = false;
        btn.textContent = label;
        if (err.status === 501) {
          UI.toast({ type: 'error', title: 'Photo upload isn’t configured', message: 'The server needs MEDIA_BUCKET set before products can carry a photo.' });
          return;
        }
        UI.toast({ type: 'error', title: 'The product wasn’t saved', message: UI.errorText(err) });
      });
    });
  }

  /* ---------------- orders tab ---------------- */
  function renderOrders(host, data) {
    host.innerHTML =
      '<div><h1 class="page-title">Orders</h1>' +
        '<p class="page-sub">Paid order lines that contain your products.</p></div>' +
      '<div class="panel" style="margin-top:var(--space-3)">' +
        (data.orders.length ?
          '<div style="overflow-x:auto"><table class="table">' +
            '<thead><tr><th>Order</th><th>Item</th><th class="table__num">Qty</th><th class="table__num">Line total</th><th>Ship to</th></tr></thead>' +
            '<tbody>' + data.orders.map(function (o) {
              return '<tr>' +
                '<td><div class="cell-strong">#' + esc(o.id) + '</div>' +
                  '<div class="t-2xs subtle">' + esc(dateText(o.created_at)) + '</div></td>' +
                '<td><div class="clamp-1" style="max-width:260px">' + esc(o.title) + '</div>' +
                  '<div class="t-2xs subtle">' + esc(o.status) + '</div></td>' +
                '<td class="table__num">' + Number(o.qty) + '</td>' +
                '<td class="table__num">' + money(Number(o.price) * Number(o.qty)) + '</td>' +
                '<td><div class="t-xs" style="max-width:260px">' + esc(o.address || '') + '</div></td>' +
              '</tr>';
            }).join('') + '</tbody></table></div>'
          : UI.stateBlock({ icon: 'package', title: 'No paid orders yet', text: 'Orders appear here as soon as a buyer pays.' })) +
      '</div>';
  }

  /* ---------------- returns tab ---------------- */
  function renderReturns(host, data, root) {
    host.innerHTML =
      '<div><h1 class="page-title">Returns</h1>' +
        '<p class="page-sub">You can add a note for our review team. They make the decision and issue the refund.</p></div>' +
      (data.returns.length ? data.returns.map(function (r) {
        var canNote = r.status === 'requested' || r.status === 'approved';
        return '<section class="panel" style="margin-top:var(--space-3)" data-return="' + esc(r.id) + '">' +
          '<div class="panel__head">' +
            '<div><h2 class="panel__title">Return #' + esc(r.id) + '</h2>' +
              '<div class="t-xs subtle">Order #' + esc(r.order_id) + ' · ' + esc(dateText(r.created_at)) + '</div></div>' +
            badge(RETURN_STATUS, r.status) +
          '</div>' +
          '<div class="t-sm strong">' + esc(r.title || 'Item') + ' · qty ' + Number(r.qty || 1) + '</div>' +
          '<div class="t-sm muted" style="margin-top:var(--space-1)">' + esc(r.reason || '') + '</div>' +
          (r.merchant_note ? '<div class="inline-note" style="margin-top:var(--space-2)">' + I.svg('chat', 16) +
            '<span>Your note: ' + esc(r.merchant_note) + '</span></div>' : '') +
          (canNote ?
            '<div class="row" style="gap:var(--space-2);margin-top:var(--space-2)">' +
              '<input class="input" style="flex:1" placeholder="Add a note for our team" data-note-input="' + esc(r.id) + '" maxlength="1000" value="' + esc(r.merchant_note || '') + '">' +
              '<button class="btn btn--secondary" type="button" data-note-save="' + esc(r.id) + '">Save note</button>' +
            '</div>' : '') +
        '</section>';
      }).join('')
      : '<div class="panel" style="margin-top:var(--space-3)">' +
        UI.stateBlock({ icon: 'refresh', title: 'No returns', text: 'Return requests for your products appear here.' }) + '</div>');

    $$('[data-note-save]', host).forEach(function (btn) {
      btn.addEventListener('click', function () {
        var id = btn.getAttribute('data-note-save');
        var input = host.querySelector('[data-note-input="' + id + '"]');
        btn.disabled = true;
        API.merchantReturnNote(id, input.value.trim()).then(function () {
          UI.toast({ title: 'Note saved', message: 'Our team sees it when they review the return.' });
        }).catch(function (e) {
          UI.toast({ type: 'error', title: 'The note wasn’t saved', message: UI.errorText(e) });
        }).then(function () { btn.disabled = false; });
      });
    });
  }

  window.SouqyViews = window.SouqyViews || {};
  window.SouqyViews.sell = view;
})();
