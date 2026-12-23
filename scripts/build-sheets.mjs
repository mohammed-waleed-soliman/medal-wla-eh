// Builds data/sheets.json: for every rating 800..1900 the CP-31 problems
// plus two ordered pools of extra Codeforces problems of that rating:
//   pool    - recent contests first, then most solved
//   popular - most solved first, the order of codeforces.com/problemset?order=BY_SOLVED_DESC
// A member's plan picks one with "order": "popular" (default: pool).
// The site turns these into each member's sheet (CP-31 first, then problems
// the member already solved at that rating, then the pool until the target).
//
// Run: node scripts/build-sheets.mjs   (re-run any time to refresh the pool)
import { readFile, writeFile } from 'node:fs/promises';

const ROOT = new URL('../', import.meta.url);
const POOL_SIZE = 260; // per rating; more than any target so off-sheet solves never run it dry
const MODERN_FROM = 1300; // contests from ~2020 on are preferred

const cp31 = JSON.parse(await readFile(new URL('scripts/cp31.json', ROOT), 'utf8'));

async function cf(method) {
  for (let i = 0; i < 4; i++) {
    const res = await fetch(`https://codeforces.com/api/${method}`);
    const body = await res.json().catch(() => null);
    if (body?.status === 'OK') return body.result;
    await new Promise((r) => setTimeout(r, 3000 * (i + 1)));
  }
  throw new Error(`Codeforces ${method} failed`);
}

const { problems, problemStatistics } = await cf('problemset.problems');
const solvedCount = new Map(
  problemStatistics.map((s) => [`${s.contestId}-${s.index}`, s.solvedCount]),
);
const key = (p) => `${p.contestId}-${p.index}`;
const byKey = new Map(problems.map((p) => [key(p), p]));

const out = { generatedAt: new Date().toISOString(), ratings: {} };
for (const [ratingStr, keys] of Object.entries(cp31)) {
  const rating = Number(ratingStr);
  // Names of CP-31 problems (and their Div.1/Div.2 twins) are excluded from the pool.
  const taken = new Map(); // name -> [contestIds]
  const mark = (name, cid) => taken.set(name, [...(taken.get(name) ?? []), cid]);

  const sheet = keys.map((k) => {
    const p = byKey.get(k);
    if (p) mark(p.name, p.contestId);
    return [k, p?.name ?? k];
  });

  const candidates = problems
    .filter(
      (p) =>
        p.rating === rating &&
        p.contestId < 100000 &&
        !(p.tags ?? []).includes('*special') &&
        !keys.includes(key(p)),
    )
    .map((p) => ({ p, solved: solvedCount.get(key(p)) ?? 0, modern: p.contestId >= MODERN_FROM }));

  const pick = (sorted) => {
    const seen = new Map(taken);
    const twin = (p) => (seen.get(p.name) ?? []).some((c) => Math.abs(c - p.contestId) <= 1);
    const list = [];
    for (const { p, solved } of sorted) {
      if (list.length >= POOL_SIZE) break;
      if (twin(p)) continue;
      seen.set(p.name, [...(seen.get(p.name) ?? []), p.contestId]);
      list.push([key(p), p.name, solved]);
    }
    return list;
  };
  const pool = pick([...candidates].sort((a, b) => (b.modern - a.modern) || (b.solved - a.solved)));
  const popular = pick([...candidates].sort((a, b) => b.solved - a.solved));
  out.ratings[rating] = { cp31: sheet, pool, popular };
  console.log(rating, 'cp31', sheet.length, 'pool', pool.length, 'popular', popular.length);
}

await writeFile(new URL('data/sheets.json', ROOT), JSON.stringify(out));
console.log('wrote data/sheets.json');
