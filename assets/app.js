// Medal Wla Eh: static site, no build step.
// Data: data/config.json (rules), data/team.json (written by GitHub Actions),
// data/sheets.json (CP-31 + problem pools). Codeforces is also polled live
// from the browser (the CF API allows cross-origin requests).

const $ = (s, el = document) => el.querySelector(s);
const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const fmtN = (n) => Math.round(n).toLocaleString('en');
const signed = (n) => (n > 0 ? `+${fmtN(n)}` : fmtN(n));

let C, T, S; // config, team data, sheets
let STATS = null; // computed per render
const ui = { sheet: {}, showSolved: false, gymSel: null, gymForm: null, gymBusy: false, gymMsg: '', gymTopic: null, authBusy: false, authMsg: '', liveAt: null, liveBusy: false, liveError: null };

// ------------------------------------------------------------------- time

let fmtDay, fmtHM, fmtNice, fmtWeekday;
function initTime() {
  const tz = C.timezone;
  fmtDay = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' });
  fmtHM = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  fmtNice = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' });
  fmtWeekday = new Intl.DateTimeFormat('en-GB', { timeZone: tz, weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
}
const nowTs = () => Math.floor(Date.now() / 1000);
const dayKey = (ts) => fmtDay.format(new Date(ts * 1000));
const today = () => dayKey(nowTs());
const kUTC = (k) => Date.UTC(+k.slice(0, 4), +k.slice(5, 7) - 1, +k.slice(8, 10));
const addDays = (k, n) => new Date(kUTC(k) + n * 864e5).toISOString().slice(0, 10);
const diffDays = (a, b) => Math.round((kUTC(a) - kUTC(b)) / 864e5);
const dow = (k) => new Date(kUTC(k)).getUTCDay();
const weekStart = (k) => addDays(k, -((dow(k) - C.weekStartsOn + 7) % 7));
const hourOf = (ts) => +fmtHM.format(new Date(ts * 1000)).slice(0, 2);
const niceDay = (k) => fmtNice.format(new Date(kUTC(k)));
const hm = (ts) => fmtHM.format(new Date(ts * 1000));
const utcDay = (ts) => new Date(ts * 1000).toISOString().slice(0, 10);

function ago(ts) {
  const s = nowTs() - ts;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  const d = Math.floor(s / 86400);
  return d === 1 ? 'yesterday' : `${d}d ago`;
}
function until(ts) {
  const s = ts - nowTs();
  if (s <= 0) return 'now';
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  return d ? `in ${d}d ${h}h` : h ? `in ${h}h ${m}m` : `in ${m}m`;
}

// ------------------------------------------------------------------ links

const cfProblemUrl = (cid, idx) =>
  cid == null ? 'https://codeforces.com/problemset' : cid >= 100000 ? `https://codeforces.com/gym/${cid}/problem/${idx}` : `https://codeforces.com/problemset/problem/${cid}/${idx}`;
const keyUrl = (key) => {
  const i = key.lastIndexOf('-');
  return cfProblemUrl(+key.slice(0, i), key.slice(i + 1));
};
const cfProfile = (h) => `https://codeforces.com/profile/${encodeURIComponent(h)}`;

const RANK_COLORS = {
  newbie: '#8c8c8c', pupil: '#2e9e3e', specialist: '#03a89e', expert: '#3d5afe', 'candidate master': '#aa00aa',
  master: '#ff8c00', 'international master': '#ff8c00', grandmaster: '#e53935', 'international grandmaster': '#e53935', 'legendary grandmaster': '#e53935',
};
const rankPill = (rank) =>
  rank ? `<span class="rank-pill" style="background:color-mix(in srgb, ${RANK_COLORS[rank] ?? '#888'} 22%, transparent)">${esc(rank)}</span>` : '';

// ----------------------------------------------------------------- engine

let cp31Rating = new Map(); // CP-31 key -> rating
let cp31ByName = new Map(); // name -> [{key, cid}]
function indexCp31() {
  cp31Rating = new Map();
  cp31ByName = new Map();
  for (const [r, { cp31 }] of Object.entries(S.ratings)) {
    for (const [key, name] of cp31) {
      cp31Rating.set(key, +r);
      const cid = +key.split('-')[0];
      cp31ByName.set(name, [...(cp31ByName.get(name) ?? []), { key, cid }]);
    }
  }
}

function buildLevels(m) {
  const L = m.plan.levels;
  const levels = new Map();
  const mk = (r, n, required) => ({ rating: r, n, required: new Set(required), reqDone: new Map(), other: [] });
  if (L.custom) for (const [r, n] of Object.entries(L.custom)) levels.set(+r, mk(+r, n, []));
  else for (let r = L.from; r <= L.to; r += 100) {
    levels.set(r, mk(r, L.count, L.requireCp31 ? (S.ratings[r]?.cp31 ?? []).map((x) => x[0]) : []));
  }
  return levels;
}

function memberStats(m, idx) {
  const raw = T.cf.solved[m.cf] ?? [];
  const levels = buildLevels(m);
  const maxLvl = Math.max(...levels.keys());
  const stretchAbove = m.plan.stretchAbove === undefined ? maxLvl : m.plan.stretchAbove;

  // Classify every first-AC chronologically: plan / stretch / off-plan.
  const seenName = new Map();
  const keySet = new Set();
  const cp31Solved = new Map();
  const solves = [];
  for (const [ts, cid, index, rating0, name] of raw) {
    const key = `${cid ?? 'ps'}-${index}`;
    keySet.add(key);
    const prevCids = seenName.get(name) ?? [];
    if (cid != null && prevCids.some((c) => Math.abs(c - cid) <= 1)) continue; // Div.1/Div.2 twin already solved
    seenName.set(name, [...prevCids, cid]);

    let cp31 = cp31Rating.has(key) ? key : null;
    if (!cp31 && cid != null) cp31 = (cp31ByName.get(name) ?? []).find((x) => Math.abs(x.cid - cid) <= 1)?.key ?? null;
    let rating = rating0;
    if (cp31) {
      rating = cp31Rating.get(cp31);
      keySet.add(cp31);
      if (!cp31Solved.has(cp31)) cp31Solved.set(cp31, ts);
    }

    let kind = 'off';
    const lv = rating != null ? levels.get(rating) : null;
    if (lv) {
      if (cp31 && lv.required.has(cp31)) {
        if (!lv.reqDone.has(cp31)) { lv.reqDone.set(cp31, ts); kind = 'plan'; }
      } else if (lv.other.length < lv.n - lv.required.size) {
        lv.other.push({ key, name, ts, cp31 });
        kind = 'plan';
      }
    } else if (rating != null && stretchAbove != null && rating > stretchAbove) kind = 'stretch';
    solves.push({ ts, key, cid, index, rating, name, kind, cp31, day: dayKey(ts) });
  }

  // Per day.
  const byDay = new Map();
  for (const s of solves) {
    let d = byDay.get(s.day);
    if (!d) byDay.set(s.day, (d = { counted: 0, all: 0, plan: 0, list: [] }));
    d.all++;
    if (s.kind !== 'off') d.counted++;
    if (s.kind === 'plan') d.plan++;
    d.list.push(s);
  }
  const goal = m.dailyGoal;
  const counted = (d) => byDay.get(d)?.counted ?? 0;
  const met = (d) => d >= C.seasonStart && counted(d) >= goal;
  const t = today();

  let streak = 0;
  for (let d = met(t) ? t : addDays(t, -1); met(d); d = addDays(d, -1)) streak++;
  let best = 0, run = 0, prev = null;
  for (const d of [...byDay.keys()].filter(met).sort()) { // met() already ignores days before the season
    run = prev && diffDays(d, prev) === 1 ? run + 1 : 1;
    best = Math.max(best, run);
    prev = d;
  }

  // XP, per day. Computed from well before the season so the race chart has history;
  // the leaderboard only sums days inside the season.
  const X = C.xp;
  const xpStart = C.seasonStart;
  const xpDay = new Map();
  const cat = {};
  const add = (day, v, why, n = 1) => {
    if (day < xpStart) return;
    xpDay.set(day, (xpDay.get(day) ?? 0) + v);
    if (day >= C.seasonStart) {
      const c = (cat[why] ??= { n: 0, xp: 0 });
      c.n += n;
      c.xp += v;
    }
  };
  const solveXp = { plan: X.planProblem, stretch: X.stretchProblem, off: X.offPlanProblem };
  for (const s of solves) add(s.day, solveXp[s.kind], s.kind);
  let r = 0;
  for (let d = xpStart; d <= t; d = addDays(d, 1)) {
    if (met(d)) {
      r++;
      add(d, X.dailyGoalMet, 'goal');
      add(d, Math.min(r * X.streakPerDay, X.streakMax), 'streak');
    } else {
      r = 0;
      if (d < t) add(d, X.missedDay, 'missed');
    }
  }
  const contests = [];
  for (const [ts, cid, cname, rank, oldR, newR] of T.cf.rating[m.cf] ?? []) {
    const day = dayKey(ts);
    contests.push({ ts, cid, name: cname, rank, oldR, newR, day });
    add(day, X.ratedContest, 'contest');
    if (newR > oldR) add(day, X.ratingGain, 'gain');
  }
  const xpBetween = (a, b) => {
    let s = 0;
    for (const [d, v] of xpDay) if (d >= a && d <= b) s += v;
    return s;
  };

  // Plan progress.
  const lvls = [...levels.values()].map((lv) => {
    const done = lv.reqDone.size + lv.other.length;
    return { rating: lv.rating, n: lv.n, reqTotal: lv.required.size, reqDone: lv.reqDone.size, done, full: done >= lv.n, other: lv.other, reqMap: lv.reqDone };
  });
  const totalN = lvls.reduce((a, l) => a + l.n, 0);
  const totalDone = lvls.reduce((a, l) => a + Math.min(l.done, l.n), 0);
  let planLast14 = 0;
  const paceDays = Math.max(1, Math.min(14, diffDays(t, C.seasonStart) + 1));
  for (let i = 0; i < paceDays; i++) planLast14 += byDay.get(addDays(t, -i))?.plan ?? 0;
  const pace = planLast14 / paceDays;
  const remaining = totalN - totalDone;
  const etaDays = pace > 0 ? Math.ceil(remaining / pace) : null;

  const user = T.cf.users[m.cf] ?? {};
  return {
    m, idx, color: `var(--m${idx + 1})`, ink: `var(--m${idx + 1}-ink)`, band: `var(--m${idx + 1}-band)`, user, solves, byDay, goal, counted, met, streak, best,
    xpDay, cat, xpBetween, contests, lvls, totalN, totalDone, remaining, pace, etaDays,
    keySet, cp31Solved, current: lvls.find((l) => !l.full) ?? null,
  };
}

function teamStats() {
  const members = C.members.map((m, i) => memberStats(m, i));
  const t = today();
  const season = C.seasonStart;

  // First blood: who logged the first counted solve of each day.
  const firstBlood = new Map();
  for (const st of members) {
    for (const [d, v] of st.byDay) {
      if (d < season) continue;
      const first = v.list.filter((s) => s.kind !== 'off').sort((a, b) => a.ts - b.ts)[0];
      if (!first) continue;
      const cur = firstBlood.get(d);
      if (!cur || first.ts < cur.s.ts) firstBlood.set(d, { st, s: first });
    }
  }

  // Weekly champions (completed weeks of the season).
  const champions = [];
  for (let w = weekStart(season); addDays(w, 6) < t; w = addDays(w, 7)) {
    const scores = members.map((st) => ({ st, xp: st.xpBetween(w < season ? season : w, addDays(w, 6)) }));
    scores.sort((a, b) => b.xp - a.xp);
    if (scores[0].xp > 0 && scores[0].xp > (scores[1]?.xp ?? -Infinity)) champions.push({ week: w, st: scores[0].st, xp: scores[0].xp });
  }

  let teamStreak = 0;
  const allMet = (d) => members.every((st) => st.met(d));
  for (let d = allMet(t) ? t : addDays(t, -1); allMet(d); d = addDays(d, -1)) teamStreak++;

  for (const st of members) {
    st.firstBloods = [...firstBlood.values()].filter((f) => f.st === st).length;
    st.championships = champions.filter((c) => c.st === st).length;
    st.badges = achievements(st);
  }
  return { members, firstBlood, champions, teamStreak, lastChampion: champions.at(-1) ?? null };
}

// Achievement icons: game-icons.net (CC BY 3.0), stored in assets/icons.
function achievements(st) {
  const season = C.seasonStart;
  const inSeason = st.solves.filter((s) => s.day >= season);
  const counted = inSeason.filter((s) => s.kind !== 'off').length;
  const doubleDays = [...st.byDay.entries()].filter(([d, v]) => d >= season && v.counted >= 2 * st.goal).length;
  const owl = inSeason.filter((s) => hourOf(s.ts) < 5).length;
  const bird = inSeason.filter((s) => { const h = hourOf(s.ts); return h >= 5 && h < 8; }).length;
  const stretch = inSeason.filter((s) => s.kind === 'stretch').length;
  const contests = st.contests.filter((c) => c.day >= season).length;
  const list = [
    ['small-fire', 'Week streak', 'Reach your goal 7 days in a row', st.best, 7],
    ['flame', 'Month streak', 'Reach your goal 30 days in a row', st.best, 30],
    ['cut-diamond', 'Unbreakable', 'Reach your goal 100 days in a row', st.best, 100],
    ['laurels', 'Century', '100 counted problems this season', counted, 100],
    ['rocket', 'Five hundred', '500 counted problems this season', counted, 500],
    ['lightning-trio', 'Double goal', 'Solve twice your goal in one day', doubleDays, 1],
    ['stopwatch', 'First AC', 'First on the team to solve today', st.firstBloods, 1],
    ['crown', 'Week champion', 'Most XP in a week', st.championships, 1],
    ['crossed-swords', 'Contest regular', '5 rated contests this season', contests, 5],
    ['owl', 'Night owl', 'Solve between 00:00 and 05:00', owl, 1],
    ['sunrise', 'Early bird', 'Solve between 05:00 and 08:00', bird, 1],
  ];
  if (st.m.plan.sheets || st.m.plan.stretchAbove !== null) list.splice(9, 0, ['mountains', 'Climber', 'Solve a problem rated above your plan', stretch, 1]);
  if (st.m.plan.sheets) list.push(['checkered-flag', 'Sheet cleared', 'Finish a whole rating sheet', st.lvls.filter((l) => l.full).length, 1]);
  return list.map(([icon, n, d, v, need]) => ({ icon, n, d, v, need, on: v >= need }));
}
// Absolute URL: a url() inside a custom property resolves against the stylesheet, not the page.
const iconUrl = (name) => new URL(`assets/icons/${name}.svg`, document.baseURI).href;
const icon = (name, title = '', cls = '') => `<i class="ico ${cls}" style="--i:url('${iconUrl(name)}')"${title ? ` title="${esc(title)}" role="img" aria-label="${esc(title)}"` : ' aria-hidden="true"'}></i>`;
const LOGOS = { cf: 'codeforces.ico', lc: 'leetcode.ico', ac: 'atcoder.png', cses: 'cses.png', vj: 'vjudge.ico' };
const logo = (k, alt) => `<img class="logo ${k}" src="assets/logos/${LOGOS[k]}" alt="${esc(alt)}" width="16" height="16">`;

// ------------------------------------------------------------ live update

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function cfLive(method, params) {
  const u = new URL(`https://codeforces.com/api/${method}`);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  const res = await fetch(u);
  const body = await res.json();
  if (body.status !== 'OK') throw new Error(body.comment ?? 'Codeforces error');
  return body.result;
}

async function liveRefresh() {
  if (ui.liveBusy) return;
  ui.liveBusy = true;
  ui.liveError = null;
  renderSync();
  const before = STATS ? STATS.members.map((st) => st.counted(today())) : null;
  try {
    const handles = C.members.map((m) => m.cf);
    const info = await cfLive('user.info', { handles: handles.join(';') });
    for (const u of info) {
      const h = handles.find((x) => x.toLowerCase() === u.handle.toLowerCase());
      if (h) T.cf.users[h] = { rating: u.rating ?? null, maxRating: u.maxRating ?? null, rank: u.rank ?? 'unrated', maxRank: u.maxRank ?? null, avatar: u.titlePhoto ?? u.avatar };
    }
    for (const h of handles) {
      await sleep(2100);
      const subs = await cfLive('user.status', { handle: h, from: 1, count: 150 });
      const map = new Map((T.cf.solved[h] ?? []).map((s) => [`${s[1] ?? 'ps'}-${s[2]}`, s]));
      for (const s of subs) {
        if (s.verdict !== 'OK') continue;
        const p = s.problem;
        const key = `${p.contestId ?? 'ps'}-${p.index}`;
        const old = map.get(key);
        if (!old || s.creationTimeSeconds < old[0]) map.set(key, [s.creationTimeSeconds, p.contestId ?? null, p.index, p.rating ?? old?.[3] ?? null, p.name]);
        else if (old[3] == null && p.rating) old[3] = p.rating;
      }
      T.cf.solved[h] = [...map.values()].sort((a, b) => a[0] - b[0]);
    }
    ui.liveAt = nowTs();
  } catch (e) {
    ui.liveError = e.message;
  }
  ui.liveBusy = false;
  render();
  if (before) {
    STATS.members.forEach((st, i) => {
      const now = st.counted(today());
      if (before[i] < st.goal && now >= st.goal) toast(`Accepted: ${st.m.name} reached today's goal`);
      else if (now > before[i]) toast(`${st.m.name} solved ${now - before[i]} more, ${now}/${st.goal} today`);
    });
  }
}

function toast(text) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.setAttribute('role', 'status');
  el.textContent = text;
  document.body.append(el);
  setTimeout(() => el.remove(), 5000);
}

function renderSync() {
  const el = $('#sync');
  const snap = T?.updatedAt;
  let dot = 'dot', txt;
  if (ui.liveBusy) { dot += ' busy'; txt = 'syncing'; }
  else if (ui.liveAt) { dot += ' live'; txt = `live, ${ago(ui.liveAt)}`; }
  else txt = snap ? `snapshot, ${ago(snap)}` : 'offline';
  if (ui.liveError) txt += ' (Codeforces busy)';
  const errs = T?.errors?.length ? `\nLast server sync problems:\n- ${T.errors.join('\n- ')}` : '';
  el.title = `Codeforces is polled from this page every 5 minutes.\nOther sites are synced by GitHub Actions, last ${snap ? ago(snap) : 'never'}.${errs}`;
  el.innerHTML = `<span class="${dot}"></span><span class="txt">${esc(txt)}${errs ? ' (see Rules)' : ''}</span>`;
}

// --------------------------------------------------------------- tooltips

const tip = () => $('#tip');
function showTip(html, x, y) {
  const el = tip();
  el.innerHTML = html;
  el.classList.add('on');
  const w = el.offsetWidth, h = el.offsetHeight;
  let left = x + 14, top = y + 14;
  if (left + w > innerWidth - 8) left = x - w - 14;
  if (top + h > innerHeight - 8) top = y - h - 14;
  el.style.left = `${Math.max(8, left)}px`;
  el.style.top = `${Math.max(8, top)}px`;
}
const hideTip = () => tip().classList.remove('on');
document.addEventListener('pointermove', (e) => {
  const t = e.target.closest?.('[data-tip]');
  if (t) showTip(t.dataset.tip, e.clientX, e.clientY);
  else if (!e.target.closest?.('.race')) hideTip();
});

// ------------------------------------------------------------ components

const ZERO_LINES = [
  'No submissions today. The judge is waiting.',
  'Nothing yet. One problem is enough to start.',
  'Your teammates can see this row.',
  'ECPC will not solve itself.',
  'Even an 800 counts. Open one.',
  'The streak resets at midnight.',
];
const DONE_LINES = [
  'Goal reached. Anything more is bonus XP.',
  'Done for today. Keep the momentum.',
  'Accepted. Try one stretch problem?',
];
const listJoin = (a) => (a.length < 2 ? a.join('') : `${a.slice(0, -1).join(', ')} and ${a.at(-1)}`);
const pick = (arr, seed) => arr[[...seed].reduce((a, c) => a + c.charCodeAt(0), 0) % arr.length];

function verdict(n, goal) {
  if (n >= 2 * goal) return '<span class="verdict ac">Double goal</span>';
  if (n >= goal) return '<span class="verdict ac">Goal done</span>';
  if (n > 0) return `<span class="verdict run">${n} of ${goal} done</span>`;
  return '<span class="verdict wa">Not started</span>';
}

const idVars = (st) => `--mc:${st.color};--mi:${st.ink};--mb:${st.band}`;

function memberPanel(st, team) {
  const t = today();
  const n = st.counted(t), all = st.byDay.get(t)?.all ?? 0;
  const line = n >= st.goal ? pick(DONE_LINES, st.m.id + t) : n === 0 ? pick(ZERO_LINES, st.m.id + t) : `${st.goal - n} more to keep the ${st.streak ? `${st.streak}-day ` : ''}streak.`;
  const u = st.user;
  const tags = [
    team.firstBlood.get(t)?.st === st ? icon('stopwatch', 'First on the team to solve today', 'gold') : '',
    team.lastChampion?.st === st ? icon('crown', 'Last week\'s champion', 'gold') : '',
  ].join('');
  const earned = st.badges.filter((b) => b.on);
  const pips = Array.from({ length: Math.max(st.goal, n) }, (_, i) => `<i class="${i < Math.min(n, st.goal) ? 'on' : i >= st.goal ? 'extra' : ''}"></i>`).join('');
  return `<div class="panel member" style="${idVars(st)}">
    <div class="who band">
      ${u.avatar ? `<img class="avatar" src="${esc(u.avatar)}" alt="" loading="lazy">` : '<div class="avatar"></div>'}
      <div><a class="name" href="#/m/${st.m.id}">${esc(st.m.name)}</a> <span class="tags">${tags}</span>
      <div class="handle">${esc(st.m.cf)} · ${u.rating ?? 'unrated'}</div></div>
    </div>
    ${verdict(n, st.goal)}
    <div class="meter"><div class="count">${n}<small>/${st.goal}</small></div><div class="pips" aria-label="${n} of ${st.goal} counted problems today">${pips}</div></div>
    <dl class="kv">
      <dt>Streak</dt><dd>${st.streak} day${st.streak === 1 ? '' : 's'}</dd>
      <dt>Best streak</dt><dd>${st.best}</dd>
      <dt>XP today</dt><dd>${signed(st.xpBetween(t, t))}</dd>
      ${all > n ? `<dt>Off-plan today</dt><dd>${all - n}</dd>` : ''}
    </dl>
    <a class="earned" href="#/m/${st.m.id}" title="Achievements">${earned.length ? earned.map((b) => icon(b.icon, `${b.n}: ${b.d}`, 'on')).join('') : '<span class="cap">No achievements yet</span>'}</a>
    <div class="line">${esc(line)}</div>
  </div>`;
}

function achievementsCard(st) {
  return `<section class="sec"><div class="sec-h"><h2>Achievements</h2><span class="spacer"></span><span class="cap mono">${st.badges.filter((b) => b.on).length} of ${st.badges.length}</span></div>
    <div class="badges">${st.badges.map((b) => `<div class="badge ${b.on ? 'on' : 'locked'}">
      <span class="plate">${icon(b.icon)}</span>
      <div><div class="n">${esc(b.n)}${b.on && b.need === 1 && b.v > 1 ? ` <span class="faint mono">x${b.v}</span>` : ''}</div><div class="d">${esc(b.d)}</div>
      ${b.on ? '' : `<div class="prog">${fmtN(Math.min(b.v, b.need))}/${fmtN(b.need)}</div>`}</div></div>`).join('')}</div></section>`;
}

function standings(team) {
  const t = today();
  const from = weekStart(t) < C.seasonStart ? C.seasonStart : weekStart(t);
  const days = Array.from({ length: 7 }, (_, i) => addDays(t, i - 6));
  const rows = team.members
    .map((st) => ({ st, xp: st.xpBetween(from, t) }))
    .sort((a, b) => b.xp - a.xp);
  const cell = (st, d) => {
    if (d < C.seasonStart) return '<td class="cell"><span class="future" title="Before the season">-</span></td>';
    const v = st.byDay.get(d);
    const n = v?.counted ?? 0;
    const cls = n >= st.goal ? 'ac' : n > 0 ? (d === t ? 'run' : 'wa') : d < t ? 'zero' : 'future';
    const tipHtml = `<b>${esc(st.m.name)}, ${esc(niceDay(d))}</b><br>${n}/${st.goal} counted${v && v.all > n ? `, ${v.all - n} off-plan` : ''}${v ? `<br><span class="muted">${v.list.slice(0, 5).map((s) => esc(`${s.cid ?? ''}${s.index} (${s.rating ?? '?'})`)).join(', ')}${v.list.length > 5 ? ', ...' : ''}</span>` : ''}`;
    const body = cls === 'future' ? '' : cls === 'zero' ? '0' : `${n >= st.goal ? '+' : ''}${n}<small>/${st.goal}</small>`;
    return `<td class="cell"><span class="${cls}${d === t ? ' today' : ''}" data-tip="${esc(tipHtml)}">${body}</span></td>`;
  };
  let lastXp = null, lastRank = 0;
  return `<section class="sec">
    <div class="sec-h"><h2>Standings</h2><span class="cap">Last 7 days. Green: goal reached. Red: under the goal. Amber: today, in progress.</span></div>
    <div class="table-wrap"><table class="standings">
      <thead><tr><th>#</th><th class="l">Member</th>${days.map((d) => `<th>${esc(niceDay(d).split(' ').slice(0, 2).join(' '))}</th>`).join('')}<th>Streak</th><th class="l" style="text-align:right;padding-right:12px">XP this week</th></tr></thead>
      <tbody>${rows.map((r, i) => {
        const rank = r.xp === lastXp ? lastRank : i + 1;
        lastXp = r.xp; lastRank = rank;
        return `<tr class="${rank === 1 ? 'first' : ''}">
          <td class="rank">${rank}</td>
          <td class="who-c" style="${idVars(r.st)}"><a href="#/m/${r.st.m.id}">${esc(r.st.m.name)}</a><div class="sub">${esc(r.st.m.cf)}</div></td>
          ${days.map((d) => cell(r.st, d)).join('')}
          <td class="cell"><span>${r.st.streak}</span></td>
          <td class="score">${fmtN(r.xp)}</td></tr>`;
      }).join('')}</tbody>
    </table></div>
    <div class="cap"><a href="#/rules">How XP is scored</a></div>
  </section>`;
}

function niceTicks(max, n = 4) {
  if (max <= 0) return [0];
  const raw = max / n, mag = 10 ** Math.floor(Math.log10(raw));
  const step = Math.max(1, [1, 2, 5, 10].map((x) => x * mag).find((x) => x >= raw));
  const out = [];
  for (let v = 0; v <= max + 1e-9; v += step) out.push(v);
  if (out.at(-1) < max) out.push(out.at(-1) + step);
  return out;
}

// XP race: cumulative XP per member over the last N days.
function raceChart(team) {
  const t = today();
  const last = Math.max(0, diffDays(t, C.seasonStart));
  const N = Math.max(last + 1, 7);
  const days = Array.from({ length: N }, (_, i) => addDays(C.seasonStart, i));
  const series = team.members.map((st) => {
    let acc = 0;
    return { st, vals: days.slice(0, last + 1).map((d) => (acc += st.xpDay.get(d) ?? 0)) };
  });
  const lo = Math.min(0, ...series.flatMap((s) => s.vals));
  const hi = Math.max(10, ...series.flatMap((s) => s.vals));
  const pos = niceTicks(hi);
  const step = pos[1] ?? 10;
  const neg = [];
  for (let v = -step; v > lo - step; v -= step) neg.unshift(v);
  const ticks = [...neg, ...pos];
  const yMin = ticks[0], yMax = ticks.at(-1);
  const W = 640, H = 250, ml = 46, mr = 96, mt = 10, mb = 26;
  const x = (i) => ml + (i / (N - 1)) * (W - ml - mr);
  const dot = (v) => (v.length === 1 ? ` ${(x(0) + 0.1).toFixed(1)},${y(v[0]).toFixed(1)}` : '');
  const y = (v) => mt + (1 - (v - yMin) / (yMax - yMin || 1)) * (H - mt - mb);
  const every = N <= 10 ? 1 : N <= 31 ? 7 : 14;
  const xt = days.map((d, i) => [d, i]).filter(([, i]) => i % every === 0);

  // End labels, nudged apart so they never overlap.
  const ends = series.map((s) => ({ s, y: y(s.vals.at(-1)) })).sort((a, b) => a.y - b.y);
  for (let i = 1; i < ends.length; i++) if (ends[i].y - ends[i - 1].y < 15) ends[i].y = ends[i - 1].y + 15;
  // Keep labels above the date axis: shift the stack up from the bottom if needed.
  const floor = H - mb - 6;
  for (let i = ends.length - 1; i >= 0; i--) {
    const max = i === ends.length - 1 ? floor : ends[i + 1].y - 15;
    if (ends[i].y > max) ends[i].y = max;
  }

  const svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Cumulative XP over the last ${N} days">
    ${ticks.map((v) => `<line x1="${ml}" x2="${W - mr}" y1="${y(v)}" y2="${y(v)}" stroke="${v === 0 ? 'var(--axis)' : 'var(--grid)'}" stroke-width="1"/>
      <text x="${ml - 8}" y="${y(v) + 4}" text-anchor="end" font-size="11" fill="var(--ink-2)">${fmtN(v)}</text>`).join('')}
    ${xt.map(([d, i]) => `<text x="${x(i)}" y="${H - 6}" text-anchor="middle" font-size="11" fill="var(--ink-2)">${esc(niceDay(d).split(' ').slice(1).join(' '))}</text>`).join('')}
    ${series.map((s) => `<polyline fill="none" stroke="${s.st.color}" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"
      points="${s.vals.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ')}${dot(s.vals)}"/>`).join('')}
    ${ends.map((e) => `<circle cx="${x(last)}" cy="${y(e.s.vals.at(-1))}" r="4.5" fill="${e.s.st.color}" stroke="var(--surface)" stroke-width="2"/>
      <text x="${x(last) + 10}" y="${e.y + 4}" font-size="12" font-weight="700" fill="${e.s.st.ink}">${esc(e.s.st.m.name)} <tspan fill="var(--ink-2)" font-weight="400">${fmtN(e.s.vals.at(-1))}</tspan></text>`).join('')}
    <g class="hover" style="display:none"><line y1="${mt}" y2="${H - mb}" stroke="var(--axis)" stroke-width="1"/>
      ${series.map((s) => `<circle r="4.5" fill="${s.st.color}" stroke="var(--surface)" stroke-width="2"/>`).join('')}</g>
    <rect class="hit" x="${ml}" y="${mt}" width="${W - ml - mr}" height="${H - mt - mb}" fill="transparent"/>
  </svg>`;
  queueMicrotask(() => wireRace(days, series, { W, x, y, ml, mr, N, last }));
  return `<section class="sec">
    <div class="sec-h"><h2>XP race</h2><span class="cap">Total XP since ${esc(niceDay(C.seasonStart))}. Missed days pull the line down.</span></div>
    <div class="panel">
      <div class="legend" style="margin-bottom:8px">${team.members.map((st) => `<span><i class="swatch" style="background:${st.color}"></i>${esc(st.m.name)}</span>`).join('')}</div>
      <div class="chart race">${svg}</div>
    </div>
  </section>`;
}

function wireRace(days, series, g) {
  const svg = $('.race svg');
  if (!svg) return;
  const hit = svg.querySelector('.hit'), hov = svg.querySelector('.hover');
  const line = hov.querySelector('line'), dots = hov.querySelectorAll('circle');
  const move = (e) => {
    const box = svg.getBoundingClientRect();
    const sx = ((e.clientX - box.left) / box.width) * g.W;
    const i = Math.max(0, Math.min(g.last, Math.round(((sx - g.ml) / (g.W - g.ml - g.mr)) * (g.N - 1))));
    hov.style.display = '';
    line.setAttribute('x1', g.x(i)); line.setAttribute('x2', g.x(i));
    series.forEach((s, j) => { dots[j].setAttribute('cx', g.x(i)); dots[j].setAttribute('cy', g.y(s.vals[i])); });
    const rows = series.map((s) => ({ s, v: s.vals[i], dv: s.st.xpDay.get(days[i]) ?? 0 })).sort((a, b) => b.v - a.v);
    showTip(`<b>${esc(niceDay(days[i]))}</b>${rows.map((r) => `<div class="tr"><span><i class="swatch" style="background:${r.s.st.color}"></i>${esc(r.s.st.m.name)}</span><span class="mono">${fmtN(r.v)} <span class="muted">(${signed(r.dv)})</span></span></div>`).join('')}`, e.clientX, e.clientY);
  };
  hit.addEventListener('pointermove', move);
  hit.addEventListener('pointerdown', move);
  hit.addEventListener('pointerleave', () => { hov.style.display = 'none'; hideTip(); });
}

// One hue per member, light to strong: none, under goal, goal, double goal.
const heatFill = (st, l) => [`var(--heat-0)`, `color-mix(in srgb, ${st.color} 35%, var(--heat-0))`, st.color, st.band][l];

// Weeks since the season start: at least 12 columns, at most the last 26 weeks.
function heatWeeks() {
  const passed = Math.floor(diffDays(weekStart(today()), weekStart(C.seasonStart)) / 7) + 1;
  return Math.min(26, Math.max(12, passed));
}

function heatmap(st, weeks = heatWeeks()) {
  const t = today();
  const passed = Math.floor(diffDays(weekStart(t), weekStart(C.seasonStart)) / 7) + 1;
  const start = passed >= weeks ? addDays(weekStart(t), -7 * (weeks - 1)) : weekStart(C.seasonStart);
  const cell = 12, gap = 3, top = 16, left = 26;
  const W = left + weeks * (cell + gap) + 16, H = top + 7 * (cell + gap); // + room for the last month label
  const lvl = (n) => (n === 0 ? 0 : n < st.goal ? 1 : n < 2 * st.goal ? 2 : 3);
  let cells = '', months = '', lastMonth = '';
  for (let w = 0; w < weeks; w++) {
    const wk = addDays(start, 7 * w);
    if (wk.slice(5, 7) !== lastMonth) {
      lastMonth = wk.slice(5, 7);
      months += `<text x="${left + w * (cell + gap)}" y="10" font-size="10" fill="var(--ink-2)">${new Date(kUTC(wk)).toLocaleString('en', { month: 'short', timeZone: 'UTC' })}</text>`;
    }
    for (let d = 0; d < 7; d++) {
      const day = addDays(wk, d);
      if (day > t || day < C.seasonStart) continue;
      const v = st.byDay.get(day);
      const n = v?.counted ?? 0;
      const tipText = `<b>${esc(niceDay(day))}</b><br>${n}/${st.goal} counted${v && v.all > n ? `, ${v.all - n} off-plan` : ''}${n >= st.goal ? ' · accepted' : day < t ? ' · missed' : ''}${v ? `<br><span class="muted">${v.list.slice(0, 4).map((s) => esc(`${s.cid ?? ''}${s.index} (${s.rating ?? '?'})`)).join(', ')}${v.list.length > 4 ? ', ...' : ''}</span>` : ''}`;
      cells += `<rect x="${left + w * (cell + gap)}" y="${top + d * (cell + gap)}" width="${cell}" height="${cell}" rx="2" style="fill:${heatFill(st, lvl(n))}" data-tip="${esc(tipText)}"${day === t ? ' stroke="var(--ink)" stroke-width="1.5"' : ''}/>`;
    }
  }
  const dn = Array.from({ length: 7 }, (_, d) => new Date(kUTC(addDays(start, d))).toLocaleString('en', { weekday: 'short', timeZone: 'UTC' }));
  const labels = [0, 2, 4, 6].map((d) => `<text x="0" y="${top + d * (cell + gap) + 10}" font-size="9.5" fill="var(--ink-2)">${dn[d]}</text>`).join('');
  return `<div class="heat-wrap"><svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="Daily goal heatmap, ${weeks} weeks" style="font-family:var(--f-mono)">${months}${labels}${cells}</svg></div>
    <div class="heat-legend"><span>none</span><i style="background:${heatFill(st, 0)}"></i><i style="background:${heatFill(st, 1)}"></i><span>under goal</span><i style="background:${heatFill(st, 2)}"></i><span>goal</span><i style="background:${heatFill(st, 3)}"></i><span>double goal</span></div>`;
}

const PTS = () => ({ plan: C.xp.planProblem, stretch: C.xp.stretchProblem, off: C.xp.offPlanProblem });
const KIND = { plan: 'Counts toward the plan', stretch: 'Above the plan', off: 'Off-plan' };

function feed(team, limit = 40) {
  const items = team.members
    .flatMap((st) => st.solves.filter((s) => s.day >= C.seasonStart).slice(-limit).map((s) => ({ st, s })))
    .sort((a, b) => b.s.ts - a.s.ts)
    .slice(0, limit);
  const pts = PTS();
  return `<section class="sec"><div class="sec-h"><h2>Submissions</h2><span class="cap">Accepted, newest first</span></div>
    <div class="panel"><div class="feed">${items.map(({ st, s }) => `<div class="fi">
      <span class="swatch" style="background:${st.color}"></span>
      <div class="t"><b style="color:${st.ink}">${esc(st.m.name)}</b> <a href="${cfProblemUrl(s.cid, s.index)}" target="_blank" rel="noopener">${esc(s.name)}</a>
        <div class="meta">${esc(`${s.cid ?? ''}${s.index}`)} · ${s.rating ?? 'unrated'} · ${ago(s.ts)}</div></div>
      <span class="pts ${s.kind}" title="${KIND[s.kind]}">+${pts[s.kind]}</span>
    </div>`).join('') || '<div class="empty">No accepted submissions yet.</div>'}</div></div></section>`;
}

function contestsCard() {
  const now = nowTs();
  const cf = (T.cf.upcoming ?? []).filter((c) => c.start + c.duration > now && c.duration <= 6 * 3600).slice(0, 6)
    .map((c) => ({ ...c, url: `https://codeforces.com/contests/${c.id}`, site: 'cf', siteName: 'Codeforces' }));
  const ac = Object.values(T.quests ?? {}).flatMap((q) => q.atcoder?.upcoming ?? [])
    .filter((c) => c.start + c.duration > now).slice(0, 3)
    .map((c) => ({ ...c, url: `https://atcoder.jp/contests/${c.id}`, site: 'ac', siteName: 'AtCoder' }));
  const list = [...cf, ...ac].sort((a, b) => a.start - b.start).slice(0, 7);
  return `<section class="sec"><div class="sec-h"><h2>Upcoming contests</h2><span class="cap">Rated Codeforces contest: +${C.xp.ratedContest} XP</span></div>
    <div class="panel">${list.map((c) => `<div class="contest"><a href="${c.url}" target="_blank" rel="noopener">${esc(c.name)}</a>${logo(c.site, c.siteName)}
      <span class="when">${esc(fmtWeekday.format(new Date(c.start * 1000)))} · ${Math.round(c.duration / 60)} min</span><span class="when">${until(c.start)}</span></div>`).join('') || '<div class="empty">No contests announced.</div>'}
    </div></section>`;
}

// ----------------------------------------------------------------- views

function viewArena(team) {
  const t = today();
  const done = team.members.filter((st) => st.met(t));
  const missing = team.members.filter((st) => !st.met(t));
  const fb = team.firstBlood.get(t);
  const cd = C.contest?.date ? diffDays(C.contest.date, t) : null;
  return `
  <section class="summary">
    <div class="title"><h1>Road to ${esc(C.contest?.name ?? 'ECPC')}</h1>
      <p>${esc(niceDay(t))} · ${cd != null && cd >= 0 ? `${cd} day${cd === 1 ? '' : 's'} until the contest` : `season started ${esc(niceDay(C.seasonStart))}`}</p></div>
    <div class="figs">
      <div class="fig"><b>${done.length}/${team.members.length}</b><span>goals done today</span></div>
      <div class="fig"><b>${team.teamStreak}</b><span>team streak, days</span></div>
    </div>
  </section>
  <div class="cols-3">${team.members.map((st) => memberPanel(st, team)).join('')}</div>
  <div class="notes">
    <span>First accepted today: ${fb ? `<b>${esc(fb.st.m.name)}</b> at ${hm(fb.s.ts)}` : '<b>nobody yet</b>'}</span>
    ${team.lastChampion ? `<span>Last week's champion: <b>${esc(team.lastChampion.st.m.name)}</b>, ${fmtN(team.lastChampion.xp)} XP</span>` : ''}
    ${(() => { const n = (G.gyms ?? []).reduce((a, g) => a + gymState(g).left, 0); return n ? `<span><a href="#/gyms">${n} gym problem${n === 1 ? '' : 's'}</a> left to upsolve</span>` : ''; })()}
    <span>${missing.length ? `Team streak is waiting on ${listJoin(missing.map((st) => `<b>${esc(st.m.name)}</b>`))}` : '<b>The whole team reached today\'s goal.</b>'}</span>
  </div>
  <div class="cols">
    <div class="sec">${standings(team)}${raceChart(team)}</div>
    <div class="sec">${feed(team)}${contestsCard()}</div>
  </div>`;
}

function levelsCard(st) {
  const m = st.m;
  let lvls = st.lvls;
  if (!m.plan.sheets) {
    const top = Math.max(1700, ...st.solves.filter((s) => s.rating).map((s) => s.rating)) + 100;
    lvls = lvls.filter((l) => l.rating <= top);
  }
  const sel = ui.sheet[m.id] ?? st.current?.rating;
  const eta = st.etaDays != null ? addDays(today(), st.etaDays) : null;
  return `<section class="sec" style="--mc:${st.color}">
    <div class="sec-h"><h2>Plan: ${esc(m.plan.title)}</h2><span class="spacer"></span><span class="cap mono">${fmtN(st.totalDone)} / ${fmtN(st.totalN)}</span></div>
    <div class="panel">
      <p class="cap" style="margin:0 0 12px">${esc(m.plan.description)}</p>
      <div class="levels">${lvls.map((l) => `
        <div class="lvl ${l.full ? 'full' : ''} ${m.plan.sheets && l.rating === sel ? 'cur' : ''}">
          ${m.plan.sheets ? `<button type="button" class="lvl-name" data-sheet="${l.rating}" title="Open the ${l.rating} sheet">${l.rating}</button>` : `<span class="lvl-name">${l.rating}</span>`}
          <div class="bar" ${l.reqTotal ? `data-tip="${esc(`CP-31 ${l.reqDone}/${l.reqTotal} · other problems ${l.other.length}/${l.n - l.reqTotal}`)}"` : ''}><i style="width:${(Math.min(l.done, l.n) / l.n) * 100}%"></i></div>
          <span class="r">${Math.min(l.done, l.n)}/${l.n}${l.reqTotal ? ` · ${l.reqDone}/31` : ''}</span>
        </div>`).join('')}
      </div>
      ${m.plan.sheets ? `<p class="cap" style="margin:12px 0 0">${eta
        ? `Pace over the last 14 days: ${st.pace.toFixed(1)} plan problems a day. At this pace the plan is finished on <b>${esc(niceDay(eta))}${st.etaDays > 300 ? ` ${eta.slice(0, 4)}` : ''}</b>, in ${st.etaDays} days${C.contest?.date ? (eta <= C.contest.date ? ', before the contest.' : ', <b>after the contest</b>. Speed up.') : '.'}`
        : 'No plan problems in the last 14 days, so there is no finish date yet.'}${lvls.some((l) => l.reqTotal) ? ' The second number on each row is CP-31 progress, which is required.' : ''}</p>` : ''}
    </div>
  </section>`;
}

function sheetRows(st, rating) {
  const lv = st.lvls.find((l) => l.rating === rating);
  const ent = S.ratings[rating] ?? { cp31: [], pool: [] };
  const rows = [];
  if (lv.reqTotal) for (const [key, name] of ent.cp31) rows.push({ key, name, cp31: true, at: lv.reqMap.get(key) });
  for (const o of lv.other) rows.push({ key: o.key, name: o.name, cp31: !!o.cp31, at: o.ts });
  const have = new Set(rows.map((r) => r.key));
  const pool = (st.m.plan.order === 'popular' && ent.popular) || ent.pool;
  const cands = lv.reqTotal ? pool : [...ent.cp31.map((x) => [x[0], x[1]]), ...pool];
  for (const [key, name] of cands) {
    if (rows.length >= lv.n) break;
    if (have.has(key) || st.keySet.has(key)) continue;
    rows.push({ key, name, cp31: cp31Rating.has(key) });
    have.add(key);
  }
  return { lv, rows };
}

function sheetTable(rows, note = '') {
  const next = rows.findIndex((r) => !r.at);
  const shown = rows.map((r, i) => ({ r, i })).filter(({ r }) => ui.showSolved || !r.at);
  const solved = rows.filter((r) => r.at).length;
  return `<div class="sec-h"><span class="cap mono">${solved}/${rows.length} solved${note}</span><span class="spacer"></span>
      <button type="button" class="btn" data-toggle-solved>${ui.showSolved ? 'Hide solved' : `Show solved (${solved})`}</button></div>
    <div class="sheet-scroll"><table class="sheet"><thead><tr><th>#</th><th></th><th>Problem</th><th>Solved</th></tr></thead><tbody>
    ${shown.map(({ r, i }) => `<tr class="${r.at ? 'done' : ''} ${i === next ? 'next' : ''}">
      <td class="n">${i + 1}</td><td style="width:28px"><span class="box ${r.at ? 'on' : ''}" aria-label="${r.at ? 'solved' : 'not solved'}"></span></td>
      <td><a class="pname" href="${keyUrl(r.key)}" target="_blank" rel="noopener">${esc(r.name)}</a> <span class="code">${esc(r.key.replace('-', ''))}</span>
        ${r.cp31 ? ' <span class="tag gold">CP-31</span>' : ''}${i === next ? ' <span class="tag">next</span>' : ''}</td>
      <td class="code">${r.at ? esc(niceDay(dayKey(r.at))) : ''}</td></tr>`).join('') || '<tr><td colspan="4" class="empty">Sheet finished.</td></tr>'}
    </tbody></table></div>`;
}

function sheetCard(st) {
  const m = st.m;
  const sel = ui.sheet[m.id] ?? st.current?.rating ?? st.lvls[0].rating;
  const { lv, rows } = sheetRows(st, sel);
  return `<section class="sec" id="sheet" style="${idVars(st)}">
    <div class="sec-h"><h2>Sheet ${sel}</h2><span class="cap">One sheet per rating</span></div>
    <div class="panel sec">
      <div class="sheet-tabs" role="group" aria-label="Rating">${st.lvls.map((l) => `<button type="button" data-sheet="${l.rating}" class="${l.rating === sel ? 'on' : ''} ${l.full ? 'full' : ''}">${l.rating}</button>`).join('')}</div>
      ${sheetTable(rows, lv.reqTotal ? ` · CP-31 ${lv.reqDone}/${lv.reqTotal} required` : '')}
      <p class="cap" style="margin:0">Any Codeforces problem of this rating counts. The list is a ready path: CP-31 first, then the most solved problems${m.plan.order === 'popular' ? ' of this rating on Codeforces' : ' from recent contests'}. Div. 1 and Div. 2 copies of a problem count once.</p>
    </div>
  </section>`;
}

// ------------------------------------------------------------------ quests

const questBox = (site, title, body, ok) => `<div class="quest"><div class="quest-h">${logo(site, '')}${title}<span class="spacer"></span>${ok ? '<span class="verdict ac">Done</span>' : ''}</div>${body}</div>`;
const notSynced = '<div class="qline err">No data yet. It appears after the next sync.</div>';

function questsCard(st) {
  const q = T.quests?.[st.m.id];
  const cfg = st.m.quests;
  if (!cfg) return '';
  const parts = [];
  const t = today();
  const wk = weekStart(t);
  const mark = (ok) => `<span class="box ${ok ? 'on' : ''}"></span>`;

  if (cfg.leetcode) {
    const lc = q?.leetcode;
    if (!lc) parts.push(questBox('lc', 'LeetCode daily', notSynced));
    else {
      const date = utcDay(nowTs());
      const acOn = (d) => lc.accepted.filter((a) => utcDay(a[0]) === d);
      const state = (d) => {
        const dl = lc.dailies[d], ac = acOn(d);
        const daily = !!dl && ac.some((a) => a[1] === dl[0]);
        const dp = ac.some((a) => lc.isDp[a[1]]);
        return { dl, daily, dp, complete: daily && (!cfg.leetcode.dp || dp) };
      };
      const s = state(date);
      let streak = 0;
      for (let d = s.complete ? date : addDays(date, -1); d >= C.seasonStart && state(d).complete; d = addDays(d, -1)) streak++;
      parts.push(questBox('lc', 'LeetCode daily', `
        <div class="qline">${mark(s.daily)} ${s.dl ? `<a href="https://leetcode.com/problems/${esc(s.dl[0])}/" target="_blank" rel="noopener">${esc(s.dl[1])}</a>${s.dl[2] ? ' <span class="tag">DP</span>' : ''}` : 'Daily problem'}</div>
        ${cfg.leetcode.dp ? `<div class="qline">${mark(s.dp)} One dynamic programming problem${s.dp ? '' : ` · <a href="https://leetcode.com/problem-list/dynamic-programming/" target="_blank" rel="noopener">DP list</a>`}</div>` : ''}
        <div class="qline cap">${streak}-day streak · ${lc.stats.All ?? 0} solved · resets 00:00 UTC</div>`, s.complete));
    }
  }

  if (cfg.cp4) {
    const c = q?.cp4;
    if (!c) parts.push(questBox('vj', 'Sheet of the week', notSynced));
    else {
      const solvedIn = (s) => Object.keys(s.solves).length;
      const complete = (s) => s.count > 0 && solvedIn(s) >= s.count;
      const doneAt = (s) => Math.max(...Object.values(s.solves));
      const cur = c.sheets.find((s) => !complete(s));
      const thisWeek = c.sheets.filter((s) => complete(s) && dayKey(doneAt(s)) >= wk);
      const weeks = new Set(c.sheets.filter(complete).map((s) => weekStart(dayKey(doneAt(s)))));
      let ws = 0;
      for (let w = weeks.has(wk) ? wk : addDays(wk, -7); w >= weekStart(C.seasonStart) && weeks.has(w); w = addDays(w, -7)) ws++;
      const left = 7 - diffDays(t, wk);
      const short = (s) => s.title.replace(/^CP ?4 ?: ?/, '');
      parts.push(questBox('vj', 'Sheet of the week', `
        <div class="qline">${thisWeek.length ? `${mark(true)} Finished ${esc(short(thisWeek[0]))}` : cur ? `${mark(false)} <a href="https://vjudge.net/contest/${cur.id}" target="_blank" rel="noopener">${esc(short(cur))}</a> <span class="mono small">${solvedIn(cur)}/${cur.count}</span>` : 'Every sheet is finished.'}</div>
        <div class="qline cap">${thisWeek.length ? '' : `${left} day${left === 1 ? '' : 's'} left this week · `}${c.sheets.filter(complete).length}/${c.sheets.length} sheets · ${ws}-week streak</div>`, thisWeek.length > 0));
    }
  }

  if (cfg.cses) {
    const c = q?.cses;
    if (!c || !c.configured) {
      parts.push(questBox('cses', 'Weekly problem', '<div class="qline cap">Not connected yet. Add the <code>CSES_NICK</code> and <code>CSES_PASS</code> repository secrets to track it (see README).</div>'));
    } else {
      const times = Object.values(c.solved);
      const byWeek = new Map();
      for (const ts of times) { const w = weekStart(dayKey(ts)); byWeek.set(w, (byWeek.get(w) ?? 0) + 1); }
      const now = byWeek.get(wk) ?? 0;
      let ws = 0;
      for (let w = now >= c.weeklyGoal ? wk : addDays(wk, -7); w >= weekStart(C.seasonStart) && (byWeek.get(w) ?? 0) >= c.weeklyGoal; w = addDays(w, -7)) ws++;
      parts.push(questBox('cses', 'Weekly problem', `
        <div class="qline">${mark(now >= c.weeklyGoal)} ${now}/${c.weeklyGoal} this week · <a href="https://cses.fi/problemset/" target="_blank" rel="noopener">problem set</a></div>
        <div class="qline cap">${times.length}/${c.total} solved · ${ws}-week streak</div>`, now >= c.weeklyGoal));
    }
  }

  if (cfg.atcoder) {
    const a = q?.atcoder;
    if (!a) parts.push(questBox('ac', 'AtCoder upsolve', notSynced));
    else {
      const since = cfg.atcoder.since ?? '0000';
      const ups = a.upsolves.filter((u) => dayKey(u.end) >= since);
      const pending = ups.filter((u) => u.state === 'pending');
      const done = ups.filter((u) => u.state === 'done').length;
      parts.push(questBox('ac', 'AtCoder upsolve', `
        ${pending.slice(0, 4).map((u) => `<div class="qline">${mark(false)} <a href="https://atcoder.jp/contests/${esc(u.id)}/tasks/${esc(u.target.id)}" target="_blank" rel="noopener">${esc(u.id.toUpperCase())} ${esc(u.target.index)}, ${esc(u.target.name)}</a></div>`).join('') || `<div class="qline">${mark(true)} Nothing to upsolve.${cfg.atcoder.since ? ` Contests from ${esc(niceDay(since))} on will show here.` : ''}</div>`}
        <div class="qline cap">${pending.length} pending · ${done} upsolved · rating ${a.rating ?? 'none'}. The target is the first problem not solved during the contest.</div>`, !pending.length));
    }
  }

  if (cfg.cp31) {
    const sheets = Object.entries(S.ratings).map(([r, e]) => ({ r: +r, n: e.cp31.length, done: e.cp31.filter(([k]) => st.cp31Solved.has(k)).length }));
    const total = sheets.reduce((x, s) => x + s.done, 0), all = sheets.reduce((x, s) => x + s.n, 0);
    const cur = sheets.find((s) => s.done < s.n);
    const next = cur && S.ratings[cur.r].cp31.find(([k]) => !st.cp31Solved.has(k));
    parts.push(questBox('cf', 'CP-31 sheet', `
      <div class="qline">${cur ? `Sheet ${cur.r}: <span class="mono">${cur.done}/${cur.n}</span>${next ? ` · next <a href="${keyUrl(next[0])}" target="_blank" rel="noopener">${esc(next[1])}</a>` : ''}` : 'All CP-31 sheets are done.'}</div>
      <div class="qline cap">${total}/${all} solved · ${sheets.filter((s) => s.done === s.n).length}/${sheets.length} sheets complete</div>`, false));
  }
  return `<section class="sec"><div class="sec-h"><h2>Other tasks</h2><span class="cap">Daily, weekly and open-ended. Not scored in XP.</span></div>
    <div class="cols-2">${parts.join('')}</div></section>`;
}

function viewMember(team, id) {
  const st = team.members.find((x) => x.m.id === id);
  if (!st) return '<div class="empty">No member with that name. Pick one from the tabs above.</div>';
  const u = st.user, t = today();
  const wk = weekStart(t) < C.seasonStart ? C.seasonStart : weekStart(t);
  const weekXp = st.xpBetween(wk, t);
  const place = [...team.members].sort((a, b) => b.xpBetween(wk, t) - a.xpBetween(wk, t)).indexOf(st) + 1;
  const n = st.counted(t);
  return `
  <section class="profile band" style="${idVars(st)}">
    <div class="who">
      ${u.avatar ? `<img class="avatar" src="${esc(u.avatar)}" alt="">` : '<div class="avatar"></div>'}
      <div><h1>${esc(st.m.name)}</h1>
        <div class="handle"><a href="${cfProfile(st.m.cf)}" target="_blank" rel="noopener">${esc(st.m.cf)}</a> · ${u.rating ?? 'unrated'} (max ${u.maxRating ?? 'none'}) · ${esc(u.rank ?? '')}</div></div>
    </div>
    <div class="stats">
      <div class="fig"><b>${n}/${st.goal}</b><span>today</span></div>
      <div class="fig"><b>${st.streak}</b><span>day streak, best ${st.best}</span></div>
      <div class="fig"><b>${fmtN(weekXp)}</b><span>XP this week, place ${place}</span></div>
      <div class="fig"><b>${Math.floor((st.totalDone / st.totalN) * 100)}%</b><span>of plan, ${fmtN(st.remaining)} left</span></div>
    </div>
  </section>
  <div>${verdict(n, st.goal)}</div>
  ${levelsCard(st)}
  ${st.m.plan.sheets ? sheetCard(st) : ''}
  ${questsCard(st)}
  ${achievementsCard(st)}
  <section class="sec"><div class="sec-h"><h2>Daily goal${heatWeeks() === 26 ? ', last 26 weeks' : ` since ${esc(niceDay(C.seasonStart))}`}</h2><span class="spacer"></span><span class="cap">${st.goal} counted problems a day</span></div><div class="panel">${heatmap(st)}</div></section>`;
}

function viewRules(team) {
  const X = C.xp;
  const rows = [
    ['Problem that counts toward your plan', X.planProblem],
    ['Problem rated above your plan (also counts for the daily goal)', X.stretchProblem],
    ['Any other accepted problem', X.offPlanProblem],
    ['Daily goal reached', X.dailyGoalMet],
    [`Streak bonus: ${X.streakPerDay} per day of your streak, up to ${X.streakMax}`, X.streakMax],
    ['Rated Codeforces contest', X.ratedContest],
    ['Rating went up in that contest', X.ratingGain],
    ['A day that ends under your goal', X.missedDay],
  ].filter(([, v]) => v);
  return `<div class="prose sec">
    <h1>Rules</h1>
    <p>Solve your daily goal every day. Problems from your plan give XP, reaching the goal gives a bonus, and missing a day costs XP. Whoever has the most XP at the end of the week wins the week.</p>
    <section class="sec"><h2>XP</h2><table><tbody>
      ${rows.map(([l, v]) => `<tr><td>${esc(l)}</td><td class="v">${v > 0 ? '+' : ''}${v}</td></tr>`).join('')}
    </tbody></table></section>
    <section class="sec"><h2>Daily goals and plans</h2><table><tbody>
      ${team.members.map((st) => `<tr><td><span class="swatch" style="background:${st.color}"></span> <b style="color:var(--ink)">${esc(st.m.name)}</b></td><td>${esc(st.m.plan.description)}</td><td class="v">${st.goal} a day</td></tr>`).join('')}
    </tbody></table></section>
    <section class="sec"><h2>Status labels</h2><table><tbody>
      <tr><td>${verdict(0, 3)}</td><td>Nothing solved today yet.</td></tr>
      <tr><td>${verdict(1, 3)}</td><td>Started, goal not reached yet.</td></tr>
      <tr><td>${verdict(3, 3)}</td><td>Daily goal reached.</td></tr>
    </tbody></table></section>
    <p class="small">Days run on Cairo time. Only your first accepted submission on a problem counts. New problems count once Codeforces gives them a rating.</p>
    ${T.errors?.length ? `<section class="sec"><h2>Last sync problems</h2><ul class="err">${T.errors.map((e) => `<li>${esc(e)}</li>`).join('')}</ul></section>` : ''}
  </div>`;
}

// ------------------------------------------------------------------- login
// Each member logs in with their Codeforces handle and a password. data/users.json holds:
//   token: the repository's GitHub token, encrypted with a random team key K
//   users: { memberId: K encrypted with a key derived from that member's password }
// Logging in unlocks K, then the token, so edits are saved straight to the repository.
// Replacing the token only re-encrypts it with K: nobody needs a new password.

let U = { token: null, users: {} };
const SESSION_KEY = 'mwe-session';
try { localStorage.removeItem('mwe-github-token'); } catch {}
let SESSION = (() => { try { return JSON.parse(localStorage.getItem(SESSION_KEY)) || null; } catch { return null; } })();
const setSession = (s) => { SESSION = s; try { s ? localStorage.setItem(SESSION_KEY, JSON.stringify(s)) : localStorage.removeItem(SESSION_KEY); } catch {} };
const getToken = () => SESSION?.token ?? '';
const me = () => (SESSION && C.members.find((m) => m.id === SESSION.id)) || null;
const isAdmin = () => !!me()?.admin;

const b64e = (bytes) => { let s = ''; for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b); return btoa(s); };
const b64d = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const rand = (n) => crypto.getRandomValues(new Uint8Array(n));
const PBKDF2_ITER = 600000;

async function pwKey(pw, salt, iterations) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(pw), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
const rawKey = (K) => crypto.subtle.importKey('raw', K, 'AES-GCM', false, ['encrypt', 'decrypt']);
async function seal(key, bytes) {
  const iv = rand(12);
  return { iv: b64e(iv), ct: b64e(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, bytes)) };
}
const open_ = async (key, box) => new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64d(box.iv) }, key, b64d(box.ct)));
async function wrapK(K, pw) {
  const salt = rand(16);
  return { salt: b64e(salt), iter: PBKDF2_ITER, ...(await seal(await pwKey(pw, salt, PBKDF2_ITER), K)) };
}
const unwrapK = async (rec, pw) => open_(await pwKey(pw, b64d(rec.salt), rec.iter), rec);
const sealToken = async (K, token) => seal(await rawKey(K), new TextEncoder().encode(token));
const openToken = async (K, box) => new TextDecoder().decode(await open_(await rawKey(K), box));

const memberByHandle = (h) => C.members.find((m) => m.cf.toLowerCase() === String(h).trim().toLowerCase());
const hasUsers = () => Object.keys(U.users ?? {}).length > 0;

async function authRun(work) {
  ui.authBusy = true; ui.authMsg = 'Working...'; render();
  try { ui.authMsg = (await work()) ?? ''; } catch (e) { ui.authMsg = e.message; } finally { ui.authBusy = false; render(); }
}

function checkPw(pw, pw2) {
  if (pw.length < 4) throw new Error("Use a password of at least 4 characters.");
  if (pw2 !== undefined && pw !== pw2) throw new Error('The two passwords are different.');
}

// Write users.json with the current session's token.
const saveUsers = (message, change) => ghWrite('data/users.json', message, change, { users: {} }).then((d) => { U = d; return d; });

async function authSubmit(e) {
  const f = e.target, kind = f.dataset.auth;
  if (!kind) return false;
  e.preventDefault();
  const v = (n) => f[n]?.value ?? '';
  await authRun(async () => {
    if (kind === 'login') {
      const m = memberByHandle(v('handle'));
      const rec = m && U.users?.[m.id];
      if (!m) throw new Error('That handle is not on the team.');
      if (!rec) throw new Error(`${m.name} has no login yet. Ask ${C.members.find((x) => x.admin)?.name ?? 'the captain'} to create one.`);
      let K;
      try { K = await unwrapK(rec, v('password')); } catch { throw new Error('Wrong handle or password.'); }
      setSession({ id: m.id, K: b64e(K), token: await openToken(K, U.token) });
      gymReload();
      return `Logged in as ${m.name}.`;
    }
    if (kind === 'setup') {
      if (hasUsers()) throw new Error('Logins are already set up. Log in instead.');
      const m = memberByHandle(v('handle'));
      if (!m) throw new Error('That handle is not on the team.');
      checkPw(v('password'), v('password2'));
      const token = v('token').trim();
      const K = rand(32);
      setSession({ id: m.id, K: b64e(K), token });
      const tokenBox = await sealToken(K, token), mine = await wrapK(K, v('password'));
      try { await saveUsers(`set up logins (${m.name})`, (d) => { d.token = tokenBox; d.users = { [m.id]: mine }; }); }
      catch (err) { setSession(null); throw err; }
      return `Logins are set up and you are logged in as ${m.name}. Create logins for the others below.`;
    }
    const K = b64d(SESSION.K);
    if (kind === 'password') {
      checkPw(v('password'), v('password2'));
      const rec = await wrapK(K, v('password'));
      await saveUsers(`${me().name} changed password`, (d) => { (d.users ??= {})[SESSION.id] = rec; });
      f.reset();
      return 'Your password is changed.';
    }
    if (!isAdmin()) throw new Error('Only the captain can do that.');
    if (kind === 'member') {
      const m = C.members.find((x) => x.id === v('member'));
      checkPw(v('password'));
      const rec = await wrapK(K, v('password'));
      await saveUsers(`login for ${m.name}`, (d) => { (d.users ??= {})[m.id] = rec; });
      f.reset();
      return `${m.name} can now log in with ${m.cf} and that password. Tell them the password privately.`;
    }
    if (kind === 'token') {
      const token = v('token').trim();
      const old = SESSION.token;
      setSession({ ...SESSION, token });
      const box = await sealToken(K, token);
      try { await saveUsers('replace GitHub token', (d) => { d.token = box; }); }
      catch (err) { setSession({ ...SESSION, token: old }); throw err; }
      f.reset();
      return 'The GitHub token is replaced. Everyone keeps their password.';
    }
  });
  return true;
}

async function authClick(e) {
  if (e.target.closest('[data-logout]')) { setSession(null); ui.authMsg = 'Logged out on this device.'; ui.gymSel = null; ui.gymForm = null; render(); return true; }
  const rm = e.target.closest('[data-remove-login]');
  if (rm && isAdmin()) {
    const m = C.members.find((x) => x.id === rm.dataset.removeLogin);
    if (!confirm(`Remove ${m.name}'s login? They will not be able to edit until you create a new one.`)) return true;
    await authRun(async () => { await saveUsers(`remove login of ${m.name}`, (d) => { delete d.users?.[m.id]; }); return `${m.name}'s login is removed.`; });
    return true;
  }
  return false;
}

const tokenSteps = () => `<ol class="small">
  <li>Open <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noopener">GitHub, new fine-grained token</a>. Set the expiration as long as you like.</li>
  <li>Repository access: <b>Only select repositories</b>, choose <code>${esc(C.repo)}</code>.</li>
  <li>Permissions: <b>Contents</b>, Read and write. Generate it and paste it here.</li></ol>`;
const pwFields = (label = 'Password') => `<label>${label}<input name="password" type="password" required minlength="4" autocomplete="new-password"></label>
  <label>Repeat it<input name="password2" type="password" required minlength="4" autocomplete="new-password"></label>`;

function viewLogin() {
  const busy = ui.authBusy ? 'disabled' : '';
  const msg = ui.authMsg ? `<div class="cap gym-msg">${esc(ui.authMsg)}</div>` : '';
  const m = me();
  if (!m && !hasUsers()) return `<section class="summary"><div class="title"><h1>Set up logins</h1>
      <p>Done once by the captain. After this, everyone logs in with their Codeforces handle and a password.</p></div></section>${msg}
    <form class="panel gym-form" data-auth="setup">
      <p>The site saves edits to the GitHub repository, so it needs a GitHub token. It is stored in the repository encrypted, and only a team password can unlock it.</p>
      ${tokenSteps()}
      <label>GitHub token<input name="token" type="password" required autocomplete="off" placeholder="github_pat_..."></label>
      <label>Your Codeforces handle<input name="handle" required autocomplete="username" placeholder="${esc(C.members.find((x) => x.admin)?.cf ?? '')}"></label>
      ${pwFields('Your new password')}
      <div class="row"><button class="btn primary" ${busy}>Set up logins</button></div>
    </form>`;
  if (!m) return `<section class="summary"><div class="title"><h1>Log in</h1><p>Log in to add gyms and mark problems.</p></div></section>${msg}
    <form class="panel gym-form" data-auth="login">
      <label>Codeforces handle<input name="handle" required autocomplete="username"></label>
      <label>Password<input name="password" type="password" required autocomplete="current-password"></label>
      <div class="row"><button class="btn primary" ${busy}>Log in</button></div>
      <p class="cap">No login yet? Ask ${esc(C.members.find((x) => x.admin)?.name ?? 'the captain')} to create one for you.</p>
    </form>`;
  const admin = isAdmin() ? `
    <section class="sec"><div class="sec-h"><h2>Team logins</h2><span class="cap">Only you see this part.</span></div>
      <div class="panel"><table class="sheet"><tbody>${C.members.map((x, i) => `<tr><td><span class="swatch" style="background:var(--m${i + 1})"></span> <b>${esc(x.name)}</b> <span class="code">${esc(x.cf)}</span></td>
        <td>${U.users?.[x.id] ? '<span class="verdict ac">Has a login</span>' : '<span class="verdict wa">No login</span>'}</td>
        <td style="text-align:right">${U.users?.[x.id] && x.id !== m.id ? `<button type="button" class="btn danger" data-remove-login="${x.id}" ${busy}>Remove</button>` : ''}</td></tr>`).join('')}</tbody></table></div>
      <form class="panel gym-form" data-auth="member">
        <label class="short">Member<select name="member">${C.members.filter((x) => x.id !== m.id).map((x) => `<option value="${x.id}">${esc(x.name)}</option>`).join('')}</select></label>
        <label>New password for them<input name="password" type="text" required minlength="4" autocomplete="off"></label>
        <div class="row"><button class="btn primary" ${busy}>Create or reset login</button></div>
        <p class="cap">Give the password to them privately. They can change it after logging in.</p>
      </form>
      <form class="panel gym-form" data-auth="token">
        <p><b>Replace the GitHub token</b> when it expires or stops working. Nobody needs a new password.</p>
        ${tokenSteps()}
        <label>New GitHub token<input name="token" type="password" required autocomplete="off" placeholder="github_pat_..."></label>
        <div class="row"><button class="btn" ${busy}>Replace token</button></div>
      </form></section>` : '';
  return `<section class="summary"><div class="title"><h1>${esc(m.name)}</h1><p>Logged in as <span class="mono">${esc(m.cf)}</span> on this device.</p></div>
    <div class="figs"><button type="button" class="btn" data-logout>Log out</button></div></section>${msg}
    <section class="sec"><div class="sec-h"><h2>Change your password</h2></div>
      <form class="panel gym-form" data-auth="password">${pwFields('New password')}<div class="row"><button class="btn primary" ${busy}>Change password</button></div></form></section>
    ${admin}`;
}

// ------------------------------------------------------------------- gyms
// Team gyms live in data/gyms.json in the repository. Editing commits that file
// through the GitHub API with a personal access token kept only in this browser.
// For Codeforces gyms, problems a member solved on their own account count as upsolved.

let G = { gyms: [] };
const letters = (n) => Array.from({ length: n }, (_, i) => String.fromCharCode(65 + i));
const cfGymId = (url) => +((String(url).match(/codeforces\.com\/gym\/(\d+)/) ?? [])[1] ?? 0) || null;
const gymProblemUrl = (g, p) => (cfGymId(g.url) ? `https://codeforces.com/gym/${cfGymId(g.url)}/problem/${p}` : g.url);
const safeUrl = (u) => (/^https?:\/\//i.test(u) ? u : '');

function gymState(g) {
  const gid = cfGymId(g.url);
  const auto = {}; // letter -> [member ids] from Codeforces
  if (gid) for (const m of C.members) {
    for (const s of T.cf.solved[m.cf] ?? []) if (s[1] === gid) (auto[s[2]] ??= []).push(m.id);
  }
  const rows = letters(g.count).map((p) => {
    const e = g.problems?.[p] ?? {};
    const by = [...new Set([...(e.by ?? []), ...(auto[p] ?? [])])];
    const state = e.contest ? 'won' : by.length ? 'up' : 'left';
    return { p, contest: !!e.contest, manual: e.by ?? [], auto: auto[p] ?? [], by, state, tags: e.tags ?? [] };
  });
  const n = (s) => rows.filter((r) => r.state === s).length;
  return { rows, contest: n('won'), up: n('up'), left: n('left') };
}

const TOKEN_DEAD = 'The GitHub token stopped working (it may have expired). The captain can replace it from the account button at the top right.';

async function ghFile(path, empty) {
  const res = await fetch(`https://api.github.com/repos/${C.repo}/contents/${path}?ref=main&t=${Date.now()}`, {
    headers: { Authorization: `Bearer ${getToken()}`, Accept: 'application/vnd.github+json' }, cache: 'no-store',
  });
  if (res.status === 404) return { data: structuredClone(empty), sha: null };
  if (res.status === 401) throw new Error(TOKEN_DEAD);
  if (!res.ok) throw new Error(`GitHub: HTTP ${res.status}`);
  const j = await res.json();
  return { data: JSON.parse(new TextDecoder().decode(b64d(j.content.replace(/\n/g, '')))), sha: j.sha };
}

// Apply one change to the newest copy on GitHub, so two people editing at once don't overwrite each other.
async function ghWrite(path, message, change, empty) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const { data, sha } = await ghFile(path, empty);
    change(data);
    const bytes = new TextEncoder().encode(JSON.stringify(data, null, 1) + '\n');
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    const res = await fetch(`https://api.github.com/repos/${C.repo}/contents/${path}`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${getToken()}`, Accept: 'application/vnd.github+json' },
      body: JSON.stringify({ message: `${me()?.name ?? 'Site'}: ${message}`, content: btoa(bin), branch: 'main', ...(sha ? { sha } : {}) }),
    });
    if (res.status === 409 || res.status === 422) continue; // someone saved first: retry on the new copy
    if (res.status === 401) throw new Error(TOKEN_DEAD);
    if (res.status === 403 || res.status === 404) throw new Error('The GitHub token cannot write to the repository. It needs Contents: Read and write on this repository.');
    if (!res.ok) throw new Error(`GitHub: HTTP ${res.status}`);
    return data;
  }
  throw new Error('Someone else kept saving at the same time. Try again.');
}

async function gymSave(message, change) {
  ui.gymBusy = true; ui.gymMsg = 'Saving...'; render();
  try {
    G = await ghWrite('data/gyms.json', message, change, { gyms: [] });
    ui.gymMsg = 'Saved. Everyone sees it after the site redeploys, in about 2 minutes.';
    return true;
  } catch (e) {
    ui.gymMsg = e.message;
    return false;
  } finally {
    ui.gymBusy = false;
    render();
  }
}

async function gymReload() {
  if (!getToken() || !C.repo) return;
  try { G = (await ghFile('data/gyms.json', { gyms: [] })).data; render(); } catch (e) { ui.gymMsg = e.message; render(); }
}

function gymForm(g) {
  const v = g ?? { name: '', url: '', count: '', date: today() };
  return `<form class="panel gym-form" data-gym-form="${g ? esc(g.id) : 'new'}">
    <label>Name<input name="name" required maxlength="120" value="${esc(v.name)}" placeholder="2023 ICPC Asia Regional"></label>
    <label>Link<input name="url" type="url" required value="${esc(v.url)}" placeholder="https://codeforces.com/gym/104875"></label>
    <label class="short">Problems<input name="count" type="number" min="1" max="26" required value="${esc(v.count)}" placeholder="12"></label>
    <label class="short">Date<input name="date" type="date" required value="${esc(v.date)}"></label>
    <div class="row"><button class="btn primary" ${ui.gymBusy ? 'disabled' : ''}>${g ? 'Save changes' : 'Add gym'}</button>
      <button type="button" class="btn" data-gym-cancel>Cancel</button>
      ${g ? `<span class="spacer"></span><button type="button" class="btn danger" data-gym-delete="${esc(g.id)}">Delete gym</button>` : ''}</div>
    <p class="cap">Problems run from A. Problem letters past the count are dropped when you lower it.</p>
  </form>`;
}

// Topic names suggested when tagging (Codeforces tag names), plus every topic already used.
const TOPICS = ['implementation', 'math', 'greedy', 'dp', 'data structures', 'brute force', 'constructive algorithms', 'graphs',
  'sortings', 'binary search', 'dfs and similar', 'trees', 'strings', 'number theory', 'combinatorics', 'two pointers', 'bitmasks',
  'geometry', 'dsu', 'shortest paths', 'probabilities', 'divide and conquer', 'hashing', 'games', 'interactive', 'matrices',
  'graph matchings', 'flows', 'string suffix structures', 'fft', 'ternary search', 'meet-in-the-middle', 'expression parsing',
  'segment tree', 'prefix sums', 'bfs', 'topological sort', 'lca', 'sqrt decomposition', 'simulation', 'ad hoc'];
const cleanTopic = (t) => String(t).toLowerCase().replace(/\s+/g, ' ').trim().slice(0, 30);
function allTopics() {
  const m = new Map(); // topic -> { n, left, where: [{g, p}] }
  for (const g of G.gyms ?? []) for (const r of gymState(g).rows) for (const t of r.tags) {
    const e = m.get(t) ?? { n: 0, left: 0 };
    e.n++; if (r.state === 'left') e.left++;
    m.set(t, e);
  }
  return [...m.entries()].sort((a, b) => b[1].left - a[1].left || b[1].n - a[1].n || a[0].localeCompare(b[0]));
}

function gymCard(g, edit) {
  const s = gymState(g);
  const sel = ui.gymSel?.id === g.id ? ui.gymSel.p : null;
  const idx = (id) => C.members.findIndex((m) => m.id === id);
  const tiles = s.rows.map((r) => {
    const dots = r.state === 'up' ? `<span class="dots">${r.by.map((id) => `<i style="background:var(--m${idx(id) + 1})" title="${esc(C.members[idx(id)]?.name)}"></i>`).join('')}</span>` : '';
    const label = r.state === 'won' ? 'contest' : r.state === 'up' ? 'upsolved' : 'to do';
    const tip = r.state === 'up' ? `Upsolved by ${listJoin(r.by.map((id) => C.members[idx(id)]?.name))}` : r.state === 'won' ? 'Solved in the contest' : 'Not solved yet';
    const inner = `<b>${r.p}</b><span class="st">${label}</span>${dots}${r.tags.length ? `<span class="ptags">${r.tags.map(esc).join(', ')}</span>` : ''}`;
    const fullTip = esc(tip + (r.tags.length ? `. Topics: ${r.tags.join(', ')}` : ''));
    const dim = ui.gymTopic && !r.tags.includes(ui.gymTopic) ? ' dim' : '';
    return edit
      ? `<button type="button" class="ptile ${r.state}${dim} ${sel === r.p ? 'sel' : ''}" data-gym-p="${esc(g.id)}|${r.p}" title="${fullTip}">${inner}</button>`
      : `<a class="ptile ${r.state}${dim}" href="${esc(safeUrl(gymProblemUrl(g, r.p)))}" target="_blank" rel="noopener" title="${fullTip}">${inner}</a>`;
  }).join('');
  let editor = '';
  if (edit && sel) {
    const r = s.rows.find((x) => x.p === sel);
    editor = `<div class="peditor"><b>Problem ${r.p}</b>
      <button type="button" class="chip ${r.contest ? 'on' : ''}" data-gym-toggle="${esc(g.id)}|${r.p}|contest" ${ui.gymBusy ? 'disabled' : ''}>Solved in contest</button>
      <span class="cap">Upsolved by</span>
      ${C.members.map((m, i) => {
        const auto = r.auto.includes(m.id), on = auto || r.manual.includes(m.id);
        return `<button type="button" class="chip ${on ? 'on' : ''}" style="--mc:var(--m${i + 1})" data-gym-toggle="${esc(g.id)}|${r.p}|${m.id}" ${auto || ui.gymBusy ? 'disabled' : ''} ${auto ? 'title="Accepted on Codeforces"' : ''}><span class="swatch" style="background:var(--m${i + 1})"></span>${esc(m.name)}${auto ? ' (Codeforces)' : ''}</button>`;
      }).join('')}
      <span class="spacer"></span><button type="button" class="btn" data-gym-p="${esc(g.id)}|${r.p}">Close</button>
      <div class="ptopics"><span class="cap">Topics</span>
        ${r.tags.map((t) => `<span class="chip on">${esc(t)}<button type="button" class="x" data-gym-untag="${esc(g.id)}|${r.p}|${esc(t)}" title="Remove ${esc(t)}" aria-label="Remove ${esc(t)}" ${ui.gymBusy ? 'disabled' : ''}>&times;</button></span>`).join('')}
        <form class="tagform" data-gym-tags="${esc(g.id)}|${r.p}"><input name="tag" list="topic-list" placeholder="dp, greedy" maxlength="120" autocomplete="off"><button class="btn" ${ui.gymBusy ? 'disabled' : ''}>Add</button></form>
      </div></div>
      <datalist id="topic-list">${[...new Set([...allTopics().map(([t]) => t), ...TOPICS])].map((t) => `<option value="${esc(t)}">`).join('')}</datalist>`;
  }
  return `<div class="panel gym">
    <div class="gym-h"><a class="gname" href="${esc(safeUrl(g.url))}" target="_blank" rel="noopener">${esc(g.name)}</a>
      <span class="cap mono">${esc(niceDay(g.date))}</span><span class="spacer"></span>
      ${s.left ? `<span class="verdict wa">${s.left} left to upsolve</span>` : '<span class="verdict ac">All done</span>'}
      ${edit ? `<button type="button" class="btn" data-gym-edit="${esc(g.id)}">Edit</button>` : ''}</div>
    <div class="cap mono">${s.contest} in contest · ${s.up} upsolved · ${s.left} left · ${g.count} problems</div>
    ${ui.gymForm === g.id ? gymForm(g) : `<div class="ptiles">${tiles}</div>${editor}`}
  </div>`;
}

function viewGyms() {
  const edit = !!me();
  const gyms = [...(G.gyms ?? [])].sort((a, b) => (b.date || '').localeCompare(a.date || '') || b.id.localeCompare(a.id));
  const left = gyms.reduce((a, g) => a + gymState(g).left, 0);
  return `<section class="summary">
    <div class="title"><h1>Gyms</h1><p>Team contests we did. Every problem not solved in the contest has to be upsolved by at least one of us.</p></div>
    <div class="figs"><div class="fig"><b>${gyms.length}</b><span>gyms</span></div><div class="fig"><b>${left}</b><span>problems left to upsolve</span></div></div>
  </section>
  <div class="sec-h">${edit
    ? `<button type="button" class="btn primary" data-gym-add ${ui.gymForm === 'new' ? 'disabled' : ''}>Add gym</button><span class="cap">Click a problem to mark it.</span><span class="spacer"></span><span class="cap">Logged in as <a href="#/login">${esc(me().name)}</a></span>`
    : `<a class="btn" href="#/login">Log in to edit</a><span class="cap">Anyone can view. Log in with your Codeforces handle to add gyms and mark problems.</span>`}</div>
  ${ui.gymMsg ? `<div class="cap gym-msg">${esc(ui.gymMsg)}</div>` : ''}
  ${ui.gymForm === 'new' ? gymForm(null) : ''}
  ${(() => {
    const tp = allTopics();
    if (!tp.length) return '';
    return `<section class="sec"><div class="sec-h"><h2>Topics</h2><span class="cap">Problems per topic across all gyms, most left to upsolve first. Click one to highlight its problems.</span></div>
      <div class="topics">${tp.map(([t, v]) => `<button type="button" class="chip ${ui.gymTopic === t ? 'sel' : ''} ${v.left ? 'has-left' : ''}" data-gym-topic="${esc(t)}">${esc(t)} <span class="mono">${v.n}</span>${v.left ? ` <span class="left mono">${v.left} left</span>` : ''}</button>`).join('')}</div></section>`;
  })()}
  <div class="gyms">${gyms.map((g) => gymCard(g, edit)).join('') || '<div class="panel empty">No gyms yet.</div>'}</div>
  <p class="cap">Green: solved in the contest. Dots: who upsolved it. Red: still to do. For Codeforces gyms, a problem accepted on any of our accounts is marked as upsolved automatically.</p>`;
}

function gymEditProblem(d, id, p, edit) {
  const g = (d.gyms ?? []).find((x) => x.id === id);
  if (!g) throw new Error('That gym was deleted by someone else.');
  const e2 = ((g.problems ??= {})[p] ??= {});
  edit(e2);
  if (!e2.contest) delete e2.contest;
  if (!e2.by?.length) delete e2.by;
  if (!e2.tags?.length) delete e2.tags;
  if (!Object.keys(e2).length) delete g.problems[p];
}

async function gymClick(e) {
  const t = (sel) => e.target.closest(sel);
  let el;
  if (t('[data-gym-add]')) { ui.gymForm = 'new'; ui.gymSel = null; render(); $('[data-gym-form] input')?.focus(); return true; }
  if (t('[data-gym-cancel]')) { ui.gymForm = null; render(); return true; }
  if ((el = t('[data-gym-edit]'))) { ui.gymForm = el.dataset.gymEdit; ui.gymSel = null; render(); return true; }
  if ((el = t('[data-gym-delete]'))) {
    const id = el.dataset.gymDelete, g = G.gyms.find((x) => x.id === id);
    if (!confirm(`Delete the gym "${g?.name}"? This cannot be undone from the site.`)) return true;
    if (await gymSave(`delete ${g?.name}`, (d) => { d.gyms = (d.gyms ?? []).filter((x) => x.id !== id); })) ui.gymForm = null;
    render();
    return true;
  }
  if ((el = t('[data-gym-p]'))) {
    const [id, p] = el.dataset.gymP.split('|');
    ui.gymSel = ui.gymSel?.id === id && ui.gymSel.p === p ? null : { id, p };
    render();
    return true;
  }
  if ((el = t('[data-gym-topic]'))) { ui.gymTopic = ui.gymTopic === el.dataset.gymTopic ? null : el.dataset.gymTopic; render(); return true; }
  if ((el = t('[data-gym-untag]'))) {
    const [id, p, tag] = el.dataset.gymUntag.split('|');
    await gymSave(`${G.gyms.find((x) => x.id === id)?.name} ${p}: remove topic ${tag}`, (d) => gymEditProblem(d, id, p, (e2) => { e2.tags = (e2.tags ?? []).filter((x) => x !== tag); }));
    return true;
  }
  if ((el = t('[data-gym-toggle]'))) {
    const [id, p, what] = el.dataset.gymToggle.split('|');
    const name = G.gyms.find((x) => x.id === id)?.name;
    await gymSave(`${name} ${p}`, (d) => gymEditProblem(d, id, p, (e2) => {
      if (what === 'contest') e2.contest = !e2.contest;
      else { const by = new Set(e2.by ?? []); by.has(what) ? by.delete(what) : by.add(what); e2.by = [...by]; }
    }));
    return true;
  }
  return false;
}

async function gymSubmit(e) {
  const f = e.target;
  if (await authSubmit(e)) return;
  if (f.matches('[data-gym-tags]')) {
    e.preventDefault();
    const [id, p] = f.dataset.gymTags.split('|');
    const add = f.tag.value.split(',').map(cleanTopic).filter(Boolean);
    if (!add.length) return;
    f.tag.value = '';
    await gymSave(`${G.gyms.find((x) => x.id === id)?.name} ${p}: topics ${add.join(', ')}`, (d) => gymEditProblem(d, id, p, (e2) => {
      e2.tags = [...new Set([...(e2.tags ?? []), ...add])].slice(0, 10);
    }));
    return;
  }
  if (!f.matches('[data-gym-form]')) return;
  e.preventDefault();
  const id = f.dataset.gymForm;
  const v = { name: f.name.value.trim(), url: f.url.value.trim(), count: Math.max(1, Math.min(26, +f.count.value || 1)), date: f.date.value };
  if (!safeUrl(v.url)) { ui.gymMsg = 'The link must start with http:// or https://'; render(); return; }
  const ok = await gymSave(id === 'new' ? `add ${v.name}` : `edit ${v.name}`, (d) => {
    d.gyms ??= [];
    if (id === 'new') { d.gyms.push({ id: Date.now().toString(36), ...v, problems: {} }); return; }
    const g = d.gyms.find((x) => x.id === id);
    if (!g) throw new Error('That gym was deleted by someone else.');
    Object.assign(g, v);
    for (const p of Object.keys(g.problems ?? {})) if (p.charCodeAt(0) - 65 >= v.count) delete g.problems[p];
  });
  if (ok) ui.gymForm = null;
  render();
}

// ------------------------------------------------------------------ router

function renderTabs() {
  const r = location.hash || '#/';
  const tabs = [['#/', 'Arena'], ...C.members.map((m, i) => [`#/m/${m.id}`, `<span class="swatch" style="background:var(--m${i + 1})"></span>${esc(m.name)}`]), ['#/gyms', 'Gyms'], ['#/rules', 'Rules']];
  $('#tabs').innerHTML = tabs.map(([h, l], i) => {
    const m = i >= 1 && i <= C.members.length ? ` style="--mc:var(--m${i});--mi:var(--m${i}-ink)" data-member` : '';
    return `<a href="${h}" class="${r === h ? 'on' : ''}"${m}>${l}</a>`;
  }).join('');
}

function render() {
  STATS = teamStats();
  const r = location.hash || '#/';
  const y = scrollY;
  let html;
  if (r.startsWith('#/m/')) html = viewMember(STATS, r.slice(4));
  else if (r === '#/rules') html = viewRules(STATS);
  else if (r === '#/gyms') html = viewGyms();
  else if (r === '#/login') html = viewLogin();
  else html = viewArena(STATS);
  // Keep what was typed in a form when the page re-renders (the live refresh runs every 5 minutes).
  const inputKey = (i) => { const d = i.closest('form').dataset; return `${d.gymForm ?? d.auth ?? d.gymTags}:${i.name}`; };
  const kept = new Map([...document.querySelectorAll('#app form input')].map((i) => [inputKey(i), i.value]));
  const focus = document.activeElement?.closest?.('#app form') ? inputKey(document.activeElement) : null;
  $('#app').innerHTML = html;
  for (const i of document.querySelectorAll('#app form input')) {
    const k = inputKey(i);
    if (kept.has(k)) i.value = kept.get(k);
    if (k === focus) i.focus();
  }
  scrollTo(0, y);
  renderTabs();
  renderSync();
  const acc = $('#account');
  if (acc) { const m = me(); acc.textContent = m ? m.name : 'Log in'; acc.classList.toggle('on', r === '#/login'); }
}

document.addEventListener('submit', gymSubmit);
document.addEventListener('click', async (e) => {
  if (e.target.closest('[data-logout],[data-remove-login]')) { await authClick(e); return; }
  if (e.target.closest('[data-gym-add],[data-gym-cancel],[data-gym-edit],[data-gym-delete],[data-gym-p],[data-gym-toggle],[data-gym-topic],[data-gym-untag]')) { await gymClick(e); return; }
  if (e.target.closest('[data-toggle-solved]')) {
    ui.showSolved = !ui.showSolved;
    render();
    return;
  }
  const sh = e.target.closest('[data-sheet]');
  if (sh) {
    const id = (location.hash.match(/#\/m\/(\w+)/) ?? [])[1];
    ui.sheet[id] = +sh.dataset.sheet;
    render();
    if (sh.classList.contains('lvl-name')) $('#sheet')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
});
addEventListener('hashchange', () => { hideTip(); render(); scrollTo(0, 0); });

$('#refresh').addEventListener('click', liveRefresh);
// ------------------------------------------------------------------- boot

async function load(path) {
  const res = await fetch(`${path}?t=${Date.now()}`, { cache: 'no-store' });
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  return res.json();
}

try {
  [C, T, S, G, U] = await Promise.all([load('data/config.json'), load('data/team.json'), load('data/sheets.json'), load('data/gyms.json').catch(() => ({ gyms: [] })), load('data/users.json').catch(() => ({ users: {} }))]);
  initTime();
  indexCp31();
  $('#team-name').textContent = C.teamName;
  render();
  gymReload();
  liveRefresh();
  setInterval(() => { if (!document.hidden) liveRefresh(); }, 5 * 60 * 1000);
  setInterval(() => { if (!document.hidden && !ui.liveBusy) renderSync(); }, 30 * 1000);
} catch (e) {
  $('#app').innerHTML = `<div class="panel empty"><b>The data did not load.</b><br><span class="small">${esc(e.message)}</span><br><span class="small muted">Open the site through a web server (GitHub Pages, or <code>npx serve</code> locally), not as a file.</span></div>`;
}
