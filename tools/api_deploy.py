#!/usr/bin/env python3
"""Publish the leaderboard API: Cloudflare Worker "ninjink-api" + D1 database "ninjink".

  python tools/api_deploy.py            create/upgrade the database, upload the Worker
  python tools/api_deploy.py --check    only show what would happen (no changes)

It needs CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID (set in the "Finance1" cloud
environment). The token needs Workers Scripts Edit and D1 Edit on the account.

Each level's leaderboard floor (the fastest believable time) comes from api/floors.json,
keyed by the level's fingerprint. When a level is new or its map changed, this script runs
the solver for just those levels first (tools/solve.py --floors), so run it again after
every change to levels.js: a changed level gets a fresh board (old times stay in the
database under the old fingerprint and stop showing).

Stage 2 settings: api/settings.json holds the public ones (Google client id, the From address).
The secrets stay on the Worker across uploads: PEPPER (made here once, never printed; changing it
would break every kept name) and RESEND_API_KEY (put there by tools/email_setup.py).
"""
import json, os, pathlib, secrets, subprocess, sys, urllib.request, uuid

ROOT = pathlib.Path(__file__).resolve().parent.parent
NAME, DB_NAME = "ninjink-api", "ninjink"
TOKEN, ACCT = os.environ.get("CLOUDFLARE_API_TOKEN"), os.environ.get("CLOUDFLARE_ACCOUNT_ID")
CHECK = "--check" in sys.argv
if not TOKEN or not ACCT:
    sys.exit("CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID must be set (they are in the Finance1 environment).")
BASE = f"https://api.cloudflare.com/client/v4/accounts/{ACCT}"

def call(method, path, body=None, ctype="application/json"):
    data = body if isinstance(body, (bytes, type(None))) else json.dumps(body).encode()
    req = urllib.request.Request(BASE + path, method=method, data=data,
        headers={"Authorization": f"Bearer {TOKEN}", "Content-Type": ctype})
    try:
        with urllib.request.urlopen(req) as r:
            return json.loads(r.read())["result"]
    except urllib.error.HTTPError as e:
        msg = e.read()[:400].decode(errors="replace")
        hint = ("\nThe Cloudflare token lacks a permission: it needs Workers Scripts Edit and D1 Edit "
                "(Cloudflare → Manage account → Account API tokens → edit the token).") if e.code in (401, 403) else ""
        sys.exit(f"Cloudflare refused {method} {path}: HTTP {e.code} {msg}{hint}")

# 1. Level fingerprints, computed exactly as the game does (FNV-1a over the expanded map rows).
JS = r"""globalThis.window=globalThis;require(process.argv[1]);
const fnv=s=>{let h=0x811c9dc5;for(const c of new TextEncoder().encode(s)){h^=c;h=Math.imul(h,0x01000193)>>>0}return h.toString(16).padStart(8,'0')};
console.log(JSON.stringify(window.NINJINK_LEVELS.map(l=>fnv(l.m.join('\n')))))"""
hashes = json.loads(subprocess.run(["node", "-e", JS, str(ROOT / "levels.js")],
                                   capture_output=True, text=True, check=True).stdout)
ff = ROOT / "api" / "floors.json"
floors = json.loads(ff.read_text()) if ff.exists() else {}
missing = [i + 1 for i, h in enumerate(hashes) if h not in floors]
if missing:
    print(f"Working out floors for level(s) {missing} with the solver…")
    if CHECK:
        print("  (skipped in --check)")
    else:
        r = subprocess.run([sys.executable, str(ROOT / "tools" / "solve.py"), "--floors", str(ff), *map(str, missing)])
        if r.returncode:
            sys.exit("The solver failed on a level, so its floor is unknown. Fix the level and run this again.")
        floors = json.loads(ff.read_text())
live = {h: floors[h] for h in hashes if h in floors}
print(f"{len(hashes)} levels, {len(live)} with a floor.")

# 2. The database, created once; the schema only adds what is missing (CREATE … IF NOT EXISTS).
dbs = call("GET", f"/d1/database?name={DB_NAME}")
db = next((d for d in dbs if d["name"] == DB_NAME), None)
if not db:
    print(f"Creating D1 database {DB_NAME}…")
    db = None if CHECK else call("POST", "/d1/database", {"name": DB_NAME})
if db:
    print(f"Database {DB_NAME}: {db['uuid']}")
    if not CHECK:
        call("POST", f"/d1/database/{db['uuid']}/query", {"sql": (ROOT / "api" / "schema.sql").read_text()})
        print("Schema applied.")

# 3. The Worker, with the database bound as DB and the floors as FLOORS.
if CHECK:
    sys.exit("Check only: nothing changed.")
settings = json.loads((ROOT / "api" / "settings.json").read_text())
binds = [{"type": "d1", "name": "DB", "id": db["uuid"]},
         {"type": "plain_text", "name": "FLOORS", "text": json.dumps(live, separators=(",", ":"))}]
if settings.get("google_client_id"):
    binds.append({"type": "plain_text", "name": "GOOGLE_CLIENT_ID", "text": settings["google_client_id"]})
if settings.get("mail_from"):
    binds.append({"type": "plain_text", "name": "MAIL_FROM", "text": settings["mail_from"]})
meta = {"main_module": "worker.js", "compatibility_date": "2026-11-01", "bindings": binds,
        "keep_bindings": ["secret_text"]}   # PEPPER and RESEND_API_KEY stay as they are
b = uuid.uuid4().hex
parts = [("metadata", "blob", "application/json", json.dumps(meta).encode()),
         ("worker.js", "worker.js", "application/javascript+module", (ROOT / "api" / "worker.js").read_bytes())]
body = b"".join(f'--{b}\r\nContent-Disposition: form-data; name="{n}"; filename="{fn}"\r\nContent-Type: {ct}\r\n\r\n'.encode()
                + data + b"\r\n" for n, fn, ct, data in parts) + f"--{b}--\r\n".encode()
res = call("PUT", f"/workers/scripts/{NAME}", body, f"multipart/form-data; boundary={b}")
print(f"Worker {NAME} uploaded (etag {res.get('etag', '?')[:12]}).")
# A name made by the old Worker between the schema step and the upload gets its key copied too.
call("POST", f"/d1/database/{db['uuid']}/query",
     {"sql": "INSERT OR IGNORE INTO keys (key_hash, user_id, created) SELECT key_hash, id, created FROM users"})
have = {x["name"] for x in call("GET", f"/workers/scripts/{NAME}/secrets")}
if "PEPPER" not in have:
    call("PUT", f"/workers/scripts/{NAME}/secrets", {"name": "PEPPER", "text": secrets.token_hex(32), "type": "secret_text"})
    print("Made the PEPPER secret (once; it must never change).")
print("Google sign-in: " + ("on" if settings.get("google_client_id") else "off (no client id in api/settings.json)")
      + "; email codes: " + ("on" if "RESEND_API_KEY" in have else "off (run tools/email_setup.py)"))
call("POST", f"/workers/scripts/{NAME}/subdomain", {"enabled": True, "previews_enabled": False})
sub = call("GET", "/workers/subdomain")["subdomain"]
print(f"Live at https://{NAME}.{sub}.workers.dev")
