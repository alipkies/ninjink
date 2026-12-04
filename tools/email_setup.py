#!/usr/bin/env python3
"""Switch on email codes for the leaderboard (stage 2): Resend sends from ninjink.com.

  python tools/email_setup.py           do it (safe to run again)
  python tools/email_setup.py --check   only show what is there and what would change

Steps, each skipped when already done:
  1. Resend: add the domain ninjink.com.
  2. Cloudflare DNS (zone ninjink.com): add Resend's records (DKIM on resend._domainkey,
     MX + SPF on send.ninjink.com) and a monitoring-only DMARC record if there is none.
     The apex MX records of Email Routing (hello@ninjink.com) are never touched.
  3. Resend: ask it to verify the domain and wait for it.
  4. Resend: make a send-only key for ninjink.com and put it straight into the Worker's
     RESEND_API_KEY secret. The key is never printed or saved anywhere else.
     (--new-key replaces an existing one.)

Needs: the Resend account key, saved as a network secret for api.resend.com in this cloud
environment (the proxy adds it to requests), and CLOUDFLARE_API_TOKEN + CLOUDFLARE_ACCOUNT_ID.
"""
import json, os, sys, time, urllib.request

DOMAIN, WORKER = "ninjink.com", "ninjink-api"
CHECK, NEW_KEY = "--check" in sys.argv, "--new-key" in sys.argv
CF_TOKEN, ACCT = os.environ.get("CLOUDFLARE_API_TOKEN"), os.environ.get("CLOUDFLARE_ACCOUNT_ID")
RESEND_KEY = os.environ.get("RESEND_API_KEY", "re_proxy_injected")   # the proxy puts the real one in
if not CF_TOKEN or not ACCT:
    sys.exit("CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID must be set (they are in the Finance1 environment).")

def req(base, token, method, path, body=None, who=""):
    r = urllib.request.Request(base + path, method=method, data=None if body is None else json.dumps(body).encode(),
                               headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json",
                                        "User-Agent": "ninjink-setup"})
    try:
        with urllib.request.urlopen(r) as f:
            return json.loads(f.read() or b"null")
    except urllib.error.HTTPError as e:
        msg = e.read()[:300].decode(errors="replace")
        hint = ""
        if who == "Resend" and e.code in (401, 403):
            hint = ("\nResend refused the account key. Save a Full access key from resend.com → API Keys as a network "
                    "secret for api.resend.com (Claude can open the form), then run this again.")
        if who == "Cloudflare" and e.code in (401, 403):
            hint = "\nThe Cloudflare token needs DNS Write on ninjink.com and Workers Scripts Edit."
        sys.exit(f"{who} refused {method} {path}: HTTP {e.code} {msg}{hint}")
    except urllib.error.URLError as e:
        sys.exit(f"Could not reach {who}: {e.reason}. If it says 'blocked', the host needs allowing in the environment's network settings.")

resend = lambda m, p, b=None: req("https://api.resend.com", RESEND_KEY, m, p, b, "Resend")
cf = lambda m, p, b=None: req("https://api.cloudflare.com/client/v4", CF_TOKEN, m, p, b, "Cloudflare")["result"]

# 1. The domain in Resend.
dom = next((d for d in resend("GET", "/domains").get("data", []) if d["name"] == DOMAIN), None)
if not dom:
    print(f"Adding {DOMAIN} to Resend…")
    if CHECK: sys.exit("(--check: stopping here)")
    dom = resend("POST", "/domains", {"name": DOMAIN})
dom = resend("GET", f"/domains/{dom['id']}")
print(f"Resend domain {DOMAIN}: {dom['status']}")

# 2. Its DNS records in Cloudflare.
zone = cf("GET", f"/zones?name={DOMAIN}")[0]["id"]
existing = cf("GET", f"/zones/{zone}/dns_records?per_page=500")
fq = lambda n: n if n == DOMAIN or n.endswith("." + DOMAIN) else f"{n}.{DOMAIN}"
norm = lambda s: s.strip().strip('"')
want = [{"type": r["type"], "name": fq(r["name"]), "content": r["value"], **({"priority": int(r["priority"])} if r.get("priority") is not None else {})}
        for r in dom.get("records", [])]
if not any(e["name"] == f"_dmarc.{DOMAIN}" and e["type"] == "TXT" for e in existing):
    want.append({"type": "TXT", "name": f"_dmarc.{DOMAIN}", "content": "v=DMARC1; p=none"})
for w in want:
    same = [e for e in existing if e["type"] == w["type"] and e["name"] == w["name"]]
    if any(norm(e["content"]) == norm(w["content"]) for e in same):
        print(f"  DNS ok      {w['type']:4} {w['name']}"); continue
    if w["name"] == DOMAIN and w["type"] == "MX":
        sys.exit(f"Resend asked for an MX record on {DOMAIN} itself, which would break hello@ninjink.com. Stopping.")
    if same and w["type"] == "TXT" and not w["name"].startswith("_dmarc"):
        print(f"  DNS differs {w['type']:4} {w['name']}: a record with other content is there; adding Resend's beside it")
    print(f"  DNS add     {w['type']:4} {w['name']}")
    if not CHECK:
        cf("POST", f"/zones/{zone}/dns_records", {**w, "ttl": 1, "proxied": False, "comment": "Resend (ninjink email codes)"})
if CHECK:
    have = {x["name"] for x in cf("GET", f"/accounts/{ACCT}/workers/scripts/{WORKER}/secrets")}
    sys.exit(f"--check: nothing changed. Worker key {'is set' if 'RESEND_API_KEY' in have else 'is not set yet'}.")

# 3. Verification.
if dom["status"] != "verified":
    resend("POST", f"/domains/{dom['id']}/verify")
    for _ in range(40):
        time.sleep(6)
        dom = resend("GET", f"/domains/{dom['id']}")
        if dom["status"] in ("verified", "failed"): break
    print(f"Resend domain {DOMAIN}: {dom['status']}")
    if dom["status"] != "verified":
        sys.exit("Not verified yet: DNS can take a few minutes. Run this again in 10 minutes.")

# 4. A send-only key, straight into the Worker's secret.
have = {x["name"] for x in cf("GET", f"/accounts/{ACCT}/workers/scripts/{WORKER}/secrets")}
if "RESEND_API_KEY" in have and not NEW_KEY:
    print("The Worker already has its Resend key (use --new-key to replace it).")
else:
    k = resend("POST", "/api-keys", {"name": f"{WORKER} (send only)", "permission": "sending_access", "domain_id": dom["id"]})
    cf("PUT", f"/accounts/{ACCT}/workers/scripts/{WORKER}/secrets", {"name": "RESEND_API_KEY", "text": k["token"], "type": "secret_text"})
    del k
    print("Made a send-only Resend key and saved it on the Worker (not shown anywhere).")
print("Email codes are on.")
