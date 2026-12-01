// Fetches everything the site shows and writes data/team.json.
// Runs in GitHub Actions on a schedule (see .github/workflows/update.yml);
// can also be run locally:  node scripts/update.mjs
//
// Sources: Codeforces API, LeetCode GraphQL, atcoder.jp + AtCoder Problems
// (kenkoooo), vjudge group standings, CSES (only with CSES_NICK / CSES_PASS
// secrets). Each source fails independently: on error the previous data is
// kept and the error is listed in team.json so the site can show it.
import { readFile, writeFile } from 'node:fs/promises';

const ROOT = new URL('../', import.meta.url);
const config = JSON.parse(await readFile(new URL('data/config.json', ROOT), 'utf8'));
const prev = await readFile(new URL('data/team.json', ROOT), 'utf8')
  .then(JSON.parse)
  .catch(() => ({}));

const errors = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const UA = { 'User-Agent': 'Mozilla/5.0 (team-trainer)' };

async function get(url, opts = {}) {
  const res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(40000), ...opts });
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${new URL(url).host}`);
  return res;
}

async function attempt(label, fn, fallback) {
  try {
    return await fn();
  } catch (e) {
    errors.push(`${label}: ${e.message ?? e}`);
    console.error(`[${label}]`, e);
    return fallback;
  }
}

// ------------------------------------------------------------------ Codeforces

let lastCf = 0;
async function cf(method, params = {}) {
  const url = new URL(`https://codeforces.com/api/${method}`);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  for (let i = 0; ; i++) {
    const wait = lastCf + 2100 - Date.now(); // ~1 request / 2 s
    if (wait > 0) await sleep(wait);
    lastCf = Date.now();
    const res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(60000) });
    const body = await res.json().catch(() => null);
    if (body?.status === 'OK') return body.result;
    const msg = body?.comment ?? `HTTP ${res.status}`;
    if (i < 3 && (res.status >= 500 || /limit/i.test(msg))) {
      await sleep(4000 * (i + 1));
      continue;
    }
    throw new Error(msg);
  }
}

async function codeforces() {
  const handles = config.members.map((m) => m.cf);
  const out = { users: {}, solved: {}, rating: {}, upcoming: prev.cf?.upcoming ?? [] };
  const info = await attempt('Codeforces user.info', () => cf('user.info', { handles: handles.join(';') }), null);
  for (const h of handles) {
    const u = info?.find((x) => x.handle.toLowerCase() === h.toLowerCase());
    out.users[h] = u
      ? { rating: u.rating ?? null, maxRating: u.maxRating ?? null, rank: u.rank ?? 'unrated', maxRank: u.maxRank ?? null, avatar: u.titlePhoto ?? u.avatar ?? null }
      : prev.cf?.users?.[h] ?? null;

    const subs = await attempt(`Codeforces submissions of ${h}`, () => cf('user.status', { handle: h }), null);
    if (subs) {
      const first = new Map();
      for (const s of subs) {
        if (s.verdict !== 'OK') continue;
        const p = s.problem;
        const key = `${p.contestId ?? 'ps'}-${p.index}`;
        const old = first.get(key);
        if (!old || s.creationTimeSeconds < old[0]) {
          first.set(key, [s.creationTimeSeconds, p.contestId ?? null, p.index, p.rating ?? null, p.name]);
        }
      }
      out.solved[h] = [...first.values()].sort((a, b) => a[0] - b[0]);
    } else {
      out.solved[h] = prev.cf?.solved?.[h] ?? [];
    }

    const rating = await attempt(`Codeforces rating of ${h}`, () => cf('user.rating', { handle: h }), null);
    out.rating[h] = rating
      ? rating.map((r) => [r.ratingUpdateTimeSeconds, r.contestId, r.contestName, r.rank, r.oldRating, r.newRating])
      : prev.cf?.rating?.[h] ?? [];
  }

  const contests = await attempt('Codeforces contests', () => cf('contest.list', { gym: 'false' }), null);
  if (contests) {
    out.upcoming = contests
      .filter((c) => c.phase === 'BEFORE')
      .sort((a, b) => a.startTimeSeconds - b.startTimeSeconds)
      .slice(0, 12)
      .map((c) => ({ id: c.id, name: c.name, start: c.startTimeSeconds, duration: c.durationSeconds }));
  }
  return out;
}

// -------------------------------------------------------------------- LeetCode

async function lcQuery(query, variables = {}) {
  const res = await get('https://leetcode.com/graphql', {
    method: 'POST',
    headers: { ...UA, 'Content-Type': 'application/json', Referer: 'https://leetcode.com' },
    body: JSON.stringify({ query, variables }),
  });
  const body = await res.json();
  if (body.errors?.length) throw new Error(body.errors[0].message);
  return body.data;
}

const DP = 'Dynamic Programming';

async function leetcode(user, old = {}) {
  const now = new Date();
  const months = [
    [now.getUTCFullYear(), now.getUTCMonth() + 1],
    now.getUTCMonth() === 0 ? [now.getUTCFullYear() - 1, 12] : [now.getUTCFullYear(), now.getUTCMonth()],
  ];
  const d = await lcQuery(
    `query($u: String!, $y1: Int!, $m1: Int!, $y2: Int!, $m2: Int!) {
      matchedUser(username: $u) { submitStats { acSubmissionNum { difficulty count } } }
      recentAcSubmissionList(username: $u, limit: 20) { id title titleSlug timestamp }
      a: dailyCodingChallengeV2(year: $y1, month: $m1) { challenges { date question { titleSlug title topicTags { name } } } }
      b: dailyCodingChallengeV2(year: $y2, month: $m2) { challenges { date question { titleSlug title topicTags { name } } } }
    }`,
    { u: user, y1: months[0][0], m1: months[0][1], y2: months[1][0], m2: months[1][1] },
  );
  if (!d.matchedUser) throw new Error(`LeetCode user "${user}" not found`);

  const stats = Object.fromEntries(d.matchedUser.submitStats.acSubmissionNum.map((x) => [x.difficulty, x.count]));
  const accepted = new Map((old.accepted ?? []).map((a) => [a[3], a]));
  for (const a of d.recentAcSubmissionList ?? []) {
    if (!accepted.has(a.id)) accepted.set(a.id, [Number(a.timestamp), a.titleSlug, a.title, a.id]);
  }

  const dailies = { ...(old.dailies ?? {}) };
  const isDp = { ...(old.isDp ?? {}) };
  for (const c of [...(d.a?.challenges ?? []), ...(d.b?.challenges ?? [])]) {
    const dp = c.question.topicTags.some((t) => t.name === DP);
    dailies[c.date] = [c.question.titleSlug, c.question.title, dp ? 1 : 0];
    isDp[c.question.titleSlug] = dp ? 1 : 0;
  }
  // Keep ~4 months of dailies.
  const cutoff = new Date(Date.now() - 120 * 864e5).toISOString().slice(0, 10);
  for (const k of Object.keys(dailies)) if (k < cutoff) delete dailies[k];

  // Topic tags of accepted problems we haven't classified yet (aliased batch query).
  const unknown = [...new Set([...accepted.values()].map((a) => a[1]))].filter((s) => !(s in isDp));
  for (let i = 0; i < unknown.length; i += 15) {
    const batch = unknown.slice(i, i + 15);
    const vars = Object.fromEntries(batch.map((s, j) => [`s${j}`, s]));
    const q = `query(${batch.map((_, j) => `$s${j}: String!`).join(', ')}) { ${batch
      .map((_, j) => `q${j}: question(titleSlug: $s${j}) { topicTags { name } }`)
      .join(' ')} }`;
    const t = await lcQuery(q, vars);
    batch.forEach((s, j) => {
      isDp[s] = (t[`q${j}`]?.topicTags ?? []).some((x) => x.name === DP) ? 1 : 0;
    });
  }

  return {
    user,
    stats,
    accepted: [...accepted.values()].sort((a, b) => a[0] - b[0]),
    dailies,
    isDp,
  };
}

// --------------------------------------------------------------------- AtCoder

const unescape = (s) =>
  s.replaceAll('&amp;', '&').replaceAll('&#39;', "'").replaceAll('&quot;', '"').replaceAll('&lt;', '<').replaceAll('&gt;', '>').trim();

function parseAcUpcoming(html) {
  const i = html.indexOf('id="contest-table-upcoming"');
  if (i < 0) return [];
  const table = html.slice(i, html.indexOf('</table>', i));
  const out = [];
  for (const [, row] of table.matchAll(/<tr>(.*?)<\/tr>/gs)) {
    const t = row.match(/<time class='fixtime[^']*'>([^<]+)<\/time>/);
    const l = row.match(/<a href="\/contests\/([^"/]+)">([^<]+)<\/a>/);
    const d = row.match(/<td class="text-center">(\d+):(\d\d)<\/td>/);
    if (!t || !l || !d) continue;
    out.push({
      id: l[1],
      name: unescape(l[2]),
      start: Math.floor(Date.parse(t[1].trim().replace(' ', 'T').replace(/([+-]\d\d)(\d\d)$/, '$1:$2')) / 1000),
      duration: Number(d[1]) * 3600 + Number(d[2]) * 60,
    });
  }
  return out.sort((a, b) => a.start - b.start);
}

function parseAcTasks(html) {
  const re = /<a href="\/contests\/[^/]+\/tasks\/([^"]+)">([^<]+)<\/a><\/td>\s*<td><a href="[^"]+">([^<]+)<\/a>/g;
  return [...html.matchAll(re)].map((m) => [m[1], unescape(m[2]), unescape(m[3])]);
}

async function atcoder({ user, skip = [], since = null }, old = {}) {
  const history = (await (await get(`https://atcoder.jp/users/${user}/history/json`)).json()).map((h) => ({
    id: h.ContestScreenName.split('.')[0],
    name: h.ContestNameEn || h.ContestName,
    start: Math.floor(Date.parse(h.StartTime) / 1000),
    end: Math.floor(Date.parse(h.EndTime) / 1000),
    rated: !!h.IsRated,
    newRating: h.NewRating,
    perf: h.Performance,
    place: h.Place,
  }));

  // Accepted submissions (AtCoder Problems), fetched incrementally.
  const subs = new Map((old.subs ?? []).map((s) => [s[3], s]));
  let from = old.subsFrom ?? 0;
  for (let page = 0; page < 40; page++) {
    const list = await (
      await get(`https://kenkoooo.com/atcoder/atcoder-api/v3/user/submissions?user=${user}&from_second=${from}`, {
        headers: { ...UA, 'Accept-Encoding': 'gzip' },
      })
    ).json();
    for (const s of list) if (s.result === 'AC') subs.set(s.id, [s.epoch_second, s.problem_id, s.contest_id, s.id]);
    if (list.length) from = Math.max(...list.map((s) => s.epoch_second)) + 1;
    if (list.length < 500) break;
    await sleep(1000);
  }

  // Problem lists of the last 30 participated contests (never change once known).
  const tasks = { ...(old.tasks ?? {}) };
  for (const h of history.slice(-30)) {
    if (tasks[h.id]?.length) continue;
    try {
      tasks[h.id] = parseAcTasks(await (await get(`https://atcoder.jp/contests/${h.id}/tasks?lang=en`)).text());
    } catch {}
    await sleep(400);
  }

  const acs = [...subs.values()];
  const now = Date.now() / 1000;
  // Contests before `since` (config) are ignored for upsolving.
  const sinceTs = since ? Date.parse(`${since}T00:00:00Z`) / 1000 : 0;
  const upsolves = history
    .filter((h) => h.end >= sinceTs)
    .slice()
    .reverse()
    .map((h) => {
      const list = tasks[h.id] ?? [];
      const base = { id: h.id, name: h.name, end: h.end, total: list.length };
      if (skip.includes(h.id)) return { ...base, state: 'skipped' };
      if (!list.length) return { ...base, state: 'unknown' };
      const ids = new Set(list.map((t) => t[0]));
      const mine = acs.filter((s) => ids.has(s[1]));
      const during = new Set(mine.filter((s) => s[0] >= h.start && s[0] <= h.end).map((s) => s[1]));
      if (!mine.length && now - h.end < 86400) return { ...base, state: 'waiting' };
      const target = list.find((t) => !during.has(t[0]));
      if (!target) return { ...base, state: 'allSolved', solvedInContest: during.size };
      const up = mine.filter((s) => s[1] === target[0]).map((s) => s[0]);
      return {
        ...base,
        state: up.length ? 'done' : 'pending',
        solvedInContest: during.size,
        target: { id: target[0], index: target[1], name: target[2] },
        upsolvedAt: up.length ? Math.min(...up) : null,
      };
    });

  const upcoming = await attempt('AtCoder upcoming contests', async () =>
    parseAcUpcoming(await (await get('https://atcoder.jp/contests/?lang=en')).text()),
  old.upcoming ?? []);

  const rated = history.filter((h) => h.rated);
  return {
    user,
    rating: rated.at(-1)?.newRating ?? null,
    maxRating: rated.length ? Math.max(...rated.map((h) => h.newRating)) : null,
    contests: history.length,
    upsolves,
    upcoming,
    subs: acs.sort((a, b) => a[0] - b[0]),
    subsFrom: from,
    tasks,
  };
}

// --------------------------------------------------------------- CP4 (vjudge)

async function cp4({ user, group }, old = {}) {
  const html = await (await get(`https://vjudge.net/group/${group}`)).text();
  const m = html.match(/name="dataJson">(.*?)<\/textarea>/s);
  if (!m) throw new Error('vjudge group data not found');
  const j = JSON.parse(
    m[1].replaceAll('&quot;', '"').replaceAll('&#34;', '"').replaceAll('&#39;', "'").replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&'),
  );
  const prevSheets = new Map((old.sheets ?? []).map((s) => [s.id, s]));
  const sheets = j.contests
    .map((c) => ({ id: c[0], title: c[1], begin: Math.floor(c[3] / 1000), end: Math.floor(c[4] / 1000), count: c[7] }))
    .sort((a, b) => a.id - b.id);

  const now = Date.now() / 1000;
  for (const s of sheets) {
    const p = prevSheets.get(s.id);
    s.solves = { ...(p?.solves ?? {}) };
    s.final = p?.final ?? false;
    const complete = s.count > 0 && Object.keys(s.solves).length >= s.count;
    if (complete || (s.final && now > s.end)) continue;
    try {
      const r = await (await get(`https://vjudge.net/contest/rank/single/${s.id}`)).json();
      const me = Object.entries(r.participants ?? {}).find(([, v]) => v?.[0]?.toLowerCase() === user.toLowerCase() || v?.name?.toLowerCase?.() === user.toLowerCase());
      if (me) {
        const pid = Number(me[0]);
        for (const sub of r.submissions ?? []) {
          if (sub[0] !== pid || sub[2] !== 1) continue;
          const at = Math.floor(r.begin / 1000) + Math.floor(sub[3]);
          if (!s.solves[sub[1]] || at < s.solves[sub[1]]) s.solves[sub[1]] = at;
        }
      }
      if (now > s.end) s.final = true;
    } catch (e) {
      errors.push(`vjudge sheet ${s.id}: ${e.message}`);
    }
    await sleep(300);
  }
  return { user, group, sheets };
}

// ------------------------------------------------------------------------ CSES

async function cses({ weeklyGoal }, old = {}) {
  const nick = process.env.CSES_NICK;
  const pass = process.env.CSES_PASS;
  if (!nick || !pass) return { configured: false, weeklyGoal };

  const base = 'https://cses.fi';
  const session = (res) => res.headers.get('set-cookie')?.match(/PHPSESSID=([^;,\s]+)/)?.[1];
  const page = await get(`${base}/login`);
  let cookie = session(page);
  const csrf = (await page.text()).match(/name="csrf_token" value="([^"]+)"/)?.[1];
  if (!cookie || !csrf) throw new Error('CSES login page changed');
  const login = await fetch(`${base}/login`, {
    method: 'POST',
    redirect: 'manual',
    headers: { ...UA, Cookie: `PHPSESSID=${cookie}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ csrf_token: csrf, nick, pass }),
  });
  cookie = session(login) ?? cookie;
  const auth = { headers: { ...UA, Cookie: `PHPSESSID=${cookie}` } };

  const html = await (await get(`${base}/problemset/`, auth)).text();
  if (html.includes('href="/login"')) throw new Error('CSES login failed (check CSES_NICK / CSES_PASS)');
  const re = /<li class="task"><a href="\/problemset\/task\/(\d+)\/?">(.*?)<\/a>\s*<span class="detail">[^<]*<\/span>\s*<span class="task-score icon\s*([a-z ]*)"/gs;
  const tasks = [...html.matchAll(re)].map((m) => ({ id: m[1], name: unescape(m[2]), solved: m[3].includes('full') }));

  const solved = { ...(old.solved ?? {}) };
  const parseTime = (s) => {
    // CSES shows Finnish local time; Helsinki is UTC+2 (winter) / UTC+3 (summer).
    const [d, t] = s.split(' ');
    const guess = Date.parse(`${d}T${t}+02:00`);
    const month = Number(d.slice(5, 7));
    return Math.floor((month >= 4 && month <= 10 ? guess - 3600e3 : guess) / 1000);
  };
  const firstRun = !old.solved;
  for (const t of tasks) {
    if (!t.solved || t.id in solved) continue;
    let at = null;
    if (!firstRun || Object.keys(solved).length < 400) {
      try {
        const p = await (await get(`${base}/problemset/task/${t.id}`, auth)).text();
        const side = p.slice(p.indexOf('Your submissions'));
        const times = side
          .slice(0, side.indexOf('</ul>'))
          .split(/(?=<a [^>]*href="\/problemset\/result\/)/)
          .filter((c) => c.includes('/problemset/result/') && c.includes('full'))
          .map((c) => c.match(/\d{4}-\d\d-\d\d \d\d:\d\d:\d\d/)?.[0])
          .filter(Boolean)
          .map(parseTime);
        if (times.length) at = Math.min(...times);
      } catch {}
      await sleep(250);
    }
    solved[t.id] = at ?? Math.floor(Date.now() / 1000);
  }
  return { configured: true, weeklyGoal, total: tasks.length, solved };
}

// ------------------------------------------------------------------------ main

const team = {
  updatedAt: Math.floor(Date.now() / 1000),
  errors,
  cf: await codeforces(),
  quests: {},
};

for (const m of config.members) {
  const q = m.quests;
  if (!q) continue;
  const old = prev.quests?.[m.id] ?? {};
  const mine = {};
  if (q.leetcode) mine.leetcode = await attempt('LeetCode', () => leetcode(q.leetcode.user, old.leetcode), old.leetcode ?? null);
  if (q.atcoder) mine.atcoder = await attempt('AtCoder', () => atcoder(q.atcoder, old.atcoder), old.atcoder ?? null);
  if (q.cp4) mine.cp4 = await attempt('CP4 / vjudge', () => cp4(q.cp4, old.cp4), old.cp4 ?? null);
  if (q.cses) mine.cses = await attempt('CSES', () => cses(q.cses, old.cses), old.cses ?? null);
  team.quests[m.id] = mine;
}

// Compact JSON: arrays of plain values stay on one line, so git diffs stay small.
function compact(v, indent = '') {
  if (Array.isArray(v)) {
    if (v.every((x) => x === null || typeof x !== 'object')) return JSON.stringify(v);
    const inner = indent + ' ';
    return `[\n${v.map((x) => inner + compact(x, inner)).join(',\n')}\n${indent}]`;
  }
  if (v && typeof v === 'object') {
    const inner = indent + ' ';
    const entries = Object.entries(v).filter(([, x]) => x !== undefined);
    if (!entries.length) return '{}';
    return `{\n${entries.map(([k, x]) => `${inner}${JSON.stringify(k)}: ${compact(x, inner)}`).join(',\n')}\n${indent}}`;
  }
  return JSON.stringify(v);
}

await writeFile(new URL('data/team.json', ROOT), compact(team) + '\n');
console.log(`wrote data/team.json (${errors.length} error(s))`);
for (const e of errors) console.log(' -', e);
