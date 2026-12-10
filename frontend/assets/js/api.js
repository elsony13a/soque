/* ============================================================
   Souqy — API + Cognito session
   Every path, body and field below is taken from the real backend:
   backend/src/server.js and backend/src/phase2.js.

   catalog
     GET  /api/categories                      -> [{ id, name, slug, icon }]
     GET  /api/products?q&category&sort&page   -> [Product]  (24 per page)
     GET  /api/products/:id                    -> Product | 404
   reviews (DynamoDB)
     GET  /api/products/:id/reviews            -> { average, count, items: [Review] }
     POST /api/products/:id/reviews            -> 201 { ok } | 400 | 401 | 403 buyers only
   cart (DynamoDB, prices always re-read from MySQL)
     GET  /api/cart                            -> { items: [Product & { qty }], total }
     PUT  /api/cart                            -> { ok }
   orders (MySQL transaction, stock reserved on POST)
     POST /api/orders                          -> 201 { orderId, total, expiresAt, paymentUrl }
     GET  /api/orders                          -> [{ id, status, total, items, ... }]
     POST /api/dev/mock-pay                    -> only when ENABLE_MOCK_PAY=true
   merchant
     POST /api/merchant/apply                  -> 201 { id, status }
     GET  /api/merchant/application            -> application | null
     POST /api/merchant/upload-url             -> { url, fields, key } (S3 presigned POST)
     GET  /api/merchant/products               -> [product with status + reviewComment]
     POST /api/merchant/products               -> 201 { id, status: "pending" }
     PUT  /api/merchant/products/:id           -> { ok, status }
     GET  /api/merchant/orders                 -> [order line]
     GET  /api/merchant/returns                -> [return]
     PUT  /api/merchant/returns/:id/note       -> { ok }
   admin
     GET  /api/admin/merchant-applications?status
     POST /api/admin/merchant-applications/:id/review
     GET  /api/admin/merchants
     POST /api/admin/merchants/:userId/ban
     GET  /api/admin/products?status
     POST /api/admin/products/:id/review
   returns (buyer) + returns team
     POST /api/returns                         -> 201 { id, status, uploads: [{ key, url, fields }] }
     POST /api/returns/:id/photos              -> { ok, count }
     GET  /api/returns                         -> [return]
     GET  /api/team/returns?status             -> [return with photo links]
     POST /api/team/returns/:id/decision       -> { ok }
     POST /api/team/returns/:id/received       -> { ok, status, refundRef? }
     POST /api/team/returns/:id/retry-refund   -> { ok, status, refundRef? }

   Product = { id, title, description, category, merchant, price, oldPrice,
               discount, stock, image, active }
   ============================================================ */
(function () {
  'use strict';

  var CFG = window.CFG || {};
  var SESSION_KEY = 'souqy_session';
  var PAGE_SIZE = 24; // server.js: const limit = 24

  function readSession() {
    try { return JSON.parse(localStorage.getItem(SESSION_KEY)); } catch (e) { return null; }
  }
  function writeSession(s) { localStorage.setItem(SESSION_KEY, JSON.stringify(s)); }
  function clearSession() { localStorage.removeItem(SESSION_KEY); }

  /* ---------------- Cognito (direct API, no SDK — unchanged flow) ---------------- */
  function cognito(target, body) {
    return fetch('https://cognito-idp.' + CFG.COGNITO_REGION + '.amazonaws.com/', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-amz-json-1.1',
        'X-Amz-Target': 'AWSCognitoIdentityProviderService.' + target
      },
      body: JSON.stringify(body)
    }).then(function (r) {
      return r.json().then(function (j) {
        if (!r.ok) { throw new Error(j.message || j.__type || 'Sign-in failed'); }
        return j;
      });
    });
  }

  function decode(jwt) {
    var part = jwt.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(decodeURIComponent(escape(atob(part))));
  }

  var Auth = {
    get user() {
      var s = readSession();
      if (!s || !s.idToken) { return null; }
      try {
        var p = decode(s.idToken);
        if (p.exp && p.exp * 1000 < Date.now() - 60000) { return null; }
        var g = p['cognito:groups'] || [];
        return {
          id: p.sub,
          email: p.email,
          name: p.name || p.email,
          merchant: g.indexOf('merchants') > -1,
          admin: g.indexOf('admins') > -1,
          team: g.indexOf('returns-team') > -1,
          support: g.indexOf('support-team') > -1,
          exp: p.exp
        };
      } catch (e) { return null; }
    },

    // Returns the ID token, refreshing it when it is about to expire.
    token: function () {
      var s = readSession();
      if (!s || !s.idToken) { return Promise.resolve(null); }
      var exp = 0;
      try { exp = decode(s.idToken).exp; } catch (e) { exp = 0; }
      if (exp * 1000 - Date.now() > 60000) { return Promise.resolve(s.idToken); }
      if (!s.refreshToken) { Auth.logout(); return Promise.resolve(null); }
      return cognito('InitiateAuth', {
        AuthFlow: 'REFRESH_TOKEN_AUTH',
        ClientId: CFG.COGNITO_CLIENT_ID,
        AuthParameters: { REFRESH_TOKEN: s.refreshToken }
      }).then(function (r) {
        var a = r.AuthenticationResult;
        s.idToken = a.IdToken;
        writeSession(s);
        return s.idToken;
      }).catch(function () {
        Auth.logout();
        return null;
      });
    },

    login: function (email, password) {
      return cognito('InitiateAuth', {
        AuthFlow: 'USER_PASSWORD_AUTH',
        ClientId: CFG.COGNITO_CLIENT_ID,
        AuthParameters: { USERNAME: email, PASSWORD: password }
      }).then(function (r) {
        var a = r.AuthenticationResult;
        writeSession({ idToken: a.IdToken, refreshToken: a.RefreshToken });
        return Auth.user;
      });
    },

    signup: function (name, email, password) {
      return cognito('SignUp', {
        ClientId: CFG.COGNITO_CLIENT_ID,
        Username: email,
        Password: password,
        UserAttributes: [{ Name: 'email', Value: email }, { Name: 'name', Value: name }]
      });
    },

    confirm: function (email, code) {
      return cognito('ConfirmSignUp', { ClientId: CFG.COGNITO_CLIENT_ID, Username: email, ConfirmationCode: code });
    },

    logout: function () {
      clearSession();
      if (window.Souqy && window.Souqy.onAuthChange) { window.Souqy.onAuthChange(); }
    }
  };

  /* ---------------- HTTP ---------------- */
  function http(method, path, body) {
    return Auth.token().then(function (token) {
      var headers = { 'Content-Type': 'application/json' };
      if (token) { headers.Authorization = 'Bearer ' + token; }
      return fetch((CFG.API_URL || '') + path, {
        method: method,
        headers: headers,
        body: body === undefined ? undefined : JSON.stringify(body)
      }).then(function (r) {
        return r.text().then(function (text) {
          var data = null;
          try { data = text ? JSON.parse(text) : null; } catch (e) { data = null; }
          if (!r.ok) {
            var err = new Error((data && data.error) || r.statusText || ('Request failed (' + r.status + ')'));
            err.status = r.status;
            err.data = data;
            throw err;
          }
          return data;
        });
      });
    });
  }

  // S3 presigned POST: the bucket owns the policy, so no Authorization header is sent
  // and the file field must come after every field S3 asked for.
  function uploadFile(upload, file) {
    var fd = new FormData();
    var fields = upload.fields || {};
    Object.keys(fields).forEach(function (k) { fd.append(k, fields[k]); });
    fd.append('file', file);
    return fetch(upload.url, { method: 'POST', body: fd }).then(function (r) {
      if (!r.ok && r.status !== 204) {
        var err = new Error('The photo upload was rejected by storage (' + r.status + ').');
        err.status = r.status;
        throw err;
      }
      return upload.key;
    });
  }

  /* ---------------- endpoints ---------------- */
  var API = {
    PAGE_SIZE: PAGE_SIZE,

    /* catalog */
    categories: function () { return http('GET', '/api/categories'); },

    products: function (opts) {
      opts = opts || {};
      var q = [];
      if (opts.q) { q.push('q=' + encodeURIComponent(opts.q)); }
      if (opts.category) { q.push('category=' + encodeURIComponent(opts.category)); }
      if (opts.sort) { q.push('sort=' + encodeURIComponent(opts.sort)); }
      if (opts.page && opts.page > 1) { q.push('page=' + encodeURIComponent(opts.page)); }
      return http('GET', '/api/products' + (q.length ? '?' + q.join('&') : ''));
    },

    product: function (id) { return http('GET', '/api/products/' + encodeURIComponent(id)); },

    /* reviews */
    reviews: function (id) { return http('GET', '/api/products/' + encodeURIComponent(id) + '/reviews'); },

    postReview: function (id, rating, comment) {
      return http('POST', '/api/products/' + encodeURIComponent(id) + '/reviews', { rating: rating, comment: comment });
    },

    /* cart */
    cart: function () { return http('GET', '/api/cart'); },

    saveCart: function (items) { return http('PUT', '/api/cart', { items: items }); },

    /* orders + the learning-only mock gateway */
    createOrder: function (address, phone) { return http('POST', '/api/orders', { address: address, phone: phone }); },

    orders: function () { return http('GET', '/api/orders'); },

    mockPay: function (orderId, status) { return http('POST', '/api/dev/mock-pay', { orderId: orderId, status: status }); },

    /* merchant */
    applyMerchant: function (body) { return http('POST', '/api/merchant/apply', body); },

    merchantApplication: function () { return http('GET', '/api/merchant/application'); },

    uploadUrl: function (contentType) { return http('POST', '/api/merchant/upload-url', { contentType: contentType }); },

    merchantProducts: function () { return http('GET', '/api/merchant/products'); },

    createProduct: function (body) { return http('POST', '/api/merchant/products', body); },

    updateProduct: function (id, body) { return http('PUT', '/api/merchant/products/' + encodeURIComponent(id), body); },

    merchantOrders: function () { return http('GET', '/api/merchant/orders'); },

    merchantReturns: function () { return http('GET', '/api/merchant/returns'); },

    merchantReturnNote: function (id, note) { return http('PUT', '/api/merchant/returns/' + encodeURIComponent(id) + '/note', { note: note }); },

    /* admin */
    adminApplications: function (status) { return http('GET', '/api/admin/merchant-applications?status=' + encodeURIComponent(status || 'pending')); },

    reviewApplication: function (id, decision, comment) {
      return http('POST', '/api/admin/merchant-applications/' + encodeURIComponent(id) + '/review', { decision: decision, comment: comment });
    },

    adminMerchants: function () { return http('GET', '/api/admin/merchants'); },

    banMerchant: function (userId, banned, reason) {
      return http('POST', '/api/admin/merchants/' + encodeURIComponent(userId) + '/ban', { banned: banned, reason: reason });
    },

    adminProducts: function (status) { return http('GET', '/api/admin/products?status=' + encodeURIComponent(status || 'pending')); },

    reviewProduct: function (id, decision, comment) {
      return http('POST', '/api/admin/products/' + encodeURIComponent(id) + '/review', { decision: decision, comment: comment });
    },

    /* returns — buyer */
    requestReturn: function (body) { return http('POST', '/api/returns', body); },

    returnPhotos: function (id, keys) { return http('POST', '/api/returns/' + encodeURIComponent(id) + '/photos', { keys: keys }); },

    returns: function () { return http('GET', '/api/returns'); },

    /* returns — review team */
    teamReturns: function (status) { return http('GET', '/api/team/returns?status=' + encodeURIComponent(status || 'requested')); },

    teamDecision: function (id, decision, note) {
      return http('POST', '/api/team/returns/' + encodeURIComponent(id) + '/decision', { decision: decision, note: note });
    },

    teamReceived: function (id, resellable, note) {
      return http('POST', '/api/team/returns/' + encodeURIComponent(id) + '/received', { resellable: resellable, note: note });
    },

    teamRetryRefund: function (id) { return http('POST', '/api/team/returns/' + encodeURIComponent(id) + '/retry-refund', {}); }
  };

  window.SouqyAPI = { Auth: Auth, http: http, API: API, uploadFile: uploadFile };
})();
