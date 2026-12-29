# Medal Wla Eh

Training tracker for our ECPC team. It is a static site on GitHub Pages and costs nothing to run.

- **Arena:** each member's status for the day, earned achievements, a 7-day standings table with this week's XP, the latest accepted submissions and upcoming contests.
- **Member pages:** plan progress per rating, the next problems to solve, achievements and a daily-goal heatmap. Mohammed's page also shows the LeetCode, CP4, CSES, AtCoder and CP-31 tasks from the CP Tracker app. AtCoder upsolving only counts contests from 1 Dec 2026 on (`since` in the config).
- **Rules:** how XP is scored.

Achievement icons are by Lorc, Delapouite and Carl Olsen from [game-icons.net](https://game-icons.net) (CC BY 3.0). The site logos belong to their sites.

## How it works

| Piece | What it does |
|---|---|
| `data/config.json` | Team, handles, daily goals, plans and XP values. **Edit this file to change the rules.** |
| `scripts/update.mjs` | Fetches Codeforces, LeetCode, AtCoder (atcoder.jp + AtCoder Problems), vjudge and CSES, then writes `data/team.json`. |
| `.github/workflows/update.yml` | Runs the fetcher every 30 minutes, commits `team.json` when it changes, and deploys the site to GitHub Pages. |
| `scripts/build-sheets.mjs` | Builds `data/sheets.json`: for every rating from 800 to 1900, CP-31 plus two lists of extra problems: `pool` (recent contests first) and `popular` (most solved first). A plan picks `popular` with `"order": "popular"`. Run it again to refresh the lists. |
| `index.html`, `assets/` | The site. Plain HTML, CSS and JS with no build step. Codeforces is also polled straight from the browser every 5 minutes, so new solves show up without waiting for the workflow. |

## Plans

| Member | Handle | Daily goal | Plan |
|---|---|---|---|
| Mohammed | `Mohammed_Waleed` | 3 | Rating cap 150: a problem counts while fewer than 150 problems of its rating are solved (same rule as the app). |
| Solaf | `Solaf.Shaalan` | 3 | 150 problems of every rating 800–1500: the 31 CP-31 problems of that rating first, then the most solved Codeforces problems of that rating (the order of the problemset sorted by solved count). |
| Youssef | `youssef_hany` | 3 | 150 × 1600, 100 × 1700, 70 × 1800. Anything harder is a stretch problem and still counts for the daily goal. |

## Gyms

The **Gyms** tab tracks team contests. Add a gym with its name, link and number of problems (from A), then click a problem to mark it as solved in the contest or upsolved by a member, and to give it topics (dp, greedy, ...). The Topics list shows how many problems of each topic are left; click a topic to highlight its problems. Every problem not solved in the contest has to be upsolved by at least one of us. For Codeforces gym links, a problem accepted on any member's account counts as upsolved automatically.

Gyms are saved in `data/gyms.json`, and the site writes it straight to the repository.

## Logins

Everyone logs in with their Codeforces handle and a password (the button at the top right). Only logged-in members can edit gyms; anyone can view.

- **First time (captain):** open the login page, paste a GitHub [fine-grained token](https://github.com/settings/personal-access-tokens/new) (only this repository, **Contents**: Read and write), and choose your password.
- **Teammates:** the captain creates or resets their passwords on the same page. Each member can change their own password.
- **Token expired:** the captain pastes a new one there. Nobody needs a new password.

How it works: `data/users.json` stores the GitHub token encrypted with a random team key, and that key encrypted once per member with their password (PBKDF2, 600,000 rounds, AES-GCM). The file is public, so longer passwords are safer: anyone who guesses one could edit the repository's files. The minimum is 4 characters. A new login works for others about 2 minutes after it is saved, once the site redeploys.

## One-time setup (free)

1. Create a **public** repository on GitHub, for example `medal-wla-eh`. GitHub Pages is free for public repositories.
2. Push this folder to it:
   ```sh
   git remote add origin https://github.com/<you>/medal-wla-eh.git
   git push -u origin main
   ```
3. In the repository, go to **Settings → Pages → Build and deployment → Source** and choose **GitHub Actions**.
4. Optional, for the CSES weekly task: in **Settings → Secrets and variables → Actions**, add the repository secrets `CSES_NICK` and `CSES_PASS`. Secret values are encrypted and never visible in the public repository.
5. Open the **Actions** tab, select **Update data and deploy**, then click **Run workflow**. After about 2 minutes the site is live at `https://<you>.github.io/medal-wla-eh/`.

A custom domain is optional. The `github.io` address is free and works on phones.

## Changing things

- **Contest date countdown:** set `"contest": { "name": "ECPC", "date": "2027-MM-DD" }` in `data/config.json`. The header then counts down, and each plan's finish estimate says whether it lands before the contest.
- **Goals, plans and XP values:** edit `data/config.json` and push. Everything is recalculated from the full submission history, so changes apply retroactively.
- **New member:** add an entry to `members` in `data/config.json`.

## Notes

- GitHub pauses scheduled workflows in a repository with no activity for 60 days. The workflow's own data commits normally keep it active. If it does pause, click **Enable workflow** in the Actions tab.
- vjudge no longer records solves after a sheet's contest window ends, and problems marked solved by hand in the CP Tracker app are not visible to the site.
- LeetCode only exposes the last 20 accepted submissions, so the LeetCode history on the site starts from its first sync.

Run locally: `node scripts/update.mjs`, then `npx serve .` and open the printed URL.
