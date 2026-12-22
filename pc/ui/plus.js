// Fase 8: vormen, thema's, menu, panelen, lijstjes, sfeerlicht, deurbel.
const html = document.documentElement;

// ------------------------------------------------------------------ hologrammen
const rnd = (() => { let s = 7; return () => (s = (s * 16807) % 2147483647) / 2147483647; })(); // altijd dezelfde vorm
const VORM = {
  hart: (i, n) => { const t = i / n * 6.2832 * 13, s = Math.sqrt(rnd()), z = (rnd() < .5 ? -1 : 1) * Math.sqrt(1 - s * s) * .45, k = s / 15;
    return [16 * Math.sin(t) ** 3 * k, -(13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t)) * k, z]; },
  dna: (i, n) => { const y = (i / n) * 2.5 - 1.25, a = y * 5; if (i % 5 === 0) { const q = Math.round(y * 9) / 9, f = rnd() * 2 - 1; return [Math.cos(q * 5) * .5 * f, q, Math.sin(q * 5) * .5 * f]; }
    const h = i % 2 ? 0 : Math.PI; return [Math.cos(a + h) * .5 + (rnd() - .5) * .07, y, Math.sin(a + h) * .5 + (rnd() - .5) * .07]; },
  saturnus: (i, n) => { if (i < n * .5) { const [x, y, z] = BOL[Math.floor(i * 2)]; return [x * .62, y * .62, z * .62]; }
    const a = rnd() * 6.2832, r = rnd() < .7 ? .85 + rnd() * .28 : 1.2 + rnd() * .14; return [Math.cos(a) * r, Math.sin(a) * r * .28, Math.sin(a) * r]; },
  kubus: (i) => { const v = [rnd() * 2 - 1, rnd() * 2 - 1, rnd() * 2 - 1], as = i % 3; v[as] = i % 2 ? 1 : -1; if (i % 7 < 4) v[(as + 1) % 3] = rnd() < .5 ? 1 : -1; return v.map((x) => x * .72); },
  melkweg: (i) => { const r = Math.pow(rnd(), .7) * 1.35, a = (i % 3) * 2.094 + r * 3.4 + (rnd() - .5) * .55; return [Math.cos(a) * r, (rnd() - .5) * .22 * Math.exp(-r * 2.2), Math.sin(a) * r]; },
  raket: (i, n) => { const a = rnd() * 6.2832, d = i / n; if (d < .55) return [Math.cos(a) * .3, rnd() * 1.3 - .6, Math.sin(a) * .3];
    if (d < .75) { const h = rnd(); return [Math.cos(a) * .3 * (1 - h), -.6 - h * .65, Math.sin(a) * .3 * (1 - h)]; }
    if (d < .88) { const h = rnd(), f = Math.floor(rnd() * 4) * 1.5708, r = .3 + h * .4; return [Math.cos(f) * r, .7 - rnd() * .45 * (1 - h) + h * .15, Math.sin(f) * r]; }
    const h = rnd(); return [Math.cos(a) * .22 * h, .75 + h * .55, Math.sin(a) * .22 * h]; },
};
let landPunten = null;
async function aardePunten() { // stipjes die op land liggen (kaart: Natural Earth, vrij te gebruiken)
  if (landPunten) return landPunten;
  const w = await (await fetch("wereld.json")).json(), { scale: s, translate: v } = w.transform;
  const bogen = w.arcs.map((b) => { let x = 0, y = 0; return b.map(([dx, dy]) => [(x += dx) * s[0] + v[0], (y += dy) * s[1] + v[1]]); });
  const ringen = w.objects.land.geometries.flatMap((g) => (g.type === "Polygon" ? [g.arcs] : g.arcs).flat()).map((r) => {
    const p = r.flatMap((i) => (i < 0 ? [...bogen[~i]].reverse() : bogen[i]));
    return { p, x0: Math.min(...p.map((q) => q[0])), x1: Math.max(...p.map((q) => q[0])), y0: Math.min(...p.map((q) => q[1])), y1: Math.max(...p.map((q) => q[1])) };
  });
  const opLand = (lon, lat) => { let c = false; for (const r of ringen) { if (lon < r.x0 || lon > r.x1 || lat < r.y0 || lat > r.y1) continue;
    for (let i = 0, j = r.p.length - 1; i < r.p.length; j = i++) { const [xi, yi] = r.p[i], [xj, yj] = r.p[j]; if ((yi > lat) !== (yj > lat) && lon < (xj - xi) * (lat - yi) / (yj - yi) + xi) c = !c; } } return c; };
  const uit = [];
  for (let i = 0, n = 5200; i < n; i++) { const y = 1 - i / (n - 1) * 2, lon = ((i * 137.50776) % 360) - 180, lat = -Math.asin(y) * 57.2958; if (opLand(lon, lat)) uit.push(opBol(lat, lon)); }
  return (landPunten = uit);
}
function opBol(lat, lon) { const f = lat / 57.2958, l = lon / 57.2958; return [Math.cos(f) * Math.sin(l), -Math.sin(f), Math.cos(f) * Math.cos(l)]; }
async function zetVorm(naam) {
  holo.naam = naam; holo.plek = null;
  if (naam === "aarde") { const l = await aardePunten(); holo.doel = PUNTEN.map((_, i) => l[Math.floor(i * l.length / N) % l.length]); kantel = -.45; }
  else if (VORM[naam]) { holo.doel = PUNTEN.map((_, i) => VORM[naam](i, N)); kantel = naam === "melkweg" ? .75 : .15; hoek = 0; }
  else { holo.doel = BOL; holo.naam = "bol"; kantel = .38; schaal = 1; }
  holo.bezig = 90;
}
// met de muis draaien, met het wieltje groter of kleiner
$("bolvak").addEventListener("pointerdown", (e) => { const v = $("bolvak"); v.setPointerCapture(e.pointerId); holo.vast = true;
  const m = (q) => { hoek -= q.movementX * .008; kantel = Math.max(-1.4, Math.min(1.4, kantel + q.movementY * .008)); };
  const los = () => { holo.vast = false; v.removeEventListener("pointermove", m); };
  v.addEventListener("pointermove", m); v.addEventListener("pointerup", los, { once: true }); v.addEventListener("pointercancel", los, { once: true }); });
$("bolvak").addEventListener("wheel", (e) => { schaal = Math.max(.5, Math.min(1.7, schaal * (e.deltaY < 0 ? 1.08 : .93))); }, { passive: true });

// ------------------------------------------------------------------ thema
function thema(t) {
  if (t === "blauw") delete html.dataset.thema; else html.dataset.thema = t;
  const s = getComputedStyle(html);
  KL.voor = s.getPropertyValue("--wit").trim(); KL.achter = s.getPropertyValue("--cyaan").trim(); KL.c = s.getPropertyValue("--c").trim().split(/\s+/).join(",");
}

// ------------------------------------------------------------------ chips bovenaan (klik = stoppen)
const CHIPS = {};
function chip(id, tekst, stop) {
  if (tekst) CHIPS[id] = { tekst, stop }; else delete CHIPS[id];
  $("chips").innerHTML = Object.entries(CHIPS).map(([k, c]) => `<div data-c="${k}" title="Klik om te stoppen">${esc(c.tekst)} ×</div>`).join("");
}
$("chips").onclick = (e) => { const c = e.target.closest("[data-c]"); if (c) CHIPS[c.dataset.c]?.stop(); };

// ------------------------------------------------------------------ paneel rechts
const paneel = {
  opruim: null, stap: null,
  open(titel, inhoud, { stap = null, opruim = null } = {}) {
    this.sluit(); this.stap = stap; this.opruim = opruim;
    $("pa-titel").textContent = titel; $("pa-in").innerHTML = inhoud; html.classList.add("paneel-open");
  },
  sluit() {
    const o = this.opruim; this.opruim = this.stap = null; if (o) o();
    html.classList.remove("paneel-open"); $("paneel")._x = $("paneel")._y = 0; $("paneel").style.translate = "";
  },
};
$("pa-dicht").onclick = () => paneel.sluit();
const zeg = (t) => { try { api().zeg(t); } catch (e) {} };

const BOUW = {
  recept(d) {
    let i = 0;
    const teken = () => { $("r-st").innerHTML = d.stappen.map((s, j) => `<div data-i="${j}" class="${j === i ? "nu" : ""}">${j + 1}. ${esc(s.tekst)}${s.min > 0 && j === i ? `<br><button class="kn" style="margin-top:10px" data-min="${+s.min}">Timer van ${+s.min} min</button>` : ""}</div>`).join(""); };
    const stap = (n, praat = true) => { i = Math.max(0, Math.min(d.stappen.length - 1, n)); teken(); $("r-st").children[i].scrollIntoView({ block: "nearest" }); if (praat) zeg(d.stappen[i].tekst); };
    paneel.open(d.titel, `<div class="dun">Voor ${esc(d.personen || 2)} personen. Zeg "volgende stap" als je handen vol zitten.</div><ul class="ingr">${d.ingredienten.map((x) => `<li>${esc(x)}</li>`).join("")}</ul><div class="stappen" id="r-st"></div>`, { stap: (n) => stap(i + n) });
    teken();
    $("r-st").onclick = (e) => { const m = e.target.closest("[data-min]"); if (m) return api().timer(+m.dataset.min, d.titel); const s = e.target.closest("[data-i]"); if (s) stap(+s.dataset.i); };
  },
  workout(d) {
    let i = 0, over = 0, rust = false, klok = null;
    const oef = d.oefeningen;
    const teken = () => { const o = oef[i]; $("w-klok").textContent = over; $("w-klok").classList.toggle("rust", rust); $("w-naam").textContent = rust ? "Rust. Straks: " + (oef[i + 1]?.naam || "klaar") : o.naam; $("w-tip").textContent = rust ? "" : o.tip || "";
      [...$("w-lijst").children].forEach((x, j) => x.classList.toggle("nu", j === i)); };
    const zet = (n, praat = true) => { i = Math.max(0, Math.min(oef.length - 1, n)); rust = false; over = +oef[i].sec || 40; teken(); if (praat) zeg(`${oef[i].naam}. ${over} seconden. Go!`); };
    const stop = () => { clearInterval(klok); klok = null; if ($("w-go")) $("w-go").textContent = "Verder"; };
    const tik = () => { if (--over > 0) { if (over === 5 && !rust) zeg("Nog vijf seconden."); return teken(); }
      if (!rust && i === oef.length - 1) { stop(); $("w-naam").textContent = "Klaar, goed gedaan!"; $("w-klok").textContent = "✓"; return zeg("Klaar. Goed gedaan!"); }
      if (!rust && +oef[i].rust > 0) { rust = true; over = +oef[i].rust; teken(); return zeg("Rust."); } zet(i + 1); };
    paneel.open(d.titel, `<div id="w-klok"></div><div class="groot" id="w-naam" style="text-align:center"></div><div class="dun" id="w-tip" style="text-align:center"></div>
      <div class="rijtje" style="justify-content:center"><button class="kn vol" id="w-go">Start</button><button class="kn" id="w-vlg">Volgende</button></div>
      <div class="stappen" id="w-lijst" style="margin-top:20px">${oef.map((o) => `<div>${esc(o.naam)} · ${+o.sec || 40} s</div>`).join("")}</div>`, { stap: (n) => zet(i + n), opruim: stop });
    zet(0, false);
    $("w-go").onclick = () => { if (klok) return stop(); klok = setInterval(tik, 1000); $("w-go").textContent = "Pauze"; if (over === (+oef[i].sec || 40)) zeg(`${oef[i].naam}. Go!`); };
    $("w-vlg").onclick = () => zet(i + 1); $("w-lijst").onclick = (e) => { const n = [...$("w-lijst").children].indexOf(e.target); if (n >= 0) zet(n); };
    paneel.stil = stop;
  },
  quiz(d) {
    let i = 0, punten = 0, klaar = false;
    const toon = (praat = true) => { const v = d.vragen[i]; klaar = false; $("pa-in").innerHTML = `<div class="dun">Vraag ${i + 1} van ${d.vragen.length} · ${punten} goed</div><div class="groot">${esc(v.vraag)}</div>${v.keuzes.map((k, j) => `<button class="kn keuze" data-j="${j}">${esc(k)}</button>`).join("")}<div id="q-uit"></div>`; if (praat) zeg(v.vraag); };
    const verder = () => { if (++i < d.vragen.length) return toon(); $("pa-in").innerHTML = `<div class="groot" style="font-size:54px;text-align:center;margin-top:12vh">${punten} / ${d.vragen.length}</div><div class="dun" style="text-align:center">${punten === d.vragen.length ? "Alles juist!" : "Vraag een nieuwe quiz om verder te oefenen."}</div>`; zeg(`Je hebt er ${punten} van de ${d.vragen.length} juist.`); i = d.vragen.length; };
    paneel.open(d.titel, "", { stap: (n) => { if (i < d.vragen.length && n > 0) verder(); }, opruim: () => ($("pa-in").onclick = null) });
    toon(false);
    $("pa-in").onclick = (e) => { if (e.target.id === "q-vlg") return verder(); const k = e.target.closest("[data-j]"); if (!k || klaar) return; klaar = true;
      const v = d.vragen[i], goed = +k.dataset.j === +v.goed; if (goed) punten++; $("pa-in").querySelectorAll(".keuze").forEach((b, j) => { if (j === +v.goed) b.classList.add("goed"); else if (b === k) b.classList.add("fout"); });
      $("q-uit").innerHTML = `<p>${goed ? "Juist." : "Fout."} ${esc(v.uitleg || "")}</p><button class="kn vol" id="q-vlg">Volgende</button>`; zeg((goed ? "Juist. " : "Fout. ") + (v.uitleg || "")); };
  },
  vergelijk(d) {
    paneel.open(d.titel || d.kolommen.join(" of "), `<table class="verg"><tr><th></th>${d.kolommen.map((k) => `<th>${esc(k)}</th>`).join("")}</tr>${d.rijen.map((r) => `<tr><td>${esc(r.punt)}</td>${d.kolommen.map((_, j) => `<td>${esc((r.waarden || [])[j] ?? "")}</td>`).join("")}</tr>`).join("")}</table>
      <p class="groot" style="font-size:18px">${esc(d.besluit || "")}</p><div class="dun">Uit het geheugen van de AI. Kijk prijzen en nieuwe modellen zelf na.</div>`);
  },
  mail(d) {
    paneel.open("Mail klaarzetten", `<label>Aan</label><input class="veld" id="ma-aan" value="${esc(d.aan || "")}" placeholder="naam@voorbeeld.be"><label>Onderwerp</label><input class="veld" id="ma-ond" value="${esc(d.onderwerp || "")}">
      <label>Tekst</label><textarea class="veld" id="ma-txt" style="height:34vh">${esc(d.tekst)}</textarea><div class="rijtje"><button class="kn vol" id="ma-open">Openen in Gmail</button><button class="kn" id="ma-kop">Kopiëren</button></div><div class="dun" style="margin-top:12px">Jarvis verstuurt niets. Jij klikt zelf op Verzenden in Gmail.</div>`);
    $("ma-open").onclick = () => api().open_url("https://mail.google.com/mail/?view=cm&fs=1&" + new URLSearchParams({ to: $("ma-aan").value, su: $("ma-ond").value, body: $("ma-txt").value }));
    $("ma-kop").onclick = async (e) => { $("ma-txt").select(); document.execCommand("copy"); e.target.textContent = "Gekopieerd"; };
  },
};

// ------------------------------------------------------------------ wereldkaart
const WEER = (c) => c === 0 ? "zonnig" : c < 3 ? "licht bewolkt" : c === 3 ? "bewolkt" : c < 50 ? "mist" : c < 68 ? "regen" : c < 78 ? "sneeuw" : c < 83 ? "buien" : c < 87 ? "sneeuwbuien" : "onweer";
async function kaart(naam) {
  let p = null;
  try { p = (await (await fetch(`https://geocoding-api.open-meteo.com/v1/search?count=1&language=nl&name=${encodeURIComponent(naam)}`)).json()).results?.[0]; } catch (e) {}
  if (!p) return jarvis.zeg("Jarvis", `Ik vind ${naam} niet op de kaart.`);
  await zetVorm("aarde"); holo.plek = { p: opBol(p.latitude, p.longitude), naam: p.name, hoek: p.longitude / 57.2958, kantel: -p.latitude / 57.2958 };
  const s = { lat: p.latitude, lon: p.longitude, z: /^PCL/.test(p.feature_code || "") ? 5 : 12 };
  paneel.open([p.name, p.country !== p.name && p.country].filter(Boolean).join(", "), `<div class="dun" id="k-info">&nbsp;</div><div id="krt" style="margin-top:10px"><div class="tegels"></div><div class="pin"></div><div class="zoom"><button class="kn" data-z="1" aria-label="Inzoomen">+</button><button class="kn" data-z="-1" aria-label="Uitzoomen">−</button></div><div class="bron">© OpenStreetMap</div></div>
    <div class="rijtje" style="margin-top:12px"><button class="kn" id="k-gm">Openen in Google Maps</button></div>`, { opruim: () => zetVorm("bol") });
  const vak = $("krt"), wereld = () => 256 * 2 ** s.z, px = (lon) => (lon + 180) / 360 * wereld();
  const py = (lat) => { const q = Math.sin(lat / 57.2958); return (.5 - Math.log((1 + q) / (1 - q)) / (4 * Math.PI)) * wereld(); };
  let cx, cy;
  const teken = () => { const W = vak.clientWidth, H = vak.clientHeight, n = 2 ** s.z; let h = "";
    for (let x = Math.floor((cx - W / 2) / 256); x * 256 < cx + W / 2; x++) for (let y = Math.max(0, Math.floor((cy - H / 2) / 256)); y * 256 < cy + H / 2 && y < n; y++)
      h += `<img src="https://tile.openstreetmap.org/${s.z}/${((x % n) + n) % n}/${y}.png" style="left:${Math.round(x * 256 - cx + W / 2)}px;top:${Math.round(y * 256 - cy + H / 2)}px" draggable="false">`;
    vak.querySelector(".tegels").innerHTML = h; const pin = vak.querySelector(".pin"); pin.style.left = px(p.longitude) - cx + W / 2 + "px"; pin.style.top = py(p.latitude) - cy + H / 2 + "px"; };
  const midden = () => { cx = px(s.lon); cy = py(s.lat); teken(); }; midden();
  const zoom = (d) => { const z = Math.max(2, Math.min(18, s.z + d)), f = 2 ** (z - s.z); s.z = z; cx *= f; cy *= f; teken(); };
  vak.onclick = (e) => { const b = e.target.closest("[data-z]"); if (b) zoom(+b.dataset.z); };
  vak.onwheel = (e) => zoom(e.deltaY < 0 ? 1 : -1);
  vak.onpointerdown = (e) => { if (e.target.closest(".zoom")) return; const x0 = e.clientX, y0 = e.clientY, a = cx, b = cy, t = vak.querySelector(".tegels"), pin = vak.querySelector(".pin"); vak.setPointerCapture(e.pointerId);
    vak.onpointermove = (q) => { t.style.translate = pin.style.translate = `${q.clientX - x0}px ${q.clientY - y0}px`; };
    vak.onpointerup = (q) => { vak.onpointermove = vak.onpointerup = null; t.style.translate = pin.style.translate = ""; cx = a - (q.clientX - x0); cy = b - (q.clientY - y0); teken(); }; };
  $("k-gm").onclick = () => api().open_url(`https://www.google.com/maps/?q=${p.latitude},${p.longitude}`);
  const info = [p.population ? p.population.toLocaleString("nl-BE") + " inwoners" : "", p.timezone ? "daar is het nu " + new Date().toLocaleTimeString("nl-BE", { timeZone: p.timezone, hour: "2-digit", minute: "2-digit" }) : ""];
  const zet = () => { if ($("k-info")) $("k-info").textContent = info.filter(Boolean).join(" · "); }; zet();
  try { const w = (await (await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${p.latitude}&longitude=${p.longitude}&current=temperature_2m,weather_code`)).json()).current; info.push(`${Math.round(w.temperature_2m)}°, ${WEER(w.weather_code)}`); zet(); } catch (e) {}
}

// ------------------------------------------------------------------ lijstjes en gewoontes (bewaard op je pc)
let LST = [];
const dagNu = (d = 0) => { const x = new Date(); x.setDate(x.getDate() + d); return x.toLocaleDateString("sv"); };
const isOk = (l, it) => (l.dag ? it.op === dagNu() : !!it.op), reeks = (it) => (it.op === dagNu() || it.op === dagNu(-1) ? it.reeks || 0 : 0);
const lstBewaar = () => { tekenLst(); try { api().lijstjes(LST); } catch (e) {} };
function tekenLst() {
  $("lijsten").innerHTML = LST.map((l, i) => `<div class="glas lst" data-l="${i}"><div class="kopregel"><span class="kop">${esc(l.titel)}</span><span class="tag">${l.items.filter((x) => isOk(l, x)).length}/${l.items.length}</span><b data-weg title="Lijst weggooien">×</b></div>
    ${l.items.map((it, j) => `<div class="it ${isOk(l, it) ? "ok" : ""}" data-j="${j}"><i>${isOk(l, it) ? "✓" : ""}</i><span>${esc(it.t)}</span>${l.dag && reeks(it) > 1 ? `<em>${reeks(it)} dagen op rij</em>` : ""}<b data-x title="Weg">×</b></div>`).join("")}<input placeholder="Iets toevoegen..." aria-label="Toevoegen aan ${esc(l.titel)}"></div>`).join("");
  $("log-kaart").style.display = LST.length ? "none" : "";
}
function vink(l, it) { const y = isOk(l, it); if (l.dag) { if (y) { it.reeks = Math.max(0, (it.reeks || 1) - 1); it.op = it.reeks ? dagNu(-1) : ""; } else { it.reeks = reeks(it) + 1; it.op = dagNu(); } } else it.op = y ? "" : dagNu(); lstBewaar(); }
$("lijsten").onclick = (e) => { const k = e.target.closest("[data-l]"); if (!k) return; const l = LST[+k.dataset.l];
  if (e.target.closest("[data-weg]")) { const b = e.target; if (b.textContent === "×") { b.textContent = "weg?"; setTimeout(() => (b.textContent = "×"), 2500); return; } LST.splice(+k.dataset.l, 1); return lstBewaar(); }
  const r = e.target.closest("[data-j]"); if (!r) return; if (e.target.closest("[data-x]")) { l.items.splice(+r.dataset.j, 1); return lstBewaar(); } vink(l, l.items[+r.dataset.j]); };
$("lijsten").addEventListener("keydown", (e) => { const t = e.target.value?.trim(); if (e.key !== "Enter" || !t) return; const n = +e.target.closest("[data-l]").dataset.l; LST[n].items.push({ t }); lstBewaar(); $("lijsten").children[n].querySelector("input").focus(); });
function lijst({ titel, items = [], dag = false }) {
  const n = titel.toLowerCase(), algemeen = /^(lijst|lijstje)$/.test(n), tr = /tracker|gewoonte/.test(n);
  let l = LST.find((x) => x.titel.toLowerCase() === n || (tr && x.dag)) || (algemeen && LST.find((x) => !x.dag));
  if (!l) LST.unshift(l = { titel: tr ? "Gewoontes" : titel, dag: dag || tr, items: [] });
  for (const t of items) if (!l.items.some((x) => x.t.toLowerCase() === t.toLowerCase())) l.items.push({ t });
  lstBewaar();
}
function vinkNaam(w) { w = w.toLowerCase(); for (const l of LST) for (const it of l.items) { const t = it.t.toLowerCase(); if (t.includes(w) || w.includes(t)) { if (!isOk(l, it)) vink(l, it); return; } } jarvis.zeg("Jarvis", `Ik vind "${w}" niet op je lijstjes.`); }

// ------------------------------------------------------------------ timer
let tKlok = null;
jarvis.timer = (sec, label = "") => {
  clearInterval(tKlok); $("tijd-kaart").classList.toggle("open", sec > 0); if (!(sec > 0)) return;
  const eind = Date.now() + sec * 1000; $("t-label").textContent = label || "Timer";
  const f = () => { const o = Math.max(0, Math.round((eind - Date.now()) / 1000)); $("t-over").textContent = (o >= 3600 ? Math.floor(o / 3600) + ":" : "") + p2(Math.floor(o / 60) % 60) + ":" + p2(o % 60); $("t-ring").setAttribute("stroke-dasharray", `${o / sec * 201} 201`); if (!o) { clearInterval(tKlok); setTimeout(() => $("tijd-kaart").classList.remove("open"), 8000); } };
  f(); tKlok = setInterval(f, 500);
};

// ------------------------------------------------------------------ sfeerlicht, plaagmodus, deurbel
let sfeerCam = null, plaagT = null;
jarvis.sfeer = async (bron) => {
  chip("sfeer", bron && { scherm: "Licht volgt scherm", tv: "Licht volgt tv", camera: "Licht volgt camera" }[bron], () => api().doe("sfeerlicht", { bron: "uit" }));
  if (bron !== "camera") { if (sfeerCam) { clearInterval(sfeerCam); sfeerCam = null; camMagUit(); } return; }
  if (sfeerCam) return;
  try {
    await camAan(); const d = document.createElement("canvas"); d.width = 32; d.height = 18; const c = d.getContext("2d", { willReadFrequently: true });
    sfeerCam = setInterval(() => { const v = $("cam"), W = v.videoWidth, H = v.videoHeight; if (!W) return; c.drawImage(v, W * .2, H * .2, W * .6, H * .6, 0, 0, 32, 18); // het midden: daar staat de tv
      const p = c.getImageData(0, 0, 32, 18).data; let r = 0, g = 0, b = 0, w = 0; for (let i = 0; i < p.length; i += 4) { const k = Math.max(p[i], p[i + 1], p[i + 2]) - Math.min(p[i], p[i + 1], p[i + 2]) + 6; r += p[i] * k; g += p[i + 1] * k; b += p[i + 2] * k; w += k; } api().camera_kleur(r / w, g / w, b / w); }, 300);
  } catch (e) { camFout(e); api().doe("sfeerlicht", { bron: "uit" }); }
};
function plaag(aan) {
  clearInterval(plaagT); plaagT = null; chip("plaag", aan && "Jarvis kijkt mee", () => plaag(false)); if (!aan) return;
  let n = 0; const kijk = () => { if (++n > 4) return plaag(false); jarvis.foto("plaag", ""); }; setTimeout(() => plaagT && kijk(), 4000); plaagT = setInterval(kijk, 75000);
}
async function belScherm() {
  const r = await api().bel_status();
  if (r.gekoppeld) { paneel.open("Deurbel", `<div class="groot">${esc(r.bellen.join(", ") || "Gekoppeld")}</div><div class="dun">Belt er iemand aan, dan zegt Jarvis het en zie je een foto.</div><div class="rijtje"><button class="kn vol" id="rg-kijk">Wie staat er aan de deur?</button><button class="kn" id="rg-weg">Ontkoppelen</button></div>`);
    $("rg-kijk").onclick = () => api().doe("deurbel"); $("rg-weg").onclick = async () => { await api().bel_ontkoppel(); belScherm(); }; return; }
  paneel.open("eufy-deurbel koppelen", `<div class="dun">Maak een tweede, gratis eufy-account voor Jarvis en deel de deurbel ermee in de eufy-app. Eufy laat maar één toestel per account toe: met je gewone account word je op je gsm uitgelogd. Is de bel van je ouders? Vraag het eerst. Je wachtwoord gaat alleen naar eufy en wordt niet bewaard.</div>
    <form id="rg-f"><label>E-mail van het eufy-account</label><input class="veld" id="rg-m" type="email" required autocomplete="off"><label>Wachtwoord</label><input class="veld" id="rg-w" type="password" required autocomplete="off">
    <div id="rg-cv" hidden><label id="rg-cl"></label><img id="rg-ci" alt="Controlebeeld van eufy" style="display:none;height:70px;border-radius:8px;margin:6px 0;background:#fff"><input class="veld" id="rg-c" autocomplete="off"></div>
    <div class="rijtje"><button class="kn vol" id="rg-k">Koppelen</button></div></form><p id="rg-z" class="dun">${r.status === "opnieuw koppelen nodig" ? "Eufy heeft Jarvis uitgelogd. Koppel nog eens." : ""}</p>`);
  $("rg-f").onsubmit = async (e) => { e.preventDefault(); $("rg-k").disabled = true; $("rg-z").textContent = "Even verbinden met eufy...";
    const u = await api().bel_koppel($("rg-m").value, $("rg-w").value, $("rg-c").value).catch(() => ({ fout: "Er ging iets mis. Probeer het nog eens." }));
    if (!$("rg-k")) return; $("rg-k").disabled = false; $("rg-c").value = "";
    if (u.code_nodig) { const img = /^data:image\//.test(u.captcha || ""); $("rg-cv").hidden = false; $("rg-ci").style.display = img ? "block" : "none"; if (img) $("rg-ci").src = u.captcha;
      $("rg-cl").textContent = img ? "Typ de tekens die je in het beeld ziet" : "Code die eufy net naar je mail stuurde"; $("rg-c").focus(); $("rg-z").textContent = u.opnieuw ? "Dat klopte niet. Probeer dit nieuwe beeld." : "Vul dit in en klik weer op Koppelen."; return; }
    $("rg-cv").hidden = true;
    if (u.fout) { $("rg-z").textContent = u.fout; return; } $("rg-w").value = ""; belScherm(); zeg("Je deurbel is gekoppeld."); };
}

// ------------------------------------------------------------------ alles wat het brein kan vragen
jarvis.stilte = () => { if (paneel.stil) paneel.stil(); plaag(false); };
jarvis.hud = (doe, d = {}) => {
  if (BOUW[doe]) return BOUW[doe](d.data);
  ({ menu: () => menuOpen(), stilte: () => jarvis.stilte(), lijst: () => lijst(d), vink: () => vinkNaam(d.wat), kaart: () => kaart(d.plaats), stap: () => paneel.stap && paneel.stap(d.d), vorm: () => zetVorm(d.vorm), bel: belScherm, plaag: () => plaag(d.aan),
    thema: () => { thema(d.thema); if (INST) { INST.thema = d.thema; api().bewaar(INST); } },
    deur: () => paneel.open(d.naam || "Voordeur", `<img class="deur" alt="Beeld van de deurbel" src="data:image/jpeg;base64,${d.foto}"><div class="dun" style="margin-top:12px">${d.oud ? "Laatste bewaarde foto, bekeken om" : "Foto van"} ${new Date().toLocaleTimeString("nl-BE", { hour: "2-digit", minute: "2-digit" })}</div>`),
    opstart: () => { html.classList.remove("slaap"); html.classList.add("opstart"); setTimeout(() => html.classList.remove("opstart"), 1700); },
    uit: () => { paneel.sluit(); html.classList.add("slaap"); if (CHIPS.sfeer) CHIPS.sfeer.stop(); plaag(false); setTimeout(() => { try { api().verberg(); } catch (e) {} setTimeout(() => html.classList.remove("slaap"), 400); }, 3600); },
  }[doe] || (() => {}))();
};

// ------------------------------------------------------------------ menu: alles wat Jarvis kan. "…" = nog zelf aanvullen
const MENU = {
  "Weten": [["👋", "Wat heb ik gemist?", "wat heb ik gemist"], ["🖥️", "Kijk naar mijn scherm", "wat staat er op mijn scherm"], ["🎞️", "Vat een video samen", "vat deze video samen"], ["🗺️", "Plaats op de kaart", "toon … op de kaart"], ["⚖️", "Vergelijk twee dingen", "vergelijk … met …"], ["❓", "Overhoor me", "overhoor me over …"]],
  "Huis en deur": [["🌈", "Licht volgt je scherm", "laat mijn lamp meekleuren met mijn scherm"], ["📺", "Licht volgt je tv", "zet het tv-licht aan"], ["🎥", "Licht volgt de webcam", "zet het cameralicht aan"], ["🔔", "Wie staat er aan de deur?", "wie staat er aan de deur"], ["🏠", "Lampen en scènes", () => jarvis.huis()], ["🛋️", "Ik ben thuis", "ik ben thuis"]],
  "Elke dag": [["✅", "Gewoontes bijhouden", "maak een tracker met …"], ["🛒", "Op je lijst zetten", "zet … op mijn boodschappenlijst"], ["🍳", "Samen koken", "geef me een recept voor …"], ["💪", "Workout met coach", "start een workout van 10 minuten"], ["⏱️", "Timer", "zet een timer van … minuten"], ["✉️", "Mail klaarzetten", "schrijf een mail naar … dat …"]],
  "YouTube": [["📈", "Cijfers en koersen", () => jarvis.dashboard()], ["🔥", "Trends zoeken", "zoek trends over …"], ["💡", "Ideeën voor Shorts", "geef me ideeën voor Shorts over …"], ["📝", "Script schrijven", "schrijf een script over …"], ["🎬", "Studio en teleprompter", () => openStudio()], ["😤", "Haters beantwoorden", () => api().haters()]],
  "Cool": [["🌍", "Hologram", "toon een hologram van saturnus"], ["✋", "Bedienen met je handen", () => jarvis.handen(!handen.aan)], ["😏", "Hou me in de gaten", "hou me in de gaten"], ["🔎", "Waar liggen mijn spullen?", "waar ligt mijn …"], ["🎨", "Andere kleur", "zet het thema op paars"], ["🌙", "Shut down", "shut down"]],
  "Pc en zaak": [["📞", "Bel mijn gsm", () => api().bel()], ["📤", "Bestand naar je gsm", "stuur het bestand … naar mijn gsm"], ["🚀", "Routine starten", "start de werkdag"], ["🧾", "Factuur maken", "maak een factuur voor …"], ["🔊", "Praten via de speakers", "zeg op de speaker …"], ["⚙️", "Instellingen", () => openInst()]],
};
const MITEMS = [];
function menuTeken() {
  const z = $("m-zoek").value.trim().toLowerCase(); MITEMS.length = 0;
  $("m-lijst").innerHTML = Object.entries(MENU).map(([k, l]) => { const s = l.filter((x) => !z || `${k} ${x[1]} ${typeof x[2] === "string" ? x[2] : ""}`.toLowerCase().includes(z));
    return s.length ? `<section><h3>${k}</h3>${s.map((x) => { MITEMS.push(x); return `<div class="m-it ${z && MITEMS.length === 1 ? "eerste" : ""}" data-m="${MITEMS.length - 1}"><b>${x[0]}</b><span>${esc(x[1])}</span><small>${typeof x[2] === "string" ? "“" + esc(x[2]) + "”" : "klik om te openen"}</small></div>`; }).join("")}</section>` : ""; }).join("") || `<p class="dun" style="padding:20px">Druk op Enter om het gewoon aan Jarvis te vragen.</p>`;
}
function menuOpen() { $("menu").classList.add("open"); $("m-zoek").value = ""; menuTeken(); $("m-zoek").focus(); }
function menuKies(x) { $("menu").classList.remove("open"); if (typeof x[2] !== "string") return x[2](); if (!x[2].includes("…")) return api().vraag(x[2]);
  const i = $("invoer"), p = x[2].indexOf("…"); i.value = x[2]; i.focus(); i.setSelectionRange(p, p + 1); }
$("m-lijst").onclick = (e) => { const m = e.target.closest("[data-m]"); if (m) menuKies(MITEMS[+m.dataset.m]); };
$("m-zoek").oninput = menuTeken;
$("m-zoek").onkeydown = (e) => { if (e.key !== "Enter") return; if (MITEMS.length) return menuKies(MITEMS[0]); const t = e.target.value.trim(); $("menu").classList.remove("open"); if (t) api().vraag(t); };
$("menuknop").onclick = menuOpen; $("stopnu").onclick = () => api().noodstop();
addEventListener("keydown", (e) => {
  if ((e.ctrlKey && e.key.toLowerCase() === "k") || (e.key === "/" && e.target === $("invoer") && !e.target.value)) { e.preventDefault(); menuOpen(); }
  else if (e.key === "Escape") { if ($("menu").classList.contains("open")) $("menu").classList.remove("open"); else paneel.sluit(); }
});
document.querySelectorAll(".scherm").forEach((s) => s.addEventListener("pointerdown", (e) => { if (e.target === s) s.classList.remove("open"); }));
$("hs-extra").onclick = (e) => { const b = e.target.closest("[data-bron]"); if (b) api().doe("sfeerlicht", { bron: b.dataset.bron }); else if (e.target.closest("[data-bel]")) { $("huis").classList.remove("open"); belScherm(); } };

// tips in het invoerveld
const TIPS = ["Vraag of zeg iets. Typ / voor alles wat ik kan", "Probeer: laat mijn lamp meekleuren met mijn scherm", "Probeer: toon Tokyo op de kaart", "Probeer: overhoor me over de Franse Revolutie", "Probeer: maak een tracker met sporten en lezen", "Probeer: toon een hologram van saturnus"];
let tip = 0; setInterval(() => { $("invoer").placeholder = TIPS[++tip % TIPS.length]; }, 9000); $("invoer").placeholder = TIPS[0];

async function plusStart() { thema(INST.thema || "blauw"); jarvis.hud("opstart"); try { LST = (await api().lijstjes()) || []; } catch (e) {} tekenLst(); }
