#!/usr/bin/env python3
"""Optional browser check (needs Python Playwright with Chromium; not a project dependency).

Run by smoke-local-server.sh through SMOKE_HOOK against the one-port server:
the built app must work under its Content-Security-Policy. Signs in as the
Owner, opens several screens and fails on any CSP violation or page error.
Environment: SMOKE_BASE, SMOKE_OWNER_USER, SMOKE_OWNER_PASS.
"""
import os
import re
import sys

from playwright.sync_api import sync_playwright

base = os.environ["SMOKE_BASE"]
user = os.environ["SMOKE_OWNER_USER"]
password = os.environ["SMOKE_OWNER_PASS"]
problems = []

with sync_playwright() as p:
    browser = p.chromium.launch()
    page = browser.new_context(viewport={"width": 1440, "height": 900}).new_page()
    page.on("pageerror", lambda e: problems.append(f"page error: {e}"))
    page.on("console", lambda m: problems.append(f"console: {m.text}") if "Content Security Policy" in m.text or "Content-Security-Policy" in m.text else None)
    page.add_init_script(
        "window.__csp = []; document.addEventListener('securitypolicyviolation',"
        " e => window.__csp.push(e.violatedDirective + ' ' + e.blockedURI));"
    )
    response = page.goto(base + "/")
    csp = response.headers.get("content-security-policy", "")
    if "script-src 'self' 'sha256-" not in csp:
        problems.append(f"no CSP with a script hash on the page: {csp!r}")
    page.wait_for_load_state("load")
    page.wait_for_timeout(1000)
    if not page.evaluate("document.documentElement.dataset.theme"):
        problems.append("the inline theme script did not run (blocked by the policy?)")
    page.get_by_label(re.compile("Username", re.I)).fill(user)
    page.get_by_label(re.compile("^Password", re.I)).fill(password)
    page.get_by_role("button", name=re.compile("Sign in", re.I)).click()
    page.wait_for_timeout(1500)
    if page.get_by_role("button", name=re.compile("Sign in", re.I)).count() > 0:
        problems.append("sign-in did not work")
    visited = 0
    links = page.get_by_role("link")
    hrefs = []
    for i in range(links.count()):
        href = links.nth(i).get_attribute("href")
        if href and href.startswith("/") and href not in hrefs:
            hrefs.append(href)
    for href in hrefs[:15]:
        # No "networkidle": the live stream keeps one request open by design.
        page.goto(base + href)
        page.wait_for_load_state("load")
        page.wait_for_timeout(700)
        visited += 1
    page.reload()
    page.wait_for_load_state("load")
    page.wait_for_timeout(1500)
    if page.get_by_role("button", name=re.compile("Sign in", re.I)).count() > 0:
        problems.append("the session did not survive a reload (refresh cookie)")
    problems.extend(f"CSP violation: {v}" for v in page.evaluate("window.__csp"))
    browser.close()

if problems:
    print("BROWSER CSP CHECK FAILED:\n  " + "\n  ".join(dict.fromkeys(problems)))
    sys.exit(1)
print(f"BROWSER CSP CHECK OK: signed in, {visited} screens opened, no CSP violation, no page error")
