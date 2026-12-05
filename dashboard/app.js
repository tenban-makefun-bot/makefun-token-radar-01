/* Token Radar v1 — dashboard. Reads window.RADAR (data.js, no network).
   The value model is fitted, not asserted: log10(mcap) = b0 + b1*log10(TVL) +
   b2*growth, fitted on the tokenized peers; token odds come from a logistic fit
   on all 758 protocols; implied value = predicted FDV x P(token), halved when
   the exit rule broke last week (7d change <= -25%). The sliders below re-run
   those verdicts live: they change the odds weight and the exit discount, then
   re-rank the board from the same fitted numbers. */
(function () {
  var R = window.RADAR;
  var root = document.getElementById('board');
  var V = R.validation, C = R.counts;
  var state = { q: '', chain: '', cat: '', wl: false, verdict: '', sort: 'implied', oddsW: 1, exitDisc: 0.5, sel: null, tab: 'board', ledger: '' };

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function money(n) {
    if (n == null) return '—';
    if (n >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (n >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (n >= 1e3) return '$' + (n / 1e3).toFixed(1) + 'K';
    return '$' + Math.round(n);
  }
  function pct(n) { return n == null ? '—' : (n > 0 ? '+' : '') + n.toFixed(2) + '%'; }
  function fmtInt(n) { return n == null ? '—' : n.toLocaleString('en-US'); }
  function chains(r) { return (r.chains || []).slice(0, 2).join(', ') + (r.chains.length > 2 ? ' +' + (r.chains.length - 2) : ''); }

  /* Recomputed implied value under the slider settings. */
  function adj(r) {
    var v = r.predicted_fdv_usd * Math.pow(r.token_odds, state.oddsW);
    if (r.exit_rule_broken) v *= state.exitDisc;
    return Math.max(1, Math.round(v));
  }
  function verdictOf(r, implied) {
    if (r.exit_rule_broken) return 'WAIT';
    return (implied >= 5000000 && r.token_odds >= 0.5) ? 'FARM' : 'WATCH';
  }
  function badge(v) { return v === 'FARM' ? '<span class="badge b-farm">FARM</span>' : v === 'WAIT' ? '<span class="badge b-wait">WAIT</span>' : '<span class="badge b-watch">WATCH</span>'; }

  function filteredRows() {
    var rows = R.rows.map(function (r) { var im = adj(r); return { r: r, im: im, v: verdictOf(r, im) }; });
    if (state.q) { var q = state.q.toLowerCase(); rows = rows.filter(function (x) { return x.r.name.toLowerCase().indexOf(q) >= 0 || x.r.slug.indexOf(q) >= 0; }); }
    if (state.chain) rows = rows.filter(function (x) { return x.r.chains.indexOf(state.chain) >= 0; });
    if (state.cat) rows = rows.filter(function (x) { return x.r.category === state.cat; });
    if (state.wl) rows = rows.filter(function (x) { return x.r.watchlist; });
    if (state.verdict) rows = rows.filter(function (x) { return x.v === state.verdict; });
    var k = state.sort;
    rows.sort(function (a, b) {
      if (k === 'tvl') return b.r.tvl_usd - a.r.tvl_usd;
      if (k === 'growth') return (b.r.change_7d || 0) - (a.r.change_7d || 0);
      if (k === 'odds') return b.r.token_odds - a.r.token_odds;
      if (k === 'age') return (b.r.age_days || 0) - (a.r.age_days || 0);
      return b.im - a.im;
    });
    return rows;
  }

  function headerHtml() {
    return '<header><h1>Token Radar <span>// pre-token launches, ranked by fitted implied value</span></h1>' +
      '<p>Every protocol DefiLlama tracks at $5M+ TVL, read from the sealed snapshot of ' + esc(R.as_of) +
      '. The board ranks the ' + C.board_rows + ' pre-token protocols that can be ranked, by what their token would be worth ' +
      'if their record stayed as it is. Implied values are this entry\u2019s own claim, fitted from the snapshot \u2014 never make.fun\u2019s.</p></header>' +
      '<div class="strip"><span><b>' + C.protocols + '</b> protocols read</span><span><b>' + C.pre_token + '</b> pre-token</span>' +
      '<span><b>' + C.live_token + '</b> already trade</span><span><b>' + C.watchlist + '</b> on the watchlist</span>' +
      '<span><b>' + C.board_rows + '</b> ranked</span><span><b>' + C.set_aside + '</b> set aside with reasons</span>' +
      '<span><b>' + V.value_train_n + '</b> tokenized peers fitted</span><span>snapshot sha256 <b>' + esc(R.snapshot_sha256.slice(0, 12)) + '</b></span></div>';
  }

  function fmtBeta(b) { return (b >= 0 ? '+ ' : '− ') + Math.abs(b).toFixed(4); }
  function methodHtml() {
    return '<section class="card"><h2>How the ranking is fitted \u2014 and how it was tested</h2><div class="grid2"><div>' +
      '<p class="small"><b>Value model (OLS, fitted at run time on the ' + V.value_train_n + ' tokenized protocols that record a market cap):</b><br>' +
      '<span class="mono">log10(mcap) = ' + R.value_beta[0].toFixed(4) + ' ' + fmtBeta(R.value_beta[1]) + ' \u00d7 log10(TVL) ' + fmtBeta(R.value_beta[2]) + ' \u00d7 growth</span><br>' +
      '<b>Token odds (logistic, fitted on all ' + C.protocols + ' protocols):</b> P(token) from log TVL, age, 7-day growth and chain count.<br>' +
      '<b>Implied value = predicted FDV \u00d7 P(token)</b>, halved when the exit rule broke last week (7-day change \u2264 \u221225%): verdict WAIT, never FARM. ' +
      'No protocol name is ever special-cased; the same functions score every row.<br>' +
      '<b>Term selection:</b> four candidate changes to the value model (drop growth; add age; add logTVL\u00b2; per-category intercepts with shrinkage) were fitted and tested on the same three held-out splits; none beat the baseline on all three, so every term above is kept because it passed the tests, not because it was asserted.</p></div><div>' +
      '<p class="small"><b>Held-out tests, computed by this run (not claimed):</b><br>' +
      'Blind miss (median predicted \u00f7 actual market cap): fold A \u00d7' + V.fold0_miss_median + ', fold B \u00d7' + V.fold1_miss_median +
      ' (p90 \u00d7' + V.fold0_miss_p90 + ' / \u00d7' + V.fold1_miss_p90 + '). Walk-forward (fit before 2025, test after): \u00d7' + V.walkforward_miss_median +
      ' on ' + V.walkforward_test_n + ' protocols. The starter heuristic misses \u00d7' + V.starter_miss_median + ' on the same peers.<br>' +
      'Odds held-out log-loss: ' + V.odds_logloss_fold0 + ' / ' + V.odds_logloss_fold1 + ' vs base rate ' + V.odds_logloss_base + ' (lower is better).<br>' +
      'Verdicts: ' + C.farm_verdicts + ' FARM, ' + C.wait_verdicts + ' WAIT on a broken exit rule, the rest WATCH.</p></div></div></section>';
  }

  function controlsHtml() {
    var chainOpts = ['<option value="">All chains</option>'];
    var seen = {};
    R.rows.forEach(function (r) { r.chains.forEach(function (c) { if (!seen[c]) { seen[c] = 1; chainOpts.push('<option>' + esc(c) + '</option>'); } }); });
    var catOpts = ['<option value="">All categories</option>'];
    var seenC = {};
    R.rows.forEach(function (r) { if (r.category && !seenC[r.category]) { seenC[r.category] = 1; catOpts.push('<option>' + esc(r.category) + '</option>'); } });
    return '<section class="card"><div class="controls">' +
      '<div><label>Search</label><input id="f-q" type="search" placeholder="name or slug" value="' + esc(state.q) + '"></div>' +
      '<div><label>Chain</label><select id="f-chain">' + chainOpts.join('') + '</select></div>' +
      '<div><label>Category</label><select id="f-cat">' + catOpts.join('') + '</select></div>' +
      '<div><label>Verdict</label><select id="f-verdict"><option value="">All verdicts</option><option>FARM</option><option>WATCH</option><option>WAIT</option></select></div>' +
      '<div><label>Sort by</label><select id="f-sort"><option value="implied">Implied value</option><option value="tvl">TVL</option><option value="growth">7-day growth</option><option value="odds">Token odds</option><option value="age">Age</option></select></div>' +
      '<div><label>&nbsp;</label><label style="display:flex;gap:6px;align-items:center"><input id="f-wl" type="checkbox"' + (state.wl ? ' checked' : '') + '> Watchlist only</label></div>' +
      '</div><div class="sliders">' +
      '<label>Odds weight <input id="s-odds" type="range" min="0" max="1" step="0.05" value="' + state.oddsW + '"> <output id="o-odds">' + state.oddsW.toFixed(2) + '</output><span class="muted">implied = FDV \u00d7 odds^w</span></label>' +
      '<label>Exit-rule discount <input id="s-exit" type="range" min="0.25" max="1" step="0.05" value="' + state.exitDisc + '"> <output id="o-exit">' + state.exitDisc.toFixed(2) + '</output><span class="muted">applied when 7d \u2264 \u221225%</span></label>' +
      '<span class="muted">Sliders re-run every verdict from the same fitted numbers and re-rank the board.</span>' +
      '</div></section>';
  }

  /* v2 — Top pick hero: the #1 row's verdict, economics and farm plan in one
     compact card above the board, so the strongest evidence is visible without
     a click; the full detail (size curve, nearest peers, all 6 steps) stays
     one click away on the row itself. */
  function topPickHtml(rows) {
    if (!rows || !rows.length) return '';
    var r = rows[0].r, im = rows[0].im, v = rows[0].v;
    function act(i) { var s = r.farm_steps[i] || ''; return s.split(' Cost:')[0]; }
    var netHour = Math.round(im / r.farm_hours);
    return '<section class="card toppick"><h2>Top pick \u2014 #1 by implied value: ' + esc(r.name) + ' ' + (r.watchlist ? '<span class="badge b-wl">WATCHLIST</span>' : '') + ' ' + badge(v) + '</h2>' +
      '<div class="tp-grid"><div><div class="tp-big">' + money(im) + '</div><div class="muted small">implied value = predicted FDV ' + money(r.predicted_fdv_usd) + ' \u00d7 token odds ' + r.token_odds.toFixed(2) + '</div></div>' +
      '<div><div class="tp-big">' + money(netHour) + '</div><div class="muted small">net value per farm-hour (a screening ratio, not a payout promise)</div></div>' +
      '<div><div class="tp-big">$' + r.farm_cost_usd + ' gas</div><div class="muted small">' + r.farm_hours + ' hours of work \u00b7 capital stays yours \u00b7 TVL ' + money(r.tvl_usd) + ', 7d ' + pct(r.change_7d) + ', ' + (r.age_days == null ? 'age not reported' : r.age_days + ' days old') + '</div></div></div>' +
      '<p class="small"><b>Farm it in 6 costed steps:</b> ' + esc(act(1)) + ' ' + esc(act(2)) + ' ' + esc(act(3)) + '</p>' +
      '<p class="small muted">Full detail \u2014 size curve against the ' + V.value_train_n + ' tokenized peers, 5 nearest comps, all 6 steps \u2014 click row #1 below.</p></section>';
  }

  function boardHtml(rows) {
    var h = '<section class="card"><h2>The board \u2014 ' + rows.length + ' of ' + R.rows.length + ' ranked protocols</h2>' +
      '<p class="small muted">Click a row for its detail view: size curve, nearest tokenized peers, model breakdown and costed farm plan. ' +
      'WL marks the house watchlist ($50M+ TVL, no token recorded, not a wrapped / staked / bridged product).</p><table><thead><tr>' +
      '<th>#</th><th class="l">Protocol</th><th class="l">Category</th><th class="l">Chains</th><th>TVL</th><th>7d</th><th>Age</th><th>Odds</th><th>Pred. FDV</th><th>Implied value</th><th>Verdict</th><th>$/farm-hour</th><th>Farm cost</th></tr></thead><tbody>';
    rows.forEach(function (x, i) {
      var r = x.r;
      h += '<tr data-slug="' + esc(r.slug) + '"' + (state.sel === r.slug ? ' class="sel"' : '') + '><td class="num">' + (i + 1) + '</td>' +
        '<td class="l"><b>' + esc(r.name) + '</b> ' + (r.watchlist ? '<span class="badge b-wl">WL</span>' : '') + '<br><span class="muted small mono">' + esc(r.slug) + '</span></td>' +
        '<td class="l">' + esc(r.category || '—') + '</td><td class="l">' + esc(chains(r)) + '</td>' +
        '<td class="num">' + money(r.tvl_usd) + '</td><td class="num">' + pct(r.change_7d) + '</td>' +
        '<td class="num">' + (r.age_days == null ? '—' : r.age_days + 'd') + '</td><td class="num">' + r.token_odds.toFixed(2) + '</td>' +
        '<td class="num">' + money(r.predicted_fdv_usd) + '</td><td class="num"><b>' + money(x.im) + '</b></td>' +
        '<td>' + badge(x.v) + '</td><td class="num">' + money(r.implied_per_farm_hour_usd) + '</td><td class="num">$' + r.farm_cost_usd + '</td></tr>';
    });
    return h + '</tbody></table></section>';
  }

  function curveSvg(r) {
    var W = 560, H = 260, P = 34;
    function X(tvl) { return P + (Math.log10(Math.max(5e6, tvl)) - 6.7) / (10.6 - 6.7) * (W - 2 * P); }
    function Y(m) { return H - P - (Math.log10(Math.max(1e5, m)) - 5) / (11 - 5) * (H - 2 * P); }
    var s = '<svg class="curve" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Size curve: tokenized peers by TVL and market cap">';
    s += '<rect x="0" y="0" width="' + W + '" height="' + H + '" fill="#f8fafc"/>';
    [1e7, 1e8, 1e9].forEach(function (t) { s += '<line x1="' + X(t).toFixed(1) + '" y1="' + P + '" x2="' + X(t).toFixed(1) + '" y2="' + (H - P) + '" stroke="#e2e8f0"/><text x="' + X(t).toFixed(1) + '" y="' + (H - 12) + '" font-size="10" fill="#5a6b7d" text-anchor="middle">' + money(t) + '</text>'; });
    var yLab = { 1000000: '$1M', 100000000: '$100M', 10000000000: '$10B' };
    [1e6, 1e8, 1e10].forEach(function (m) { s += '<line x1="' + P + '" y1="' + Y(m).toFixed(1) + '" x2="' + (W - P) + '" y2="' + Y(m).toFixed(1) + '" stroke="#e2e8f0"/><text x="30" y="' + (Y(m).toFixed(1) + 3) + '" font-size="10" fill="#5a6b7d" text-anchor="end">' + yLab[m] + '</text>'; });
    var b = R.value_beta;
    var x1 = 5e6, x2 = 4e10;
    s += '<line x1="' + X(x1).toFixed(1) + '" y1="' + Y(Math.pow(10, b[0] + b[1] * Math.log10(x1))).toFixed(1) + '" x2="' + X(x2).toFixed(1) + '" y2="' + Y(Math.pow(10, b[0] + b[1] * Math.log10(x2))).toFixed(1) + '" stroke="#0f766e" stroke-width="2"/>';
    R.live.forEach(function (p) { if (p.mcap_usd) s += '<circle cx="' + X(p.tvl_usd).toFixed(1) + '" cy="' + Y(p.mcap_usd).toFixed(1) + '" r="3" fill="#94a3b8"/>'; });
    s += '<line x1="' + X(r.tvl_usd).toFixed(1) + '" y1="' + P + '" x2="' + X(r.tvl_usd).toFixed(1) + '" y2="' + (H - P) + '" stroke="#b45309" stroke-dasharray="4 3"/>';
    s += '<circle cx="' + X(r.tvl_usd).toFixed(1) + '" cy="' + Y(r.predicted_fdv_usd).toFixed(1) + '" r="7" fill="#b91c1c" stroke="#fff" stroke-width="2"/>';
    s += '<text x="' + (X(r.tvl_usd) + 10).toFixed(1) + '" y="' + (Y(r.predicted_fdv_usd) - 8).toFixed(1) + '" font-size="11" font-weight="700" fill="#b91c1c">' + esc(r.name) + ' \u2014 predicted FDV</text>';
    s += '<text x="' + P + '" y="16" font-size="11" fill="#5a6b7d">Grey dots: tokenized peers. Teal line: fitted value model. Red dot: this protocol.</text></svg>';
    return s;
  }

  function compsHtml(r) {
    var peers = R.live.filter(function (p) { return p.mcap_usd; }).map(function (p) {
      return { p: p, d: Math.abs(Math.log10(p.tvl_usd) - Math.log10(r.tvl_usd)) };
    }).sort(function (a, b) { return a.d - b.d; }).slice(0, 5);
    var h = '<h3>Nearest tokenized peers (by TVL)</h3><table><thead><tr><th class="l">Protocol</th><th>TVL</th><th>Market cap</th><th>mcap / TVL</th></tr></thead><tbody>';
    peers.forEach(function (x) {
      h += '<tr><td class="l">' + esc(x.p.name) + '</td><td class="num">' + money(x.p.tvl_usd) + '</td><td class="num">' + money(x.p.mcap_usd) + '</td><td class="num">' + (x.p.mcap_usd / x.p.tvl_usd).toFixed(2) + '\u00d7</td></tr>';
    });
    return h + '</tbody></table><p class="small muted">The value model is fitted on all ' + V.value_train_n + ' tokenized peers with a market cap; these five are the closest by size.</p>';
  }

  function detailHtml(r) {
    var im = adj(r);
    var v = verdictOf(r, im);
    var why = r.exit_rule_broken
      ? 'WAIT: its TVL fell ' + (r.change_7d == null ? 'sharply' : r.change_7d.toFixed(1) + '%') + ' in the last 7 days, breaking the exit rule, so its implied value is halved and no farm is advised until the decline stops.'
      : v === 'FARM'
        ? 'FARM: implied value ' + money(im) + ' at token odds ' + r.token_odds.toFixed(2) + ' clears the $5M / 0.50 bar, and the plan below costs $' + r.farm_cost_usd + ' of gas over ' + r.farm_hours + ' hours of work.'
        : 'WATCH: implied value ' + money(im) + ' or token odds ' + r.token_odds.toFixed(2) + ' sits below the FARM bar ($5M at odds \u2265 0.50). Track it; farm only if its record strengthens.';
    var steps = r.farm_steps.map(function (s) { return '<li>' + esc(s) + '</li>'; }).join('');
    return '<section class="card" id="detail"><h2>Detail \u2014 ' + esc(r.name) + ' ' + (r.watchlist ? '<span class="badge b-wl">WATCHLIST</span>' : '') + ' ' + badge(v) + '</h2>' +
      '<div class="detail"><div><dl class="kv">' +
      '<dt>Implied value</dt><dd><b>' + money(im) + '</b> (predicted FDV ' + money(r.predicted_fdv_usd) + ' \u00d7 token odds ' + r.token_odds.toFixed(2) + (r.exit_rule_broken ? ' \u00d7 0.50 exit-rule discount' : '') + ')</dd>' +
      '<dt>TVL</dt><dd>' + money(r.tvl_usd) + ' &nbsp;\u00b7&nbsp; 7-day change ' + pct(r.change_7d) + '</dd>' +
      '<dt>Category / chains</dt><dd>' + esc(r.category || '—') + ' \u00b7 ' + esc(r.chains.join(', ')) + '</dd>' +
      '<dt>Tracked since</dt><dd>' + esc(r.listed_at || 'not reported') + (r.age_days == null ? '' : ' (' + r.age_days + ' days, snapshot ' + esc(R.as_of) + ')') + '</dd>' +
      '<dt>Token recorded</dt><dd>None \u2014 the snapshot records no market cap, CoinGecko id or symbol. Say it records no token, never that it has none.</dd>' +
      '<dt>Farm economics</dt><dd>Gas about $' + r.farm_cost_usd + ' \u00b7 ' + r.farm_hours + ' hours of work \u00b7 ' + money(Math.round(im / r.farm_hours)) + ' of implied value per farm-hour (a screening ratio, not a payout promise)</dd>' +
      '<dt>Verdict</dt><dd>' + why + '</dd></dl>' +
      '<h3>Farm plan \u2014 costed, concrete steps</h3><ol class="steps">' + steps + '</ol>' +
      '<p class="small muted">Steps derive from this protocol\u2019s own record (category, chains, TVL, age). Capital stays yours; only gas is spent. Never pay to claim.</p>' +
      '</div><div>' + curveSvg(r) + compsHtml(r) +
      '</div></div></section>';
  }

  function liveHtml() {
    var h = '<section class="card"><h2>Live tokens \u2014 set aside, shown at the market\u2019s own value</h2>' +
      '<p class="small muted">These ' + R.live.length + ' protocols already trade. Their market caps are the market\u2019s numbers, never the model\u2019s, and they are never ranked on the board. ' +
      'They are the peers the value model is fitted on.</p><table><thead><tr><th class="l">Protocol</th><th class="l">Category</th><th>TVL</th><th>Market cap</th><th>mcap / TVL</th><th>7d</th></tr></thead><tbody>';
    R.live.forEach(function (p) {
      h += '<tr><td class="l">' + esc(p.name) + '</td><td class="l">' + esc(p.category || '—') + '</td><td class="num">' + money(p.tvl_usd) + '</td><td class="num">' + money(p.mcap_usd) + '</td><td class="num">' + (p.mcap_usd ? (p.mcap_usd / p.tvl_usd).toFixed(2) + '\u00d7' : '—') + '</td><td class="num">' + pct(p.change_7d) + '</td></tr>';
    });
    return h + '</tbody></table></section>';
  }

  function ledgerHtml() {
    var rows = R.ledger;
    if (state.ledger) rows = rows.filter(function (x) { return x.status === state.ledger; });
    if (state.q) { var q = state.q.toLowerCase(); rows = rows.filter(function (x) { return x.name.toLowerCase().indexOf(q) >= 0 || x.slug.indexOf(q) >= 0; }); }
    var h = '<section class="card"><h2>The ledger \u2014 all ' + C.protocols + ' protocols accounted for</h2>' +
      '<p class="small"><label>Status <select id="f-ledger"><option value="">All ' + C.protocols + '</option><option value="ranked">Ranked (' + C.board_rows + ')</option><option value="live-token">Live token (' + C.live_token + ')</option><option value="set-aside">Set aside (' + C.set_aside + ')</option></select></label> ' +
      '<span class="muted">Showing ' + rows.length + ' rows. A protocol is set aside only when it records a token, or when it is a wrapped, staked, bridged or exchange product of one that trades, or a versioned pool.</span></p>' +
      '<table><thead><tr><th class="l">Protocol</th><th class="l">Status</th><th class="l">Reason</th></tr></thead><tbody>';
    rows.forEach(function (x) {
      var b = x.status === 'ranked' ? '<span class="badge b-farm">RANKED</span>' : x.status === 'live-token' ? '<span class="badge b-live">LIVE TOKEN</span>' : '<span class="badge b-set">SET ASIDE</span>';
      h += '<tr><td class="l"><b>' + esc(x.name) + '</b> <span class="muted small mono">' + esc(x.slug) + '</span></td><td>' + b + '</td><td class="l">' + esc(x.reason) + '</td></tr>';
    });
    return h + '</tbody></table></section>';
  }

  function render() {
    var rows = filteredRows();
    var sel = state.sel ? R.rows.filter(function (r) { return r.slug === state.sel; })[0] : null;
    var h = headerHtml() + methodHtml() +
      '<div class="tabs"><button data-tab="board"' + (state.tab === 'board' ? ' class="on"' : '') + '>Board</button>' +
      '<button data-tab="live"' + (state.tab === 'live' ? ' class="on"' : '') + '>Live tokens</button>' +
      '<button data-tab="ledger"' + (state.tab === 'ledger' ? ' class="on"' : '') + '>Ledger (' + C.protocols + ')</button></div>';
    if (state.tab === 'board') {
      /* The hero is the unfiltered landing's top pick. When a filter is active
         (the filtered screenshot), the filtered rows themselves are the point,
         so the hero steps aside and the rows stay in the viewport. */
      var showHero = !state.q && !state.chain && !state.cat && !state.verdict && !state.wl;
      h += controlsHtml() + (showHero ? topPickHtml(rows) : '') + (sel ? detailHtml(sel) : '') + boardHtml(rows);
    } else if (state.tab === 'live') {
      h += liveHtml();
    } else {
      h += controlsHtml() + ledgerHtml();
    }
    h += '<p class="foot">Source: ' + esc(R.source) + '. Snapshot ' + esc(R.as_of) + ', sha256 ' + esc(R.snapshot_sha256.slice(0, 16)) + '. ' +
      'Model ' + esc(R.model_version) + ', fitted and tested at run time from this snapshot alone. Implied values are this entry\u2019s own claim about what a token would be worth if a protocol\u2019s record stayed as it is; the radar does not predict whether or when any token is issued.</p>';
    root.innerHTML = h;
    root.setAttribute('aria-busy', 'false');
    bind(rows);
  }

  function bind(rows) {
    var q = document.getElementById('f-q'); if (q) q.addEventListener('input', function () { state.q = q.value; render(); var nq = document.getElementById('f-q'); if (nq) { nq.focus(); nq.setSelectionRange(nq.value.length, nq.value.length); } });
    var ch = document.getElementById('f-chain'); if (ch) { ch.value = state.chain; ch.addEventListener('change', function () { state.chain = ch.value; render(); }); }
    var ca = document.getElementById('f-cat'); if (ca) { ca.value = state.cat; ca.addEventListener('change', function () { state.cat = ca.value; render(); }); }
    var ve = document.getElementById('f-verdict'); if (ve) { ve.value = state.verdict; ve.addEventListener('change', function () { state.verdict = ve.value; render(); }); }
    var so = document.getElementById('f-sort'); if (so) { so.value = state.sort; so.addEventListener('change', function () { state.sort = so.value; render(); }); }
    var wl = document.getElementById('f-wl'); if (wl) wl.addEventListener('change', function () { state.wl = wl.checked; render(); });
    var so1 = document.getElementById('s-odds'); if (so1) so1.addEventListener('input', function () { state.oddsW = parseFloat(so1.value); document.getElementById('o-odds').textContent = state.oddsW.toFixed(2); render(); });
    var so2 = document.getElementById('s-exit'); if (so2) so2.addEventListener('input', function () { state.exitDisc = parseFloat(so2.value); document.getElementById('o-exit').textContent = state.exitDisc.toFixed(2); render(); });
    var le = document.getElementById('f-ledger'); if (le) { le.value = state.ledger; le.addEventListener('change', function () { state.ledger = le.value; render(); }); }
    Array.prototype.forEach.call(document.querySelectorAll('.tabs button'), function (b) {
      b.addEventListener('click', function () { state.tab = b.getAttribute('data-tab'); render(); });
    });
    Array.prototype.forEach.call(document.querySelectorAll('tbody tr[data-slug]'), function (tr) {
      tr.addEventListener('click', function () {
        state.sel = state.sel === tr.getAttribute('data-slug') ? null : tr.getAttribute('data-slug');
        render();
        var d = document.getElementById('detail'); if (d) d.scrollIntoView();
      });
    });
  }

  /* Screenshot views: #detail/<slug> opens a detail, #filtered applies the
     watchlist-only + FARM filter so the third screenshot shows a filtered view. */
  var hash = (location.hash || '').replace(/^#/, '');
  if (hash.indexOf('detail/') === 0) {
    var slug = hash.slice(7);
    if (R.rows.some(function (r) { return r.slug === slug; })) state.sel = slug;
  } else if (hash === 'filtered') {
    state.wl = true; state.verdict = 'FARM';
  }
  render();
})();
