#!/usr/bin/env python3
"""
Baut agents.json für den EVE Agent Finder aus dem Fuzzwork-SDE-Dump:
Agenten (Level, Abteilung, Corp, Fraktion, Station/System, Typ), Systeme mit Sicherheit,
Sprungverbindungen (für die Sprungzählung im Browser), Regionen, Corps und Fraktionen.

    python build_agents.py --out site/agents.json
    python build_agents.py --local ./sde_csv --out agents.json   # CSVs lokal statt Download

Nur Standardbibliothek.
"""
import argparse
import csv
import io
import json
import sys
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

SDE_URL = "https://www.fuzzwork.co.uk/dump/latest/csv/"
USER_AGENT = "EVE-Agent-Finder/1.0 (GitHub Pages build; github.com/markussauck-hub/eve-agent-finder)"
csv.field_size_limit(min(sys.maxsize, 2**31 - 1))


def rows(name, local_dir=None):
    if local_dir:
        text = (Path(local_dir) / f"{name}.csv").read_text(encoding="utf-8-sig")
    else:
        url = f"{SDE_URL}{name}.csv"
        print(f"Lade {url}", flush=True)
        req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
        with urllib.request.urlopen(req, timeout=300) as resp:
            text = resp.read().decode("utf-8-sig")
    reader = csv.reader(io.StringIO(text, newline=""))
    header = [h.strip().lower() for h in next(reader)]
    for row in reader:
        yield dict(zip(header, row))


def to_int(v):
    try:
        return int(float(v))
    except (TypeError, ValueError):
        return None


def to_float(v):
    try:
        return float(v)
    except (TypeError, ValueError):
        return None


def build(local_dir=None):
    names = {to_int(r.get("itemid")): r.get("itemname", "") for r in rows("invNames", local_dir)}

    factions = {}
    for r in rows("chrFactions", local_dir):
        fid = to_int(r.get("factionid"))
        if fid:
            factions[fid] = r.get("factionname") or names.get(fid) or f"#{fid}"

    corps = {}
    for r in rows("crpNPCCorporations", local_dir):
        cid = to_int(r.get("corporationid"))
        if cid:
            corps[cid] = [names.get(cid) or f"Corp #{cid}", to_int(r.get("factionid")) or 0]

    divisions = {}
    for r in rows("crpNPCDivisions", local_dir):
        did = to_int(r.get("divisionid"))
        if did:
            divisions[did] = r.get("divisionname") or f"#{did}"

    types = {}
    for r in rows("agtAgentTypes", local_dir):
        tid = to_int(r.get("agenttypeid"))
        if tid:
            types[tid] = r.get("agenttype") or f"#{tid}"

    regions = {}
    for r in rows("mapRegions", local_dir):
        rid = to_int(r.get("regionid"))
        if rid:
            regions[rid] = r.get("regionname") or f"#{rid}"

    systems = {}
    for r in rows("mapSolarSystems", local_dir):
        sid = to_int(r.get("solarsystemid"))
        if sid:
            sec = to_float(r.get("security"))
            systems[sid] = [r.get("solarsystemname") or f"#{sid}", to_int(r.get("regionid")) or 0,
                            round(sec, 3) if sec is not None else None]

    stations = {}
    for r in rows("staStations", local_dir):
        st = to_int(r.get("stationid"))
        if st:
            stations[st] = [r.get("stationname") or names.get(st) or f"#{st}", to_int(r.get("solarsystemid")) or 0]

    in_space = {}
    try:
        for r in rows("agtAgentsInSpace", local_dir):
            aid = to_int(r.get("agentid"))
            if aid:
                in_space[aid] = to_int(r.get("solarsystemid"))
    except Exception as e:  # noqa: BLE001 – Tabelle ist optional
        print(f"  agtAgentsInSpace nicht verfügbar ({e})", flush=True)

    agents, used_st, skipped = [], set(), 0
    for r in rows("agtAgents", local_dir):
        aid = to_int(r.get("agentid"))
        if not aid:
            continue
        loc = to_int(r.get("locationid"))
        if loc in stations:
            st, sysid = loc, stations[loc][1]
            used_st.add(st)
        elif loc in systems:
            st, sysid = 0, loc
        elif aid in in_space and in_space[aid] in systems:
            st, sysid = 0, in_space[aid]
        else:
            skipped += 1
            continue
        corp = to_int(r.get("corporationid")) or 0
        agents.append([
            aid, names.get(aid) or f"Agent #{aid}", to_int(r.get("level")) or 1,
            to_int(r.get("divisionid")) or 0, corp, st, sysid,
            to_int(r.get("agenttypeid")) or 0, 1 if str(r.get("islocator", "")).strip().lower() in ("1", "true") else 0,
        ])

    # Sprünge: ungerichtet, jede Verbindung einmal
    jumps = set()
    for r in rows("mapSolarSystemJumps", local_dir):
        a, b = to_int(r.get("fromsolarsystemid")), to_int(r.get("tosolarsystemid"))
        if a and b and a in systems and b in systems:
            jumps.add((min(a, b), max(a, b)))

    # nur Systeme mit Sprüngen oder Agenten ausgeben (k-space), spart Platz
    used_sys = {s for j in jumps for s in j} | {a[6] for a in agents}
    print(f"  {len(agents)} Agenten ({skipped} ohne auflösbaren Ort übersprungen), {len(used_st)} Stationen, "
          f"{len(used_sys)} Systeme, {len(jumps)} Sprungverbindungen", flush=True)
    return {
        "source": "Fuzzwork SDE dump (fuzzwork.co.uk/dump/latest/csv/)",
        "factions": {str(k): v for k, v in sorted(factions.items())},
        "corps": {str(k): v for k, v in sorted(corps.items()) if k in {a[4] for a in agents}},
        "divisions": {str(k): v for k, v in sorted(divisions.items())},
        "types": {str(k): v for k, v in sorted(types.items())},
        "regions": {str(k): v for k, v in sorted(regions.items()) if k in {systems[s][1] for s in used_sys}},
        "systems": {str(s): systems[s] for s in sorted(used_sys)},
        "stations": {str(s): stations[s] for s in sorted(used_st)},
        "jumps": sorted(jumps),
        "agents": sorted(agents, key=lambda a: a[0]),
    }


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--out", default="agents.json")
    ap.add_argument("--local", help="Ordner mit lokalen SDE-CSVs statt Download")
    args = ap.parse_args()
    data = build(args.local)
    if len(data["agents"]) < 1000 or len(data["jumps"]) < 1000:
        sys.exit("Zu wenige Agenten oder Sprünge – Datenquelle prüfen.")
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    data = {"generated": datetime.now(timezone.utc).isoformat(timespec="seconds"), **data}
    out.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"Geschrieben: {out} ({out.stat().st_size / 1024:.0f} KB)")


if __name__ == "__main__":
    main()
