# Ninjink — project handoff

Ninjink is a tiny-ninja browser platformer (momentum, wall jumps, gold, switch → exit door, mines, drones, rockets). It is Ariel's side project. It was built in a claude.ai chat and is being handed to Claude Code to deploy at **ninjink.com** and keep adding levels.

## Hosting (set up 2026-12-01)

- GitHub: `alipkies/ninjink` (private), branch `main`.
- Netlify site **`ninjink`** (ninjink.netlify.app), custom domain `ninjink.com`. The site is **not linked to GitHub**
  (this session could not reach the repo's deploy-key or webhook settings), so **a push does not redeploy**:
  after pushing, run `python tools/deploy.py`. It uploads `index.html` + `levels.js` through Netlify's API.
  The Netlify token is saved as a network secret on the cloud environment "Finance1" (the proxy adds it to
  requests to api.netlify.com); in another environment the deploy gets 401: ask Ariel to save a new token.
- DNS for ninjink.com is in Ariel's **Cloudflare** account (zone ninjink.com), both records DNS-only (grey cloud):
  apex `A` → `75.2.60.5`, `www` `CNAME` → `ninjink.netlify.app`. The Cloudflare account token in "Finance1"
  (`CLOUDFLARE_API_TOKEN`) has DNS Write on this zone only. Netlify's HTTPS certificate covers both names,
  issued 2026-12-01, renews by itself; HTTP redirects to HTTPS.
- Analytics: **Cloudflare Web Analytics** (cookie-free), site tag `f0e650297725475cbeee5dfed26babf2`; its beacon
  `<script>` is the last thing before `</body>` in `index.html`. Keep it when editing the page. Stats: Cloudflare
  dashboard → Analytics & Logs → Web Analytics → ninjink.com.
  Its setting must be **"Enable with JS Snippet installation"** (manual), not "Enable" (automatic injection): the
  site is DNS-only on Netlify, so in automatic mode Cloudflare refused every beacon (`/cdn-cgi/rum` → 404) and
  counted 0 visits (found 2026-12-04). The API token can't change this setting; Ariel does it in the dashboard
  (or a session with his Cloudflare connector, `mcp__cloudflare__*`, connected 2026-12-04).
  **Tag vs token:** the beacon's `token` is the site *token* `d02ffe06e793465fb43870fda2422e96` (the API's
  `rum/site_info` → `site_token`); `f0e650…` is the site *tag* (its id in Cloudflare and in analytics queries).
  Putting the tag in the beacon would stop all counting. It was suggested twice on 2026-12-04 and checked
  against the API both times: the live page and the repo already carry the right token, and visits are counted.
- To make pushes deploy by themselves later: Netlify → ninjink → Project configuration → Build & deploy →
  Link repository → GitHub → ninjink (build command empty, publish directory `.`).

Ariel is not a developer. Explain steps in plain language, and give him exact copy-paste values for anything he has to do in a registrar or dashboard.

## Files

| File | What it is |
|---|---|
| `index.html` | The whole game: HTML, CSS and vanilla JS in one file. No dependencies except Google Fonts (Space Grotesk) and the Cloudflare Web Analytics beacon. |
| `levels.js` | All levels. Loaded by `index.html` via `<script src="levels.js">` before the game script. It sets `window.NINJINK_LEVELS`. **This is the only file that changes when adding levels.** |
| `tools/solve.py` | Playwright-based solver that proves each level can be finished with realistic, clumsy inputs. |
| `tools/deploy.py` | Publishes the game to Netlify (run after each push). |
| `api/worker.js`, `api/schema.sql` | The leaderboard server (Cloudflare Worker `ninjink-api` + D1 database `ninjink`). |
| `api/floors.json` | Each level's fastest believable time in ms, keyed by the level's fingerprint (written by `solve.py --floors`). |
| `tools/api_deploy.py` | Publishes the leaderboard server; works out floors for new or changed levels first. |
| `api/settings.json` | The server's public settings: Google client id (empty = Google sign-in off), the From address. |
| `tools/email_setup.py` | Switches on email codes: Resend domain + DNS records + a send-only key put straight into the Worker. |
| `privacy.html` | The privacy page (linked from the join box, Account and Sign in). Published with the game. |

## Leaderboards (stage 1 built 2026-12-03, stage 2 built 2026-12-04)

**Status:** live on ninjink.com since 2026-12-04 (Ariel: "you can push everything that's on the test site
live"; published at `c3684d1`, the same game files as the tested `05a7a60`). New changes still go to the test
address first (`--draft`) and to ninjink.com only on his word.
**Both sign-in methods are on** (2026-12-04):
- Email codes: Ariel's Resend account (free plan) has ninjink.com verified; its account key is a network secret for
  api.resend.com in "Finance1"; `tools/email_setup.py` added the DNS records (DKIM `resend._domainkey`, MX/SPF/CNAME
  on `send`/`rsend`, `_dmarc` p=none; the apex Email Routing records untouched) and put a send-only key on the
  Worker. Open/click tracking is off in Resend (privacy.html promises no tracking).
- Google: Ariel's OAuth client id is in `api/settings.json` (project "Ninjink" in his Google Cloud, published,
  External). Change it there, then `python tools/api_deploy.py`.

Ariel's plan: stage 1 = pick a username, saved in the browser like progress (no email, no Google);
stage 2 = "if you want to save your username and be able to access it, put your email or Google in".

- Server: **https://ninjink-api.lipkies.workers.dev**, Worker `ninjink-api` + D1 database `ninjink`
  (id `50b9c8a3-a6b0-4707-ab63-b2088b401dcc`) in Ariel's Cloudflare account. Publish with
  `python tools/api_deploy.py` (needs `CLOUDFLARE_API_TOKEN` + `CLOUDFLARE_ACCOUNT_ID`, both in "Finance1").
  This container cannot open `*.workers.dev`: check through the Cloudflare API, or test locally (below).
- Endpoints: `POST /v1/register {name}` → `{name,key}`; `POST /v1/score {level,ms,allGold}` with header
  `x-ninjink-key`; `GET /v1/level/<fingerprint>`; `GET /v1/overall?levels=<all fingerprints>`.
  Stage 2: `GET /v1` (which sign-ins are on), `GET /v1/me`, `POST /v1/email/send {email,purpose}`,
  `POST /v1/email/verify {email,code,purpose}`, `POST /v1/google {credential,purpose}` (purpose `keep` with the
  key, or `signin`: returns a new key for this device + the name's best times), `POST /v1/unlink {kind}`,
  `POST /v1/signout`, `POST /v1/forget` (deletes the name, its times, logins and keys).
- Stage 2 storage: `keys` (one row per device signed in to a name), `logins` (kind `email`/`google`, ref =
  HMAC(PEPPER, …): the address or Google id itself is never stored), `email_codes` (hash of the 6-digit code,
  10 minutes, 5 tries). **PEPPER is a Worker secret made once by api_deploy.py; changing it breaks every kept
  name.** Uploads keep secrets (`keep_bindings`). Spam brakes in `reg_count` use a daily hash of the IP.
- Stage 2 in the game: title screen "Playing as X · Keep your name / Account" → Account (Google button + email
  code, Remove, Sign out, Delete my name); "Have a name already? Sign in" → Sign in (restores the name, best
  times and the levels done). Google's script loads only on those two screens (privacy.html says so).
  Local tests: `EMAIL_TEST = "1"` returns the code in the response and `GOOGLE_CERTS_URL` points at test keys,
  both only when the request is to 127.0.0.1/localhost.
- In the game: after each clear the card shows the level's **Fastest** and **All gold** boards (top 10 +
  your rank). A player without a name gets a "pick a username" box once ("Not now" hides it; a "Join the
  leaderboard" link stays). Joining posts every local best saved so far.
- The leaderboard screen (2026-12-04, Ariel: "always be able to go to the leaderboard, even in the middle of a
  level"): the podium button in the top bar (`#lbtop`), the **L** key, the title's **Leaderboard** button and the
  title's small board all open it (`openBoard`). Tabs **One level** (◀ ▶ through every level, Fastest / All gold)
  and **All levels** (total time over all levels, only for players with a time on every level). Opened mid-level
  it pauses the level (mode `board`, the clock and the ninja freeze); **Resume** / Esc / L carry on from the same
  spot (`closeBoard`). Opened from a clear card, **Back** returns to that card without posting the time again.
- The title's small board (`miniBoard`): the top 3 on the level Continue starts, or one line ("Level 1 record:
  name 0.60s") when the top 3 doesn't fit.
- Short screens (phones), `fitOverlay`: before a level starts (the title, Account, Sign in, the board opened from the
  title) the overlay may **stretch down over the touch controls** (`extend`, class `ext`; the pad is hidden but keeps
  its space, so the game screen never resizes). Ariel, 2026-12-04: "you can go over the controls on a small screen,
  on the initial screen before you're in a level". Mid-level and on the clear card the controls always stay visible.
  Stretched, the card also takes the controls' full width (a 320 px phone's game screen is only ~250 px wide).
  The title tries: as is → stretched → stretched with a 7-column level grid, then the top 3 if it still fits.
  The clear card never covers the controls (thumbs rest there as a level ends): it trims its list to top 5 / 3 /
  1 / none instead (your row and "You're #N" stay). `.ov` scrolls as a last resort. A MutationObserver refits
  whenever the overlay's content changes. Checked 2026-12-04 on 320×568, 375×553 (iPhone SE in Safari),
  360×640, 320×658 and 390×664: all 16 leaderboard/login screens fit, no sideways overflow.
- Browser storage (key `kage`): `user {name,key}` (the key is the only proof of the name; the server keeps its
  SHA-256), `best {fingerprint: {f, g}}` (fastest, all-gold), `skipName`. The time is the game's own play
  clock (`runT`, physics time, reset on each load/restart).
- A board belongs to a level's **fingerprint** (FNV-1a of its map rows), not its number: editing a map starts
  that level's board fresh, and moving a level keeps its board.
- Names: 3–16 letters (English or Hebrew), digits or `_`; unique ignoring case; rude words blocked in
  `nameProblem` (worker.js: `BLOCK` anywhere in the name, `WORDS` only as a word of their own, so "Dickens"
  passes); "admin", "ninjink" etc. reserved. At most 20 new names per IP per day.
- Too-fast times: a time below the level's floor (50% of the solver's clumsy time, at least 0.5 s) gets 422 and
  the card says "This time was not accepted". **After adding or changing levels, run `python tools/api_deploy.py`**
  so the new levels get floors (it runs the solver on just those levels).
- Removing a name or a time (ask Ariel first; it can't be undone). Cloudflare dashboard → Storage & databases →
  D1 → ninjink → Console, or the API's `/d1/database/<id>/query`:
  - a whole player: `DELETE FROM scores WHERE user_id = (SELECT id FROM users WHERE name_lc = 'badname'); DELETE FROM users WHERE name_lc = 'badname';`
    (their browser is asked for a new name next time it posts)
  - one level's time: add `AND level = '<fingerprint>'` to the first DELETE
  - rename: `UPDATE users SET name = 'NewName', name_lc = 'newname' WHERE name_lc = 'oldname';`
- Local testing: `npx wrangler dev --local` with a `wrangler.toml` that binds a local D1 as `DB` and runs
  `api/schema.sql`, then open the game with `?api=http://127.0.0.1:8787` (only 127.0.0.1/localhost are accepted).
  A draft deploy of the game talks to the **live** server, so test names and times land on the real boards.
- Google OAuth client (Ariel's Google Cloud project): Web application; Authorized JavaScript origins
  `https://ninjink.com`, `https://www.ninjink.com`, `https://test--ninjink.netlify.app`. The client id is public.

## Level format (`levels.js`)

Each level is `{n:'Name', t:seconds, tip:'hint shown at start', m:[22 rows]}`. Each row is exactly **16 characters**. There are exactly **22 rows**, and the border must be solid wall. `W` = full wall row and `E` = `#..............#` (shorthands defined at the top of the file).

| Char | Meaning |
|---|---|
| `#` | wall |
| `.` | empty |
| `-` | one-way ledge (jump up through it, stand on it; **you cannot drop down through it**) |
| `P` | ninja start (exactly one) |
| `S` | switch (exactly one), opens the door |
| `D` | exit door (exactly one) |
| `$` | gold, +2 s on the timer |
| `*` | mine (static, kills on touch) |
| `6` `4` `8` `2` | drone starting right / left / up / down. Every drone flies straight until it hits a solid tile, then turns around, so a horizontal drone sweeps its whole row between walls (ledges, doors and fake walls don't stop it) |
| `C` | chaser drone: flies toward the ninja when it has line of sight within 140 px |
| `T` | rocket turret: fires a slow homing rocket every 2.6 s when it has line of sight within 170 px; rockets explode on walls |
| `?` | fake wall: drawn as wall, not solid, fades when the ninja is close |
| `!` | secret star; also renders as a fake wall tile (hide it behind `?`) |

Order in the file = order in the game. **Add new levels at the end, after "The last door" (level 23), and make each batch harder than the levels before it** (Ariel, 2026-12-02: "don't put them before the last door, add harder ones after that"). Levels 24–28 (Wall run, Updraft, Two hunters, Gauntlet, Last light; 2026-12-03) are the first harder batch; the next batch should be harder than "Last light". The 5 levels added on 2026-12-02 (18–22) went before it; leave them where they are. Progress is saved per index, so appending is always safe.

Secrets: there are 3 stars, in levels 1, 3 and 6. The text "3" is hardcoded in `index.html` (`secretLine()` and the star toast). If you add more stars, update those strings to count stars from `levels.js`.

## Game architecture (index.html)

- Grid: tile `T=12` px, `COLS=16`, `ROWS=22`, logical canvas 192×264, scaled to fit with devicePixelRatio. Fixed physics timestep of 1/120 s.
- Player box: 6×10. Key constants (Classic, the only mode): `MAXX=108` run speed, `JV=218` jump velocity, gravity `G_UP=430` while rising with jump held (`G_CUT=1300` when released early) and `G_DN=660` falling, `DEATH_V=372` (landing faster than this kills, about an 8.5-tile free fall), `SLIDE=48` wall-slide speed cap, wall jump `WJX=135`/`WJV=205`, coyote time 0.08 s, jump buffer 0.1 s.
- Jump reach: full held jump ≈ 54 px (4.5 tiles). **Comfortable step = 36 px (3 tiles).** 48 px is possible but demanding.
- Relaxed mode was removed at Ariel's request: `const EZ=false` remains in the code with dead branches, which is harmless.
- Controls:
  - Phones and tablets (`pointer:coarse`), live since 2026-12-03: a **keyboard-style touch pad** (Ariel: he wants the
    keyboard feel; the old slider and two 2-button layouts were rejected). A ◀|▶ pad that is on/off at full speed
    (no dead zone, no walk step), rocking the thumb across the middle turns at once, a held JUMP button, and an
    8–12 ms vibration on presses (Android only). A "Controls:" switch above it picks **Fixed** (the default; left
    half ◀, right half ▶, 5 px hysteresis at the middle; Ariel: "Fixed is great on my tablet") or **Floating** (the
    touch point is the middle; 10 px either way = full run; the middle follows the thumb so a reversal takes ~26 px).
    The choice is saved in `localStorage` key `kage-pad2k`. `?pad=2` shows the pad on a computer for testing.
    The old slider (`#pad`, `.slider`) is still in the code but always hidden.
  - **Test changes off the live site first** (Ariel, 2026-12-03, "you're publishing it to a test, right? Not live"):
    publish experiments with `python tools/deploy.py --draft` (a Netlify draft deploy, always at
    https://test--ninjink.netlify.app, never touches ninjink.com) and only publish to ninjink.com when he says so.
  - Keyboard: arrows/A-D to run, Shift to walk, Z/Space/↑ to jump (hold for higher), R to restart, L for the
    leaderboard (pauses the level), Esc for the menu.
- Saves use `localStorage` key **`kage`** (the old name, kept so saves survive). The store has `v:2` and holds `done[]`, `next`, `stars{}` and `goldNinja`.
- Easter eggs: the Konami code or tapping the logo 7× toggles a golden ninja; idling 6 s makes him meditate with "z"s; collecting all 3 stars turns the scarf gold; death-count milestone messages appear at 25/50/100/250.

## Level design rules (learned from Ariel's playtesting — follow these)

1. **Difficulty ramps gently.** Each new mechanic gets an easy level of its own before levels combine mechanics.
2. **No hairline dodges.**
   - Never require landing in a gap narrower than ~3 tiles between hazards.
   - Mines on a floor should be ≥4–5 tiles apart, with run-up room.
   - Never put a mine right above or beside the spot you must land on.
3. **In shafts, put hazards on the opposite side from the safe path**, so "stay left" or "stay right" is a clear rule.
4. **Falls:** any drop over ~8 tiles kills. Give catch ledges at least 3 tiles wide under any gap the player is meant to drop through, and remember one-way ledges can't be dropped through.
5. **Climbs:** use 3-row (36 px) steps for normal climbing; 4-row steps are only for "hard" moments.
6. **Don't use** the name "N", "N++" or "Metanet" anywhere, and **never copy levels from N**. Keep the look distinct (this matters for IP; see the notes below).
7. Every level must pass the solver (below) for the full route **switch → door** before shipping.

## Verifying levels: `tools/solve.py`

The solver loads the real game in headless Chrome (Playwright), disables drones and turrets (those are timing hazards), and runs a breadth-first search over the real physics. Inputs change only every **0.25 s** ("clumsy mode"), roughly human pace. A level passes if the search can hit the switch and then reach the door.

```bash
pip install playwright && python -m playwright install chromium
# (or point it at an existing Chrome: CHROME_PATH=/path/to/chrome python tools/solve.py)
python tools/solve.py            # all levels
python tools/solve.py 13 14 15   # specific levels (1-based)
```

Passing means "beatable by a slow, careful robot". It does not mean "comfortable for a heavy-thumbed human", so apply the design rules above as well. Also check star reachability when you add secrets (`--star`).

## Workflow: "add 5 levels"

1. Read the existing levels in `levels.js` to see the current curve.
2. Design 5 levels following the rules, **harder than the current last level**, and append them at the end of the list (after "The last door").
3. Validate the shape: 22 rows × 16 chars, one P/S/D, and a solid border. The solver checks this too.
4. Run `python tools/solve.py <new level numbers>`. Fix and re-run until all pass.
5. Take a quick screenshot of each new level at 390×780 to eyeball it.
6. Commit with the level names in the message, push, then run `python tools/deploy.py` and `python tools/api_deploy.py`
   (the second gives the new levels their leaderboard floors).
7. Tell Ariel the new level names and one-line tips.

## Ideas backlog (from market research, not started)

- Daily challenge level, best times per level, ghost replay of your best run.
- Level share codes (a level is only 352 chars, so it fits in a short code).
- A more distinctive art identity (ink-wash style fits the name) for legal distance from N's grey look.
- Validate on CrazyGames (Basic Launch) and itch.io before any Android work.
- Android later via Capacitor, with a free first world plus a one-time unlock. A new Play personal account needs 12+ testers for 14 days, and apps must target API 36.

## Notes

- A secondary game, "Or Li" (1-bit, gravity-flip in darkness, Hebrew verse words from Micah 7:8), exists only in the claude.ai chat. It is not part of this repo.
- Owner preferences: plain-language explanations, a short summary of what changed, and fixing specific spots he reports ("level 7 start") rather than broad rebalances.
