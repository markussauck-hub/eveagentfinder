# EVE Agent Finder

Agenten finden wie in der Agency – nur bequemer. Teil der LincolnSoft-Tools neben
[Price Checker](https://markussauck-hub.github.io/eve-price-checker/),
[Invention Helper](https://markussauck-hub.github.io/eve-invention-helper/) und
[Asset Radar](https://markussauck-hub.github.io/eve-asset-radar/).

**Live:** https://markussauck-hub.github.io/eve-agent-finder/

## Was es kann
- **Sprünge ab deinem System** (eintippen oder per Login übernehmen), wahlweise nur über Highsec.
- **Filter:** Level, Art (Security, Distribution, Mining, Forschung), Locator, Fraktion, Sicherheit, Station/Weltraum, Freitext.
- **Zugang pro Agent** mit deinen Standings und Social-Skills (Login): offen, gesperrt oder wie viel fehlt.
- **Nächsten Agenten freischalten:** Welche Corp auf dem Ziel-Level am wenigsten fehlt, ob ein Skill-Level reicht und bei welchem offenen Agenten du dafür Missionen machst.
- **Deine Fraktionen:** rohe und effektive Standings, welches Level sie öffnen, Gegnerpaare.
- **Favoriten** (★) und Systemnamen kopieren.

## Standing-Regeln
Nach [EVE University – Standings](https://wiki.eveuniversity.org/Standings):
benötigt effektiv L2 1,0 · L3 3,0 · L4 5,0 · L5 7,0; zählt das beste von Agent, Corp und Fraktion;
ab Level 2 sperrt jedes Standing von −2 oder schlechter. Effektiv = roh + (10 − roh) × 0,04 × Skill
(Connections, bei Piraten Criminal Connections, bei negativ Diplomacy).

## Login
Optional, nur Lesezugriff: `esi-skills.read_skills.v1`, `esi-characters.read_standings.v1`,
`esi-location.read_location.v1`. Der Login wird mit den anderen LincolnSoft-Tools geteilt.
Beide EVE-Developer-Apps (github.io und lincolnsoft.de) brauchen diese Scopes.

## Aufbau
- `src/` – Quellen; `python src/assemble.py ../eve-price-checker/web/index.html index.html` baut `index.html`
  (Stil, Kopf, Sound und SSO kommen aus dem Price Checker).
- `build_agents.py` – baut `agents.json` aus dem Fuzzwork-SDE (läuft im Workflow, wöchentlich neu).
- `tests/live_check.py` – Test der veröffentlichten Seite nach jedem Deploy.

EVE Online © CCP hf. Dieses Tool steht in keiner Verbindung zu CCP.
