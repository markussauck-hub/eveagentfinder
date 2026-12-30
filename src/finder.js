
// ---------------------------------------------------------------- Agent Finder
// Standing-Regeln (EVE University, Standings):
//  · Agenten akzeptieren die höchste deiner drei Standings: zum Agenten, zu seiner Corp oder zu seiner Fraktion.
//  · Benötigt (effektiv): L1 keine, L2 1.0, L3 3.0, L4 5.0, L5 7.0. Ist eine der drei −2 oder schlechter, sperrt der Agent ab Level 2.
//  · Effektiv = roh + (10 − roh) × 0,04 × Skill (Connections bei positiv, Criminal Connections bei Piraten, Diplomacy bei negativ).
const LVL_REQ = [null, -10, 1, 3, 5, 7];
const SK = { connections: 3359, diplomacy: 3357, criminal: 3361 };
const PIRATES = new Set([500010, 500011, 500012, 500019, 500020]);     // Guristas, Angel, Blood Raider, Sansha, Serpentis
const RIVALS = [[500003, 500002], [500001, 500004]];                     // Faction-Warfare-Gegner: Amarr–Minmatar, Caldari–Gallente
const STANDING_SCOPE = "esi-characters.read_standings.v1";
const LOC_SCOPE = "esi-location.read_location.v1";
const SPECIAL_TYPES = /NonAgent|Tutorial|Storyline|Event|Aura|Heraldry/i;
const CATS = [["sec", "Security", /security/i], ["dist", "Distribution", /distribution/i], ["mine", "Mining", /mining/i],
              ["rnd", "Forschung", /research|r&d|development/i], ["oth", "Andere", null]];
const PAGE = 100;
const ROMAN = ["0", "I", "II", "III", "IV", "V"];

let D = null, AG = [], ADJ = new Map(), SYS_BY_NAME = new Map();
let origin = null, dist = new Map(), shown = PAGE;
let ST = null;                     // { agent: Map, corp: Map, faction: Map } – rohe Standings
let sortKey = store.get("sort", "jumps"), sortDir = store.get("dir", 1);
const favs = new Set(store.get("favs", []));
let selLv = new Set(store.get("lv", [1, 2, 3, 4, 5])), selCat = new Set(store.get("cat", CATS.map((c) => c[0])));

const secRound = (s) => s == null ? null : (s > 0 && s < 0.05 ? 0.1 : Math.round(s * 10) / 10);
const secTxt = (s) => s == null ? "?" : secRound(s).toFixed(1);
const secCol = (s) => s == null ? "var(--muted)" : s >= 0.85 ? "#2fefef" : s >= 0.65 ? "#3cdc8a" : s >= 0.45 ? "#8fe03a" : s > 0 ? "#f0a030" : "#f04a4a";
const isHigh = (s) => s != null && s >= 0.45;
const fmt2 = (n) => n.toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const signed = (n) => `${n >= 0 ? "+" : "−"}${fmt2(Math.abs(n))}`;

// ESI mit Token
async function esiAuth(url) {
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(url, { headers: { Authorization: `Bearer ${await EveSSO.accessToken()}` } });
    if (res.ok) return res;
    if (res.status === 401) throw new Error("Token ungültig – bitte neu anmelden");
    if (res.status === 403) throw new Error("kein Zugriff – Berechtigung fehlt");
    if (attempt >= 3 || ![420, 429, 502, 503, 504].includes(res.status)) throw new Error(`HTTP ${res.status}`);
    await sleep(1000 * attempt);
  }
}

// ---- Standings und Skills
function skillLv(id) { return EveSSO.state().skills?.[id] ?? 0; }
function effective(raw, factionId) {
  if (raw == null) raw = 0;
  const lv = raw < 0 ? skillLv(SK.diplomacy) : PIRATES.has(factionId) ? skillLv(SK.criminal) : skillLv(SK.connections);
  return raw + (10 - raw) * 0.04 * lv;
}
// rohes Standing, das man mit Skill-Level lv braucht, um effektiv R zu erreichen (positiver Bereich)
const rawNeeded = (R, lv) => { const c = 0.04 * lv; return (R - 10 * c) / (1 - c); };

function access(a) {
  if (!ST) return null;
  const f = a.faction;
  const vals = [effective(ST.agent.get(a.id), f), effective(ST.corp.get(a.corp), f), effective(ST.faction.get(f), f)];
  const best = Math.max(...vals), req = LVL_REQ[a.lvl] ?? 99;
  const blocked = a.lvl >= 2 && vals.some((v) => v <= -2);
  const ok = !blocked && (a.lvl === 1 || best >= req);
  return { ok, best, req, blocked, gap: ok ? 0 : blocked ? null : req - best,
           via: best === vals[0] ? "Agent" : best === vals[1] ? "Corp" : "Fraktion" };
}

async function loadStandings(force = false) {
  const st = EveSSO.state();
  if (!st.char || !EveSSO.hasScope(STANDING_SCOPE)) { ST = null; return; }
  if (ST && !force && ST.char === st.char.id && Date.now() - ST.at < 10 * 60000) return;
  setStatus("Lade Standings …", "busy");
  const list = await (await esiAuth(`${ESI}/characters/${st.char.id}/standings/?datasource=tranquility`)).json();
  ST = { char: st.char.id, at: Date.now(), agent: new Map(), corp: new Map(), faction: new Map() };
  for (const s of list) (s.from_type === "agent" ? ST.agent : s.from_type === "faction" ? ST.faction : ST.corp).set(s.from_id, s.standing);
}

async function loadLocation() {
  const st = EveSSO.state();
  if (!st.char || !EveSSO.hasScope(LOC_SCOPE)) return false;
  const loc = await (await esiAuth(`${ESI}/characters/${st.char.id}/location/?datasource=tranquility`)).json();
  if (!D.systems[loc.solar_system_id]) return false;
  setOrigin(loc.solar_system_id);
  return true;
}

// ---- Sprünge (Breitensuche über das Sternentor-Netz)
function bfs(from, highOnly) {
  const d = new Map([[from, 0]]), q = [from];
  for (let i = 0; i < q.length; i++) {
    const s = q[i], n0 = d.get(s) + 1;
    for (const n of ADJ.get(s) || []) {
      if (d.has(n) || (highOnly && !isHigh(D.systems[n][2]))) continue;
      d.set(n, n0); q.push(n);
    }
  }
  return d;
}
function setOrigin(sysId) {
  origin = sysId;
  $("sys").value = D.systems[sysId][0];
  store.set("origin", sysId);
  dist = bfs(sysId, $("hs").checked);
  shown = PAGE;
  render();
}

// ---- Anzeige
function catOf(divName) {
  for (const [k, , re] of CATS) if (re && re.test(divName || "")) return k;
  return "oth";
}
function filtered() {
  const q = $("q").value.trim().toLowerCase(), fac = Number($("fac").value) || 0, secf = $("secf").value, where = $("where").value;
  const special = $("special").checked, usable = $("usable").checked && ST, favOnly = $("favonly").checked, locOnly = $("loconly").checked;
  const maxj = Number($("maxj").value);
  return AG.filter((a) => {
    if (!selLv.has(a.lvl) || !selCat.has(a.cat)) return false;
    if (!special && a.special) return false;
    if (locOnly && !a.locator) return false;
    if (fac && a.faction !== fac) return false;
    if (where === "station" && !a.st) return false;
    if (where === "space" && a.st) return false;
    if (secf === "high" && !isHigh(a.sec)) return false;
    if (secf === "low" && !(a.sec != null && a.sec < 0.45 && a.sec >= 0.05)) return false;
    if (secf === "null" && !(a.sec != null && a.sec < 0.05)) return false;
    if (favOnly && !favs.has(a.id)) return false;
    if (origin != null) { const j = dist.get(a.sys); if (j == null || j > maxj) return false; }
    if (usable && !access(a)?.ok) return false;
    if (q && !a.hay.includes(q)) return false;
    return true;
  });
}

function sortRows(rows) {
  const val = (a) => sortKey === "jumps" ? dist.get(a.sys) ?? 1e9 : sortKey === "lvl" ? a.lvl
    : sortKey === "access" ? (access(a)?.gap ?? 99) : sortKey === "name" ? a.name.toLowerCase()
    : sortKey === "corp" ? a.corpName.toLowerCase() : a.sysName.toLowerCase();
  return rows.sort((x, y) => {
    const a = val(x), b = val(y);
    return (a < b ? -1 : a > b ? 1 : (y.lvl - x.lvl) || (x.name < y.name ? -1 : 1)) * (a === b ? 1 : sortDir);
  });
}

function accCell(a) {
  const r = access(a);
  if (!r) return `<span class="acc unk" title="Mit EVE anmelden, um deine Standings zu prüfen">${a.lvl === 1 ? "offen" : `braucht ${fmt2(LVL_REQ[a.lvl])}`}</span>`;
  if (r.ok) return `<span class="acc ok" title="Freigeschaltet über ${r.via} (effektiv ${fmt2(r.best)})">✔ offen</span>`;
  if (r.blocked) return `<span class="acc no" title="Mindestens ein Standing (Agent, Corp oder Fraktion) ist −2 oder schlechter">✘ gesperrt</span>`;
  return `<span class="acc no" title="Benötigt ${fmt2(r.req)} effektiv, du hast ${fmt2(r.best)} (beste: ${r.via})">✘ fehlt ${fmt2(r.gap)}</span>`;
}

function render() {
  if (!D) return;
  const rows = sortRows(filtered());
  document.querySelectorAll("#at th[data-k]").forEach((th) => {
    if (th.dataset.k === sortKey) th.setAttribute("aria-sort", sortDir > 0 ? "ascending" : "descending"); else th.removeAttribute("aria-sort");
  });
  $("rows").innerHTML = rows.slice(0, shown).map((a) => {
    const j = origin != null ? dist.get(a.sys) : null;
    return `<tr class="${favs.has(a.id) ? "fav" : ""}">
      <td><button class="star" type="button" data-fav="${a.id}" aria-pressed="${favs.has(a.id)}" title="Favorit">★</button></td>
      <td class="ag">${esc(a.name)}${a.locator ? `<span class="tag" title="Locator-Agent: findet andere Spieler">LOCATOR</span>` : ""}${a.special ? `<span class="tag">${esc(a.typeName)}</span>` : ""}<span class="sub">${esc(a.divName)}</span></td>
      <td><span class="lvl l${a.lvl}">L${a.lvl}</span></td>
      <td class="co hide-s">${esc(a.corpName)}<span class="sub">${esc(a.facName)}</span></td>
      <td class="loc"><span class="sec" style="color:${secCol(a.sec)}">${secTxt(a.sec)}</span>${esc(a.sysName)}<span class="sub">${a.st ? esc(a.stName) : "im Weltraum"} · ${esc(a.regName)}</span></td>
      <td>${j == null ? "–" : j}</td>
      <td>${accCell(a)}</td>
      <td class="hide-s"><button class="btn-ghost copy" type="button" data-copy="${esc(a.sysName)}" title="Systemname kopieren – im Spiel in die Suche einfügen und Ziel setzen">KOPIEREN</button></td>
    </tr>`;
  }).join("") || `<tr><td colspan="8" class="dim" style="text-align:center;padding:18px">Keine Agenten mit diesen Filtern${origin != null ? " – max. Sprünge erhöhen?" : ""}</td></tr>`;
  $("rcount").textContent = `${fmt(rows.length)} Treffer` + (origin != null ? ` · ab ${D.systems[origin][0]}${$("hs").checked ? " (nur Highsec)" : ""}` : " · Start-System wählen für Sprünge");
  $("more").innerHTML = rows.length > shown ? `<button class="btn-ghost" id="more-btn" type="button">${fmt(rows.length - shown)} WEITERE ANZEIGEN</button>` : "";
  $("more-btn")?.addEventListener("click", () => { shown += PAGE; render(); });
  renderPlan();
  renderFactions();
}

// ---- Plan: welcher Agent auf Ziel-Level ist am schnellsten erreichbar?
function renderPlan() {
  const box = $("plan-body"), st = EveSSO.state();
  if (!st.char) { box.innerHTML = `Mit EVE anmelden: Dann rechne ich aus deinen Standings und Social-Skills aus, welcher Agent auf dem Ziel-Level am wenigsten fehlt und wie du ihn freischaltest.`; return; }
  if (!EveSSO.hasScope(STANDING_SCOPE)) { box.innerHTML = `Die Anmeldung erlaubt noch keine Standings. <button class="btn-ghost go" id="plan-login" type="button">STANDINGS FREIGEBEN</button>`; $("plan-login").onclick = () => EveSSO.login(); return; }
  if (!ST) { box.textContent = "Lade Standings …"; return; }

  const L = Number($("plv").value), cat = $("pcat").value, R = LVL_REQ[L], maxj = Number($("maxj").value);
  const cand = AG.filter((a) => a.lvl === L && !a.special && (!cat || a.cat === cat) && (origin == null || (dist.get(a.sys) ?? 1e9) <= maxj));
  const open = cand.filter((a) => access(a).ok);
  // je Corp: bestes effektives Standing (Corp oder Fraktion) und nächster Agent
  const byCorp = new Map();
  for (const a of cand) {
    const r = access(a);
    if (r.ok || r.blocked) continue;
    const j = origin != null ? dist.get(a.sys) ?? 1e9 : 0;
    const g = byCorp.get(a.corp);
    if (!g || r.gap < g.gap - 1e-9 || (Math.abs(r.gap - g.gap) < 1e-9 && j < g.j)) byCorp.set(a.corp, { a, gap: r.gap, j, best: r.best });
  }
  const list = [...byCorp.values()].sort((x, y) => x.gap - y.gap || x.j - y.j).slice(0, 5);
  const conn = skillLv(SK.connections), crim = skillLv(SK.criminal);

  const optHtml = (o, i) => {
    const a = o.a, pirate = PIRATES.has(a.faction), skillName = pirate ? "Criminal Connections" : "Connections", lv = pirate ? crim : conn;
    const rawCorp = ST.corp.get(a.corp) ?? 0, rawFac = ST.faction.get(a.faction) ?? 0;
    const viaFac = effective(rawFac, a.faction) >= effective(rawCorp, a.faction);
    const raw = viaFac ? rawFac : rawCorp;
    const lines = [];
    // 1) reicht ein Skill?
    for (let n = lv + 1; n <= 5; n++) {
      const c = 0.04 * n;
      if (raw >= 0 && raw + (10 - raw) * c >= R) { lines.push(`<p>⚡ <b>${skillName} auf ${ROMAN[n]} trainieren reicht</b>: Dann sind ${fmt2(raw)} roh effektiv ${fmt2(raw + (10 - raw) * c)}.</p>`); break; }
    }
    // 2) wie viel rohes Standing fehlt bei aktuellem Skill
    const need = rawNeeded(R, lv);
    lines.push(`<p>Bei ${skillName} ${ROMAN[lv]} brauchst du roh <b>${fmt2(need)}</b> zu ${viaFac ? `der Fraktion ${esc(a.facName)}` : esc(a.corpName)} – du hast ${fmt2(raw)} (${signed(need - raw)}).</p>`);
    // 3) wo kann man dafür arbeiten?
    const helpers = AG.filter((b) => b.corp === a.corp && b.lvl < L && !b.special && access(b).ok && (origin == null || dist.has(b.sys)))
      .sort((x, y) => (y.lvl - x.lvl) || ((dist.get(x.sys) ?? 0) - (dist.get(y.sys) ?? 0)));
    const h = helpers[0];
    if (h) lines.push(`<p>Weg: Missionen für <b>${esc(h.name)}</b> (L${h.lvl}, ${esc(h.divName)}) in ${esc(h.sysName)}${origin != null ? `, ${dist.get(h.sys)} Sprünge` : ""} – bringt Corp-Standing bei ${esc(a.corpName)}.</p>`);
    else lines.push(`<p>Kein offener Agent dieser Corp in Reichweite – zuerst über die Fraktion oder einen L1-Agenten der Corp gehen.</p>`);
    return `<div class="opt${i === 0 ? " best" : ""}">
      <h4>${esc(a.corpName)} <span class="gap">fehlt ${fmt2(o.gap)}</span></h4>
      <p>Ziel: <b>${esc(a.name)}</b> (L${L}, ${esc(a.divName)}) in <span style="color:${secCol(a.sec)}">${secTxt(a.sec)}</span> ${esc(a.sysName)}${origin != null ? ` · ${o.j} Sprünge` : ""} · ${esc(a.facName)}</p>
      ${lines.join("")}
      <button class="btn-ghost go" type="button" data-corp="${esc(a.corpName)}">AGENTEN DIESER CORP ZEIGEN</button>
    </div>`;
  };

  box.innerHTML = (open.length ? `<p>✔ Schon offen: <b>${fmt(open.length)}</b> Agenten auf Level ${L}${origin != null ? " in Reichweite" : ""}.</p>` : "")
    + (list.length ? list.map(optHtml).join("") : `<p>Keine gesperrten Level-${L}-Agenten${origin != null ? " in Reichweite" : ""}${open.length ? " – alles offen" : ""}.</p>`)
    + `<div class="note">Normale Missionen bringen Standing bei <b>Agent und Corp</b> – ohne Nebenwirkungen. Fraktions-Standing gibt es über Storyline-Missionen (etwa jede 16. Mission) und Epic Arcs. Storylines verschieben zusätzlich die Standings bei befreundeten und verfeindeten Fraktionen (siehe unten), Epic Arcs nicht.</div>`;
}

// ---- Fraktionen: deine Standings, was sie freischalten, und Gegner
function renderFactions() {
  const box = $("facs-body");
  if (!ST) { box.innerHTML = `Nach dem EVE-Login siehst du hier deine Fraktions-Standings (roh und effektiv) und welches Agenten-Level sie dir bei allen Corps der Fraktion öffnen.`; return; }
  const fname = (id) => D.factions[id] || `#${id}`;
  const enemies = (id) => RIVALS.filter((p) => p.includes(id)).map((p) => fname(p[0] === id ? p[1] : p[0]));
  const ids = [...new Set(AG.map((a) => a.faction).filter(Boolean))].sort((a, b) => (ST.faction.get(b) ?? 0) - (ST.faction.get(a) ?? 0));
  const lvlOpen = (e) => { let l = 1; for (let i = 2; i <= 5; i++) if (e >= LVL_REQ[i]) l = i; return e <= -2 ? 0 : l; };
  box.innerHTML = `<table><thead><tr><th>Fraktion</th><th>roh</th><th>effektiv</th><th>öffnet</th></tr></thead><tbody>` + ids.map((id) => {
    const raw = ST.faction.get(id), e = effective(raw, id), l = lvlOpen(e), en = enemies(id);
    const rel = [PIRATES.has(id) ? "Piraten – Criminal Connections" : "", en.length ? `Gegner: ${en.join(", ")}` : ""].filter(Boolean).join(" · ");
    return `<tr><td>${esc(fname(id))}${rel ? `<span class="rel">${esc(rel)}</span>` : ""}</td><td class="${raw == null ? "dim" : raw >= 0 ? "pos" : "neg"}">${raw == null ? "–" : fmt2(raw)}</td>
      <td class="${e >= 0 ? "pos" : "neg"}">${fmt2(e)}</td><td>${l ? `L${l}` : "<span class='neg'>gesperrt</span>"}</td></tr>`;
  }).join("") + `</tbody></table>
  <div class="note"><b>Wie Fraktionen zusammenhängen:</b> Steigt dein Standing bei einer Fraktion durch eine Storyline, steigt es auch etwas bei deren Freunden und sinkt bei deren Gegnern. Laut CCP bringt z. B. eine Minmatar-Storyline auch etwas bei Gallente, Sisters of EVE und Thukker. Die festen Gegnerpaare sind Amarr ↔ Minmatar und Caldari ↔ Gallente. Die genauen Werte veröffentlicht CCP nicht als Daten – im Spiel: Fraktion → Info → Reiter „Standings“. Wer mit allen Empires gut bleiben will, setzt auf Corp-Standing und Epic Arcs.</div>`;
}

// ---- Laden
async function initFinder() {
  setStatus("Lade Agenten-Daten …", "busy");
  try {
    const res = await fetch("agents.json", { cache: "no-cache" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    D = await res.json();
  } catch (e) { setStatus(`agents.json konnte nicht geladen werden (${e.message})`, "err"); return; }

  for (const [a, b] of D.jumps) {
    (ADJ.get(a) || ADJ.set(a, []).get(a)).push(b);
    (ADJ.get(b) || ADJ.set(b, []).get(b)).push(a);
  }
  for (const [id, s] of Object.entries(D.systems)) SYS_BY_NAME.set(s[0].toLowerCase(), Number(id));
  AG = D.agents.map(([id, name, lvl, div, corp, st, sys, type, locator]) => {
    const c = D.corps[corp] || [`Corp #${corp}`, 0], s = D.systems[sys] || [`#${sys}`, 0, null];
    const divName = D.divisions[div] || "", typeName = D.types[type] || "";
    const a = { id, name, lvl, div, divName, corp, corpName: c[0], faction: c[1], facName: D.factions[c[1]] || "", st, stName: st ? (D.stations[st]?.[0] || `#${st}`) : "",
                sys, sysName: s[0], sec: s[2], regName: D.regions[s[1]] || "", type, typeName, locator: !!locator,
                special: SPECIAL_TYPES.test(typeName), cat: catOf(divName) };
    a.hay = `${a.name} ${a.corpName} ${a.facName} ${a.sysName} ${a.stName} ${a.regName} ${a.divName}`.toLowerCase();
    return a;
  });

  // Bedienelemente
  $("sys-list").innerHTML = [...new Set(AG.map((a) => a.sysName))].sort().map((n) => `<option value="${esc(n)}">`).join("");
  $("lv").innerHTML = [1, 2, 3, 4, 5].map((l) => `<button class="chip" type="button" data-lv="${l}" aria-pressed="${selLv.has(l)}">L${l}</button>`).join("");
  $("cat").innerHTML = CATS.map(([k, n]) => `<button class="chip" type="button" data-cat="${k}" aria-pressed="${selCat.has(k)}">${n}</button>`).join("");
  $("pcat").innerHTML = `<option value="">jede Art</option>` + CATS.filter((c) => c[0] !== "oth").map(([k, n]) => `<option value="${k}">${n}</option>`).join("");
  $("fac").innerHTML = `<option value="">alle</option>` + Object.entries(D.factions).filter(([id]) => AG.some((a) => a.faction === Number(id)))
    .sort((a, b) => a[1].localeCompare(b[1])).map(([id, n]) => `<option value="${id}">${esc(n)}</option>`).join("");
  for (const id of ["hs", "special", "usable", "favonly", "loconly"]) $(id).checked = !!store.get(id, id === "hs");
  for (const id of ["maxj", "fac", "secf", "where", "plv", "pcat"]) { const v = store.get(id, null); if (v != null) $(id).value = v; }

  const saved = store.get("origin", null);
  if (saved && D.systems[saved]) setOrigin(saved); else render();
  setStatus(`Bereit · ${fmt(AG.length)} Agenten · Daten vom ${new Date(D.generated).toLocaleDateString("de-DE")}`, "ok");
}

$("sys").addEventListener("change", () => {
  const id = SYS_BY_NAME.get($("sys").value.trim().toLowerCase());
  if (id) { setOrigin(id); Sound.burst?.(); }
  else if (!$("sys").value.trim()) { origin = null; dist = new Map(); store.set("origin", null); render(); }
  else setStatus(`System „${$("sys").value}“ nicht gefunden`, "warn");
});
$("here").addEventListener("click", async () => {
  const st = EveSSO.state();
  if (!st.char || !EveSSO.hasScope(LOC_SCOPE)) { EveSSO.login(); return; }
  try { if (!(await loadLocation())) setStatus("Dein System ist nicht im Sternentor-Netz (z. B. Wurmloch)", "warn"); else setStatus(`Start: ${D.systems[origin][0]}`, "ok"); }
  catch (e) { setStatus(`Standort: ${e.message}`, "err"); }
});
$("hs").addEventListener("change", () => { store.set("hs", $("hs").checked); if (origin != null) setOrigin(origin); });
for (const id of ["special", "usable", "favonly", "loconly"]) $(id).addEventListener("change", () => { store.set(id, $(id).checked); shown = PAGE; render(); });
for (const id of ["maxj", "fac", "secf", "where", "plv", "pcat"]) $(id).addEventListener("change", () => { store.set(id, $(id).value); shown = PAGE; render(); });
$("q").addEventListener("input", () => { shown = PAGE; render(); });
document.querySelectorAll("#at th[data-k]").forEach((th) => th.addEventListener("click", () => {
  const k = th.dataset.k;
  if (k === sortKey) sortDir = -sortDir; else { sortKey = k; sortDir = k === "lvl" ? -1 : 1; }
  store.set("sort", sortKey); store.set("dir", sortDir); render();
}));
document.addEventListener("click", (ev) => {
  const t = ev.target.closest("[data-lv],[data-cat],[data-fav],[data-copy],[data-corp]");
  if (!t) return;
  if (t.dataset.lv) { const l = Number(t.dataset.lv); selLv.has(l) ? selLv.delete(l) : selLv.add(l); store.set("lv", [...selLv]); t.setAttribute("aria-pressed", selLv.has(l)); }
  else if (t.dataset.cat) { const c = t.dataset.cat; selCat.has(c) ? selCat.delete(c) : selCat.add(c); store.set("cat", [...selCat]); t.setAttribute("aria-pressed", selCat.has(c)); }
  else if (t.dataset.fav) { const id = Number(t.dataset.fav); favs.has(id) ? favs.delete(id) : favs.add(id); store.set("favs", [...favs]); }
  else if (t.dataset.copy) { navigator.clipboard?.writeText(t.dataset.copy).then(() => setStatus(`„${t.dataset.copy}“ kopiert – im Spiel in die Suche einfügen und als Ziel setzen`, "ok"), () => setStatus("Kopieren nicht möglich", "warn")); return; }
  else if (t.dataset.corp) { $("q").value = t.dataset.corp; $("results").scrollIntoView({ behavior: "smooth" }); }
  shown = PAGE; render();
});

EveSSO.onChange(async () => {
  try { await loadStandings(); } catch (e) { setStatus(`Standings: ${e.message}`, "err"); }
  if (D && origin == null && EveSSO.state().char && EveSSO.hasScope(LOC_SCOPE)) { try { await loadLocation(); } catch { /* egal */ } }
  render();
  if (D && ST) setStatus(`Bereit · Standings von ${EveSSO.state().char.name} geladen`, "ok");
});
initFinder();
