/* ============================================================
   Souqy — Staff support inbox transport
   ------------------------------------------------------------
   The other half of the chat socket: the buyer widget
   (assets/js/chat.js) talks in the buyer's own room, this file
   drives the team side. Same API Gateway WebSocket, same URL
   (config.js -> CHAT_WS_URL), same ID token in the query string.

   It only carries frames; the Support tab in admin.js draws them.
   Nothing here decides who is staff — the Lambda reads that from
   the Cognito token. If a non-staff account calls a staff action
   the server answers { type: "error" } and the tab shows it.

   Actions on the existing sendMessage / $default route:
     listConversations -> { type: "conversations", requestId, items }
     getMessages       -> { type: "history", requestId, roomId, items }
     openConversation  -> { type: "opened", requestId, roomId }
     sendMessage       -> { type: "ack", clientId, ts } and a
                          { type: "message" } fan-out to the room
   Pushed while open:
     { type: "inbox" }   a buyer wrote in a thread you do not have open
     { type: "message" } a message in the thread you do have open
     { type: "typing" }  someone typing in that room

   Usage:
     var off = SouqySupport.on(handler);     // handler(event, payload)
     SouqySupport.connect(hostElement);      // host must stay in the DOM
     ...
     off(); SouqySupport.stop();
   ============================================================ */
(function () {
  'use strict';

  var CFG = window.CFG || {};
  var Auth = window.SouqyAPI.Auth;

  var CONFIG = {
    wsUrl: CFG.CHAT_WS_URL || '',
    reconnect: { base: 800, factor: 2, max: 15000, jitter: 0.25, maxAttempts: 8 },
    heartbeatMs: 25000,     // API Gateway drops an idle socket after 10 minutes
    pongTimeoutMs: 15000,
    historyLimit: 50
  };

  var state = {
    status: CONFIG.wsUrl ? 'idle' : 'unconfigured',
    socket: null,
    attempt: 0,
    host: null,
    listeners: [],
    retryTimer: null,
    retryAt: 0,
    reqSeq: 0
  };

  function emit(event, payload) {
    state.listeners.slice().forEach(function (fn) {
      try { fn(event, payload); } catch (e) { console.error('support listener', e); }
    });
  }

  function setStatus(next) {
    if (state.status === next) { return; }
    state.status = next;
    emit('status', next);
    if (next === 'reconnecting') { scheduleReconnect(); }
  }

  /* ============================================================
     Socket — same lifecycle as the buyer widget so both behave
     alike: connect, keepalive ping, pong watchdog, backoff.
     ============================================================ */
  function Socket() {
    var self = this;
    var ws = null;
    var heartbeat = null;
    var pongTimer = null;
    var closedByUs = false;

    function stopTimers() {
      if (heartbeat) { clearInterval(heartbeat); heartbeat = null; }
      if (pongTimer) { clearTimeout(pongTimer); pongTimer = null; }
    }

    function armPongWatchdog() {
      if (pongTimer) { clearTimeout(pongTimer); }
      pongTimer = setTimeout(function () {
        if (ws && ws.readyState === 1) { closedByUs = false; ws.close(4000, 'no pong'); }
      }, CONFIG.pongTimeoutMs);
    }

    this.connect = function (token) {
      closedByUs = false;
      setStatus('connecting');
      var url = CONFIG.wsUrl + (CONFIG.wsUrl.indexOf('?') > -1 ? '&' : '?') + 'token=' + encodeURIComponent(token);
      try { ws = new WebSocket(url); }
      catch (e) { setStatus('offline'); return; }

      ws.onopen = function () {
        try { ws.send(JSON.stringify({ action: 'ping' })); } catch (e) { /* ignore */ }
        heartbeat = setInterval(function () {
          if (ws && ws.readyState === 1) { ws.send(JSON.stringify({ action: 'ping' })); }
        }, CONFIG.heartbeatMs);
        armPongWatchdog();
        state.attempt = 0;
        setStatus('connected');
      };

      ws.onmessage = function (event) {
        // leaving the Support tab clears #app, so the host element goes with it
        if (state.host && !document.body.contains(state.host)) { api.stop(); return; }
        var data;
        try { data = JSON.parse(event.data); } catch (e) { return; }
        armPongWatchdog();
        if (data.type === 'pong') { return; }
        if (data.type === 'ready') { emit('ready', data); return; }
        if (data.type === 'error') { emit('error', data); return; }
        if (data.type === 'ack') { emit('ack', data); return; }
        if (data.type === 'typing') { emit('typing', data); return; }
        if (data.type === 'conversations') { emit('conversations', data); return; }
        if (data.type === 'history') { emit('history', data); return; }
        if (data.type === 'opened') { emit('opened', data); return; }
        if (data.type === 'inbox') { emit('inbox', data); return; }
        if (data.type === 'message') { emit('message', data); return; }
      };

      ws.onerror = function () { /* onclose follows */ };
      ws.onclose = function () {
        stopTimers();
        // the socket is gone either way, so a reconnect may build a new one
        if (state.socket === self) { state.socket = null; }
        if (closedByUs) { setStatus('idle'); return; }
        setStatus('reconnecting');
      };
    };

    this.raw = function () { return ws; };
    this.send = function (payload) {
      if (!ws || ws.readyState !== 1) { throw new Error('socket not open'); }
      ws.send(JSON.stringify(payload));
    };
    this.close = function () {
      closedByUs = true;
      stopTimers();
      if (ws) { try { ws.close(1000); } catch (e) { /* ignore */ } }
    };
  }

  function clearRetry() {
    if (state.retryTimer) { clearTimeout(state.retryTimer); state.retryTimer = null; }
  }

  function scheduleReconnect() {
    clearRetry();
    var cfg = CONFIG.reconnect;
    state.attempt += 1;
    if (state.attempt > cfg.maxAttempts) { setStatus('offline'); return; }
    var raw = cfg.base * Math.pow(cfg.factor, state.attempt - 1);
    var delay = Math.min(cfg.max, Math.round(raw + raw * cfg.jitter * Math.random()));
    state.retryAt = Date.now() + delay;
    state.retryTimer = setTimeout(function () { api.connect(state.host); }, delay);
  }

  /* ============================================================
     Public API
     ============================================================ */
  var api = {
    CONFIG: CONFIG,

    on: function (fn) {
      state.listeners.push(fn);
      return function () { api.off(fn); };
    },

    off: function (fn) {
      state.listeners = state.listeners.filter(function (f) { return f !== fn; });
    },

    status: function () { return state.status; },

    connect: function (host) {
      if (host) { state.host = host; }
      if (!CONFIG.wsUrl) { setStatus('unconfigured'); return; }
      var user = Auth.user;
      if (!user) { setStatus('signedout'); return; }
      if (state.socket) { return; }             // already connecting or connected
      setStatus('connecting');
      var socket = new Socket();
      state.socket = socket;
      Auth.token().then(function (token) {
        if (!token) { state.socket = null; setStatus('signedout'); return; }
        socket.connect(token);
      }).catch(function () { state.socket = null; setStatus('signedout'); });
    },

    // after the backoff gives up, the banner's Retry starts a fresh run
    reconnect: function () {
      state.attempt = 0;
      clearRetry();
      api.connect(state.host);
    },

    stop: function () {
      clearRetry();
      if (state.socket) { state.socket.close(); state.socket = null; }
      state.attempt = 0;
      state.listeners = [];
      state.host = null;
      state.status = CONFIG.wsUrl ? 'idle' : 'unconfigured';
    },

    /* ---------------- actions ---------------- */
    request: function (action, payload) {
      var requestId = 'r-' + (++state.reqSeq);
      try {
        state.socket.send(Object.assign({ action: action, requestId: requestId }, payload || {}));
      } catch (e) {
        emit('error', { type: 'error', requestId: requestId, message: 'The inbox is not connected. Reconnecting…' });
      }
      return requestId;
    },

    listConversations: function () { return api.request('listConversations', {}); },

    getMessages: function (roomId, limit) {
      return api.request('getMessages', { roomId: roomId, limit: limit || CONFIG.historyLimit });
    },

    openConversation: function (roomId) { return api.request('openConversation', { roomId: roomId }); },

    sendMessage: function (roomId, text) {
      var clientId = 's-' + Date.now() + '-' + Math.random().toString(16).slice(2, 6);
      api.request('sendMessage', { roomId: roomId, message: text, clientId: clientId });
      return clientId;
    },

    typing: function (roomId) { api.request('typing', { roomId: roomId }); }
  };

  window.SouqySupport = api;
})();
