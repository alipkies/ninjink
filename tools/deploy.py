#!/usr/bin/env python3
"""Publish the game to Netlify (site "ninjink", ninjink.com).

The site is not linked to GitHub, so a push does not redeploy it: run this
after pushing. It needs a Netlify token. In a Claude cloud session the
network proxy adds it to requests to api.netlify.com; elsewhere set
NETLIFY_TOKEN.

  python tools/deploy.py           publish to ninjink.com
  python tools/deploy.py --draft   test copy only, always at https://test--ninjink.netlify.app
                                   (ninjink.com unchanged; Google sign-in allows this address)
"""
import hashlib, json, os, pathlib, subprocess, sys, time, urllib.request

ROOT = pathlib.Path(__file__).resolve().parent.parent
SITE = "ninjink.netlify.app"
FILES = ["index.html", "levels.js", "privacy.html"]
API = "https://api.netlify.com/api/v1"
TOKEN = os.environ.get("NETLIFY_TOKEN", "proxy-injected")

def call(method, path, body=None, ctype="application/json"):
    req = urllib.request.Request(API + path, method=method, data=body,
        headers={"Authorization": f"Bearer {TOKEN}", "Content-Type": ctype})
    try:
        with urllib.request.urlopen(req) as r:
            return json.loads(r.read() or b"null")
    except urllib.error.HTTPError as e:
        sys.exit(f"Netlify refused {method} {path}: HTTP {e.code} {e.read()[:300]!r}"
                 + ("\nThe Netlify token is missing or wrong." if e.code in (401, 403) else ""))

commit = subprocess.run(["git", "-C", str(ROOT), "rev-parse", "--short", "HEAD"],
                        capture_output=True, text=True).stdout.strip() or "local"
DRAFT = "--draft" in sys.argv
data = {f: (ROOT / f).read_bytes() for f in FILES}
digests = {"/" + f: hashlib.sha1(b).hexdigest() for f, b in data.items()}
d = call("POST", f"/sites/{SITE}/deploys", json.dumps({"files": digests, "title": f"{'TEST ' if DRAFT else ''}GitHub {commit}", "draft": DRAFT, **({"branch": "test"} if DRAFT else {})}).encode())
for sha in d.get("required", []):
    f = next(f for f in FILES if digests["/" + f] == sha)
    call("PUT", f"/deploys/{d['id']}/files/{f}", data[f], "application/octet-stream")
for _ in range(30):
    d = call("GET", f"/deploys/{d['id']}")
    if d["state"] in ("ready", "error"): break
    time.sleep(2)
print(f"{d['state']}: {commit} -> " + (f"TEST ONLY {d.get('deploy_ssl_url')} (ninjink.com unchanged)" if DRAFT else f"https://ninjink.com (preview {d.get('deploy_ssl_url')})"))
sys.exit(0 if d["state"] == "ready" else 1)
