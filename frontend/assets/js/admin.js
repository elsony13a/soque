/* ============================================================
   Souqy — Admin and returns team
   Data: /api/admin/* and /api/team/* (backend/src/phase2.js).
   Roles come from the Cognito token and are checked again on the
   server for every request; this page only mirrors that.
     admins        -> applications, product review, merchants
     returns-team  -> the returns queue
     admins, returns-team, support-team -> the support inbox

   The support inbox is the team side of the site chat: it lists the buyer
   threads stored by lambda/chat and replies over the same WebSocket
   (assets/js/support.js). Which accounts may use it is decided by the
   Lambda from the Cognito groups in the token, not by this page.
   ============================================================ */
(function () {
  'use strict';

  var UI = window.SouqyUI;
  var Api = window.SouqyAPI;
  var API = Api.API;
  var Auth = Api.Auth;
  var I = window.Icons;
  var $ = UI.$, $$ = UI.$$, esc = UI.esc, money = UI.money;

  var RETURN_STATUSES = ['requested', 'approved', 'rejected', 'refund_pending', 'refunded', 'refund_failed'];
  var RETURN_LABEL = {
    requested: { label: 'Requested', cls: 'badge--warning' },
    approved: { label: 'Approved', cls: 'badge--brand-soft' },
    rejected: { label: 'Rejected', cls: 'badge--dark' },
    refund_pending: { label: 'Refund pending', cls: 'badge--brand-soft' },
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
    return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) + ' · ' +
      d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  }

  function nav(user, tab) {
    var items = [];
    if (user.admin) {
      items.push({ key: 'applications', label: 'Seller applications', icon: 'store' });
      items.push({ key: 'products', label: 'Product review', icon: 'tag' });
      items.push({ key: 'merchants', label: 'Sellers', icon: 'users' });
    }
    if (user.team) { items.push({ key: 'returns', label: 'Returns queue', icon: 'refresh' }); }
    if (isStaff(user)) { items.push({ key: 'support', label: 'Support inbox', icon: 'headset' }); }
    return '<div class="auth-tabs" style="flex-wrap:wrap;max-width:none">' +
      items.map(function (t) {
        return '<a href="#/admin' + (t.key === 'applications' ? '' : '/' + t.key) + '" class="' + (t.key === tab ? 'is-active' : '') +
          '" style="display:flex;align-items:center;justify-content:center;gap:6px;text-decoration:none">' +
          I.svg(t.icon, 15) + esc(t.label) + '</a>';
      }).join('') + '</div>';
  }

  // admins, returns-team and support-team all reach this area; each tab has its own rule
  function isStaff(user) { return !!(user && (user.admin || user.team || user.support)); }

  function view(root, tab, status) {
    tab = tab || 'applications';
    document.title = 'Admin — Souqy';
    // leaving the Support tab must close its socket
    if (window.SouqySupport) { window.SouqySupport.stop(); }

    if (!Auth.user) {
      root.innerHTML = UI.stateBlock({
        icon: 'lock', title: 'Sign in to open the admin area',
        text: 'Admin and returns-team accounts are Cognito groups on your account.',
        actions: [{ label: 'Sign in', href: '#/account', kind: 'primary' }]
      });
      return null;
    }
    var user = Auth.user;
    if (!isStaff(user)) {
      root.innerHTML = UI.stateBlock({
        icon: 'shield', title: 'This area needs a staff account',
        text: 'Your account doesn’t carry the admins, returns-team or support-team role. Ask the account owner to add it in Cognito.',
        actions: [{ label: 'Back to the storefront', href: '#/', kind: 'primary' }]
      });
      return null;
    }

    var allowed = (tab === 'returns' && user.team) ||
      (tab === 'support' && isStaff(user)) ||
      (tab !== 'returns' && tab !== 'support' && user.admin);
    if (!allowed) { tab = user.admin ? 'applications' : user.team ? 'returns' : 'support'; }
    var roles = [user.admin ? 'admin' : '', user.team ? 'returns team' : '', user.support ? 'support team' : '']
      .filter(Boolean).join(' · ');

    root.innerHTML =
      '<nav class="breadcrumb" aria-label="Breadcrumb"><a href="#/">Home</a>' + UI.icon('chevron-right') +
        '<span class="breadcrumb__current">Admin</span></nav>' +
      '<div class="row-between wrap" style="gap:var(--space-2);margin-bottom:var(--space-3)">' +
        '<div><h1 class="page-title">Operations</h1>' +
          '<p class="page-sub">Seller applications, product review, returns' + (isStaff(user) ? ' and buyer messages' : '') +
            '. Every action is checked again on the server.</p></div>' +
        '<span class="badge badge--brand-soft">' + esc(roles) + '</span>' +
      '</div>' +
      nav(user, tab) +
      '<div data-admin-body><div class="panel"><div class="sk sk--line sk--w40"></div>' +
        '<div class="sk" style="height:80px;border-radius:var(--radius-lg);margin-top:var(--space-3)"></div></div></div>';

    var host = $('[data-admin-body]', root);
    if (tab === 'support') { renderSupport(host, root); }
    else if (tab === 'returns') { renderReturns(host, root, status); }
    else if (tab === 'products') { renderProducts(host, root, status); }
    else if (tab === 'merchants') { renderMerchants(host, root); }
    else { renderApplications(host, root, status); }
    return null;
  }

  function fail(host, e, retry) {
    host.innerHTML = UI.stateBlock({
      tone: 'error', icon: 'alert', title: 'This queue didn’t load', text: UI.errorText(e),
      actions: [{ label: 'Try again', action: 'admin-retry', kind: 'primary', icon: 'refresh' }]
    });
    var btn = host.querySelector('[data-action="admin-retry"]');
    if (btn) { btn.addEventListener('click', retry); }
  }

  function statusTabs(current, list, hrefFor) {
    return '<div class="filter-row" role="group" aria-label="Filter by status" style="margin-bottom:var(--space-3)">' +
      list.map(function (s) {
        return '<a class="chip' + (s === current ? ' is-active' : '') + '" href="' + hrefFor(s) + '" style="text-decoration:none">' +
          esc(RETURN_LABEL[s] ? RETURN_LABEL[s].label : s.charAt(0).toUpperCase() + s.slice(1)) + '</a>';
      }).join('') + '</div>';
  }

  /* ---------------- seller applications ---------------- */
  function renderApplications(host, root, status) {
    status = ['pending', 'approved', 'rejected'].indexOf(status) > -1 ? status : 'pending';
    host.innerHTML = statusTabs(status, ['pending', 'approved', 'rejected'], function (s) {
      return '#/admin/applications/' + s;
    }) + '<div data-list><div class="sk" style="height:110px;border-radius:var(--radius-lg)"></div></div>';

    var list = $('[data-list]', host);
    API.adminApplications(status).then(function (apps) {
      if (!apps || !apps.length) {
        list.innerHTML = UI.stateBlock({
          icon: 'store', title: 'Nothing ' + (status === 'pending' ? 'waiting' : status),
          text: status === 'pending' ? 'New seller applications land here for review.' : 'No applications with this status.'
        });
        return;
      }
      list.innerHTML = apps.map(function (a) {
        var pending = a.status === 'pending';
        return '<section class="panel" style="margin-bottom:var(--space-3)" data-app="' + esc(a.id) + '">' +
          '<div class="panel__head">' +
            '<div><h2 class="panel__title">' + esc(a.store_name) + '</h2>' +
              '<div class="t-xs subtle">' + esc(a.username) + (a.email ? ' · ' + esc(a.email) : '') + ' · ' + esc(dateText(a.created_at)) + '</div></div>' +
            badge({ pending: { label: 'Pending', cls: 'badge--warning' }, approved: { label: 'Approved', cls: 'badge--success' }, rejected: { label: 'Rejected', cls: 'badge--dark' } }, a.status) +
          '</div>' +
          '<div class="form-grid">' +
            '<div class="field span-2"><span class="field__label">What they sell</span>' +
              '<div class="t-sm">' + esc(a.business_info) + '</div></div>' +
            '<div class="field"><span class="field__label">Commercial registration</span>' +
              '<div class="t-sm strong">' + esc(a.commercial_reg) + '</div></div>' +
            '<div class="field"><span class="field__label">User id</span>' +
              '<div class="t-2xs subtle" style="word-break:break-all">' + esc(a.user_id) + '</div></div>' +
          '</div>' +
          (a.review_comment ? '<div class="inline-note" style="margin-top:var(--space-2)">' + I.svg('chat', 16) +
            '<span>Reviewer note: ' + esc(a.review_comment) + '</span></div>' : '') +
          (pending ?
            '<div class="row wrap" style="gap:var(--space-2);margin-top:var(--space-3)">' +
              '<input class="input" style="flex:1;min-width:220px" placeholder="Comment (required to reject)" data-comment="' + esc(a.id) + '" maxlength="500">' +
              '<button class="btn btn--primary" type="button" data-approve="' + esc(a.id) + '">' + I.svg('check', 16) + ' Approve</button>' +
              '<button class="btn btn--secondary" type="button" data-reject="' + esc(a.id) + '">Reject</button>' +
            '</div>' : '') +
        '</section>';
      }).join('');

      function decide(id, decision) {
        var input = list.querySelector('[data-comment="' + id + '"]');
        var comment = input ? input.value.trim() : '';
        if (decision === 'reject' && !comment) {
          if (input) { input.classList.add('input--invalid'); input.focus(); }
          UI.toast({ type: 'error', title: 'A note is required to reject', message: 'The seller sees this note, so say what to fix.' });
          return;
        }
        var buttons = $$('[data-approve="' + id + '"], [data-reject="' + id + '"]', list);
        buttons.forEach(function (b) { b.disabled = true; });
        API.reviewApplication(id, decision, comment).then(function (res) {
          UI.toast({
            title: decision === 'approve' ? 'Seller approved' : 'Application rejected',
            message: (res && res.note) ? res.note : 'The seller sees the decision on their dashboard.'
          });
          renderApplications(host, root, status);
        }).catch(function (e) {
          buttons.forEach(function (b) { b.disabled = false; });
          UI.toast({ type: 'error', title: 'The decision wasn’t saved', message: UI.errorText(e) });
        });
      }

      $$('[data-approve]', list).forEach(function (b) {
        b.addEventListener('click', function () { decide(b.getAttribute('data-approve'), 'approve'); });
      });
      $$('[data-reject]', list).forEach(function (b) {
        b.addEventListener('click', function () { decide(b.getAttribute('data-reject'), 'reject'); });
      });
    }).catch(function (e) { fail(host, e, function () { renderApplications(host, root, status); }); });
  }

  /* ---------------- product review ---------------- */
  function renderProducts(host, root, status) {
    status = ['pending', 'approved', 'rejected'].indexOf(status) > -1 ? status : 'pending';
    host.innerHTML = statusTabs(status, ['pending', 'approved', 'rejected'], function (s) {
      return '#/admin/products/' + s;
    }) + '<div data-list><div class="sk" style="height:110px;border-radius:var(--radius-lg)"></div></div>';

    var list = $('[data-list]', host);
    API.adminProducts(status).then(function (products) {
      if (!products || !products.length) {
        list.innerHTML = UI.stateBlock({
          icon: 'tag', title: 'Nothing ' + (status === 'pending' ? 'waiting' : status),
          text: status === 'pending' ? 'New merchant listings land here before they go live.' : 'No products with this status.'
        });
        return;
      }
      list.innerHTML = products.map(function (p) {
        var pending = p.status === 'pending';
        return '<section class="panel" style="margin-bottom:var(--space-3)" data-product="' + esc(p.id) + '">' +
          '<div class="row" style="gap:var(--space-3);align-items:flex-start">' +
            '<span class="mini-line__media" style="width:76px;height:76px;position:relative;flex:none">' + UI.media(p) + '</span>' +
            '<div class="grow">' +
              '<div class="row-between wrap" style="gap:var(--space-2)">' +
                '<div><div class="t-md strong">' + esc(p.title) + '</div>' +
                  '<div class="t-xs subtle">' + esc(p.merchant || '') + ' · ' + esc(p.category || 'no category') + ' · #' + esc(p.id) + '</div></div>' +
                '<div class="row" style="gap:var(--space-2)">' + badge({ pending: { label: 'Pending', cls: 'badge--warning' }, approved: { label: 'Live', cls: 'badge--success' }, rejected: { label: 'Rejected', cls: 'badge--dark' } }, p.status) +
                  '<span class="price" style="font-size:var(--text-md)">' + money(p.price) + '</span></div>' +
              '</div>' +
              '<div class="t-sm muted clamp-2" style="margin-top:var(--space-1)">' + esc(p.description || '') + '</div>' +
              '<div class="t-xs subtle" style="margin-top:var(--space-1)">Stock ' + Number(p.stock) + '</div>' +
              (p.reviewComment ? '<div class="inline-note" style="margin-top:var(--space-2)">' + I.svg('chat', 16) +
                '<span>Reviewer note: ' + esc(p.reviewComment) + '</span></div>' : '') +
              (pending ?
                '<div class="row wrap" style="gap:var(--space-2);margin-top:var(--space-3)">' +
                  '<input class="input" style="flex:1;min-width:220px" placeholder="Comment (required to reject)" data-comment="' + esc(p.id) + '" maxlength="500">' +
                  '<button class="btn btn--primary" type="button" data-approve="' + esc(p.id) + '">' + I.svg('check', 16) + ' Approve</button>' +
                  '<button class="btn btn--secondary" type="button" data-reject="' + esc(p.id) + '">Reject</button>' +
                '</div>' : '') +
            '</div>' +
          '</div>' +
        '</section>';
      }).join('');

      function decide(id, decision) {
        var input = list.querySelector('[data-comment="' + id + '"]');
        var comment = input ? input.value.trim() : '';
        if (decision === 'reject' && !comment) {
          if (input) { input.classList.add('input--invalid'); input.focus(); }
          UI.toast({ type: 'error', title: 'A note is required to reject', message: 'The seller sees this note on their product.' });
          return;
        }
        var buttons = $$('[data-approve="' + id + '"], [data-reject="' + id + '"]', list);
        buttons.forEach(function (b) { b.disabled = true; });
        API.reviewProduct(id, decision, comment).then(function () {
          UI.toast({ title: decision === 'approve' ? 'Product approved' : 'Product rejected' });
          renderProducts(host, root, status);
        }).catch(function (e) {
          buttons.forEach(function (b) { b.disabled = false; });
          UI.toast({ type: 'error', title: 'The decision wasn’t saved', message: UI.errorText(e) });
        });
      }
      $$('[data-approve]', list).forEach(function (b) {
        b.addEventListener('click', function () { decide(b.getAttribute('data-approve'), 'approve'); });
      });
      $$('[data-reject]', list).forEach(function (b) {
        b.addEventListener('click', function () { decide(b.getAttribute('data-reject'), 'reject'); });
      });
    }).catch(function (e) { fail(host, e, function () { renderProducts(host, root, status); }); });
  }

  /* ---------------- sellers ---------------- */
  function renderMerchants(host, root) {
    host.innerHTML = '<div data-list><div class="sk" style="height:110px;border-radius:var(--radius-lg)"></div></div>';
    var list = $('[data-list]', host);
    API.adminMerchants().then(function (rows) {
      if (!rows || !rows.length) {
        list.innerHTML = UI.stateBlock({ icon: 'users', title: 'No sellers yet', text: 'Approved sellers appear here.' });
        return;
      }
      list.innerHTML = '<div class="panel"><div class="panel__head"><h2 class="panel__title">Sellers</h2>' +
        '<span class="badge">' + rows.length + '</span></div>' +
        '<div style="overflow-x:auto"><table class="table"><thead><tr>' +
          '<th>Store</th><th class="table__num">Products</th><th>Since</th><th>State</th><th></th>' +
        '</tr></thead><tbody>' + rows.map(function (m) {
          return '<tr data-merchant="' + esc(m.user_id) + '">' +
            '<td><div class="cell-strong">' + esc(m.store_name) + '</div>' +
              '<div class="t-2xs subtle" style="word-break:break-all">' + esc(m.user_id) + '</div></td>' +
            '<td class="table__num">' + Number(m.products || 0) + '</td>' +
            '<td class="t-xs subtle">' + esc(dateText(m.approved_at)) + '</td>' +
            '<td>' + (m.banned
              ? '<span class="badge badge--danger">Suspended</span>'
              : '<span class="badge badge--success">Active</span>') +
              (m.banned && m.ban_reason ? '<div class="t-2xs subtle">' + esc(m.ban_reason) + '</div>' : '') + '</td>' +
            '<td class="table__num">' +
              (m.banned
                ? '<button class="btn btn--ghost btn--sm" type="button" data-unban="' + esc(m.user_id) + '">Restore</button>'
                : '<button class="btn btn--ghost btn--sm" type="button" data-ban="' + esc(m.user_id) + '">Suspend</button>') +
            '</td>' +
          '</tr>';
        }).join('') + '</tbody></table></div></div>';

      $$('[data-ban]', list).forEach(function (b) {
        b.addEventListener('click', function () {
          var reason = window.prompt('Why are you suspending this seller? Their products are hidden immediately.');
          if (!reason || !reason.trim()) { return; }
          b.disabled = true;
          API.banMerchant(b.getAttribute('data-ban'), true, reason.trim()).then(function () {
            UI.toast({ title: 'Seller suspended', message: 'All of their products are hidden from buyers.' });
            renderMerchants(host, root);
          }).catch(function (e) {
            b.disabled = false;
            UI.toast({ type: 'error', title: 'The seller wasn’t suspended', message: UI.errorText(e) });
          });
        });
      });
      $$('[data-unban]', list).forEach(function (b) {
        b.addEventListener('click', function () {
          b.disabled = true;
          API.banMerchant(b.getAttribute('data-unban'), false, '').then(function () {
            UI.toast({ title: 'Seller restored', message: 'Their approved products are visible again.' });
            renderMerchants(host, root);
          }).catch(function (e) {
            b.disabled = false;
            UI.toast({ type: 'error', title: 'The seller wasn’t restored', message: UI.errorText(e) });
          });
        });
      });
    }).catch(function (e) { fail(host, e, function () { renderMerchants(host, root); }); });
  }

  /* ---------------- returns queue ---------------- */
  function renderReturns(host, root, status) {
    status = RETURN_STATUSES.indexOf(status) > -1 ? status : 'requested';
    host.innerHTML = statusTabs(status, RETURN_STATUSES, function (s) { return '#/admin/returns/' + s; }) +
      '<div data-list><div class="sk" style="height:120px;border-radius:var(--radius-lg)"></div></div>';

    var list = $('[data-list]', host);
    API.teamReturns(status).then(function (rows) {
      if (!rows || !rows.length) {
        list.innerHTML = UI.stateBlock({
          icon: 'refresh', title: 'Nothing in “' + (RETURN_LABEL[status] ? RETURN_LABEL[status].label : status) + '”',
          text: 'Returns move through requested → approved → refund_pending → refunded.'
        });
        return;
      }
      list.innerHTML = rows.map(function (r) {
        var photos = r.photos || [];
        return '<section class="panel" style="margin-bottom:var(--space-3)" data-return="' + esc(r.id) + '">' +
          '<div class="panel__head">' +
            '<div><h2 class="panel__title">Return #' + esc(r.id) + '</h2>' +
              '<div class="t-xs subtle">Order #' + esc(r.order_id) + ' · item #' + esc(r.order_item_id) + ' · ' + esc(dateText(r.created_at)) + '</div></div>' +
            '<div class="row" style="gap:var(--space-2)">' + badge(RETURN_LABEL, r.status) +
              '<span class="price" style="font-size:var(--text-md)">' + money(r.refund) + '</span></div>' +
          '</div>' +
          '<div class="t-sm strong">' + esc(r.title || 'Item') + ' · qty ' + Number(r.qty) + '</div>' +
          '<div class="t-sm muted" style="margin-top:var(--space-1)">' + esc(r.reason || '') + '</div>' +
          '<div class="t-2xs subtle" style="margin-top:var(--space-1)">Buyer ' + esc(r.user_id) + ' · seller ' + esc(r.merchant_id) + '</div>' +
          (photos.length ?
            '<div class="row" style="gap:var(--space-2);margin-top:var(--space-2);flex-wrap:wrap">' +
              photos.map(function (url, i) {
                return '<a href="' + esc(url) + '" target="_blank" rel="noopener" class="mini-line__media" style="width:64px;height:64px;position:relative">' +
                  '<img src="' + esc(url) + '" alt="Return photo ' + (i + 1) + '" data-fallback></a>';
              }).join('') + '</div>'
            : '<div class="t-2xs subtle" style="margin-top:var(--space-2)">No photos attached.</div>') +
          (r.merchant_note ? '<div class="inline-note" style="margin-top:var(--space-2)">' + I.svg('store', 16) +
            '<span>Seller note: ' + esc(r.merchant_note) + '</span></div>' : '') +
          (r.team_note ? '<div class="inline-note" style="margin-top:var(--space-2)">' + I.svg('chat', 16) +
            '<span>Team note: ' + esc(r.team_note) + '</span></div>' : '') +
          (r.refund_ref ? '<div class="t-2xs subtle" style="margin-top:var(--space-1)">Refund reference ' + esc(r.refund_ref) + '</div>' : '') +
          actionsFor(r) +
        '</section>';
      }).join('');

      $$('[data-decision]', list).forEach(function (b) {
        b.addEventListener('click', function () {
          var id = b.getAttribute('data-return-id');
          var decision = b.getAttribute('data-decision');
          var input = list.querySelector('[data-note="' + id + '"]');
          var note = input ? input.value.trim() : '';
          if (decision === 'reject' && !note) {
            if (input) { input.classList.add('input--invalid'); input.focus(); }
            UI.toast({ type: 'error', title: 'A note is required to reject', message: 'The buyer sees this note.' });
            return;
          }
          b.disabled = true;
          API.teamDecision(id, decision, note).then(function () {
            UI.toast({ title: decision === 'approve' ? 'Return approved' : 'Return rejected' });
            renderReturns(host, root, status);
          }).catch(function (e) {
            b.disabled = false;
            UI.toast({ type: 'error', title: 'The decision wasn’t saved', message: UI.errorText(e) });
          });
        });
      });

      $$('[data-received]', list).forEach(function (b) {
        b.addEventListener('click', function () {
          var id = b.getAttribute('data-return-id');
          var resellable = list.querySelector('[data-resellable="' + id + '"]').checked;
          var input = list.querySelector('[data-note="' + id + '"]');
          b.disabled = true;
          API.teamReceived(id, resellable, input ? input.value.trim() : '').then(function (res) {
            if (res && res.ok) {
              UI.toast({ title: 'Refund issued', message: 'Reference ' + (res.refundRef || '') + (resellable ? ' · stock restored' : ' · item not restocked') });
            } else {
              UI.toast({ type: 'error', title: 'Refund failed', message: 'The gateway refused it. Retry from the refund_failed queue.' });
            }
            renderReturns(host, root, status);
          }).catch(function (e) {
            b.disabled = false;
            UI.toast({ type: 'error', title: 'The item wasn’t marked received', message: UI.errorText(e) });
          });
        });
      });

      $$('[data-retry]', list).forEach(function (b) {
        b.addEventListener('click', function () {
          b.disabled = true;
          API.teamRetryRefund(b.getAttribute('data-return-id')).then(function (res) {
            UI.toast({
              title: res && res.ok ? 'Refund issued' : 'Refund still failing',
              message: res && res.ok ? 'Reference ' + (res.refundRef || '') : 'The gateway refused again. Check the payment provider.'
            });
            renderReturns(host, root, status);
          }).catch(function (e) {
            b.disabled = false;
            UI.toast({ type: 'error', title: 'The retry didn’t run', message: UI.errorText(e) });
          });
        });
      });
    }).catch(function (e) { fail(host, e, function () { renderReturns(host, root, status); }); });
  }

  function actionsFor(r) {
    if (r.status === 'requested') {
      return '<div class="row wrap" style="gap:var(--space-2);margin-top:var(--space-3)">' +
        '<input class="input" style="flex:1;min-width:220px" placeholder="Note for the buyer (required to reject)" data-note="' + esc(r.id) + '" maxlength="500">' +
        '<button class="btn btn--primary" type="button" data-decision="approve" data-return-id="' + esc(r.id) + '">' + I.svg('check', 16) + ' Approve</button>' +
        '<button class="btn btn--secondary" type="button" data-decision="reject" data-return-id="' + esc(r.id) + '">Reject</button>' +
      '</div>';
    }
    if (r.status === 'approved') {
      return '<div class="row wrap" style="gap:var(--space-2);margin-top:var(--space-3);align-items:center">' +
        '<label class="row t-sm" style="gap:6px"><input type="checkbox" data-resellable="' + esc(r.id) + '" checked> Resellable (restock it)</label>' +
        '<input class="input" style="flex:1;min-width:200px" placeholder="Inspection note" data-note="' + esc(r.id) + '" maxlength="500">' +
        '<button class="btn btn--primary" type="button" data-received="1" data-return-id="' + esc(r.id) + '">Item received · refund</button>' +
      '</div>';
    }
    if (r.status === 'refund_failed') {
      return '<div class="row" style="gap:var(--space-2);margin-top:var(--space-3)">' +
        '<button class="btn btn--primary" type="button" data-retry="1" data-return-id="' + esc(r.id) + '">' + I.svg('refresh', 16) + ' Retry refund</button>' +
        '<span class="t-xs subtle">Same idempotency key, so a retry can never pay twice.</span></div>';
    }
    return '';
  }

  /* ============================================================
     Support inbox
     Left: the stored conversations, newest message first.
     Right: the open thread and a reply box.
     Live updates arrive on the socket (assets/js/support.js):
       inbox   -> a buyer wrote in a thread that is not open
       message -> a message in the thread that is open
     ============================================================ */
  function initials(text) {
    var local = String(text || '?').split('@')[0].replace(/[^A-Za-z0-9]+/g, ' ').trim();
    var parts = local.split(/\s+/).filter(Boolean);
    if (!parts.length) { return '?'; }
    var first = parts[0].charAt(0);
    var second = parts[1] ? parts[1].charAt(0) : parts[0].charAt(1) || '';
    return (first + second).toUpperCase();
  }

  function clockTime(iso) {
    var d = new Date(iso);
    if (isNaN(d.getTime())) { return ''; }
    return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  }

  function dayLabel(iso) {
    var d = new Date(iso);
    if (isNaN(d.getTime())) { return ''; }
    if (d.toDateString() === new Date().toDateString()) { return 'Today'; }
    return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  }

  function renderSupport(host, root) {
    var S = window.SouqySupport;
    var me = Auth.user;

    if (!S) {
      host.innerHTML = UI.stateBlock({
        tone: 'error', icon: 'alert', title: 'The inbox didn’t load',
        text: 'assets/js/support.js is not on this page. Check index.html.'
      });
      return;
    }

    var ui = { items: [], open: null, messages: [], unread: {}, typing: '', typingTimer: null, sent: {} };

    host.innerHTML =
      '<div class="inbox">' +
        '<section class="panel inbox__list-col">' +
          '<div class="inbox__list-head">' +
            '<div><h2 class="panel__title">Conversations</h2>' +
              '<div class="t-xs subtle" data-conv-count>Loading…</div></div>' +
            '<button class="btn btn--ghost btn--sm" type="button" data-inbox-refresh title="Reload the list">' + I.svg('refresh', 15) + '</button>' +
          '</div>' +
          '<div class="inbox__list" data-conv-list>' +
            '<div style="padding:var(--space-3)"><div class="sk sk--line sk--w70"></div>' +
            '<div class="sk" style="height:44px;border-radius:var(--radius-md);margin-top:var(--space-2)"></div>' +
            '<div class="sk" style="height:44px;border-radius:var(--radius-md);margin-top:var(--space-2)"></div></div>' +
          '</div>' +
        '</section>' +
        '<section class="panel inbox__thread">' +
          '<div class="inbox__thread-head" data-thread-head></div>' +
          '<div class="chat-banner" data-inbox-banner hidden></div>' +
          '<div class="chat-body inbox__thread-body" data-thread-body role="log" aria-live="polite"></div>' +
          '<div class="inbox__composer" data-composer hidden>' +
            '<div class="chat-input-row" data-input-row>' +
              '<textarea class="chat-input" data-reply rows="1" placeholder="Write a reply…" aria-label="Reply to the buyer"></textarea>' +
              '<button class="chat-send" type="button" data-send disabled aria-label="Send reply">' + I.svg('send', 16) + '</button>' +
            '</div>' +
            '<div class="chat-footnote">' + I.svg('lock', 10) + ' The buyer reads this in the site chat</div>' +
          '</div>' +
        '</section>' +
      '</div>';

    var listEl = $('[data-conv-list]', host);
    var countEl = $('[data-conv-count]', host);
    var headEl = $('[data-thread-head]', host);
    var bannerEl = $('[data-inbox-banner]', host);
    var bodyEl = $('[data-thread-body]', host);
    var composerEl = $('[data-composer]', host);
    var replyEl = $('[data-reply]', host);
    var sendBtn = $('[data-send]', host);

    function statusChip() {
      var st = S.status();
      if (st === 'connected') { return { text: 'Live', cls: 'badge--success' }; }
      if (st === 'unconfigured') { return { text: 'Not switched on', cls: 'badge--dark' }; }
      if (st === 'signedout') { return { text: 'Signed out', cls: 'badge--dark' }; }
      if (st === 'offline') { return { text: 'Offline', cls: 'badge--danger' }; }
      if (st === 'reconnecting') { return { text: 'Reconnecting…', cls: 'badge--warning' }; }
      return { text: 'Connecting…', cls: 'badge--warning' };
    }

    function renderBanner() {
      var st = S.status();
      if (st === 'connected') { bannerEl.hidden = true; return; }
      bannerEl.hidden = false;
      if (st === 'unconfigured') {
        bannerEl.className = 'chat-banner chat-banner--offline';
        bannerEl.innerHTML = I.svg('wifi-off', 14) + '<span>Live chat isn’t switched on: set CHAT_WS_URL in config.js.</span>';
        return;
      }
      if (st === 'signedout') {
        bannerEl.className = 'chat-banner chat-banner--offline';
        bannerEl.innerHTML = I.svg('lock', 14) + '<span>Sign in again to open the inbox.</span>' +
          '<a class="chat-banner__retry" href="#/account">Sign in</a>';
        return;
      }
      if (st === 'offline') {
        bannerEl.className = 'chat-banner chat-banner--offline';
        bannerEl.innerHTML = I.svg('wifi-off', 14) + '<span>Not connected. Nothing new arrives until this reconnects.</span>' +
          '<button class="chat-banner__retry" type="button" data-inbox-retry>Retry now</button>';
        var retry = $('[data-inbox-retry]', bannerEl);
        if (retry) { retry.addEventListener('click', function () { S.reconnect(); }); }
        return;
      }
      bannerEl.className = 'chat-banner chat-banner--info';
      bannerEl.innerHTML = '<span class="chat-banner__spinner"></span><span>Connecting to the chat service…</span>';
    }

    function sortItems() {
      ui.items.sort(function (a, b) { return String(b.lastTs || '').localeCompare(String(a.lastTs || '')); });
    }

    function upsert(row) {
      var hit = ui.items.filter(function (c) { return c.roomId === row.roomId; })[0];
      if (hit) {
        if (String(row.lastTs || '') >= String(hit.lastTs || '')) {
          hit.lastText = row.lastText;
          hit.lastTs = row.lastTs;
          hit.lastSide = row.lastSide;
          if (row.name) { hit.name = row.name; }
          if (row.userId) { hit.userId = row.userId; }
        }
      } else {
        ui.items.push(row);
      }
      sortItems();
    }

    function renderList() {
      countEl.textContent = ui.items.length
        ? ui.items.length + (ui.items.length === 1 ? ' conversation' : ' conversations')
        : 'No conversations';
      if (!ui.items.length) {
        listEl.innerHTML = UI.stateBlock({
          icon: 'headset', title: 'No conversations yet',
          text: 'A buyer writing in the site chat opens a thread here.'
        });
        return;
      }
      listEl.innerHTML = ui.items.map(function (c) {
        var unread = ui.unread[c.roomId] || 0;
        return '<button class="inbox__item' + (c.roomId === ui.open ? ' is-active' : '') + '" type="button" data-conv="' + esc(c.roomId) + '">' +
          '<span class="inbox__avatar">' + esc(initials(c.name || c.userId)) + '</span>' +
          '<span class="inbox__item-main">' +
            '<span class="inbox__item-top">' +
              '<span class="inbox__name">' + esc(c.name || c.userId || '') + '</span>' +
              '<span class="inbox__time">' + esc(UI.shortDate(c.lastTs)) + '</span>' +
            '</span>' +
            '<span class="inbox__preview">' + (c.lastSide === 'staff' ? 'You: ' : '') + esc(c.lastText || '') + '</span>' +
          '</span>' +
          (unread ? '<span class="badge badge--brand">' + (unread > 9 ? '9+' : unread) + '</span>' : '') +
        '</button>';
      }).join('');
      $$('[data-conv]', listEl).forEach(function (b) {
        b.addEventListener('click', function () { select(b.getAttribute('data-conv'), true); });
      });
    }

    function renderHead() {
      var chip = statusChip();
      var c = ui.items.filter(function (x) { return x.roomId === ui.open; })[0];
      headEl.innerHTML =
        '<div><h2 class="panel__title">' + esc(c ? (c.name || c.userId) : 'Support inbox') + '</h2>' +
          '<div class="t-2xs subtle" style="word-break:break-all">' +
            (c ? esc(c.userId || '') + ' · ' + esc(c.roomId) : 'Pick a conversation to read it.') +
          '</div></div>' +
        '<span class="badge ' + chip.cls + '">' + esc(chip.text) + '</span>';
    }

    function messageEl(m) {
      var mine = m.userId === me.id;
      var tick = '';
      if (mine && m.status === 'sending') { tick = I.svg('clock', 11); }
      else if (mine && m.status === 'delivered') { tick = I.svg('check-check', 11); }
      return '<div class="msg ' + (mine ? 'msg--user' : 'msg--agent') + '">' +
        (mine ? '' : '<div class="msg__avatar">' + I.svg('user', 14) + '</div>') +
        '<div class="msg__col">' +
          (mine || !m.name ? '' : '<div class="t-2xs subtle" style="margin-bottom:2px">' + esc(m.name) + '</div>') +
          '<div class="msg__bubble">' + esc(m.text) + '</div>' +
          '<span class="msg__time">' + esc(clockTime(m.ts)) + tick + '</span>' +
        '</div>' +
      '</div>';
    }

    function syncSend() {
      sendBtn.disabled = !ui.open || !replyEl.value.trim() || S.status() !== 'connected';
    }

    function renderThread() {
      if (!ui.open) {
        composerEl.hidden = true;
        bodyEl.innerHTML = UI.stateBlock({
          icon: 'chat', title: 'No conversation open',
          text: 'Choose one on the left. These are the messages the buyer and your team actually exchanged.'
        });
        return;
      }
      composerEl.hidden = false;
      if (!ui.messages.length) {
        bodyEl.innerHTML = '<div class="chat-note">Nothing stored in this conversation yet.</div>';
      } else {
        var html = '';
        var lastDay = '';
        ui.messages.forEach(function (m) {
          var day = dayLabel(m.ts);
          if (day !== lastDay) { html += '<div class="chat-day">' + esc(day) + '</div>'; lastDay = day; }
          html += messageEl(m);
        });
        if (ui.typing) {
          html += '<div class="msg msg--agent"><div class="msg__avatar">' + I.svg('user', 14) + '</div>' +
            '<div class="msg__col"><div class="msg__bubble"><span class="typing">' +
            '<span class="typing__dot"></span><span class="typing__dot"></span><span class="typing__dot"></span>' +
            '</span></div><span class="msg__time">' + esc(ui.typing) + ' is typing</span></div></div>';
        }
        bodyEl.innerHTML = html;
      }
      bodyEl.scrollTop = bodyEl.scrollHeight;
      syncSend();
    }

    function select(roomId, bringIntoView) {
      if (ui.open === roomId) { return; }
      ui.open = roomId;
      ui.unread[roomId] = 0;
      ui.messages = [];
      ui.typing = '';
      renderList();
      renderHead();
      renderThread();
      if (S.status() === 'connected') {
        S.openConversation(roomId);
        S.getMessages(roomId, S.CONFIG.historyLimit);
      }
      // on a phone the thread sits under the list, so bring it up when it was tapped
      if (bringIntoView && window.matchMedia('(max-width: 899px)').matches) {
        var thread = $('.inbox__thread', host);
        if (thread) {
          window.scrollTo({ top: thread.getBoundingClientRect().top + window.scrollY - 80, behavior: 'smooth' });
        }
      }
    }

    function autoGrow() {
      replyEl.style.height = 'auto';
      replyEl.style.height = Math.min(88, replyEl.scrollHeight) + 'px';
    }

    function sendReply() {
      var text = replyEl.value.trim();
      if (!text || !ui.open) { return; }
      if (S.status() !== 'connected') {
        UI.toast({ type: 'error', title: 'Not connected', message: 'The reply sends once the inbox reconnects.' });
        return;
      }
      var clientId = S.sendMessage(ui.open, text);
      ui.sent[clientId] = true;
      ui.messages.push({ id: clientId, clientId: clientId, userId: me.id, name: me.name, text: text, ts: new Date().toISOString(), side: 'staff', status: 'sending' });
      replyEl.value = '';
      autoGrow();
      renderThread();
    }

    var lastTypingAt = 0;
    replyEl.addEventListener('input', function () {
      autoGrow();
      syncSend();
      var now = Date.now();
      if (ui.open && S.status() === 'connected' && now - lastTypingAt > 3000) {
        lastTypingAt = now;
        S.typing(ui.open);
      }
    });
    replyEl.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendReply(); }
    });
    sendBtn.addEventListener('click', sendReply);
    $('[data-inbox-refresh]', host).addEventListener('click', function () {
      if (S.status() === 'connected') { S.listConversations(); }
    });

    var off = S.on(function (event, data) {
      if (event === 'status') {
        renderBanner();
        renderHead();
        syncSend();
        if (data === 'connected') {
          S.listConversations();
          if (ui.open) {
            S.openConversation(ui.open);
            S.getMessages(ui.open, S.CONFIG.historyLimit);
          }
        }
        return;
      }

      if (event === 'conversations') {
        (data.items || []).forEach(function (c) {
          upsert({ roomId: c.roomId, userId: c.userId, name: c.name, lastText: c.lastText, lastTs: c.lastTs, lastSide: c.lastSide });
        });
        // drop threads the server no longer lists (expired or deleted)
        var live = {};
        (data.items || []).forEach(function (c) { live[c.roomId] = true; });
        ui.items = ui.items.filter(function (c) { return live[c.roomId] || ui.unread[c.roomId]; });
        renderList();
        renderHead();
        if (!ui.open && ui.items.length) { select(ui.items[0].roomId, false); }
        return;
      }

      if (event === 'history') {
        if (data.roomId !== ui.open) { return; }
        ui.messages = (data.items || []).map(function (m) {
          return { id: m.id, userId: m.userId, name: m.name, text: m.text, ts: m.ts, side: m.side, status: 'sent' };
        });
        ui.typing = '';
        renderThread();
        return;
      }

      if (event === 'ack') {
        ui.messages.forEach(function (m) { if (m.clientId && m.clientId === data.clientId) { m.status = 'delivered'; } });
        renderThread();
        return;
      }

      if (event === 'inbox') {
        upsert({ roomId: data.roomId, userId: data.userId, name: data.name, lastText: data.preview, lastTs: data.ts, lastSide: 'buyer' });
        if (data.roomId !== ui.open) { ui.unread[data.roomId] = (ui.unread[data.roomId] || 0) + 1; }
        renderList();
        renderHead();
        return;
      }

      if (event === 'message') {
        var side = data.userId === me.id ? 'staff' : 'buyer';
        var mine = !!(data.clientId && ui.sent[data.clientId]);   // already shown, this is the echo
        if (data.roomId === ui.open) {
          if (!mine && !ui.messages.some(function (m) { return m.id === data.id; })) {
            ui.messages.push({ id: data.id, userId: data.userId, name: data.name, text: data.text, ts: data.ts, side: side, status: 'sent' });
            ui.typing = '';
            renderThread();
          }
        } else if (!mine) {
          ui.unread[data.roomId] = (ui.unread[data.roomId] || 0) + 1;
        }
        upsert({ roomId: data.roomId, userId: data.userId, name: data.name, lastText: data.text, lastTs: data.ts, lastSide: side });
        renderList();
        renderHead();
        return;
      }

      if (event === 'typing') {
        if (data.roomId !== ui.open || !data.value) { return; }
        ui.typing = data.name || 'The buyer';
        renderThread();
        clearTimeout(ui.typingTimer);
        ui.typingTimer = setTimeout(function () { ui.typing = ''; renderThread(); }, 4000);
        return;
      }

      if (event === 'error') {
        UI.toast({ type: 'error', title: 'The inbox couldn’t do that', message: data.message || 'The chat service refused it.' });
      }
    });

    renderBanner();
    renderHead();
    renderThread();
    renderList();
    S.connect(host);
    // a socket that was already open before this tab mounted sends no status event
    if (S.status() === 'connected') { S.listConversations(); }
    if (S.status() === 'signedout') { renderBanner(); }
    // leaving the tab (any route, including outside /admin) closes the socket
    window.addEventListener('hashchange', function once() {
      if (!document.body.contains(host)) {
        window.removeEventListener('hashchange', once);
        if (off) { off(); }
        S.stop();
      }
    });
  }

  window.SouqyViews = window.SouqyViews || {};
  window.SouqyViews.admin = view;
})();
