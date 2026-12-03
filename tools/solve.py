#!/usr/bin/env python3
"""Ninjink level solver.

Proves each level can be finished (switch, then door) using the game's real
physics, with inputs that only change every 0.25 s ("clumsy" human pace).
Drones and turrets are removed: they are timing hazards, not geometry.

Usage:
  python tools/solve.py              # all levels
  python tools/solve.py 13 14        # specific levels (1-based)
  python tools/solve.py --star 1 3 6 # check the secret star can be reached instead
  python tools/solve.py --floors api/floors.json   # also record each level's leaderboard floor
                                    # (50% of the solver's time, keyed by the level's fingerprint)
Needs: pip install playwright && python -m playwright install chromium
"""
import asyncio, json, os, shutil, sys, tempfile, pathlib
from playwright.async_api import async_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
HOOK = """window.__sim={load:i=>{load(i);mode='play';drones.length=0;turrets.length=0;},
open:v=>{open=v},
snap:()=>({x:p.x,y:p.y,vx:p.vx,vy:p.vy,co:p.co,jb:p.jb,open,jp:jPrev,st:star?star.got:false}),
set:s=>{p.x=s.x;p.y=s.y;p.vx=s.vx;p.vy=s.vy;p.co=s.co;p.jb=s.jb;open=s.open;jPrev=s.jp;keys.j=s.jp;mode='play';if(star)star.got=s.st;},
run:(d,j,N,goal)=>{keys.l=d<0;keys.r=d>0;keys.j=!!j;for(let i=0;i<N;i++){timeLeft=99;step(1/120);if(mode!=='play')return mode;if(goal==='star'&&star&&star.got)return 'won'}return 'play'},
count:()=>LEVELS.length,
level:i=>LEVELS[i],
hash:i=>LH[i]};
title();requestAnimationFrame(frame);"""

SEARCH = """([i,goal,N,budget])=>{const S=__sim;S.load(i);const st=S.snap();
const key=s=>[Math.round(s.x/3),Math.round(s.y/3),Math.round(s.vx/40),Math.round(s.vy/70),s.open?1:0,s.jp?1:0].join(',');
const seen=new Set([key(st)]);let q=[st],n=0,depth=0;
while(q.length&&n<budget){const nq=[];depth++;for(const s of q){for(const d of [-1,0,1])for(const j of [0,1]){S.set(s);const r=S.run(d,j,N,goal);n++;if(r==='won')return {ok:true,secs:depth*N/120};if(r!=='play')continue;const t=S.snap();const k=key(t);if(!seen.has(k)){seen.add(k);nq.push(t)}}}q=nq}
return {ok:false,explored:seen.size,budgetHit:n>=budget}}"""

# A leaderboard time faster than this share of the solver's clumsy time is rejected as impossible.
FLOOR_SHARE = 0.5

def check_shape(lv, idx):
    m = lv["m"]; errs = []
    if len(m) != 22: errs.append(f"{len(m)} rows (need 22)")
    for r, row in enumerate(m):
        if len(row) != 16: errs.append(f"row {r} has {len(row)} chars (need 16)")
    flat = "".join(m)
    for ch in "PSD":
        if flat.count(ch) != 1: errs.append(f"needs exactly one {ch}, found {flat.count(ch)}")
    if m and (m[0] != "#"*16 or m[-1] != "#"*16 or any(row[:1] != "#" or row[-1:] != "#" for row in m)):
        errs.append("border must be solid wall")
    return errs

async def main():
    args = sys.argv[1:]
    goal = "star" if "--star" in args else ""
    floors_file = None
    if "--floors" in args:
        floors_file = pathlib.Path(args[args.index("--floors") + 1]); args.remove(str(floors_file))
    floors = json.loads(floors_file.read_text()) if floors_file and floors_file.exists() else {}
    nums = [int(a) for a in args if a.isdigit()]
    tmp = pathlib.Path(tempfile.mkdtemp())
    html = (ROOT / "index.html").read_text()
    marker = "title();requestAnimationFrame(frame);"
    assert marker in html, "game entry point not found in index.html"
    (tmp / "index.html").write_text(html.replace(marker, HOOK))
    shutil.copy(ROOT / "levels.js", tmp / "levels.js")
    ok_all = True
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path=os.environ.get("CHROME_PATH") or None)
        pg = await b.new_page(); errs = []
        pg.on("pageerror", lambda e: errs.append(str(e)))
        await pg.goto((tmp / "index.html").as_uri()); await pg.wait_for_timeout(400)
        total = await pg.evaluate("__sim.count()")
        targets = [n - 1 for n in nums] if nums else list(range(total))
        for i in targets:
            lv = await pg.evaluate(f"__sim.level({i})")
            shape = check_shape(lv, i)
            if shape:
                ok_all = False; print(f"{i+1:>2} {lv['n']}: SHAPE ERROR: {'; '.join(shape)}"); continue
            if goal == "star" and "!" not in "".join(lv["m"]):
                print(f"{i+1:>2} {lv['n']}: no star in this level"); continue
            res = await pg.evaluate(SEARCH, [i, goal, 30, 3_000_000])
            if res["ok"]:
                print(f"{i+1:>2} {lv['n']}: OK ({'star' if goal else 'switch → door'} in ~{res['secs']:.1f}s of play)")
                if floors_file and not goal:
                    floors[await pg.evaluate(f"__sim.hash({i})")] = round(res["secs"] * 1000 * FLOOR_SHARE)
            else:
                ok_all = False
                why = "search budget ran out, may still be possible" if res.get("budgetHit") else "unreachable"
                print(f"{i+1:>2} {lv['n']}: FAIL ({why})")
        if errs: print("Page errors:", errs); ok_all = False
        await b.close()
    if floors_file:
        floors_file.write_text(json.dumps(dict(sorted(floors.items())), indent=1) + "\n")
        print(f"Floors saved to {floors_file} ({len(floors)} levels)")
    shutil.rmtree(tmp, ignore_errors=True)
    sys.exit(0 if ok_all else 1)

asyncio.run(main())
