/* Turns /api/data into people, totals, months and ad rows. No page access here, so it can be tested alone. */
(function (root) {
  const istDay = (t) => new Date(new Date(t).getTime() + 5.5 * 3600e3).toISOString().slice(0, 10);

  function build(D, opt) {
    const useEst = opt.est !== false;
    // which ad, and how sure we are: exact | high | medium | unclear | none (person is not in the 51 list)
    const src = (r, hasEntry) => {
      if (r.ad && r.ad !== '?') return { ad: r.ad, q: 'exact' };
      if (!r.ad && useEst && r.est && (r.conf === 'high' || r.conf === 'medium')) return { ad: r.est, q: r.conf };
      return { ad: null, q: hasEntry ? 'unclear' : 'none' };
    };
    const entries = D.entries.map((r) => ({ kind: 'entry', id: r.id, eid: r.id, n: r.n, p: r.p, e: r.e, et: r.t, day: istDay(r.t), alt: r.alt, a: r.a, ...src(r, true) }));

    const money = {}, seen = new Set(); // 1:1 payments received, per consult row; de-duplicated new buyers
    for (const b of D.buys) if (b.cid && b.tier === 'program') money[b.cid] = (money[b.cid] || 0) + b.a;
    const buyers = D.consults.map((c) => {
      const got = Math.max(c.paid || 0, money[c.id] || 0);
      const closed = /^closed$/i.test((c.status || '').trim()) || !!money[c.id];
      return { ...c, kind: 'buyer', day: c.d, got, up: closed ? 'closed' : got ? 'paid' : '', pend: c.pending || 0, ...src(c, !!c.eid) };
    });
    // paid 999 or 1:1 on TagMango but not in the sheet yet
    const extra = {};
    for (const b of [...D.buys].reverse()) {
      if (b.cid) continue;
      const k = b.p || b.e || b.id;
      const x = (extra[k] ??= { kind: 'buyer', id: b.id, eid: b.eid, n: b.n, p: b.p, e: b.e, et: b.et, day: istDay(b.t), alt: b.alt, got: 0, up: '', pend: 0, fromPay: true, ...src(b, !!b.eid) });
      if (b.tier === 'program') { x.got += b.a; x.up = 'closed'; }
    }
    buyers.push(...Object.values(extra));
    buyers.sort((a, b) => (a.day < b.day ? 1 : -1));

    // 999 / 1:1 results are only known up to here, so rates and costs use the same months
    const last = [D.fresh?.consult_to, ...buyers.filter((b) => b.fromPay).map((b) => b.day)].filter(Boolean).sort().pop() || '';
    const cut = last.slice(0, 7);
    const zero = (o) => ({ spend: 0, spendC: 0, impr: 0, clicks: 0, lpv: 0, mp: 0, su: 0, suC: 0, b9: 0, up: 0, open: 0, got: 0, pend: 0, exact: 0, ...o });
    const addE = (n, e) => { n.su++; if (e.day.slice(0, 7) <= cut) n.suC++; if (e.q === 'exact') n.exact++; };
    const addB = (n, b) => { n.b9++; if (b.up === 'closed') n.up++; if (b.up === 'paid') n.open++; n.got += b.got; n.pend += b.pend; };
    const addS = (n, s) => { n.spend += s.s; if (s.mo <= cut) n.spendC += s.s; n.impr += s.i; n.clicks += s.c; n.lpv += s.l; n.mp += s.mp; };

    const total = zero({}), months = {};
    const mon = (k) => (months[k] ??= zero({ mo: k, known: k <= cut }));
    const spend = D.spend.filter((s) => !D.ads[s.ad]?.x);
    entries.forEach((e) => { addE(total, e); addE(mon(e.day.slice(0, 7)), e); });
    buyers.forEach((b) => { addB(total, b); addB(mon(b.day.slice(0, 7)), b); });
    spend.forEach((s) => { addS(total, s); addS(mon(s.mo), s); });

    // rows for the Ads tab: creative (all versions of one ad together) | campaign | adset | ad
    const rows = (level) => {
      const R = {};
      const key = (ad, q) => {
        if (!ad) return q === 'none' ? ['~none', 'Not in the ₹51 list'] : ['~unclear', 'Ad unclear'];
        const a = D.ads[ad] || { n: ad, g: ad };
        return { creative: ['g:' + a.g, a.g], campaign: ['c:' + a.c, a.cn], adset: ['s:' + a.s, a.sn], ad: ['a:' + ad, a.n] }[level];
      };
      const get = (ad, q) => { const [k, name] = key(ad, q); const n = (R[k] ??= zero({ key: k, name: name || '(unnamed)', ads: {} })); if (ad) n.ads[ad] ??= zero({ key: 'a:' + ad, ad, name: D.ads[ad]?.n || ad }); return n; };
      entries.forEach((e) => { const n = get(e.ad, e.q); addE(n, e); if (e.ad) addE(n.ads[e.ad], e); });
      buyers.forEach((b) => { const n = get(b.ad, b.q); addB(n, b); if (b.ad) addB(n.ads[b.ad], b); });
      spend.forEach((s) => { const n = get(s.ad); addS(n, s); addS(n.ads[s.ad], s); });
      return Object.values(R);
    };
    const linked = new Set(buyers.map((b) => b.eid).filter(Boolean));
    // imported people who have not paid: listed under Leads only, never counted in signups or rates
    const unpaid = (D.unpaid || []).map((r) => ({ kind: 'lead', id: r.id, n: r.n, p: r.p, e: r.e, lt: r.t, day: istDay(r.t), ad: r.ad || null, q: r.ad ? 'exact' : 'noad' }));
    const leads = [...buyers, ...entries.filter((e) => !linked.has(e.id)), ...unpaid].sort((a, b) => ((a.et ? istDay(a.et) : a.day) < (b.et ? istDay(b.et) : b.day) ? 1 : -1));
    return { entries, buyers, leads, total, months: Object.values(months).sort((a, b) => (a.mo < b.mo ? -1 : 1)), rows, cut, last };
  }
  root.Funnel = { build, istDay };
})(typeof window === 'undefined' ? globalThis : window);
