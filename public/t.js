/* Ad Sales Tracker — page script. Install once per site:
   <script src="https://<your-dashboard>/t.js" async></script>
   Records page views with the ad that brought the visitor, and links the visitor to the
   email / phone they type into any form (checkout, lead form, registration). */
(function () {
  if (window.__ast) return;
  var s = document.currentScript;
  var ENDPOINT = (s && s.src ? new URL(s.src).origin : '') + '/api/t';
  var AD_KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content',
    'campaign_id', 'utm_id', 'adset_id', 'ad_id', 'utm_adset', 'utm_creative', 'utm_adid', 'fbclid'];

  function ls(k, v) { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch (e) {} }
  function ss(k, v) { try { if (v === undefined) return sessionStorage.getItem(k); sessionStorage.setItem(k, v); } catch (e) {} }
  function cookie(k) { var m = document.cookie.match('(?:^|; )' + k + '=([^;]*)'); return m ? decodeURIComponent(m[1]) : null; }
  function rootDomain() { var p = location.hostname.split('.'); return p.length > 2 ? p.slice(-2).join('.') : location.hostname; }
  function setCookie(k, v) { document.cookie = k + '=' + v + ';path=/;max-age=31536000;SameSite=Lax;domain=' + rootDomain(); }

  // visitor id: first-party cookie, mirrored in localStorage
  var vid = cookie('_ast_vid') || ls('_ast_vid');
  if (!vid) vid = 'v' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
  setCookie('_ast_vid', vid); ls('_ast_vid', vid);

  // ad params live for the browser session so later pages of the same visit keep them
  // a link can carry an unfilled "fbclid={{fbclid}}" before the real one, so the last filled value wins
  var qs = new URLSearchParams(location.search), ad = null;
  function qv(k) { return qs.getAll(k).filter(function (x) { return x && !/[{}]/.test(x); }).pop(); }
  for (var i = 0; i < AD_KEYS.length; i++) if (qv(AD_KEYS[i])) { ad = {}; break; }
  if (ad) { AD_KEYS.forEach(function (k) { if (qv(k)) ad[k] = qv(k); }); ss('_ast_ad', JSON.stringify(ad)); }
  else { try { ad = JSON.parse(ss('_ast_ad') || 'null'); } catch (e) {} }

  function send(type, extra) {
    var b = { vid: vid, type: type, url: location.href, ref: document.referrer, ad: ad,
      fbp: cookie('_fbp'), fbc: cookie('_fbc') || (ad && ad.fbclid ? 'fb.1.' + Date.now() + '.' + ad.fbclid : null) };
    for (var k in extra) b[k] = extra[k];
    var body = JSON.stringify(b);
    if (navigator.sendBeacon && navigator.sendBeacon(ENDPOINT, new Blob([body], { type: 'text/plain' }))) return;
    try { fetch(ENDPOINT, { method: 'POST', body: body, keepalive: true, headers: { 'content-type': 'text/plain' } }); } catch (e) {}
  }

  // ---- identity capture from forms ----
  var sent = {};
  function kind(el) {
    var n = ((el.name || '') + ' ' + (el.id || '') + ' ' + (el.placeholder || '') + ' ' + (el.getAttribute('autocomplete') || '')).toLowerCase();
    if (el.type === 'email' || /e-?mail/.test(n)) return 'email';
    if (el.type === 'tel' || /phone|mobile|whatsapp|contact|tel/.test(n)) return 'phone';
    if (/(^|[\s_-])(full_?name|first_?name|name|fname|billing_first_name)([\s_-]|$)/.test(n)) return 'name';
    return null;
  }
  function collect(root) {
    var out = {};
    var els = (root || document).querySelectorAll('input');
    for (var i = 0; i < els.length; i++) {
      var k = kind(els[i]), v = (els[i].value || '').trim();
      if (k && v && !out[k]) out[k] = v;
    }
    return out;
  }
  function identify(d, type) {
    var e = d.email && /@/.test(d.email) ? d.email.toLowerCase() : null;
    var p = d.phone && d.phone.replace(/\D/g, '').length >= 10 ? d.phone : null;
    if (!e && !p) return;
    var key = (e || '') + '|' + (p || '');
    if (sent[key] && type === 'identify') return;
    sent[key] = 1;
    send(type || 'identify', { email: e, phone: p, name: d.name || null });
  }
  document.addEventListener('change', function (ev) {
    var el = ev.target;
    if (el && el.tagName === 'INPUT' && kind(el)) identify(collect(el.form || document));
  }, true);
  document.addEventListener('submit', function (ev) { identify(collect(ev.target), 'checkout'); }, true);

  // ---- checkout links: carry the visitor id and ad ids on to TagMango ----
  // TagMango's checkout is on another domain, so the ad is lost unless the link itself carries it.
  var CHECKOUT = /(^|\.)(tagmango\.com|growthat\.media)$/;
  function decorate(a) {
    try {
      var u = new URL(a.href, location.href);
      if (!/^https?:$/.test(u.protocol) || u.hostname === location.hostname || !CHECKOUT.test(u.hostname)) return false;
      if (ad) AD_KEYS.forEach(function (k) { if (ad[k] && (!u.searchParams.get(k) || /[{}]/.test(u.searchParams.get(k)))) u.searchParams.set(k, ad[k]); });
      u.searchParams.set('ast_vid', vid);
      a.href = u.toString();
      return true;
    } catch (e) { return false; }
  }
  ['mousedown', 'touchstart', 'click'].forEach(function (n) {
    document.addEventListener(n, function (ev) {
      var a = ev.target && ev.target.closest && ev.target.closest('a[href]');
      if (a && decorate(a) && n === 'click') send('event', { data: { event: 'Clicked checkout button' } });
    }, { capture: true, passive: true });
  });

  window.__ast = {
    vid: vid,
    identify: function (email, phone, name) { identify({ email: email, phone: phone, name: name }); },
    track: function (event, data) { send('event', { data: { event: event, props: data || null } }); },
  };
  send('pageview', {});
})();
