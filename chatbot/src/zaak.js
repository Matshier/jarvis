// Fase 5: een klein "zaakje" in Jarvis: klanten (CRM), opvolgen, facturen/offertes als PDF en inkomsten.
// Alles in Cloudflare KV (sleutel "zaak"), gratis.
import { Pagina, tekstBreedte } from "./pdf.js";

const TZ = "Europe/Brussels";
const obj = (props = {}, req = []) => ({ type: "object", properties: props, required: req });
const str = (d) => ({ type: "string", description: d });
const num = (d) => ({ type: "number", description: d });

export const ZAAK_WOORDEN = /\b(klant|klanten|klantje|factuur|facturen|factureer|factuurtje|faktuur|offerte|offertes|opvolg\w*|op te volgen|volg\w* .{1,25} op|contact gehad|gebeld met|gesproken met|gemaild met|inkomsten|verdiend|verdien|omzet|betaald|onbetaald|crm|contactpersoon|bedrijfsgegevens|iban|btw-nummer|mijn zaak|mijn bedrijf)\b/i;

const leeg = () => ({ klanten: [], facturen: [], teller: { factuur: 0, offerte: 0 }, gegevens: {} });

export async function leesZaak(env) {
  try { return { ...leeg(), ...JSON.parse((await env.GESPREK.get("zaak")) || "{}") }; } catch { return leeg(); }
}
async function bewaar(env, z) {
  await env.GESPREK.put("zaak", JSON.stringify(z));
}

const dagFmt = new Intl.DateTimeFormat("nl-BE", { timeZone: TZ, day: "numeric", month: "long", year: "numeric" });
const kortFmt = new Intl.DateTimeFormat("nl-BE", { timeZone: TZ, day: "2-digit", month: "2-digit", year: "numeric" });
const sleutelFmt = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" });
const euro = (x) => "€ " + Number(x || 0).toFixed(2).replace(".", ",").replace(/\B(?=(\d{3})+(?!\d),)/g, ".");
const vandaag = () => sleutelFmt.format(new Date());

function zoekKlant(z, naam) {
  const n = String(naam || "").toLowerCase().trim();
  if (!n) return null;
  return z.klanten.find((k) => k.naam.toLowerCase() === n) ||
    z.klanten.find((k) => k.naam.toLowerCase().includes(n) || n.includes(k.naam.toLowerCase())) ||
    z.klanten.find((k) => k.naam.toLowerCase().split(" ")[0] === n.split(" ")[0]) || null;
}

// ---------------------------------------------------------------- tools voor het model
export const ZAAK_TOOLS = [
  { name: "klant_toevoegen", description: "Een nieuwe klant/contact toevoegen (of gegevens van een bestaande klant aanvullen).",
    parameters: obj({ naam: str("naam van de klant"), email: str("e-mail"), telefoon: str("telefoonnummer"), adres: str("adres"), notitie: str("korte notitie, bv. wat hij wil") }, ["naam"]) },
  { name: "notitie", description: "Een notitie bij een klant zetten (bv. 'Tom wil bijles wiskunde op woensdag').",
    parameters: obj({ klant: str("naam van de klant"), tekst: str("de notitie") }, ["klant", "tekst"]) },
  { name: "opvolgen", description: "Een herinnering zetten om een klant op te volgen (Jarvis herinnert hem dan via Telegram).",
    parameters: obj({ klant: str("naam van de klant"), dagen: num("over hoeveel dagen (bv. 3)"), datum: str("of een datum JJJJ-MM-DD"), waarom: str("waarover") }, ["klant"]) },
  { name: "contact_gehad", description: "Noteren dat hij net contact had met een klant (herinnering voor die klant is dan afgehandeld).",
    parameters: obj({ klant: str("naam van de klant"), notitie: str("wat er besproken is") }, ["klant"]) },
  { name: "factuur_maken", description: "Een factuur of offerte (PDF) maken voor een klant. Regels = wat er gefactureerd wordt.",
    parameters: obj({
      klant: str("naam van de klant"), soort: str("factuur of offerte"),
      regels: { type: "array", description: "de lijnen op de factuur", items: obj({ omschrijving: str("wat, bv. bijles wiskunde"), aantal: num("aantal, bv. 2 (uur)"), prijs: num("prijs per stuk in euro") }, ["omschrijving", "prijs"]) },
    }, ["klant", "regels"]) },
  { name: "betaald", description: "Een factuur als betaald markeren.",
    parameters: obj({ nummer: str("factuurnummer, bv. 2026-003"), klant: str("of de naam van de klant (laatste onbetaalde factuur)") }) },
  { name: "overzicht", description: "Iets opvragen over de zaak: klantenlijst, info over één klant, wie opgevolgd moet worden, inkomsten (per maand), openstaande facturen.",
    parameters: obj({ wat: str("klanten | klant | opvolgen | inkomsten | facturen | onbetaald"), klant: str("naam als het over één klant gaat"), maand: str("JJJJ-MM als hij een bepaalde maand vraagt") }, ["wat"]) },
  { name: "gegevens", description: "Zijn eigen (bedrijfs)gegevens instellen voor op de facturen: naam/bedrijfsnaam, adres, e-mail, IBAN, btw-nummer.",
    parameters: obj({ naam: str("naam of bedrijfsnaam"), adres: str("adres"), email: str("e-mail"), iban: str("IBAN-rekeningnummer"), btw: str("btw-nummer (leeg = niet btw-plichtig)") }) },
  { name: "factuur_tonen", description: "Een bestaande factuur of offerte opnieuw tonen/openen/doorsturen als PDF (standaard de laatste).",
    parameters: obj({ nummer: str("nummer, bv. 2026-001 (leeg = de laatste)"), klant: str("of de naam van de klant") }) },
  { name: "klant_verwijderen", description: "Een klant verwijderen (alleen als hij dat uitdrukkelijk vraagt).",
    parameters: obj({ klant: str("naam van de klant") }, ["klant"]) },
];

// ---------------------------------------------------------------- uitvoeren
export async function voerUit(env, naam, a, basisUrl) {
  const z = await leesZaak(env);
  const nu = Date.now();
  const klantOf = (n) => zoekKlant(z, n);
  let uit = { tekst: "" };

  if (naam === "klant_toevoegen") {
    let k = klantOf(a.naam);
    const nieuw = !k;
    if (!k) { k = { naam: String(a.naam).trim(), notities: [], sinds: nu }; z.klanten.push(k); }
    for (const veld of ["email", "telefoon", "adres"]) if (a[veld]) k[veld] = a[veld];
    if (a.notitie) k.notities.push({ t: nu, tekst: a.notitie });
    k.laatst = nu;
    uit.tekst = nieuw ? `${k.naam} staat erbij als klant.` : `Gegevens van ${k.naam} aangevuld.`;
  } else if (naam === "notitie") {
    const k = klantOf(a.klant);
    if (!k) return { tekst: `Ik ken geen klant ${a.klant}. Zeg eerst: voeg ${a.klant} toe als klant.` };
    k.notities.push({ t: nu, tekst: a.tekst });
    uit.tekst = `Genoteerd bij ${k.naam}.`;
  } else if (naam === "opvolgen") {
    const k = klantOf(a.klant);
    if (!k) return { tekst: `Ik ken geen klant ${a.klant}.` };
    let datum = /^\d{4}-\d{2}-\d{2}$/.test(String(a.datum || "")) ? a.datum : null;
    if (!datum) datum = sleutelFmt.format(new Date(nu + Math.max(0, Number(a.dagen ?? 3)) * 86400e3));
    k.opvolgen = { datum, waarom: a.waarom || "", gemeld: false };
    uit.tekst = `Ik herinner je op ${dagFmt.format(new Date(datum + "T12:00:00"))} om ${k.naam} op te volgen.`;
  } else if (naam === "contact_gehad") {
    const k = klantOf(a.klant);
    if (!k) return { tekst: `Ik ken geen klant ${a.klant}.` };
    k.laatst = nu;
    delete k.opvolgen;
    if (a.notitie) k.notities.push({ t: nu, tekst: a.notitie });
    uit.tekst = `Genoteerd dat je contact had met ${k.naam}.`;
  } else if (naam === "factuur_maken") {
    let k = klantOf(a.klant);
    if (!k) { k = { naam: String(a.klant).trim(), notities: [], sinds: nu }; z.klanten.push(k); }
    const soort = /offerte/i.test(a.soort || "") ? "offerte" : "factuur";
    const regels = (Array.isArray(a.regels) ? a.regels : []).map((r) => ({
      omschrijving: String(r.omschrijving || "Dienst"), aantal: Number(r.aantal) || 1, prijs: Math.round(Number(r.prijs) * 100) / 100 || 0,
    })).filter((r) => r.prijs > 0);
    if (!regels.length) return { tekst: "Ik heb een bedrag nodig. Zeg bijvoorbeeld: factuur voor Tom, twee uur bijles aan vijftien euro." };
    const jaar = new Date().getFullYear();
    z.teller[soort] = (z.teller[soort] || 0) + 1;
    const nr = `${soort === "offerte" ? "OF" : ""}${jaar}-${String(z.teller[soort]).padStart(3, "0")}`;
    const totaal = regels.reduce((s, r) => s + r.aantal * r.prijs, 0);
    const f = { nr, soort, klant: k.naam, datum: vandaag(), regels, totaal: Math.round(totaal * 100) / 100, betaald: false, t: nu };
    z.facturen.push(f);
    k.laatst = nu;
    uit = { tekst: `${soort === "offerte" ? "Offerte" : "Factuur"} ${nr} voor ${k.naam} staat klaar: ${euro(f.totaal).replace("€ ", "")} euro.`, pdf: await pdfLink(env, nr, basisUrl), nr };
  } else if (naam === "betaald") {
    const open = z.facturen.filter((f) => f.soort === "factuur" && !f.betaald);
    const f = a.nummer ? z.facturen.find((x) => x.nr === String(a.nummer).trim()) :
      open.filter((x) => !a.klant || x.klant.toLowerCase().includes(String(a.klant).toLowerCase())).pop();
    if (!f) return { tekst: "Ik vind geen openstaande factuur die past." };
    f.betaald = true;
    f.betaald_op = vandaag();
    uit.tekst = `Factuur ${f.nr} van ${f.klant} staat op betaald (${euro(f.totaal)}).`;
  } else if (naam === "factuur_tonen") {
    const f = a.nummer ? z.facturen.find((x) => x.nr === String(a.nummer).trim().toUpperCase()) :
      z.facturen.filter((x) => !a.klant || x.klant.toLowerCase().includes(String(a.klant).toLowerCase())).pop();
    if (!f) return { tekst: "Ik vind die factuur niet." };
    return { tekst: `Hier is ${f.soort === "offerte" ? "offerte" : "factuur"} ${f.nr} van ${f.klant}.`, pdf: await pdfLink(env, f.nr, basisUrl), nr: f.nr };
  } else if (naam === "gegevens") {
    for (const veld of ["naam", "adres", "email", "iban", "btw"]) if (a[veld] !== undefined && a[veld] !== "") z.gegevens[veld] = a[veld];
    uit.tekst = "Je gegevens voor op de facturen zijn opgeslagen.";
  } else if (naam === "klant_verwijderen") {
    const k = klantOf(a.klant);
    if (!k) return { tekst: `Ik ken geen klant ${a.klant}.` };
    z.klanten = z.klanten.filter((x) => x !== k);
    uit.tekst = `${k.naam} is verwijderd uit je klanten (facturen blijven bewaard).`;
  } else if (naam === "overzicht") {
    return { tekst: overzicht(z, a), alleenLezen: true };
  } else {
    return { tekst: "Dat kan ik nog niet." };
  }
  await bewaar(env, z);
  return uit;
}

function overzicht(z, a) {
  const wat = String(a.wat || "").toLowerCase();
  if (wat.startsWith("klant") && a.klant) {
    const k = zoekKlant(z, a.klant);
    if (!k) return `Ik ken geen klant ${a.klant}.`;
    const f = z.facturen.filter((x) => x.klant === k.naam);
    return [`${k.naam}${k.email ? ", " + k.email : ""}${k.telefoon ? ", " + k.telefoon : ""}.`,
      k.notities.length ? `Notities: ${k.notities.slice(-4).map((n) => `${kortFmt.format(new Date(n.t))}: ${n.tekst}`).join("; ")}.` : "Nog geen notities.",
      k.opvolgen ? `Opvolgen op ${k.opvolgen.datum}${k.opvolgen.waarom ? " (" + k.opvolgen.waarom + ")" : ""}.` : "",
      f.length ? `${f.length} factuur/offerte(s), samen ${euro(f.filter((x) => x.soort === "factuur").reduce((s, x) => s + x.totaal, 0))} gefactureerd.` : ""].filter(Boolean).join(" ");
  }
  if (wat.startsWith("klant")) {
    if (!z.klanten.length) return "Je hebt nog geen klanten. Zeg bijvoorbeeld: voeg Tom toe als klant.";
    return `Je hebt ${z.klanten.length} klant(en): ${z.klanten.map((k) => k.naam).join(", ")}.`;
  }
  if (wat.startsWith("opvolg")) {
    const nu = vandaag();
    const lijst = z.klanten.filter((k) => k.opvolgen).sort((x, y) => x.opvolgen.datum.localeCompare(y.opvolgen.datum));
    if (!lijst.length) return "Niemand om op te volgen.";
    return lijst.map((k) => `${k.naam}: ${k.opvolgen.datum <= nu ? "nu" : "op " + dagFmt.format(new Date(k.opvolgen.datum + "T12:00:00")).replace(/ \d{4}$/, "")}${k.opvolgen.waarom ? " (" + k.opvolgen.waarom + ")" : ""}`).join("; ") + ".";
  }
  if (wat.startsWith("inkomst") || wat.startsWith("omzet")) {
    const maand = /^\d{4}-\d{2}$/.test(a.maand || "") ? a.maand : vandaag().slice(0, 7);
    const f = z.facturen.filter((x) => x.soort === "factuur");
    const deze = f.filter((x) => x.datum.startsWith(maand));
    const betaald = deze.filter((x) => x.betaald).reduce((s, x) => s + x.totaal, 0);
    const open = deze.filter((x) => !x.betaald).reduce((s, x) => s + x.totaal, 0);
    const jaar = f.filter((x) => x.datum.startsWith(maand.slice(0, 4)) && x.betaald).reduce((s, x) => s + x.totaal, 0);
    const mnd = new Intl.DateTimeFormat("nl-BE", { month: "long", year: "numeric" }).format(new Date(maand + "-15T12:00:00"));
    return `In ${mnd} heb je ${euro(betaald)} ontvangen${open ? ` en staat er nog ${euro(open)} open` : ""}. Dit jaar al ${euro(jaar)} betaald.`;
  }
  // facturen / onbetaald
  const open = z.facturen.filter((x) => x.soort === "factuur" && !x.betaald);
  if (wat.startsWith("onbetaald") || wat.startsWith("open")) {
    if (!open.length) return "Alle facturen zijn betaald.";
    return `${open.length} onbetaalde factuur/facturen: ` + open.map((x) => `${x.nr} ${x.klant} ${euro(x.totaal)}`).join("; ") + ".";
  }
  if (!z.facturen.length) return "Je hebt nog geen facturen gemaakt.";
  return z.facturen.slice(-6).reverse().map((x) => `${x.nr} ${x.klant} ${euro(x.totaal)}${x.soort === "factuur" ? (x.betaald ? " betaald" : " open") : " (offerte)"}`).join("; ") + ".";
}

// Eenvoudige zinnen zelf herkennen, voor als het model de tool vergeet.
const WOORDGETAL = { een: 1, één: 1, twee: 2, drie: 3, vier: 4, vijf: 5, zes: 6, zeven: 7, acht: 8, negen: 9, tien: 10, veertien: 14 };
export async function regelZaak(env, tekst) {
  const t = String(tekst).toLowerCase();
  const z = await leesZaak(env);
  const k = z.klanten.find((x) => t.includes(x.naam.toLowerCase()) || t.split(/\W+/).includes(x.naam.toLowerCase().split(" ")[0]));
  if (/opvolg|op te volgen|volg\w* .{1,25} op\b/.test(t) && k && /\b(herinner|zet|over|morgen|volgende week|binnen)\b/.test(t)) {
    const m = t.match(/over (\d+|een|één|twee|drie|vier|vijf|zes|zeven|acht|negen|tien|veertien) (dag|dagen|week|weken)/);
    let dagen = 3;
    if (m) dagen = (Number(m[1]) || WOORDGETAL[m[1]] || 3) * (m[2].startsWith("week") ? 7 : 1);
    else if (/morgen/.test(t)) dagen = 1;
    else if (/volgende week/.test(t)) dagen = 7;
    const waarom = (t.match(/\bover (de|het|zijn|haar) ([\w ]+)$/) || [])[0]?.replace(/^over /, "") || "";
    return [{ naam: "opvolgen", a: { klant: k.naam, dagen, waarom } }];
  }
  if (/\b(contact gehad|gebeld met|gesproken met)\b/.test(t) && k) return [{ naam: "contact_gehad", a: { klant: k.naam } }];
  return [];
}

// ---------------------------------------------------------------- PDF
async function teken(env, nr) {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(env.VRAAG_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const s = new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode("factuur:" + nr)));
  return [...s.slice(0, 12)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
export async function pdfLink(env, nr, basisUrl) {
  return `${basisUrl}/factuur/${encodeURIComponent(nr)}.pdf?s=${await teken(env, nr)}`;
}

// GET /factuur/<nr>.pdf?s=... (link met handtekening, zodat Telegram en je browser hem kunnen openen)
export async function factuurPdf(env, url) {
  const nr = decodeURIComponent(url.pathname.replace(/^\/factuur\//, "").replace(/\.pdf$/, ""));
  if (url.searchParams.get("s") !== (await teken(env, nr))) return new Response("Niet gevonden", { status: 404 });
  const z = await leesZaak(env);
  const f = z.facturen.find((x) => x.nr === nr);
  if (!f) return new Response("Niet gevonden", { status: 404 });
  const k = z.klanten.find((x) => x.naam === f.klant) || { naam: f.klant };
  return new Response(maakPdf(f, k, z.gegevens, env), {
    headers: { "content-type": "application/pdf", "content-disposition": `inline; filename="${f.soort}-${nr}.pdf"`, "cache-control": "no-store" },
  });
}

function maakPdf(f, k, g, env) {
  const p = new Pagina();
  const teal = [0.08, 0.55, 0.5];
  const grijs = [0.42, 0.45, 0.48];
  const offerte = f.soort === "offerte";
  p.vlak(0, 812, 595, 30, teal);
  p.tekst(50, 760, offerte ? "OFFERTE" : "FACTUUR", { grootte: 26, vet: true, kleur: teal });
  p.tekst(545, 772, g.naam || env.NAAM || "Mijn zaak", { grootte: 13, vet: true, rechts: true });
  let y = 756;
  for (const r of [g.adres, g.email, g.btw ? `Btw: ${g.btw}` : "", g.iban ? `IBAN: ${g.iban}` : ""].filter(Boolean)) {
    p.tekst(545, y, r, { grootte: 9, kleur: grijs, rechts: true }); y -= 13;
  }
  // gegevens factuur + klant
  y = 700;
  p.tekst(50, y, offerte ? "Offerte voor" : "Factuur aan", { grootte: 9, kleur: grijs });
  p.tekst(50, y - 16, k.naam, { grootte: 12, vet: true });
  let ky = y - 31;
  for (const r of [k.adres, k.email, k.telefoon].filter(Boolean)) { p.tekst(50, ky, r, { grootte: 9.5 }); ky -= 13; }
  const datum = new Date(f.datum + "T12:00:00");
  const tweede = offerte ? ["Geldig tot", kortFmt.format(new Date(datum.getTime() + 30 * 86400e3))] : ["Vervaldag", kortFmt.format(new Date(datum.getTime() + 14 * 86400e3))];
  [["Nummer", f.nr], ["Datum", kortFmt.format(datum)], tweede].forEach(([a, b], i) => {
    p.tekst(390, y - i * 16, a, { grootte: 9, kleur: grijs });
    p.tekst(545, y - i * 16, b, { grootte: 10, vet: i === 0, rechts: true });
  });
  // tabel
  y = 600;
  p.vlak(50, y - 6, 495, 22, [0.93, 0.97, 0.96]);
  p.tekst(58, y + 1, "Omschrijving", { grootte: 9, vet: true });
  p.tekst(370, y + 1, "Aantal", { grootte: 9, vet: true, rechts: true });
  p.tekst(455, y + 1, "Prijs", { grootte: 9, vet: true, rechts: true });
  p.tekst(537, y + 1, "Totaal", { grootte: 9, vet: true, rechts: true });
  y -= 26;
  for (const r of f.regels) {
    const ny = p.alinea(58, y, r.omschrijving, 270, { grootte: 10 });
    p.tekst(370, y, String(r.aantal).replace(".", ","), { grootte: 10, rechts: true });
    p.tekst(455, y, euro(r.prijs), { grootte: 10, rechts: true });
    p.tekst(537, y, euro(r.aantal * r.prijs), { grootte: 10, rechts: true });
    y = Math.min(ny, y - 13.5) - 6;
    p.lijn(50, y + 8, 545, y + 8);
  }
  // totalen
  y -= 14;
  const btwPct = g.btw ? 21 : 0;
  const excl = f.totaal;
  if (btwPct) {
    p.tekst(455, y, "Totaal excl. btw", { grootte: 10, kleur: grijs, rechts: true }); p.tekst(537, y, euro(excl), { grootte: 10, rechts: true }); y -= 16;
    p.tekst(455, y, `Btw ${btwPct}%`, { grootte: 10, kleur: grijs, rechts: true }); p.tekst(537, y, euro(excl * btwPct / 100), { grootte: 10, rechts: true }); y -= 20;
  }
  p.vlak(330, y - 8, 215, 26, teal);
  p.tekst(340, y + 1, offerte || f.betaald ? "TOTAAL" : "TE BETALEN", { grootte: 11, vet: true, kleur: [1, 1, 1] });
  p.tekst(537, y + 1, euro(excl * (1 + btwPct / 100)), { grootte: 13, vet: true, kleur: [1, 1, 1], rechts: true });
  if (f.betaald) p.tekst(50, y + 1, `BETAALD op ${kortFmt.format(new Date(f.betaald_op + "T12:00:00"))}`, { grootte: 12, vet: true, kleur: teal });
  // voet
  y = 120;
  p.lijn(50, y + 14, 545, y + 14);
  const voet = offerte
    ? "Deze offerte is 30 dagen geldig. Akkoord? Laat het gewoon weten."
    : `Gelieve te betalen binnen 14 dagen${g.iban ? ` op ${g.iban}` : ""} met vermelding van ${f.nr}.`;
  p.alinea(50, y, voet, 495, { grootte: 9, kleur: grijs });
  if (!g.btw) p.tekst(50, y - 28, "Geen btw aangerekend.", { grootte: 8, kleur: grijs });
  p.tekst(50, 40, "Gemaakt met J.A.R.V.I.S.", { grootte: 7.5, kleur: [0.7, 0.72, 0.74] });
  void tekstBreedte;
  return p.pdf();
}

// ---------------------------------------------------------------- herinneringen (cron, elke 5 min; meldt 1x per dag rond 9u)
export async function zaakHerinner(env, stuur) {
  const uur = Number(new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", hour12: false }).format(new Date()));
  if (uur < 9 || uur > 20) return;
  const chat = await env.GESPREK.get("telegram_chat");
  if (!chat) return;
  const dag = vandaag();
  if ((await env.GESPREK.get("zaak:gemeld")) === dag) return;
  const z = await leesZaak(env);
  const regels = [];
  for (const k of z.klanten) {
    if (k.opvolgen && k.opvolgen.datum <= dag) regels.push(`• ${k.naam} opvolgen${k.opvolgen.waarom ? `: ${k.opvolgen.waarom}` : ""}`);
  }
  const grens = sleutelFmt.format(new Date(Date.now() - 14 * 86400e3));
  for (const f of z.facturen) {
    if (f.soort === "factuur" && !f.betaald && f.datum <= grens) regels.push(`• Factuur ${f.nr} van ${f.klant} (${euro(f.totaal)}) is nog niet betaald (sinds ${f.datum})`);
  }
  await env.GESPREK.put("zaak:gemeld", dag, { expirationTtl: 2 * 86400 });
  if (regels.length) await stuur(chat, `💼 Je zaak vandaag:\n${regels.join("\n")}\n\nZeg bv. "contact gehad met …" of "factuur … is betaald".`);
}
