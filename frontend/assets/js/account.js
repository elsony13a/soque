/* ============================================================
   Souqy — Account (Cognito sign-in, sign-up, confirmation)
   Same Cognito calls the project already used; the screens are
   the approved design's fields and panels.
   ============================================================ */
(function () {
  'use strict';

  var UI = window.SouqyUI;
  var Auth = window.SouqyAPI.Auth;
  var $ = UI.$, esc = UI.esc;

  function view(root) {
    document.title = 'Account — Souqy';
    if (Auth.user) { renderSignedIn(root, Auth.user); return; }
    renderAuth(root, 'login', {});
  }

  function renderSignedIn(root, user) {
    var roles = [];
    if (user.merchant) { roles.push('merchant'); }
    if (user.admin) { roles.push('admin'); }
    if (user.team) { roles.push('returns team'); }

    var links = [
      { href: '#/orders', icon: 'package', title: 'Your orders', sub: 'Track a payment and start a return' },
      { href: '#/returns', icon: 'refresh', title: 'Returns', sub: 'Follow a return or a refund' },
      { href: '#/cart', icon: 'cart', title: 'Your cart', sub: 'The items waiting for checkout' }
    ];
    if (user.merchant) { links.push({ href: '#/sell', icon: 'store', title: 'Seller centre', sub: 'Products, orders and returns' }); }
    else { links.push({ href: '#/sell', icon: 'store', title: 'Sell on Souqy', sub: 'Apply for a seller account' }); }
    if (user.admin || user.team) {
      links.push({ href: '#/admin', icon: 'shield', title: 'Operations', sub: user.admin ? 'Seller applications and product review' : 'The returns queue' });
    }

    root.innerHTML =
      '<div class="auth-panel" style="max-width:520px">' +
        '<div class="panel">' +
          '<div class="panel__head"><h1 class="panel__title">Your account</h1>' +
            (roles.length ? '<span class="badge badge--brand-soft">' + esc(roles.join(' · ')) + '</span>' : '') +
          '</div>' +
          '<div class="row" style="gap:var(--space-2)">' +
            '<span class="seller__avatar">' + esc(String(user.name || user.email || 'S').slice(0, 2).toUpperCase()) + '</span>' +
            '<div class="grow">' +
              '<div class="t-md strong">' + esc(user.name || user.email) + '</div>' +
              '<div class="t-xs muted">' + esc(user.email || '') + '</div>' +
            '</div>' +
          '</div>' +
          '<hr class="divider">' +
          '<div class="stack">' + links.map(function (l) {
            return '<a class="attention" href="' + l.href + '" style="text-decoration:none">' +
              '<span class="attention__icon" style="background:var(--brand-50);color:var(--brand-700)">' + UI.icon(l.icon, 16) + '</span>' +
              '<div class="grow"><div class="t-sm strong">' + esc(l.title) + '</div>' +
                '<div class="t-xs muted">' + esc(l.sub) + '</div></div>' +
              UI.icon('chevron-right', 16) + '</a>';
          }).join('') + '</div>' +
          '<p class="t-xs subtle" style="margin-top:var(--space-3)">Your cart, orders and returns are tied to this account.</p>' +
          '<button class="btn btn--secondary btn--block" type="button" data-signout style="margin-top:var(--space-3)">' +
            UI.icon('logout', 16) + ' Sign out</button>' +
        '</div>' +
      '</div>';

    root.querySelector('[data-signout]').addEventListener('click', function () {
      Auth.logout();
      UI.toast({ title: 'Signed out' });
      location.hash = '#/';
    });
  }

  function renderAuth(root, mode, opts) {
    opts = opts || {};
    var confirming = opts.confirming || '';

    var body;
    if (confirming) {
      body =
        '<p class="t-sm muted" style="margin-bottom:var(--space-3)">Enter the code we emailed to <span class="strong">' + esc(confirming) + '</span>.</p>' +
        '<div class="field">' +
          '<label class="field__label" for="code">Confirmation code</label>' +
          '<input class="input" id="code" inputmode="numeric" autocomplete="one-time-code" placeholder="123456">' +
        '</div>' +
        '<button class="btn btn--primary btn--block" type="button" data-confirm>Confirm account</button>' +
        '<p class="t-xs subtle" style="margin-top:var(--space-2)">Didn’t get it? ' +
          '<button class="link-quiet" type="button" data-back>Back to sign in</button></p>';
    } else {
      body =
        (mode === 'signup' ?
        '<div class="field"><label class="field__label" for="name">Full name</label>' +
          '<input class="input" id="name" autocomplete="name" placeholder="Your name"></div>' : '') +
        '<div class="field"><label class="field__label" for="email">Email</label>' +
          '<input class="input" id="email" type="email" autocomplete="email" placeholder="you@example.com"></div>' +
        '<div class="field"><label class="field__label" for="password">Password</label>' +
          '<input class="input" id="password" type="password" autocomplete="' + (mode === 'signup' ? 'new-password' : 'current-password') + '" placeholder="At least 8 characters">' +
          (mode === 'signup' ? '<span class="field__hint">8+ characters, with upper case, lower case and a number.</span>' : '') +
        '</div>' +
        '<button class="btn btn--primary btn--block" type="button" data-submit>' +
          (mode === 'signup' ? 'Create account' : 'Sign in') + '</button>';
    }

    root.innerHTML =
      '<div class="auth-panel">' +
        '<div class="panel">' +
          (confirming ? '' :
          '<div class="auth-tabs">' +
            '<button type="button" class="' + (mode === 'login' ? 'is-active' : '') + '" data-mode="login">Sign in</button>' +
            '<button type="button" class="' + (mode === 'signup' ? 'is-active' : '') + '" data-mode="signup">Create account</button>' +
          '</div>') +
          '<h1 class="panel__title" style="margin-bottom:var(--space-3)">' +
            (confirming ? 'Confirm your email' : mode === 'signup' ? 'Create your account' : 'Welcome back') + '</h1>' +
          body +
          '<div class="field__error" data-error style="margin-top:var(--space-3)"></div>' +
        '</div>' +
      '</div>';

    var errorBox = root.querySelector('[data-error]');
    function fail(message) {
      errorBox.innerHTML = UI.icon('alert', 14) + ' ' + esc(message);
      errorBox.style.display = message ? 'flex' : 'none';
    }
    fail(opts.message || '');

    root.querySelectorAll('[data-mode]').forEach(function (btn) {
      btn.addEventListener('click', function () { renderAuth(root, btn.getAttribute('data-mode'), {}); });
    });

    var back = root.querySelector('[data-back]');
    if (back) { back.addEventListener('click', function () { renderAuth(root, 'login', {}); }); }

    var submit = root.querySelector('[data-submit]');
    if (submit) {
      submit.addEventListener('click', function () {
        var email = root.querySelector('#email').value.trim();
        var password = root.querySelector('#password').value;
        if (!email || !password) { fail('Enter your email and password.'); return; }
        submit.disabled = true;
        fail('');
        var run = mode === 'signup'
          ? Auth.signup(root.querySelector('#name').value.trim(), email, password)
          : Auth.login(email, password);

        Promise.resolve(run).then(function () {
          if (mode === 'signup') {
            renderAuth(root, 'login', { confirming: email, message: 'Account created. Check your email for the code.' });
            return;
          }
          UI.toast({ title: 'Signed in', message: 'Welcome back.' });
          window.Souqy.onAuthChange();
          location.hash = '#/';
        }).catch(function (e) {
          submit.disabled = false;
          fail(e.message || 'Something went wrong.');
        });
      });
    }

    var confirmBtn = root.querySelector('[data-confirm]');
    if (confirmBtn) {
      confirmBtn.addEventListener('click', function () {
        var code = root.querySelector('#code').value.trim();
        if (!code) { fail('Enter the code from the email.'); return; }
        confirmBtn.disabled = true;
        fail('');
        Auth.confirm(confirming, code).then(function () {
          renderAuth(root, 'login', { message: 'Email confirmed. Sign in to continue.' });
        }).catch(function (e) {
          confirmBtn.disabled = false;
          fail(e.message || 'That code did not work.');
        });
      });
    }
  }

  window.SouqyViews = window.SouqyViews || {};
  window.SouqyViews.account = view;
})();
