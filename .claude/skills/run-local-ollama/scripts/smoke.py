"""End-to-end smoke test of the local deployment, driven the way a user meets it.

Signs in to Keycloak as demo/demo-password (authorization code + PKCE, the same flow
the web app uses), uploads every file in SAMPLES_DIR that is not already there, waits
for READY, then asks one question over the streaming chat endpoint and prints each
event with its timing.

    python3 -I scripts/smoke.py <samples-dir> ["question"]

Exits non-zero if sign-in, ingestion or the chat turn fails. Standard library only.
"""
import base64
import hashlib
import html
import http.cookiejar
import json
import os
import re
import secrets
import sys
import time
import urllib.parse
import urllib.request

APP = "http://localhost:8000"
KC = "http://localhost:8080/realms/kb/protocol/openid-connect"
REDIRECT = APP + "/"  # kb-web allows http://localhost:8000/*
QUESTION_DEFAULT = "How many days of annual leave do employees get?"


class LocalhostIsSecure(http.cookiejar.DefaultCookiePolicy):
    # Keycloak's login cookies are Secure. Browsers treat http://localhost as a secure
    # context; Python's cookie jar does not, and Keycloak then answers the login POST
    # with 400 "Restart login cookie not found".
    def return_ok_secure(self, cookie, request):
        return True


class StopAtApp(urllib.request.HTTPRedirectHandler):
    # The final redirect lands on the SPA with ?code=...; capture it instead of loading it.
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if newurl.startswith(APP):
            raise StopIteration(newurl)
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def sign_in() -> str:
    verifier = secrets.token_urlsafe(48)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest())
    opener = urllib.request.build_opener(
        urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar(LocalhostIsSecure())),
        StopAtApp(),
    )
    auth = KC + "/auth?" + urllib.parse.urlencode(dict(
        client_id="kb-web", response_type="code", scope="openid kb-api",
        redirect_uri=REDIRECT, code_challenge=challenge.rstrip(b"=").decode(),
        code_challenge_method="S256", state=secrets.token_hex(8)))
    page = opener.open(auth).read().decode()
    form = re.search(r'<form[^>]*id="kc-form-login"[^>]*action="([^"]+)"', page)
    if not form:
        sys.exit("Keycloak login form not found; is the kb realm imported?")
    try:
        opener.open(html.unescape(form.group(1)), urllib.parse.urlencode(dict(
            username="demo", password="demo-password", credentialId="")).encode())
        sys.exit("Keycloak did not redirect back to the app; wrong password?")
    except StopIteration as stop:
        query = urllib.parse.urlsplit(str(stop.args[0])).query
        code = urllib.parse.parse_qs(query)["code"][0]
    token = json.load(urllib.request.urlopen(KC + "/token", urllib.parse.urlencode(dict(
        grant_type="authorization_code", client_id="kb-web", code=code,
        redirect_uri=REDIRECT, code_verifier=verifier)).encode()))
    return token["access_token"]


def call(method, path, token=None, body=None, headers=None):
    h = {"Authorization": f"Bearer {token}"} if token else {}
    if isinstance(body, dict):
        body = json.dumps(body).encode()
        h["content-type"] = "application/json"
    h.update(headers or {})
    req = urllib.request.Request(APP + path, body, h, method=method)
    return urllib.request.urlopen(req, timeout=600)


def documents(token):
    items = json.load(call("GET", "/v1/documents?limit=100", token))["items"]
    return {item["title"]: item["status"] for item in items}


def main():
    samples = sys.argv[1]
    question = sys.argv[2] if len(sys.argv) > 2 else QUESTION_DEFAULT

    token = sign_in()
    print("signed in as demo")

    have = documents(token)
    for name in sorted(os.listdir(samples)):
        if name in have or not name.endswith(".md"):
            continue
        data = open(os.path.join(samples, name), "rb").read()
        upload = json.load(call("POST", "/v1/uploads", token, dict(
            filename=name, contentType="text/markdown", sizeBytes=len(data))))
        url = urllib.parse.urlsplit(upload["uploadUrl"])  # signed; no bearer token
        call("PUT", f"{url.path}?{url.query}", None, data, {"content-type": "text/markdown"})
        print("uploaded", name)

    start = time.time()
    while True:
        docs = documents(token)
        if docs and all(status == "READY" for status in docs.values()):
            print(f"documents READY after {time.time() - start:.0f}s: {sorted(docs)}")
            break
        if "FAILED" in docs.values() or time.time() - start > 300:
            sys.exit(f"ingestion did not finish: {docs}")
        time.sleep(2)

    print(f"\nQ: {question}")
    start, first, answer, kind, last = time.time(), None, [], None, {}
    resp = call("POST", "/v1/chat", token, dict(message=question), {"accept": "text/event-stream"})
    for raw in resp:
        line = raw.decode().rstrip("\n")
        if line.startswith("event: "):
            kind = line[7:]
        elif line.startswith("data: "):
            data, at = json.loads(line[6:]), time.time() - start
            if kind == "text":  # answer chunks: event: text / data: {"delta": "..."}
                first = first if first is not None else at
                answer.append(data.get("delta", ""))
            elif kind == "citation":
                print(f"  [{at:5.1f}s] citation ref {data.get('ref')}: {data.get('title')}")
            else:
                print(f"  [{at:5.1f}s] {kind}: {json.dumps(data)[:160]}")
            last = {"kind": kind, **data}
    print(f"\nA (first text at {first or 0:.1f}s, done at {time.time() - start:.1f}s):")
    print("".join(answer) or "(no text)")
    if last.get("kind") != "done" or last.get("stopReason") == "error" or not answer:
        sys.exit("chat turn failed")


if __name__ == "__main__":
    main()
