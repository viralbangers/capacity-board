(function () {
  'use strict';

  /* ---------- state ---------- */
  var SEED = JSON.parse(document.getElementById('state').textContent);
  var DRAFT_KEY = 'capacity-board-draft-v2';
  var S = JSON.parse(JSON.stringify(SEED)), dirty = false;
  try {
    var saved = JSON.parse(localStorage.getItem(DRAFT_KEY) || 'null');
    if (saved && saved.baseRev === SEED.rev && saved.state) { S = saved.state; dirty = true; }
  } catch (e) {}

  var MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  var MON = MONTHS.map(function (m) { return m.slice(0, 3); });
  var WPM = 52 / 12, SCALE = 1.3;
  var ui = { month: defaultMonth(), conf: false, open: null, wn: 0, pod: 'all', msg: '', saving: false, syncing: false };
  var artifactNs = null, mcpNs = null;
  if (window.claude && window.claude.use) {
    window.claude.use('artifact').then(function (ns) { artifactNs = ns; });
    window.claude.use('mcp').then(function (ns) { mcpNs = ns; });
  }

  /* ---------- helpers ---------- */
  function esc(v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function mKey(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1); }
  function dKey(d) { return mKey(d) + '-' + pad(d.getDate()); }
  function defaultMonth() { var d = new Date(); if (d.getDate() >= 25) d = new Date(d.getFullYear(), d.getMonth() + 1, 1); return mKey(d); }
  function shiftMonth(k, by) { var p = k.split('-'); return mKey(new Date(+p[0], +p[1] - 1 + by, 1)); }
  function monthLabel(k) { var p = k.split('-'); return MONTHS[+p[1] - 1] + ' ' + p[0]; }
  function parseDay(s) { var p = String(s).slice(0, 10).split('-'); return new Date(+p[0], +p[1] - 1, +p[2], 12); }
  function monday(d) { var x = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 12); x.setDate(x.getDate() - (x.getDay() + 6) % 7); return x; }
  function addDays(d, n) { var x = new Date(d); x.setDate(x.getDate() + n); return x; }
  function monthEnd(m) { var p = m.split('-'); return new Date(+p[0], +p[1], 0, 12); }
  function fmt(n) { var r = Math.round(n * 10) / 10; return r % 1 === 0 ? String(r) : r.toFixed(1); }
  function pct(l) { return isFinite(l) ? Math.round(l * 100) + '%' : '—'; }
  function plural(n, w) { return n + ' ' + w + (n === 1 ? '' : 's'); }
  function uid(p) { return p + Date.now().toString(36) + Math.floor(Math.random() * 1e4).toString(36); }
  function byId(list, id) { for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i]; return null; }
  function podName(id) { var p = byId(S.pods, id); return p ? p.name : 'Shared'; }
  function initials(n) { var w = String(n).trim().split(/\s+/); return ((w[0] || '?')[0] + (w.length > 1 ? w[w.length - 1][0] : '')).toUpperCase(); }
  function shortDay(s) { var d = parseDay(s); return MON[d.getMonth()] + ' ' + d.getDate(); }

  /* ---------- the model: load = work the contracts ask for / work the people can deliver ---------- */
  function inRange(c, m) { return !c.paused && !(c.start && m < c.start) && !(c.end && m > c.end); }
  function monthVideos(c, m) {
    if (!inRange(c, m)) return 0;
    var mo = c.months && c.months[m];
    if (mo && mo.skip) return 0;
    if (mo && mo.videos != null && mo.videos !== '') return +mo.videos;
    return +c.videos || 0;
  }
  function qty(c, r) { var q = c.per && c.per[r.id]; return q == null ? 1 : +q; }
  function demandRows(r, m, clients) {
    var rows = [];
    (clients || S.clients).forEach(function (c) {
      var u = r.basis === 'client' ? (inRange(c, m) ? qty(c, r) : 0) : monthVideos(c, m) * qty(c, r);
      if (u > 0) rows.push({ name: c.name, units: u });
    });
    return rows.sort(function (a, b) { return b.units - a.units; });
  }
  function started(p, day) { return p.type !== 'open' && (!p.start || parseDay(p.start) <= day); }
  function supplyRows(r, day, people) {
    var rows = [];
    (people || S.people).forEach(function (p) {
      if (p.role !== r.id) return;
      var on = started(p, day);
      rows.push({ name: p.name, units: on ? (+p.perMonth || 0) * (p.avail == null ? 100 : +p.avail) / 100 : 0, p: p, on: on });
    });
    return rows;
  }
  function sum(rows) { return rows.reduce(function (a, x) { return a + x.units; }, 0); }
  function bufK() { return 1 - (+S.settings.buffer || 0) / 100; }
  function band(l) { return l > 1.0001 ? 'over' : l >= S.settings.crit / 100 ? 'crit' : l >= S.settings.warn / 100 ? 'warn' : 'ok'; }
  function extra(r, n) { n = n == null ? ui.wn : n; return n * (r.basis === 'client' ? 1 : (+S.settings.stdVideos || 4)); }

  function roleMonth(r, m, n) {
    var d = demandRows(r, m), s = supplyRows(r, monthEnd(m));
    var base = sum(d), dem = base + extra(r, n), raw = sum(s), sup = raw * bufK();
    var load = sup > 0 ? dem / sup : (dem > 0 ? Infinity : 0);
    var baseLoad = sup > 0 ? base / sup : (base > 0 ? Infinity : 0);
    var warn = S.settings.warn / 100, perHire = Math.max(.1, (+r.hireCap || 1) * bufK());
    var hires = Math.max(0, Math.ceil((dem / warn - sup) / perHire - 1e-9));
    return { r: r, d: d, s: s, base: base, dem: dem, raw: raw, sup: sup, load: load, baseLoad: baseLoad, band: band(load), hires: hires };
  }
  /* how many more standard clients fit before any role passes the limit (1 = 100%) */
  function roomFor(m, limit) {
    for (var n = 0; n <= 60; n++) {
      var ok = S.roles.every(function (r) { return roleMonth(r, m, ui.wn + n + 1).load <= limit + 1e-9; });
      if (!ok) return n;
    }
    return 60;
  }
  function pSrc(p) { return p.measured ? (p.src === 'clickup' ? ['ok', 'From ClickUp'] : ['ok', 'Confirmed']) : p.src === 'call' ? ['warn', 'Said on a call'] : p.src === 'edited' ? ['warn', 'Edited, not confirmed'] : ['crit', 'Guess']; }
  function cSrc(c) { return c.verified ? ['ok', 'Contract checked'] : c.src === 'oldboard' ? ['warn', 'From the old board'] : c.src === 'edited' ? ['warn', 'Edited, not confirmed'] : ['crit', 'Default, not checked']; }
  function tag(s) { return '<span class="pill ' + s[0] + '">' + s[1] + '</span>'; }
  function hireText(x) { return x.hires + ' ' + x.r.hire + (x.hires === 1 ? '' : 's'); }

  /* weeks: work lands around the recording date; without one it spreads over the month */
  function weekStarts() { var w = monday(new Date()), out = []; for (var i = 0; i < 8; i++) out.push(addDays(w, i * 7)); return out; }
  function weekIndex(weeks, d) { return Math.round((monday(d) - weeks[0]) / 6048e5); }
  function mondaysIn(m) {
    var p = m.split('-'), d = monday(new Date(+p[0], +p[1] - 1, 1, 12)), out = [];
    if (d.getMonth() !== +p[1] - 1) d = addDays(d, 7);
    while (mKey(d) === m) { out.push(d); d = addDays(d, 7); }
    return out;
  }
  function weekLoads(r, weeks) {
    var dem = weeks.map(function () { return 0; });
    if (r.basis === 'client') {
      weeks.forEach(function (w, i) { dem[i] = sum(demandRows(r, mKey(w))) + extra(r); });
    } else {
      var first = shiftMonth(mKey(weeks[0]), -2), months = [];
      for (var k = 0; k < 7; k++) months.push(shiftMonth(first, k));
      S.clients.forEach(function (c) {
        months.forEach(function (m) {
          var u = monthVideos(c, m) * qty(c, r); if (!u) return;
          var mo = c.months && c.months[m];
          if (mo && mo.rec) {
            var spread = Math.max(1, +r.spread || 1), start = addDays(monday(parseDay(mo.rec)), (+r.offset || 0) * 7);
            for (var j = 0; j < spread; j++) { var ix = weekIndex(weeks, addDays(start, j * 7)); if (ix >= 0 && ix < 8) dem[ix] += u / spread; }
          } else {
            var ms = mondaysIn(m);
            ms.forEach(function (d) { var ix = weekIndex(weeks, d); if (ix >= 0 && ix < 8) dem[ix] += u / ms.length; });
          }
        });
      });
      dem = dem.map(function (v) { return v + extra(r) / WPM; });
    }
    return weeks.map(function (w, i) {
      var sup = sum(supplyRows(r, addDays(w, 6))) * bufK();
      if (r.basis !== 'client') sup = sup / WPM;
      return { dem: dem[i], sup: sup, load: sup > 0 ? dem[i] / sup : (dem[i] > 0 ? Infinity : 0) };
    });
  }

  /* ---------- rendering ---------- */
  var app = document.getElementById('app'), dlg = document.getElementById('dlg');

  function render() {
    var keep = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.k : null;
    var m = ui.month, rows = S.roles.map(function (r) { return roleMonth(r, m); });
    app.innerHTML = top() + overview(rows, m) + team(rows, m) + clients(m) + weeksView() + pods(m) + how() + saveBar();
    if (keep) { var el = app.querySelector('[data-k="' + keep + '"]'); if (el) el.focus(); }
  }

  function top() {
    var sy = S.sync && S.sync.at, old = sy ? (Date.now() - new Date(sy).getTime()) > 864e5 * 2 : true;
    return '<header class="top"><div class="brand"><i></i><h1>Viral Bangers · Capacity</h1></div>' +
      '<nav class="nav" aria-label="Sections"><a href="#overview">Overview</a><a href="#team">Team</a><a href="#clients">Clients</a><a href="#weeks">Next 8 weeks</a><a href="#pods">Pods</a><a href="#how">How it works</a></nav>' +
      '<span class="sync"><i class="' + (old ? 'old' : '') + '"></i>' + (sy ? 'ClickUp numbers from ' + esc(shortDay(sy)) : 'No ClickUp numbers yet') + '</span>' +
      '<button class="btn sm" data-act="sync"' + (ui.syncing ? ' disabled' : '') + '>' + (ui.syncing ? 'Reading ClickUp…' : 'Refresh from ClickUp') + '</button>' +
      '<div class="month"><button class="ib" data-act="month" data-by="-1" aria-label="Previous month">‹</button><b>' + monthLabel(ui.month) + '</b><button class="ib" data-act="month" data-by="1" aria-label="Next month">›</button></div>' +
      '<button class="ib" data-act="rules" aria-label="Rules" title="Thresholds and buffer">⚙</button></header>';
  }

  function arc(a, b, r) {
    function pt(v) { var t = Math.PI * (1 - Math.min(Math.max(v, 0), SCALE) / SCALE); return (150 + r * Math.cos(t)).toFixed(1) + ' ' + (150 - r * Math.sin(t)).toFixed(1); }
    return 'M' + pt(a) + ' A' + r + ' ' + r + ' 0 0 1 ' + pt(b);
  }
  function gauge(load) {
    var w = S.settings.warn / 100, c = S.settings.crit / 100, v = isFinite(load) ? load : SCALE, b = band(load);
    function seg(a, z, col) { return '<path d="' + arc(a + .006, z - .006, 120) + '" stroke="' + col + '" stroke-width="16" fill="none" opacity=".22"/>'; }
    return '<svg viewBox="0 0 300 166" role="img" aria-label="Load ' + pct(load) + '">' +
      seg(0, w, 'var(--ok)') + seg(w, c, 'var(--warn)') + seg(c, 1, 'var(--crit)') + seg(1, SCALE, 'var(--over)') +
      (v > 0.01 ? '<path d="' + arc(0, v, 120) + '" stroke="var(--' + b + ')" stroke-width="16" stroke-linecap="round" fill="none"/>' : '') +
      '<text x="30" y="164" fill="var(--text3)" font-size="11" text-anchor="middle" font-family="var(--mono)">0</text>' +
      '<text x="270" y="164" fill="var(--text3)" font-size="11" text-anchor="middle" font-family="var(--mono)">130</text></svg>';
  }

  function overview(rows, m) {
    var worst = rows.slice().sort(function (a, b) { return b.load - a.load; })[0];
    var hot = rows.filter(function (x) { return x.band === 'over' || x.band === 'crit'; }), warm = rows.filter(function (x) { return x.band === 'warn'; });
    var state = { over: 'Over capacity', crit: 'Hire now', warn: 'Start closing', ok: 'Covered' }[worst.band];
    var room = roomFor(m, 1), comfy = roomFor(m, S.settings.warn / 100);
    var head = hot.length ? '<mark>Hire now.</mark> ' + plural(hot.length, 'role') + (hot.length === 1 ? ' is' : ' are') + ' past ' + S.settings.crit + '%.'
      : warm.length ? '<mark>Start closing.</mark> ' + plural(warm.length, 'role') + (warm.length === 1 ? ' is' : ' are') + ' past ' + S.settings.warn + '%.'
      : 'You are covered. Keep candidates warm and close nobody.';
    var needs = hot.concat(warm).filter(function (x) { return x.hires; }).sort(function (a, b) { return b.load - a.load; });
    if (needs.length) head = '<mark>' + (hot.length ? 'Hire now.' : 'Start closing.') + '</mark> Start with ' + esc(needs[0].r.hire) + 's.';
    var need = needs.slice(0, 3).map(function (x, i) { return '<span class="chip ' + (i ? '' : 'over') + '">' + (i + 1) + '. +' + esc(hireText(x)) + '</span>'; }).join('') +
      (needs.length > 3 ? '<span class="chip more">then ' + (needs.length - 3) + ' more roles below</span>' : '');
    var active = S.clients.filter(function (c) { return inRange(c, m); }), vids = active.reduce(function (a, c) { return a + monthVideos(c, m); }, 0);
    var unchecked = S.clients.filter(function (c) { return !c.verified; }).length, guessed = S.people.filter(function (p) { return !p.measured && p.type !== 'open'; }).length;
    var h = '<section id="overview"><div class="hero"><div class="card gauge">' + gauge(worst.load) +
      '<div class="big c-' + worst.band + '">' + pct(worst.load) + '</div><div class="state c-' + worst.band + '">' + state + '</div>' +
      '<div class="small t2">Tightest role: ' + esc(worst.r.name) + '</div></div>' +
      '<div class="card answer"><div><div class="cap">' + monthLabel(m) + (ui.wn ? ' · simulating ' + plural(ui.wn, 'extra client') : '') + '</div><h2 style="margin-top:8px">' + head + '</h2>' + (need ? '<div class="need">' + need + '</div>' : '') + '</div>' +
      '<div class="facts"><div class="fact"><span>Room to sell</span><b class="c-' + (room ? (comfy ? 'ok' : 'warn') : 'crit') + '">' + room + '</b><span>more clients before a role passes 100%' + (comfy !== room ? ' (' + comfy + ' while staying under ' + S.settings.warn + '%)' : '') + '</span></div>' +
      '<div class="fact"><span>Clients this month</span><b>' + active.length + '</b><span>' + fmt(vids) + ' videos contracted</span></div>' +
      '<div class="fact"><span>People delivering</span><b>' + S.people.filter(function (p) { return started(p, monthEnd(m)); }).length + '</b><span>' + plural(S.people.filter(function (p) { return p.type === 'open'; }).length, 'open seat') + '</span></div></div>' +
      '<div class="sim">What if we sign <span class="step"><button data-act="wn" data-by="-1" aria-label="Fewer">−</button><b>' + ui.wn + '</b><button data-act="wn" data-by="1" aria-label="More">+</button></span> more clients on ' + S.settings.stdVideos + ' videos a month?' +
      (ui.wn ? ' <button class="btn sm" data-act="wn" data-by="0">Clear</button>' : '') + '</div></div></div>';

    h += '<div class="roles">';
    rows.forEach(function (x) {
      var w = Math.min(isFinite(x.load) ? x.load : SCALE, SCALE) / SCALE * 100, bw = Math.min(isFinite(x.baseLoad) ? x.baseLoad : SCALE, SCALE) / SCALE * 100;
      h += '<button class="card rt' + (ui.open === x.r.id ? ' sel' : '') + '" data-act="open" data-id="' + x.r.id + '" aria-expanded="' + (ui.open === x.r.id) + '">' +
        '<span class="n">' + esc(x.r.name) + '</span><span class="p c-' + x.band + '">' + pct(x.load) + '</span>' +
        '<span class="bar"><i class="' + band(x.baseLoad) + '" style="width:' + bw + '%"></i>' + (ui.wn ? '<s style="left:' + bw + '%;width:' + Math.max(0, w - bw) + '%"></s>' : '') +
        '<u style="left:' + S.settings.warn / SCALE + '%"></u><u style="left:' + 100 / SCALE + '%"></u></span>' +
        '<span class="q mono">' + fmt(x.dem) + ' of ' + fmt(x.sup) + ' ' + esc(x.r.unit) + '</span>' +
        '<span class="pill ' + x.band + '">' + (x.hires && x.band !== 'ok' ? '+' + esc(hireText(x)) : x.band === 'ok' ? 'Fine' : 'Tight') + '</span></button>';
    });
    h += '</div>';
    var x = ui.open && rows.filter(function (y) { return y.r.id === ui.open; })[0];
    if (x) {
      h += '<div class="card drill"><p class="f"><b class="mono">' + fmt(x.dem) + '</b> ' + esc(x.r.unit) + ' needed ÷ <b class="mono">' + fmt(x.sup) + '</b> available (' + fmt(x.raw) + ' less the ' + S.settings.buffer + '% absence buffer) = <b class="mono c-' + x.band + '">' + pct(x.load) + '</b></p>' +
        '<div><div class="cap">Where the work comes from</div><div class="rows">';
      x.d.forEach(function (d) { h += '<div><span>' + esc(d.name) + '</span><span>' + fmt(d.units) + '</span></div>'; });
      if (ui.wn) h += '<div><span>Simulated new clients</span><span>' + fmt(extra(x.r)) + '</span></div>';
      if (!x.d.length) h += '<div><span class="t3">No client needs this role this month.</span><span></span></div>';
      h += '</div></div><div><div class="cap">Who does it</div><div class="rows">';
      x.s.forEach(function (s) { h += '<div><span>' + esc(s.name) + (s.p.type === 'open' ? ' <span class="pill">open seat</span>' : !s.on ? ' <span class="pill">starts ' + esc(shortDay(s.p.start)) + '</span>' : '') + '</span><span>' + fmt(s.units) + '</span></div>'; });
      if (!x.s.length) h += '<div><span class="t3">Nobody yet.</span><span></span></div>';
      h += '</div></div></div>';
    }
    var cl = S.clients.filter(function (c) { return !c.verified; }), pl = S.people.filter(function (p) { return !p.measured && p.type !== 'open'; });
    if (cl.length || pl.length) {
      h += '<div class="card conf"><button class="confh" data-act="conf" aria-expanded="' + !!ui.conf + '"><span class="dot"></span><b>' + (cl.length + pl.length) + ' numbers still to confirm</b>' +
        '<span class="t2">' + [cl.length ? plural(cl.length, 'contract') : '', pl.length ? plural(pl.length, 'team capacity') .replace('capacitys', 'capacities') : ''].filter(Boolean).join(' and ') + '. The board is only as right as these.</span><span class="chev">' + (ui.conf ? 'Hide' : 'Review') + '</span></button>';
      if (ui.conf) {
        h += '<div class="confb"><div><div class="cap">Contracts</div>' + (cl.length ? cl.map(function (c) {
          return '<div class="cfr"><span><b>' + esc(c.name) + '</b> ' + tag(cSrc(c)) + '</span><span class="mini"><button data-act="vid" data-id="' + c.id + '" data-by="-1" aria-label="Fewer videos">−</button><b>' + (+c.videos || 0) + '</b><button data-act="vid" data-id="' + c.id + '" data-by="1" aria-label="More videos">+</button></span><span class="t3 small">videos a month</span><button class="btn sm" data-act="okClient" data-id="' + c.id + '">Confirm</button></div>';
        }).join('') : '<p class="t3 small">All checked.</p>') + '</div><div><div class="cap">Team capacity</div>' + (pl.length ? pl.map(function (p) {
          var r = byId(S.roles, p.role) || {};
          return '<div class="cfr"><span><b>' + esc(p.name) + '</b> ' + tag(pSrc(p)) + '</span><input class="cfn" type="number" min="0" data-k="p:' + p.id + ':perMonth" value="' + (+p.perMonth || 0) + '" aria-label="' + esc(p.name) + ' a month"><span class="t3 small">' + esc(r.unit || '') + ' a month</span><button class="btn sm" data-act="okPerson" data-id="' + p.id + '">Confirm</button></div>';
        }).join('') : '<p class="t3 small">All confirmed.</p>') + '</div></div>';
      }
      h += '</div>';
    }
    return h + '</section>';
  }

  function spark(weeks) {
    var max = Math.max.apply(null, weeks.concat([1]));
    return '<span class="spark" title="Delivered per week, last ' + weeks.length + ' weeks: ' + weeks.join(', ') + '">' + weeks.map(function (v) { return '<i style="height:' + Math.round(v / max * 100) + '%"></i>'; }).join('') + '</span>';
  }
  function team(rows, m) {
    var h = '<section id="team"><div class="sh"><div><h2>Team</h2><p>Each card is one person and what they can deliver in a month. Type a new number to change it. The small bars are what ClickUp says they actually delivered.</p></div>' +
      '<button class="btn" data-act="addRole">Add a role</button></div>';
    rows.forEach(function (x) {
      var r = x.r;
      h += '<div class="rg" id="role-' + r.id + '"><div class="rgh"><h3>' + esc(r.name) + '</h3><span class="pill ' + x.band + ' mono">' + pct(x.load) + '</span>' +
        '<span class="sum mono">' + fmt(x.raw) + ' ' + esc(r.unit) + ' a month</span><span class="sp"></span><button class="btn sm" data-act="editRole" data-id="' + r.id + '">Role rules</button></div><div class="people">';
      x.s.forEach(function (s) {
        var p = s.p, k = 'p:' + p.id + ':', open = p.type === 'open', av = p.avail == null ? 100 : +p.avail, lv = p.live || {};
        h += '<div class="card pc' + (open ? ' open' : !s.on || av === 0 ? ' off' : '') + '"><div class="pch"><span class="av">' + (open ? '+' : esc(initials(p.name))) + '</span>' +
          '<span class="nm"><b>' + esc(p.name) + '</b><span>' + (open ? 'Open seat' : p.type === 'ft' ? 'Full time' : 'Freelance') + ' · ' + esc(podName(p.pod)) + '</span></span>' +
          '<button class="ib" data-act="editPerson" data-id="' + p.id + '" aria-label="Edit ' + esc(p.name) + '">⋯</button></div>' +
          '<div class="capline"><input class="capnum" type="number" min="0" id="' + k + 'cap" data-k="' + k + 'perMonth" value="' + (+p.perMonth || 0) + '" aria-label="' + esc(r.unit) + ' a month">' +
          '<span class="u">' + esc(r.unit) + '<br>a month</span>' + (open ? '' : tag(pSrc(p))) + '</div>';
        if (open) {
          h += '<div class="pcf"><label class="small t2" for="' + k + 'st">Planned start</label><input type="date" id="' + k + 'st" data-k="' + k + 'start" value="' + esc(p.start || '') + '"></div>' +
            '<div class="pcf"><span class="small t3">Counts for nothing until hired.</span><button class="btn sm soft" data-act="hired" data-id="' + p.id + '">Mark as hired</button></div>';
        } else {
          h += '<div class="meas">' + (lv.weeks && lv.weeks.length ? spark(lv.weeks) + '<span>delivered about <b class="mono" style="color:var(--text)">' + fmt(lv.avg) + '</b> a month</span>' +
            (Math.round(lv.avg) !== +p.perMonth ? '<button class="btn sm" data-act="useLive" data-id="' + p.id + '" title="Set capacity to the delivered number">Use</button>' : '<span></span>')
            : '<span class="t3">' + esc(p.note || 'No delivery history in ClickUp yet.') + '</span>') + '</div>' +
            '<div class="pcf"><span class="seg" role="group" aria-label="Availability">' + [100, 50, 0].map(function (v) {
              return '<button class="' + (av === v ? 'on' : '') + '" data-act="avail" data-id="' + p.id + '" data-v="' + v + '" aria-pressed="' + (av === v) + '">' + (v === 0 ? 'Off' : v === 50 ? 'Half' : 'Full') + '</button>';
            }).join('') + '</span>' + (!s.on ? '<span class="pill info">Starts ' + esc(shortDay(p.start)) + '</span>' : av !== 100 && av !== 50 && av !== 0 ? '<span class="pill">' + av + '% available</span>' : '') + '</div>';
        }
        h += '</div>';
      });
      h += '<button class="addc" data-act="addPerson" data-id="' + r.id + '">+ Add a person or open seat</button></div></div>';
    });
    return h + '</section>';
  }

  function clients(m) {
    var vroles = S.roles.filter(function (r) { return r.basis !== 'client'; }), total = 0, skipped = [];
    var list = S.clients.filter(function (c) { return ui.pod === 'all' || (ui.pod === '' ? !byId(S.pods, c.pod) : c.pod === ui.pod); });
    var h = '<section id="clients"><div class="sh"><div><h2>Clients</h2><p>What each contract asks for. Change the videos a month, strike out what a contract does not include, and set when they record. A client who is not recording frees the team for that month.</p></div>' +
      '<button class="btn pri" data-act="addClient">Add a client</button></div><div class="filters" style="margin-bottom:12px">' +
      [['all', 'All']].concat(S.pods.map(function (p) { return [p.id, p.name]; })).concat([['', 'No pod']]).map(function (f) {
        return '<button class="chipb' + (ui.pod === f[0] ? ' on' : '') + '" data-act="pod" data-id="' + f[0] + '">' + esc(f[1]) + '</button>';
      }).join('') + '</div><div class="card cl"><div class="cr head cap"><span>Client</span><span>Videos a month</span><span>We deliver</span><span>' + monthLabel(m) + '</span><span>Progress</span><span></span></div>';
    list.forEach(function (c) {
      var mo = (c.months && c.months[m]) || {}, live = inRange(c, m), v = monthVideos(c, m), k = 'c:' + c.id + ':', lv = c.live || {};
      total += v; if (live && mo.skip) skipped.push(c);
      var done = lv.delivered && lv.delivered[m];
      h += '<div class="cr' + (live && !mo.skip ? '' : ' dim') + '"><span class="nm"><b>' + esc(c.name) + '</b><span>' + esc(podName(c.pod)) +
        (c.paused ? ' · paused' : !live ? ' · not active this month' : '') + '</span>' + tag(cSrc(c)) + '</span>' +
        '<span class="mini"><button data-act="vid" data-id="' + c.id + '" data-by="-1" aria-label="Fewer videos">−</button><b>' + (+c.videos || 0) + '</b><button data-act="vid" data-id="' + c.id + '" data-by="1" aria-label="More videos">+</button></span><span>';
      vroles.forEach(function (r) {
        var q = qty(c, r);
        h += '<button class="tg' + (q > 0 ? ' on' : '') + '" data-act="per" data-id="' + c.id + '" data-role="' + r.id + '" aria-pressed="' + (q > 0) + '" title="' + esc(r.name) + (q > 0 ? ': included' : ': not in this contract') + '">' + esc(r.short || r.name) + (q > 0 && q !== 1 ? ' ×' + q : '') + '</button>';
      });
      h += '</span><span class="keep" style="display:flex;flex-wrap:wrap;gap:8px;align-items:center"><label class="sw"><input type="checkbox" id="' + k + 'on" data-k="' + k + 'skip"' + (mo.skip ? '' : ' checked') + (live ? '' : ' disabled') + '>' + (mo.skip ? 'Not recording' : 'Recording') + '</label>' +
        (live && !mo.skip ? '<input type="date" id="' + k + 'rec" data-k="' + k + 'rec" value="' + esc(mo.rec || '') + '" aria-label="Recording date">' : '') + '</span>' +
        '<span class="prog mono">' + (done != null ? fmt(done) + ' of ' + fmt(v) + ' delivered<span class="bar"><i style="width:' + (v ? Math.min(100, done / v * 100) : 0) + '%"></i></span>' : fmt(v) + ' due') + '</span>' +
        '<button class="ib keep" data-act="editClient" data-id="' + c.id + '" aria-label="Edit ' + esc(c.name) + '">⋯</button></div>';
    });
    if (!list.length) h += '<div class="cr"><span class="t3">No clients here yet.</span></div>';
    var foot = '<b style="color:var(--text)" class="mono">' + plural(list.filter(function (c) { return inRange(c, m); }).length, 'client') + ' · ' + fmt(total) + ' videos in ' + monthLabel(m) + '</b>';
    if (skipped.length) {
      var freed = vroles.map(function (r) { var u = skipped.reduce(function (a, c) { return a + (+c.videos || 0) * qty(c, r); }, 0); return u ? fmt(u) + ' ' + r.unit : ''; }).filter(Boolean).join(', ');
      var fees = skipped.reduce(function (a, c) { return a + (+c.fee || 0); }, 0);
      foot += '<span>Not recording: ' + esc(skipped.map(function (c) { return c.name; }).join(', ')) + '. Frees ' + esc(freed) + '.' + (fees ? ' Fees tied to them: $' + fees.toLocaleString('en-US') + '.' : '') + '</span>';
    }
    return h + '<div class="foot">' + foot + '</div></div></section>';
  }

  function weeksView() {
    var weeks = weekStarts(), any = S.clients.some(function (c) { return Object.keys(c.months || {}).some(function (k) { return c.months[k].rec; }); });
    var h = '<section id="weeks"><div class="sh"><div><h2>Next 8 weeks</h2><p>When the work lands. Scripts start before the recording, edits after it, so moving a recording date moves the load.' +
      (any ? '' : ' No recording dates are set yet, so each month is spread evenly.') + '</p></div></div><div class="card scroll" style="padding:14px"><table><thead><tr><th>Role</th>';
    weeks.forEach(function (w) { h += '<th>' + MON[w.getMonth()] + ' ' + w.getDate() + '</th>'; });
    h += '</tr></thead><tbody>';
    S.roles.forEach(function (r) {
      h += '<tr><td>' + esc(r.name) + '</td>';
      weekLoads(r, weeks).forEach(function (c) { h += '<td class="hc ' + (c.dem > 0 ? band(c.load) : '') + '" title="' + fmt(c.dem) + ' of ' + fmt(c.sup) + ' ' + esc(r.unit) + '">' + (c.dem > 0 ? pct(c.load) : '·') + '</td>'; });
      h += '</tr>';
    });
    return h + '</tbody></table></div></section>';
  }

  function how() {
    var w = S.settings.warn, c = S.settings.crit;
    return '<section id="how"><div class="sh"><div><h2>How this works</h2><p>One page that tells us when to hire and how many more clients we can take.</p></div></div>' +
      '<div class="howg"><div class="card hw"><div class="cap">The idea</div><h3>Work the clients need ÷ work the team can do</h3><p>Every client asks for a number of videos a month. Every person can deliver a number a month. The board divides one by the other, for each role, and keeps ' + S.settings.buffer + '% back for sick days and holidays.</p></div>' +
      '<div class="card hw"><div class="cap">The lights</div><div class="lg"><span class="pill ok">Under ' + w + '%</span><span>Covered. Keep candidates warm, close nobody.</span></div><div class="lg"><span class="pill warn">' + w + '% or more</span><span>Start closing freelancers and hires.</span></div><div class="lg"><span class="pill crit">' + c + '% or more</span><span>Hire now.</span></div><div class="lg"><span class="pill over">Over 100%</span><span>We sold more than we can deliver. Work will be late.</span></div></div>' +
      '<div class="card hw"><div class="cap">Where a number comes from</div><div class="lg"><span class="pill ok">Contract checked</span><span>Read from the signed agreement.</span></div><div class="lg"><span class="pill ok">From ClickUp</span><span>What the person really delivered in the last 8 weeks.</span></div><div class="lg"><span class="pill warn">Said on a call</span><span>Someone stated it. Nobody measured it.</span></div><div class="lg"><span class="pill crit">Guess</span><span>A placeholder. Confirm or change it.</span></div></div>' +
      '<div class="card hw"><div class="cap">Who keeps it right</div><ol><li><b>Client success</b> keeps each client\'s videos a month, what the contract includes and the recording date.</li><li><b>Each lead</b> confirms what their people can deliver. Use the bars from ClickUp as the reality check.</li><li><b>Hiring</b> reads the lights and the "hire first" list.</li><li><b>Every Monday</b> one person presses Refresh from ClickUp, then Save for the team.</li></ol></div>' +
      '<div class="card hw"><div class="cap">Changing things</div><ol><li>Type over any big number on a person\'s card.</li><li>Use + and − on a client, or tap a deliverable to strike it out.</li><li>Turn Recording off when a client skips a month. The team is freed for that month.</li><li>Nothing is shared until you press Save for the team.</li></ol></div>' +
      '<div class="card hw"><div class="cap">Selling</div><h3>Room to sell</h3><p>The number at the top says how many more standard clients fit before any role passes 100%. Use "What if we sign" before a sales call to see which role breaks first.</p></div></div></section>';
  }

  function pods(m) {
    var end = monthEnd(m), overflow = {};
    var h = '<section id="pods"><div class="sh"><div><h2>Pods</h2><p>A pod is a group of clients with people assigned only to them. What a pod cannot cover falls on the shared team and the freelance bench.</p></div>' +
      '<button class="btn" data-act="addPod">Add a pod</button></div><div class="pods">';
    S.pods.forEach(function (pod) {
      var cs = S.clients.filter(function (c) { return c.pod === pod.id && inRange(c, m); }), ps = S.people.filter(function (p) { return p.pod === pod.id; });
      h += '<div class="card pod"><input class="title" type="text" id="pod-' + pod.id + '" data-k="pod:' + pod.id + ':name" value="' + esc(pod.name) + '" aria-label="Pod name">' +
        '<p class="small t2" style="margin-top:8px">' + plural(cs.length, 'client') + ' · ' + fmt(cs.reduce(function (a, c) { return a + monthVideos(c, m); }, 0)) + ' videos<br><span class="t3">' + esc(cs.map(function (c) { return c.name; }).join(', ') || 'No clients yet') + '</span></p><div class="rows">';
      S.roles.forEach(function (r) {
        var dem = sum(demandRows(r, m, cs)), sup = sum(supplyRows(r, end, ps)) * bufK();
        var names = ps.filter(function (p) { return p.role === r.id; }).map(function (p) { return p.name; }).join(', ');
        overflow[r.id] = (overflow[r.id] || 0) + Math.max(0, dem - sup);
        h += '<div><span>' + esc(r.name) + (names ? ' <span class="t3">' + esc(names) + '</span>' : '') + '</span><span>' +
          (sup > 0 ? '<span class="pill ' + band(dem / sup) + '">' + fmt(dem) + ' of ' + fmt(sup) + '</span>' : dem > 0 ? fmt(dem) + ' to shared' : '·') + '</span></div>';
      });
      h += '</div><button class="btn sm bad" style="margin-top:14px" data-act="delPod" data-id="' + pod.id + '">' + (ui.arm === 'pod' + pod.id ? 'Click again to remove' : 'Remove pod') + '</button></div>';
    });
    var shared = S.people.filter(function (p) { return !byId(S.pods, p.pod); }), loose = S.clients.filter(function (c) { return !byId(S.pods, c.pod) && inRange(c, m); });
    h += '<div class="card pod"><h3 style="font-size:18px;font-weight:700">Shared team and bench</h3><p class="small t2" style="margin-top:8px">Covers what the pods cannot, plus ' + plural(loose.length, 'client') + ' in no pod.</p><div class="rows">';
    S.roles.forEach(function (r) {
      var dem = (overflow[r.id] || 0) + sum(demandRows(r, m, loose)) + extra(r), sup = sum(supplyRows(r, end, shared)) * bufK();
      h += '<div><span>' + esc(r.name) + '</span><span><span class="pill ' + (sup > 0 ? band(dem / sup) : dem > 0 ? 'over' : '') + '">' + fmt(dem) + ' of ' + fmt(sup) + '</span></span></div>';
    });
    return h + '</div></div></div></section>';
  }

  function saveBar() {
    if (!dirty && !ui.msg) return '';
    return '<div class="savebar" role="status">' + (dirty ? '<span class="dot"></span>' : '') + '<span>' + esc(ui.msg || 'Changes are only on your device.') + '</span>' +
      (dirty ? '<button class="btn sm" data-act="discard">Discard</button><button class="btn sm pri" data-act="save"' + (ui.saving ? ' disabled' : '') + '>' + (ui.saving ? 'Saving…' : 'Save for the team') + '</button>'
        : '<button class="btn sm" data-act="dismiss">OK</button>') + '</div>';
  }

  /* ---------- editing ---------- */
  function commit() {
    dirty = true; ui.msg = '';
    try { localStorage.setItem(DRAFT_KEY, JSON.stringify({ baseRev: SEED.rev, state: S })); } catch (e) {}
    render();
  }
  function monthOf(c) { c.months = c.months || {}; return (c.months[ui.month] = c.months[ui.month] || {}); }
  function setField(key, el) {
    var p = key.split(':'), val = el.type === 'checkbox' ? el.checked : el.value;
    if (p[0] === 'pod') { byId(S.pods, p[1]).name = val || 'Pod'; return commit(); }
    if (p[0] === 'c') {
      var c = byId(S.clients, p[1]); if (!c) return;
      if (p[2] === 'skip') monthOf(c).skip = !val; else if (p[2] === 'rec') monthOf(c).rec = val;
      return commit();
    }
    if (p[0] === 'p') {
      var q = byId(S.people, p[1]); if (!q) return;
      if (p[2] === 'perMonth') { q.perMonth = Math.max(0, +val || 0); q.measured = false; q.src = 'edited'; } else q[p[2]] = val;
      return commit();
    }
  }
  app.addEventListener('change', function (e) { var el = e.target, key = el.dataset && el.dataset.k; if (key) setTimeout(function () { setField(key, el); }, 0); });
  app.addEventListener('click', function (e) {
    var a = e.target.closest('a[href^="#"]');
    if (a) { var t = document.getElementById(a.getAttribute('href').slice(1)); if (t) { e.preventDefault(); t.scrollIntoView({ behavior: 'smooth', block: 'start' }); } return; }
    var b = e.target.closest('[data-act]'); if (!b) return;
    var act = b.dataset.act, id = b.dataset.id, c, p;
    if (act === 'month') { ui.month = shiftMonth(ui.month, +b.dataset.by); return render(); }
    if (act === 'conf') { ui.conf = !ui.conf; return render(); }
    if (act === 'okClient') { c = byId(S.clients, id); c.verified = true; c.src = 'contract'; return commit(); }
    if (act === 'okPerson') { p = byId(S.people, id); p.measured = true; p.src = 'confirmed'; return commit(); }
    if (act === 'open') { ui.open = ui.open === id ? null : id; return render(); }
    if (act === 'wn') { ui.wn = +b.dataset.by === 0 ? 0 : Math.max(0, ui.wn + +b.dataset.by); return render(); }
    if (act === 'pod') { ui.pod = id; return render(); }
    if (act === 'dismiss') { ui.msg = ''; return render(); }
    if (act === 'vid') { c = byId(S.clients, id); c.videos = Math.max(0, (+c.videos || 0) + +b.dataset.by); if (!c.verified) c.src = 'edited'; return commit(); }
    if (act === 'per') { c = byId(S.clients, id); c.per = c.per || {}; c.per[b.dataset.role] = qty(c, { id: b.dataset.role }) > 0 ? 0 : 1; return commit(); }
    if (act === 'avail') { byId(S.people, id).avail = +b.dataset.v; return commit(); }
    if (act === 'useLive') { p = byId(S.people, id); p.perMonth = Math.round(p.live.avg); p.measured = true; p.src = 'clickup'; return commit(); }
    if (act === 'hired') { p = byId(S.people, id); p.type = 'fl'; if (!p.start) p.start = dKey(new Date()); return personDialog(p); }
    if (act === 'addPerson') return personDialog(null, id);
    if (act === 'editPerson') return personDialog(byId(S.people, id));
    if (act === 'addPod') { S.pods.push({ id: uid('pod'), name: 'New pod' }); return commit(); }
    if (act === 'delPod') { if (ui.arm !== 'pod' + id) { ui.arm = 'pod' + id; return render(); } S.pods = S.pods.filter(function (x) { return x.id !== id; }); ui.arm = null; return commit(); }
    if (act === 'addClient') return clientDialog(null);
    if (act === 'editClient') return clientDialog(byId(S.clients, id));
    if (act === 'addRole') return roleDialog(null);
    if (act === 'editRole') return roleDialog(byId(S.roles, id));
    if (act === 'rules') return rulesDialog();
    if (act === 'discard') { try { localStorage.removeItem(DRAFT_KEY); } catch (err) {} S = JSON.parse(JSON.stringify(SEED)); dirty = false; ui.msg = ''; ui.wn = 0; return render(); }
    if (act === 'save') return save();
    if (act === 'sync') return sync();
  });

  function field(label, id, value, type, attrs, cls) {
    return '<label class="' + (cls || '') + '">' + label + '<input id="' + id + '" type="' + (type || 'text') + '" value="' + esc(value == null ? '' : value) + '" ' + (attrs || '') + '></label>';
  }
  function pick(label, id, options, sel) {
    return '<label>' + label + '<select id="' + id + '">' + options.map(function (o) { return '<option value="' + esc(o[0]) + '"' + (String(o[0]) === String(sel) ? ' selected' : '') + '>' + esc(o[1]) + '</option>'; }).join('') + '</select></label>';
  }
  function val(id) { return dlg.querySelector('#' + id).value; }
  function openDialog(title, body, okLabel, onOk, delLabel, onDelete) {
    dlg.innerHTML = '<form class="dlg" method="dialog"><h3 style="font-size:20px;font-weight:700">' + esc(title) + '</h3><div class="grid">' + body + '</div><div class="acts">' +
      (delLabel ? '<button type="button" class="btn bad" id="d-del">' + esc(delLabel) + '</button>' : '<span></span>') +
      '<span style="display:flex;gap:8px"><button type="button" class="btn" id="d-cancel">Cancel</button><button class="btn pri" id="d-ok">' + esc(okLabel) + '</button></span></div></form>';
    var del = dlg.querySelector('#d-del'), armed = false;
    dlg.querySelector('#d-cancel').onclick = function () { dlg.close(); render(); };
    dlg.querySelector('form').onsubmit = function (e) { e.preventDefault(); onOk(); dlg.close(); commit(); };
    if (del) del.onclick = function () { if (!armed) { armed = true; del.textContent = 'Click again to confirm'; return; } onDelete(); dlg.close(); commit(); };
    dlg.showModal();
  }

  function personDialog(p, roleId) {
    var isNew = !p;
    p = p || { id: uid('p'), name: '', role: roleId, type: 'open', perMonth: +byId(S.roles, roleId).hireCap || 0, avail: 100, start: '', pod: '', note: '', measured: false };
    var r = byId(S.roles, p.role) || S.roles[0];
    openDialog(isNew ? 'Add to ' + r.name : p.name,
      field('Name', 'd-name', p.name, 'text', 'required placeholder="Name, or the seat you are hiring for"', 'full') +
      pick('Role', 'd-role', S.roles.map(function (x) { return [x.id, x.name]; }), p.role) +
      pick('Type', 'd-type', [['ft', 'Full time'], ['fl', 'Freelance'], ['open', 'Open seat (hiring)']], p.type) +
      field('Delivers a month (' + esc(r.unit) + ')', 'd-cap', p.perMonth, 'number', 'min="0"') +
      field('Available % of the time', 'd-av', p.avail == null ? 100 : p.avail, 'number', 'min="0" max="100"') +
      field('Start date (blank = already here)', 'd-start', p.start, 'date') +
      pick('Pod', 'd-pod', [['', 'Shared']].concat(S.pods.map(function (x) { return [x.id, x.name]; })), p.pod) +
      field('How we know this number', 'd-note', p.note, 'text', 'placeholder="e.g. 38 min of review per video, measured Dec 28"', 'full') +
      '<label class="full sw" style="flex-direction:row"><input type="checkbox" id="d-meas"' + (p.measured ? ' checked' : '') + '>This number is measured, not an estimate</label>',
      isNew ? 'Add' : 'Done', function () {
        p.name = val('d-name').trim() || 'New person'; p.role = val('d-role'); p.type = val('d-type'); p.perMonth = Math.max(0, +val('d-cap') || 0);
        p.avail = Math.min(100, Math.max(0, +val('d-av') || 0)); p.start = val('d-start'); p.pod = val('d-pod'); p.note = val('d-note'); p.measured = dlg.querySelector('#d-meas').checked;
        if (isNew) S.people.push(p);
      }, isNew ? null : 'Remove from the board', function () { S.people = S.people.filter(function (x) { return x.id !== p.id; }); });
  }

  function clientDialog(c) {
    var isNew = !c, m = ui.month;
    c = c || { id: uid('c'), name: '', pod: '', videos: +S.settings.stdVideos || 4, start: m, end: '', paused: false, verified: false, fee: null, per: {}, months: {}, note: '' };
    var mo = (c.months && c.months[m]) || {};
    var body = field('Client name', 'd-name', c.name, 'text', 'required', 'full') +
      field('Videos a month in the contract', 'd-videos', c.videos, 'number', 'min="0"') +
      pick('Pod', 'd-pod', [['', 'Shared']].concat(S.pods.map(function (x) { return [x.id, x.name]; })), c.pod) +
      field('First month (blank = already active)', 'd-start', c.start, 'month') + field('Last month (blank = ongoing)', 'd-end', c.end, 'month') +
      field('Videos in ' + monthLabel(m) + ' only (blank = contract)', 'd-mv', mo.videos == null ? '' : mo.videos, 'number', 'min="0"') +
      field('Monthly fee in $ (optional)', 'd-fee', c.fee, 'number', 'min="0"') +
      pick('Status', 'd-paused', [['', 'Active'], ['1', 'Paused']], c.paused ? '1' : '') +
      pick('Contract', 'd-ver', [['', 'Not checked yet'], ['1', 'Checked against the signed agreement']], c.verified ? '1' : '') +
      '<p class="full small t2">How many of each we owe per video. 0 means the contract does not include it.</p>';
    S.roles.forEach(function (r) { body += field(esc(r.name) + (r.basis === 'client' ? ' (per client)' : ' (per video)'), 'd-per-' + r.id, qty(c, r), 'number', 'min="0" step="0.5"'); });
    body += field('Note', 'd-note', c.note, 'text', '', 'full');
    openDialog(isNew ? 'Add a client' : c.name, body, isNew ? 'Add client' : 'Done', function () {
      c.name = val('d-name').trim() || 'New client'; c.videos = Math.max(0, +val('d-videos') || 0); c.pod = val('d-pod'); c.start = val('d-start'); c.end = val('d-end');
      c.fee = val('d-fee') === '' ? null : +val('d-fee'); c.paused = !!val('d-paused'); c.verified = !!val('d-ver'); c.note = val('d-note');
      c.months = c.months || {}; var x = (c.months[m] = c.months[m] || {}); x.videos = val('d-mv') === '' ? null : Math.max(0, +val('d-mv') || 0);
      c.per = {}; S.roles.forEach(function (r) { var q = +val('d-per-' + r.id); if (q !== 1) c.per[r.id] = Math.max(0, q || 0); });
      if (isNew) S.clients.push(c);
    }, isNew ? null : 'Remove client', function () { S.clients = S.clients.filter(function (x) { return x.id !== c.id; }); });
  }

  function roleDialog(r) {
    var isNew = !r;
    r = r || { id: uid('r'), name: '', short: '', unit: 'units', basis: 'video', offset: 0, spread: 1, hireCap: 10, hire: 'hire' };
    openDialog(isNew ? 'Add a role' : r.name + ' rules',
      field('Role name', 'd-name', r.name, 'text', 'required') + field('Short name', 'd-short', r.short) +
      field('What it produces (plural)', 'd-unit', r.unit) + pick('Counted', 'd-basis', [['video', 'Per video'], ['client', 'Per client']], r.basis) +
      field('Starts, in weeks from the recording (−2 = two weeks before)', 'd-offset', r.offset, 'number', 'step="1"') + field('Spread over this many weeks', 'd-spread', r.spread, 'number', 'min="1" step="1"') +
      field('What we call a new hire', 'd-hire', r.hire) + field('What one new hire delivers a month', 'd-cap', r.hireCap, 'number', 'min="1"'),
      isNew ? 'Add role' : 'Done', function () {
        r.name = val('d-name').trim() || 'New role'; r.short = val('d-short').trim() || r.name; r.unit = val('d-unit').trim() || 'units'; r.basis = val('d-basis');
        r.offset = Math.round(+val('d-offset') || 0); r.spread = Math.max(1, Math.round(+val('d-spread') || 1)); r.hire = val('d-hire').trim() || 'hire'; r.hireCap = Math.max(1, +val('d-cap') || 1);
        if (isNew) S.roles.push(r);
      }, isNew ? null : 'Remove role and its people', function () { S.roles = S.roles.filter(function (x) { return x.id !== r.id; }); S.people = S.people.filter(function (p) { return p.role !== r.id; }); });
  }

  function rulesDialog() {
    var s = S.settings;
    openDialog('Rules', field('Start closing freelancers at %', 'd-warn', s.warn, 'number', 'min="1"') + field('Hire now at %', 'd-crit', s.crit, 'number', 'min="1"') +
      field('Absence buffer % (sick days, holidays, rework)', 'd-buf', s.buffer, 'number', 'min="0" max="90"') + field('A standard new client is this many videos a month', 'd-std', s.stdVideos, 'number', 'min="1"') +
      '<p class="full small t2">Load = work the contracts ask for ÷ what the people on the role deliver in a month, less the buffer. New hires count from their start date. Open seats count for nothing.</p>',
      'Done', function () { s.warn = Math.max(1, +val('d-warn') || 80); s.crit = Math.max(s.warn, +val('d-crit') || 90); s.buffer = Math.min(90, Math.max(0, +val('d-buf') || 0)); s.stdVideos = Math.max(1, +val('d-std') || 4); });
  }

  /*SYNC*/
  /* ---------- ClickUp refresh: reads what was delivered and the recording dates. It never writes to ClickUp. ---------- */
  function ymd(d) { return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2); }
  function mondayOf(d) { var x = new Date(d.getFullYear(), d.getMonth(), d.getDate()); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return x; }
  function cuParse(res) {
    var cand = [];
    if (res && res.payload != null) cand.push(res.payload);
    ((res && res.content) || []).forEach(function (b) { if (b && typeof b.text === 'string') cand.push(b.text); });
    for (var i = 0; i < cand.length; i++) {
      var v = cand[i];
      if (typeof v === 'string') { try { v = JSON.parse(v); } catch (e) { v = null; } }
      if (v && typeof v === 'object') return v;
    }
    throw new Error('ClickUp sent an answer this board could not read.');
  }
  function cuTasks(input, page, acc) {
    page = page || 0; acc = acc || [];
    var q = JSON.parse(JSON.stringify(input)); q.page = page;
    return mcpNs.callTool('ClickUp', 'clickup_filter_tasks', q).then(function (res) {
      var o = cuParse(res); acc = acc.concat(o.tasks || []);
      return o.has_more && page < 9 ? cuTasks(input, o.next_page != null ? o.next_page : page + 1, acc) : acc;
    });
  }
  function sync() {
    var cu = S.cu;
    if (!mcpNs || !cu) { ui.msg = 'The ClickUp refresh only works when you open this board in Claude with ClickUp connected.'; return render(); }
    ui.syncing = true; ui.msg = ''; render();
    var N = 10, SHOW = 8, thisMon = mondayOf(new Date()), mons = [];
    for (var i = N; i >= 1; i--) mons.push(addDays(thisMon, -7 * i));
    var first = mons[0], last = addDays(thisMon, -1);
    var done = {}; (cu.delivered || []).forEach(function (s) { done[String(s).toLowerCase()] = 1; });
    function isDone(t) { return done[String(t.status || '').toLowerCase()] === 1; }
    function weekIdx(day) { var k = Math.floor((mondayOf(day) - first) / 6048e5 + .01); return k >= 0 && k < N ? k : -1; }
    var editCalls = mons.map(function (mon) {
      return cuTasks({ list_ids: [cu.lists.edit], include_closed: true, fields: ['status', 'assignees'],
        custom_fields: [{ field_id: cu.actualDate, operator: 'RANGE', value: JSON.stringify([ymd(mon) + ' 00:00', ymd(addDays(mon, 6)) + ' 23:59']) }] });
    });
    function byDue(list) { return cuTasks({ list_ids: [list], include_closed: true, fields: ['status', 'assignees', 'due_date'], due_date_from: ymd(first), due_date_to: ymd(last) }); }
    var recCall = cuTasks({ space_ids: [cu.space], fields: ['list'],
      custom_fields: [{ field_id: cu.recDate, operator: 'RANGE', value: JSON.stringify([ymd(new Date()) + ' 00:00', ymd(addDays(new Date(), 90)) + ' 23:59']) }] })
      .then(function (ts) {
        return Promise.all(ts.slice(0, 40).map(function (t) {
          return mcpNs.callTool('ClickUp', 'clickup_get_task', { task_id: t.id, include: ['custom_fields'] }).then(function (res) {
            var o = cuParse(res), f = (o.custom_fields || (o.task && o.task.custom_fields) || []).filter(function (x) { return x && x.id === cu.recDate; })[0];
            var v = f && f.value, d = v == null ? null : /^\d{11,}$/.test(String(v)) ? new Date(+v) : new Date(v);
            return d && !isNaN(d) ? { list: t.list && String(t.list.id), day: ymd(d) } : null;
          }).catch(function () { return null; });
        }));
      });
    Promise.all([Promise.all(editCalls), byDue(cu.lists.scripts), byDue(cu.lists.thumbs), recCall]).then(function (r) {
      var perRole = { edit: {}, scripts: {}, thumbs: {} }, clientMonth = {};
      function add(role, t, k) {
        (t.assignees || []).forEach(function (a) { var w = perRole[role][a.id] = perRole[role][a.id] || new Array(N).fill(0); w[k]++; });
      }
      r[0].forEach(function (tasks, k) {
        tasks.forEach(function (t) {
          if (!isDone(t) || /^\s*(CLIPS|ADS|SALES ASSET|VSL)\b/i.test(t.name || '')) return;
          add('edit', t, k);
          var nm = String(t.name || ''), tail = nm.slice(nm.lastIndexOf(' - ') + 1).toLowerCase(), mk = mKey(addDays(mons[k], 3));
          var c = S.clients.filter(function (c) { return (c.alias || [c.name]).some(function (a) { return tail.indexOf(String(a).toLowerCase()) >= 0; }); })[0];
          if (c) { clientMonth[c.id] = clientMonth[c.id] || {}; clientMonth[c.id][mk] = (clientMonth[c.id][mk] || 0) + 1; }
        });
      });
      [['scripts', r[1]], ['thumbs', r[2]]].forEach(function (x) {
        x[1].forEach(function (t) {
          if (!isDone(t) || !t.due_date) return;
          if (x[0] === 'thumbs' && /^\s*SKETCH|banner/i.test(t.name || '')) return;
          var k = weekIdx(new Date(+t.due_date)); if (k >= 0) add(x[0], t, k);
        });
      });
      var touched = 0;
      S.people.forEach(function (p) {
        if (!p.cu || !p.cu.length || !perRole[p.role]) return;
        var w = new Array(N).fill(0);
        p.cu.forEach(function (id) { (perRole[p.role][id] || []).forEach(function (v, k) { w[k] += v; }); });
        w = w.slice(N - SHOW);
        p.live = { weeks: w, avg: Math.round(w.reduce(function (a, b) { return a + b; }, 0) / SHOW * 4.33 * 10) / 10 }; touched++;
      });
      var months = {}; mons.forEach(function (mon) { months[mKey(addDays(mon, 3))] = 1; });
      var firstMonth = Object.keys(months).sort()[0];
      S.clients.forEach(function (c) {
        c.live = c.live || {}; c.live.delivered = c.live.delivered || {};
        Object.keys(months).forEach(function (mk) { if (mk !== firstMonth) c.live.delivered[mk] = (clientMonth[c.id] || {})[mk] || 0; });
      });
      var recs = 0;
      (r[3] || []).forEach(function (x) {
        if (!x) return;
        var c = S.clients.filter(function (c) { return c.cu && c.cu.list && String(c.cu.list) === x.list; })[0]; if (!c) return;
        var mk = x.day.slice(0, 7); c.months = c.months || {}; var mo = c.months[mk] = c.months[mk] || {};
        if (!mo.rec || x.day < mo.rec || mo.recFrom === 'clickup') { mo.rec = x.day; mo.recFrom = 'clickup'; recs++; }
      });
      S.sync = { at: ymd(new Date()), weeks: mons.slice(N - SHOW).map(ymd) };
      ui.syncing = false; commit();
      ui.msg = 'ClickUp read: ' + touched + ' people updated, ' + recs + ' recording dates. Save for the team to keep it.'; render();
    }).catch(function (err) {
      ui.syncing = false; ui.msg = 'ClickUp refresh failed: ' + String((err && err.message) || err).slice(0, 140); render();
    });
  }

  /* ---------- saving: the page republishes itself with the new numbers inside ---------- */
  function buildDoc(state) {
    var css = document.getElementById('css').textContent, code = document.getElementById('code').textContent;
    var json = JSON.stringify(state).replace(/</g, '\\u003c');
    return '<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>Capacity board</title>\n' +
      '<meta name="claude:search" content="Capacity board for a video production team. It shows, per role, how much work client contracts ask for against what each team member can deliver in a month, with a gauge that says when to start hiring and how many more clients fit. People edit each person\'s capacity, clients, contracts, recording dates and pods, refresh delivery numbers from ClickUp, then save for everyone. Also called a capacity planner, resourcing board or hiring signal dashboard.">\n' +
      '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap">\n' +
      '<style id="css">' + css + '</style>\n</head>\n<body>\n<div id="app"></div>\n<dialog id="dlg"></dialog>\n' +
      '<script type="application/json" id="state">' + json + '<\/script>\n<script id="code">' + code + '<\/script>\n</body>\n</html>\n';
  }
  function save() {
    if (!artifactNs) { ui.msg = 'Saving for the team is not available in this view. Your changes stay on this device.'; return render(); }
    var next = JSON.parse(JSON.stringify(S));
    next.rev = (SEED.rev || 0) + 1; next.updated = dKey(new Date());
    ui.saving = true; ui.msg = ''; render();
    artifactNs.publish(buildDoc(next)).then(function () { try { localStorage.removeItem(DRAFT_KEY); } catch (e) {} }).catch(function (err) {
      var code = (err && (err.code || err.message)) || '';
      ui.saving = false;
      ui.msg = /not_writer|not_granted/.test(code) ? 'You can view this board but not save it. Ask the owner for edit access.'
        : /conflict/.test(code) ? 'Someone saved just before you. The board is reloading with their version.' : 'Could not save (' + code + '). Your changes are still on this device.';
      render();
    });
  }

  render();
})();
