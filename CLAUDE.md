# Ninjink — project handoff

Ninjink is a tiny-ninja browser platformer (momentum, wall jumps, gold, switch → exit door, mines, drones, rockets). It is Ariel's side project. It was built in a claude.ai chat and is being handed to Claude Code to deploy at **ninjink.com** and keep adding levels.

## Start here (first session checklist)

1. Make sure these files are in the repo root: `index.html`, `levels.js`, `CLAUDE.md`, `tools/solve.py`.
2. Create a GitHub repo named `ninjink` and push. Plain static site: no build step, no framework, no package.json needed.
3. Deploy with **Netlify**: "Add new site → Import from Git → ninjink". Build command: *(empty)*. Publish directory: `.` (repo root).
4. Connect the domain: Netlify → Domain management → Add domain → `ninjink.com` (also add `www.ninjink.com`, redirecting to the apex). Then give Ariel the exact DNS records Netlify shows, so he can paste them into his registrar (or move nameservers to Netlify DNS). HTTPS is automatic once DNS resolves.
5. Open the live site on a phone-size viewport and play level 1 to confirm it loads `levels.js` (the start screen should show 18 level buttons).
6. After that, every push to `main` redeploys automatically. Adding levels = edit `levels.js` → verify with the solver → commit → push.

Ariel is not a developer. Explain steps in plain language, and give him exact copy-paste values for anything he has to do in a registrar or dashboard.

## Files

| File | What it is |
|---|---|
| `index.html` | The whole game: HTML, CSS and vanilla JS in one file. No dependencies except Google Fonts (Space Grotesk). |
| `levels.js` | All levels. Loaded by `index.html` via `<script src="levels.js">` before the game script. It sets `window.NINJINK_LEVELS`. **This is the only file that changes when adding levels.** |
| `tools/solve.py` | Playwright-based solver that proves each level can be finished with realistic, clumsy inputs. |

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
| `6` `4` `8` `2` | drone starting right / left / up / down. Horizontal drones patrol ±3 tiles from their start; vertical drones bounce between solid tiles |
| `C` | chaser drone: flies toward the ninja when it has line of sight within 140 px |
| `T` | rocket turret: fires a slow homing rocket every 2.6 s when it has line of sight within 170 px; rockets explode on walls |
| `?` | fake wall: drawn as wall, not solid, fades when the ninja is close |
| `!` | secret star; also renders as a fake wall tile (hide it behind `?`) |

Order in the file = order in the game. **"The last door" must stay the final level**, so insert new levels before it. Progress is saved per index, so inserting before the finale is fine.

Secrets: there are 3 stars, in levels 1, 3 and 6. The text "3" is hardcoded in `index.html` (`secretLine()` and the star toast). If you add more stars, update those strings to count stars from `levels.js`.

## Game architecture (index.html)

- Grid: tile `T=12` px, `COLS=16`, `ROWS=22`, logical canvas 192×264, scaled to fit with devicePixelRatio. Fixed physics timestep of 1/120 s.
- Player box: 6×10. Key constants (Classic, the only mode): `MAXX=108` run speed, `JV=218` jump velocity, gravity `G_UP=430` while rising with jump held (`G_CUT=1300` when released early) and `G_DN=660` falling, `DEATH_V=372` (landing faster than this kills, about an 8.5-tile free fall), `SLIDE=48` wall-slide speed cap, wall jump `WJX=135`/`WJV=205`, coyote time 0.08 s, jump buffer 0.1 s.
- Jump reach: full held jump ≈ 54 px (4.5 tiles). **Comfortable step = 36 px (3 tiles).** 48 px is possible but demanding.
- Relaxed mode was removed at Ariel's request: `const EZ=false` remains in the code with dead branches, which is harmless.
- Controls:
  - Phone: a **floating-center throttle slider**. Where the thumb lands is "stop"; it has stepped speeds (walk/run) with a 16 px dead zone and hysteresis, plus a big JUMP button. Ariel has a heavy touch; this scheme was tuned for him, so keep it.
  - Keyboard: arrows/A-D to run, Shift to walk, Z/Space/↑ to jump (hold for higher), R to restart, Esc for the menu.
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
2. Design 5 levels following the rules. Insert them before "The last door".
3. Validate the shape: 22 rows × 16 chars, one P/S/D, and a solid border. The solver checks this too.
4. Run `python tools/solve.py <new level numbers>`. Fix and re-run until all pass.
5. Take a quick screenshot of each new level at 390×780 to eyeball it.
6. Commit with the level names in the message, then push. Netlify redeploys in about a minute.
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
