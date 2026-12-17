const LUNAR = {"firstYear": 1950, "base": -7258, "data": "0.112.0,9u.23x.0,9v.4a2.5,ao.2pe.0,9v.2p0.0,9u.5s9.3,ao.2mi.0,9u.239.8,an.23b.0,9v.11y.0,9u.245.6,ao.251.0,9v.1ci.0,9u.2w5.4,ao.2w5.0,9v.18q.0,9t.2hj.3,ao.23f.0,9v.47u.7,ao.12i.0,9u.295.0,9v.4lu.5,ao.28i.0,9u.279.0,9u.4ej.4,ao.217.0,9u.42z.8,ao.j1.0,9u.12l.0,9v.295.6,ao.2p5.0,9v.2oi.0,9u.5r9.4,ao.2lh.0,9u.571.a,ao.21i.0,9u.ja.0,9u.14l.7,ao.1cl.0,9v.2w9.0,9v.61e.5,ao.2vm.0,9u.2li.0,9u.21i.3,an.21j.0,9v.446.8,ao.nu.0,9u.1cl.0,9v.2x5.5,ao.1ft.0,9u.1ar.0,9u.46j.4,ao.10r.0,9u.21n.0,9v.47u.2,ao.12i.0,9u.5ed.7,ap.2as.0,9u.289.0,9u.58z.5,ao.239.0,9u.10t.0,9u.225.4,ao.245.0,9v.4a2.9,ao.15e.0,9u.2p1.0,9v.5sa.6,ao.2tm.0,9u.2hh.0,9u.46m.4,ao.11y.0,9u.245.0,9v.4aa.2,ao.1ci.0,9u.2w5.6,ao.2zp.0,9v.18q.0,9t.2hj.5,ao.x7.0,9u.123.0,9v.252.3,ao.295.0,9v.4lu.b,ao.28i.0,9u.279.0,9u.56z.6,ao.217.0,9u.x7.0,9u.123.5,ao.14d.0,9v.296.0,9v.5ea.2,ao.2oi.0,9u.5r9.7,ao.2lh.0,9u.21h.0,9u.431.5,ao.xi.0,9u.14l.0,9v.2p6.3,ao.2x5.0,9v.61e.8,ao.2vm.0,9u.2li.0,9u.21i.6,an.21j.0,9v.ye.0,9u.1cl.4,ao.1g5.0,9v.1ft.0,9u.2vn.3,ao.1ar.0,9u.46j.7,ao.10r.0,9u.21n.0,9v.47u.5,ao.12i.0,9u.291.0,9v.4lm.4,ao.289.0,9u.591.8,ao.239.0,9u.10t.0,9u.23x.6,ao.245.0,9v.14a.0,9u.2at.4,ao.2p1.0,9v.2mi.0,9u.5n9.3,ao.2hi.0,9u.4zy.7,ao.11y.0,9u.245.0,9v.4aa.5,ao.1ci.0,9u.2w5.0,9v.2tm.4,an.1aj.0,9u.2hj.8,ao.x7.0,9u.123.0,9v.252.6,ao.296.0,9v.1g2.0,9u.4kl.4,ao.285.0,9u.22z.0,9u.42j.2,ao.x7.0"};
function lunarOf(y, m, d) {
  const T = lunarOf.t || (lunarOf.t = (() => {
    let s = LUNAR.base;
    return LUNAR.data.split(",").map((e, i) => { const [a, b, c] = e.split(".").map(x => parseInt(x, 36)); s += a; return { y: LUNAR.firstYear + i, s, bits: b, leap: c }; });
  })());
  const day = Math.floor(Date.UTC(y, m - 1, d) / 864e5);
  let lo = 0, hi = T.length - 1;
  if (day < T[0].s) return null;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (T[mid].s <= day) lo = mid; else hi = mid - 1; }
  const Y = T[lo], n = Y.leap ? 13 : 12;
  let off = day - Y.s;
  for (let i = 0; i < n; i++) {
    const len = Y.bits & (1 << i) ? 30 : 29;
    if (off < len) {
      const leap = !!Y.leap && i === Y.leap;
      const mon = !Y.leap || i < Y.leap ? i + 1 : leap ? Y.leap : i;
      return { y: Y.y, m: mon, d: off + 1, leap, len };
    }
    off -= len;
  }
  return null;
}
function lunarName(L) {
  const M = ["正", "二", "三", "四", "五", "六", "七", "八", "九", "十", "冬", "腊"];
  const D = ["初一","初二","初三","初四","初五","初六","初七","初八","初九","初十","十一","十二","十三","十四","十五","十六","十七","十八","十九","二十","廿一","廿二","廿三","廿四","廿五","廿六","廿七","廿八","廿九","三十"];
  return { m: (L.leap ? "闰" : "") + M[L.m - 1] + "月", d: D[L.d - 1] };
}
