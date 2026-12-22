// Fase 8: dingen die Jarvis op het scherm bouwt (lijstjes, recepten, quiz, kaart...) en nieuwe pc-opdrachten.
import { lampOpdracht, tuyaKlaar } from "./lampen.js";

const hud = (doe, data = {}) => ({ type: "hud", args: { doe, ...data } });
const hoofd = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);
const schoon = (s) => String(s || "").replace(/[.!?]+$/g, "").replace(/\b(alsjeblieft|aub|graag|even|eens|jarvis)\b/gi, "").replace(/\s+/g, " ").trim();
const splits = (s) => schoon(s).split(/\s*,\s*|\s+en\s+/).map((x) => hoofd(x.trim())).filter((x) => x.length > 1).slice(0, 12);

const VORM = {
  recept: `{"titel":"...","personen":2,"ingredienten":["200 g bloem"],"stappen":[{"tekst":"korte duidelijke stap","min":0}]} . "min" is het aantal minuten wachten bij die stap (0 als er niets te wachten is). Maximaal 8 stappen, makkelijk voor een tiener. Waarschuw bij heet vet, messen of rauw vlees.`,
  workout: `{"titel":"...","oefeningen":[{"naam":"Squats","sec":40,"rust":20,"tip":"korte tip"}]} . 5 tot 8 oefeningen zonder toestellen, veilig voor een tiener, begin met opwarmen en eindig met stretchen.`,
  quiz: `{"titel":"...","vragen":[{"vraag":"...","keuzes":["a","b","c"],"goed":0,"uitleg":"één zin"}]} . 6 vragen op niveau secundair onderwijs, precies 3 keuzes, "goed" is het nummer (0, 1 of 2) van het juiste antwoord. Alleen vragen waarvan je het antwoord zeker weet.`,
  vergelijk: `{"titel":"A of B","kolommen":["A","B"],"rijen":[{"punt":"Prijs","waarden":["...","..."]}],"besluit":"één eerlijke zin"} . 5 tot 7 rijen, 2 of 3 kolommen. Weet je iets niet zeker, schrijf dan "niet zeker".`,
  mail: `{"aan":"","onderwerp":"...","tekst":"..."} . Zet in "aan" ALLEEN een e-mailadres dat letterlijk in de vraag staat, anders leeg. Beleefd, kort, in de taal van de vraag. Verzin geen namen of redenen; gebruik [ ... ] waar iets ontbreekt.`,
};

async function maak(env, model, soort, tekst, naam) {
  const r = await env.AI.run(model, {
    max_tokens: 1300,
    messages: [
      { role: "system", content: `Je maakt een ${soort} voor de schermweergave van een Vlaamse assistent. Antwoord ALLEEN met geldige JSON in deze vorm: ${VORM[soort]} Taal: Nederlands.${soort === "mail" && naam ? ` Onderteken met ${naam}.` : ""}` },
      { role: "user", content: String(tekst).slice(0, 600) },
    ],
  });
  const ruw = typeof r.response === "object" ? r.response : JSON.parse(String(r.response || "").match(/\{[\s\S]*\}/)?.[0] || "{}");
  const ok = {
    recept: () => ruw.stappen?.length && ruw.ingredienten?.length,
    workout: () => ruw.oefeningen?.length,
    quiz: () => (ruw.vragen = (ruw.vragen || []).filter((v) => v.vraag && v.keuzes?.length > 1 && v.keuzes[v.goed] != null)).length,
    vergelijk: () => ruw.kolommen?.length > 1 && ruw.rijen?.length,
    mail: () => ruw.tekst,
  }[soort]();
  if (!ok) throw new Error("onvolledig");
  // Nooit een verzonnen adres invullen.
  if (soort === "mail" && ruw.aan && !String(tekst).toLowerCase().includes(String(ruw.aan).toLowerCase())) ruw.aan = "";
  return ruw;
}

const SOORTEN = [
  ["mail", /\b(schrijf|maak|typ|stuur|stel)\b.*\b(mail|mailtje|e-?mail)\b/, () => "De mail staat klaar. Kijk hem na, jij verstuurt hem zelf"],
  ["recept", /\brecept(je)?\b|\bhoe (maak|bak|kook) ik\b|\bkook(modus| met mij| samen)\b/, (d) => `${d.titel}. Je hebt ${d.ingredienten.length} ingrediënten nodig. Zeg volgende stap als je klaar bent`],
  ["workout", /\b(maak|start|geef|doe|begin)\b.*\b(work-?out|training|sportschema|oefeningen om te sporten)\b/, (d) => `${d.titel}. ${d.oefeningen.length} oefeningen. Klik op start als je klaarstaat`],
  ["quiz", /\boverhoor\b|\bquiz\b/, (d) => `Quiz over ${d.titel}. ${d.vragen.length} vragen, succes`],
  ["vergelijk", /^\W*(jarvis\W+)?(kan je |kun je )?vergelijk\b/, (d) => `${d.besluit || "De vergelijking staat op je scherm"} Kijk prijzen altijd nog even na`],
];

const THEMA = { rood: "rood", goud: "rood", "iron man": "rood", groen: "groen", paars: "paars", roze: "paars", oranje: "oranje", wit: "wit", zwart: "wit", blauw: "blauw", normaal: "blauw" };

const VORMEN = { aarde: "aarde", wereldbol: "aarde", wereld: "aarde", globe: "aarde", hart: "hart", hartje: "hart", dna: "dna", saturnus: "saturnus", planeet: "saturnus", kubus: "kubus", melkweg: "melkweg", raket: "raket", bol: "bol", normaal: "bol", weg: "bol" };

// Geeft { antwoord, acties } of null.
export async function bouw(env, tekst, mag, { model, aan = "", naam = "", begroeting }) {
  const t = String(tekst).toLowerCase().replace(/[’]/g, "'").replace(/[.!?]+$/g, "").trim();
  const kan = (x) => mag.includes(x);
  const sir = aan ? `, ${aan}` : "";
  const klaar = (antwoord, ...acties) => ({ antwoord, acties });

  // -- licht dat meekleurt
  if (kan("sfeerlicht") && (/\b(scherm|tv|televisie|film|sfeer|camera)[ -]?licht\b/.test(t) || /\b(licht|lichten|lamp|lampen)\b.*\b(meekleur\w*|mee ?kleur\w*|volg\w*|pas\w*|aanpas\w*)\b/.test(t) || /\bambi ?light\b/.test(t)) && !/\bfilmlicht\b/.test(t)) {
    if (/\b(uit|stop|stoppen|weg)\b/.test(t)) return klaar("Het sfeerlicht gaat uit. Je lamp gaat terug zoals hij stond.", { type: "sfeerlicht", args: { bron: "uit" } });
    const bron = /\b(camera|webcam)/.test(t) ? "camera" : /\b(tv|televisie)/.test(t) ? "tv" : "scherm";
    return klaar({ scherm: "Je lamp kleurt nu mee met je scherm.", tv: "Tv-licht staat aan. Speelt er iets, dan wordt je lamp zacht. Bij pauze gaat hij feller.", camera: "Je lamp volgt nu wat de webcam ziet. Richt je laptop op de tv." }[bron], { type: "sfeerlicht", args: { bron } });
  }
  // -- deurbel
  if (kan("deurbel") && /\b(koppel|verbind)\b.*\b(ring|eufy|deurbel)\b/.test(t)) return klaar("Log hier in met je eufy-account.", hud("bel"));
  if (kan("deurbel") && /\bwie (staat|is|was)( er)? (aan|voor|bij) de deur\b|\b(toon|laat|open|kijk)\b.*\b(deurbel|voordeur)\b/.test(t)) return klaar("Ik kijk even aan de deur.", { type: "deurbel", args: {} });
  // -- bestand naar gsm
  const b = t.match(/\b(?:stuur|verzend|zet)\s+(?:het |de |mijn |m'n )?(?:bestand |foto |document )?(.{2,60}?)\s+(?:naar|op)\s+(?:mijn |m'n |de )?(?:gsm|telefoon|iphone|telegram)\b/);
  if (kan("stuur_bestand") && b) return klaar(`Ik zoek ${b[1]} en stuur het naar je Telegram.`, { type: "stuur_bestand", args: { naam: b[1] } });

  // -- timer: vaste regel, zodat hij nooit zegt dat hij loopt terwijl er niets gebeurt
  const TEL = { een: 1, "één": 1, twee: 2, drie: 3, vier: 4, vijf: 5, zes: 6, zeven: 7, acht: 8, negen: 9, tien: 10, twaalf: 12, vijftien: 15, twintig: 20, vijfentwintig: 25, dertig: 30, veertig: 40, vijfenveertig: 45, zestig: 60 };
  const tm = /\b(op de klok|timer|focus)\b/.test(t) && !/\b(stop|annuleer|hoe|uit)\b/.test(t) && t.match(/(\d+(?:[.,]\d+)?|[a-zé]+) (seconden|sec|minuten|minuut|min|uur|uren)\b(?:.*?\bvoor (.{2,40}))?/);
  const hv = tm && (TEL[tm[1]] || parseFloat(tm[1].replace(",", ".")));
  if (kan("timer") && hv > 0) {
    const min = hv * (/^sec/.test(tm[2]) ? 1 / 60 : /^u/.test(tm[2]) ? 60 : 1);
    return klaar(`${hoofd(tm[1])} ${tm[2]} op de klok${tm[3] ? ` voor ${schoon(tm[3])}` : ""}. Succes.`, { type: "timer", args: { minuten: min, label: schoon(tm[3] || "") } });
  }
  if (!kan("hud")) return null;
  if (/\b(stop|pauzeer)\b.*\b(workout|training|plaagmodus)\b/.test(t)) return klaar("Gestopt.", hud("stilte"));
  // -- Jarvis zelf
  if (/\bwat kan (je|jij)( nu)? (allemaal|zoal)\b|\bopen (het )?menu\b/.test(t)) return klaar("Alles wat ik kan staat op je scherm.", hud("menu"));
  if (/\b(shut ?down|power ?down|schakel jezelf uit|sluit jezelf af|ga (maar )?(rusten|slapen))\b/.test(t) && !/\b(pc|computer|laptop|ik)\b/.test(t)) return klaar(`Begrepen${sir}. Alle systemen gaan uit. Zeg Hey Jarvis als je me nodig hebt.`, hud("uit"));
  if (/\bik ben (weer |terug |eindelijk )?(thuis|terug)\b|\bdaddy'?s home\b|\bpapa is thuis\b/.test(t)) {
    if (tuyaKlaar(env)) await lampOpdracht(env, "kamer warm wit op 60%", true).catch(() => {});
    const g = await begroeting().catch(() => ({}));
    return klaar(`Welkom thuis${sir}. Het licht staat gezellig. ${String(g.tekst || "").replace(/^[^.]*\.\s*(Welkom terug\.\s*)?/, "")}`.trim(), hud("opstart"));
  }
  if (/\bwat heb ik gemist\b|\bwhat did i miss\b/.test(t)) return klaar((await begroeting().catch(() => ({}))).tekst || "Niets bijzonders.");
  if (/\b(hou me in de gaten|houd me in de gaten|plaag ?modus|hup ?modus)\b/.test(t) && kan("camera")) {
    const uit = /\b(uit|stop)\b/.test(t);
    return klaar(uit ? "Goed, ik kijk even de andere kant op." : "Ik hou je vijf minuten in de gaten. Gedraag je.", hud("plaag", { aan: !uit }));
  }
  const th = /\b(thema|interface)\b/.test(t) && Object.keys(THEMA).find((k) => t.includes(k));
  if (th) return klaar(`Thema ${th} staat aan.`, hud("thema", { thema: THEMA[th] }));
  // -- lijstjes en trackers
  const v = t.match(/\bvink (?:de |het |mijn )?(.{2,40}?) af\b/) || t.match(/\bik heb (?:mijn |de |het )?(.{2,30}?) (?:gedaan|afgevinkt)$/);
  if (v && (/\bvink\b/.test(t))) return klaar(`${hoofd(v[1])} is afgevinkt.`, hud("vink", { wat: v[1] }));
  const z = t.match(/\bzet (.{2,120}?) (?:op|in|bij) (?:mijn |de |het )?(\w*(?:lijst|lijstje|tracker))\b/);
  if (z) return klaar(`Staat op je ${z[2]}.`, hud("lijst", { titel: hoofd(z[2]), items: splits(z[1]) }));
  const m = t.match(/\b(?:maak|begin|start|bouw)\b.*?\b(\w*(?:tracker|gewoontes?|takenlijst|boodschappenlijst|to-?do ?lijst|checklist|lijstje|lijst))\b(?:.*?\b(?:met|voor|van)\b\s*:?\s*(.+))?/);
  if (m && !/\b(facturen|klanten|video'?s|ideeën)\b/.test(t)) {
    const dag = /tracker|gewoonte/.test(m[1]);
    const items = splits(m[2] || "");
    return klaar(items.length ? `${dag ? "Je tracker" : "Je lijst"} met ${items.length} ${items.length === 1 ? "ding" : "dingen"} staat op je scherm.` : "Je lijst staat klaar. Typ er iets bij of zeg: zet melk op mijn lijst.", hud("lijst", { titel: dag ? "Gewoontes" : hoofd(m[1]), items, dag }));
  }
  if (/\b(volgende|vorige) (stap|vraag|oefening)\b/.test(t)) return klaar("", hud("stap", { d: /vorige/.test(t) ? -1 : 1 }));
  // -- hologram: de bol verandert van vorm
  const vorm = /\b(hologram|holo|bol|verander in|word een)\b/.test(t) && Object.keys(VORMEN).find((x) => new RegExp(`\\b${x}\\b`).test(t));
  if (vorm) return klaar(VORMEN[vorm] === "bol" ? "Terug naar normaal." : `Hologram ${vorm} staat klaar. Draai het met je muis of je handen.`, hud("vorm", { vorm: VORMEN[vorm] }));
  if (/^\W*(toon |laat )?.*\bhologram(men)?\b/.test(t) && !/\b(wat|hoe|waarom)\b/.test(t)) return klaar("Ik ken aarde, hart, dna, saturnus, kubus, melkweg en raket als hologram.");
  // -- wereldkaart
  const k = String(tekst).match(/\b(?:kaart|map) van (?!mijn|de week)([^.?!]{2,60})/i) || String(tekst).match(/\b(?:toon|laat|zoek|zet)\s+(?:me |mij |eens )?(.{2,50}?)\s+(?:zien )?op (?:de |een )?kaart/i) || String(tekst).match(/\bwaar ligt (?!mijn|m'n|mn|de |het )([^.?!]{2,50})/i);
  if (k) { const p = schoon(k[1].replace(/\bzien\b/i, "")); return klaar(`${hoofd(p)} staat op de kaart.`, hud("kaart", { plaats: p })); }
  // -- door de AI gebouwd
  for (const [soort, re, zin] of SOORTEN) {
    if (!re.test(t) || (soort === "mail" && /\b(factuur|offerte)\b/.test(t))) continue;
    try {
      const d = await maak(env, model, soort, tekst, naam);
      return klaar(`${zin(d)}${/[.!?]$/.test(zin(d)) ? "" : "."}`, hud(soort, { data: d }));
    } catch (e) {
      if (e.tegoedOp) throw e;
      console.error("bouw", soort, e.message);
      return klaar("Dat lukte even niet. Vraag het nog eens, liefst iets preciezer.");
    }
  }
  return null;
}

// Bestand van de pc naar je eigen Telegram.
export async function bestandNaarTelegram(env, naam, data) {
  const chat = await env.GESPREK.get("telegram_chat");
  if (!chat) return { fout: "Telegram is niet gekoppeld." };
  const f = new FormData();
  f.append("chat_id", chat);
  f.append("document", new Blob([data]), naam);
  const r = await (await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/sendDocument`, { method: "POST", body: f })).json();
  return r.ok ? { ok: true } : { fout: r.description || "versturen mislukt" };
}
