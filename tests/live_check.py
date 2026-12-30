"""Prüft die veröffentlichte Seite ohne Login: lädt fehlerfrei, agents.json ist da,
Suche ab Jita liefert Agenten mit Sprungzahlen.

    python tests/live_check.py https://markussauck-hub.github.io/eve-agent-finder/
"""
import sys
from playwright.sync_api import sync_playwright

url = sys.argv[1].rstrip("/") + "/"
with sync_playwright() as pw:
    b = pw.chromium.launch()
    pg = b.new_page(viewport={"width": 1500, "height": 900})
    errors = []
    pg.on("pageerror", lambda e: errors.append(str(e)))
    pg.goto(url)
    pg.wait_for_function("document.querySelector('#status').textContent.startsWith('Bereit') || document.querySelector('#status').textContent.includes('nicht')", timeout=60000)
    status = pg.text_content("#status")
    pg.fill("#sys", "Jita")
    pg.dispatch_event("#sys", "change")
    pg.wait_for_timeout(800)
    count = pg.text_content("#rcount")
    first = " ".join((pg.locator("#rows tr").first.inner_text() or "").split())
    pg.fill("#sys", "Amarr")
    pg.dispatch_event("#sys", "change")
    pg.wait_for_timeout(800)
    count2 = pg.text_content("#rcount")
    pg.screenshot(path="live.png")
    b.close()

lines = [f"Status: {status}", f"Ab Jita: {count}", f"Erste Zeile: {first[:120]}", f"Ab Amarr: {count2}"]
print("\n".join(lines))
ok = (not errors and status.startswith("Bereit") and "ab Jita" in count and "ab Amarr" in count2
      and not count.startswith("0 ") and "Jita" in first)
msg = "%0A".join(lines + ([f"JS-Fehler: {errors}"] if errors else []))
print(f"::{'notice' if ok else 'error'} title=Live-Test::{msg}")
sys.exit(0 if ok else 1)
