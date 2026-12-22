// Jarvis-brein op Cloudflare Workers.
// - Telegram-chatbot
// - vragen tijdens het telefoongesprek (/vraag)
// - de PC-app (/pc, /status, /bel)
// Alles deelt één geheugen, zodat je op je pc verder kan praten waar je aan de telefoon was (en omgekeerd).
import ICAL from "ical.js";
import { DurableObject } from "cloudflare:workers";
import { mailTekst, reisTekst, briefingExtra, herinner, leesGmail } from "./fase2.js";
import { bouw, bestandNaarTelegram } from "./bouw.js";
import { welkeScene, doeScene, huis, kijkOpdracht, camera, samenvat, trends } from "./huis.js";
import { lampSleutels, lampKleur, lampOpdracht, isLampVraag, tuyaKlaar, lampNamen } from "./lampen.js";
import { studioVraag, laatsteStudio } from "./studio.js";
import { slimmeAI, TEGOED_OP_TEKST } from "./ai.js";
import { ZAAK_WOORDEN, ZAAK_TOOLS, voerUit, leesZaak, factuurPdf, zaakHerinner, regelZaak } from "./zaak.js";

const TZ = "Europe/Brussels";
const MODEL = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
const WHISPER = "@cf/openai/whisper-large-v3-turbo";
const GEHEUGEN = 20; // aantal berichten dat Jarvis onthoudt
const GEHEUGEN_UREN = 12;
const WAAKHOND_MIN = 10; // zo lang geen teken van leven van de pc = alarm
// Zinnen waarmee je het telefoongesprek afsluit
const STOP = /^(nee|neen|nee dank je( wel)?|nee bedankt|nee merci|niks|nee niks|dat is alles|dat was het|bedankt|merci|dank je( wel)?|doei|dag|salut|stop|ophangen|tot later)( jarvis)?$/;
const BRON = { telegram: "Telegram-chat", telefoon: "telefoongesprek", pc: "pc", siri: "Siri op de iPhone" };

const WEER = {
  0: "helder", 1: "grotendeels helder", 2: "half bewolkt", 3: "bewolkt", 45: "mist", 48: "mist met rijp",
  51: "lichte motregen", 53: "motregen", 55: "dichte motregen", 56: "ijzel", 57: "ijzel",
  61: "lichte regen", 63: "regen", 65: "zware regen", 66: "ijzel", 67: "ijzel",
  71: "lichte sneeuw", 73: "sneeuw", 75: "zware sneeuw", 77: "sneeuwkorrels",
  80: "regenbuien", 81: "regenbuien", 82: "zware regenbuien", 85: "sneeuwbuien", 86: "zware sneeuwbuien",
  95: "onweer", 96: "onweer met hagel", 99: "onweer met hagel",
};

// Wat de PC-app kan doen (als "tools" voor het AI-model). De app stuurt mee welke acties AAN staan;
// alleen die krijgt het model te zien, en de app controleert het zelf nog eens.
const PC_MODEL = "@cf/meta/llama-4-scout-17b-16e-instruct";
const obj = (props = {}, req = []) => ({ type: "object", properties: props, required: req });
const str = (d) => ({ type: "string", description: d });
const num = (d) => ({ type: "number", description: d });
const PC_ACTIES = {
  open_app: { d: "Een programma openen op de pc (bv. spotify, discord, chrome, rekenmachine, kladblok, verkenner, instellingen). ALLEEN als hij vraagt iets te openen; niet nodig voor volume, muziek of timers.", p: obj({ naam: str("naam van het programma") }, ["naam"]), zeg: (a) => `${a.naam} gaat open` },
  open_website: { d: "Een website openen in de browser.", p: obj({ url: str("volledig adres, bv. https://youtube.com") }, ["url"]), zeg: (a) => "de website gaat open" },
  zoek_web: { d: "Iets opzoeken op Google in de browser.", p: obj({ zoekterm: str("waarop zoeken") }, ["zoekterm"]), zeg: (a) => `ik zoek ${a.zoekterm} op` },
  volume: { d: "Het volume van de pc aanpassen.", p: obj({ niveau: num("0 tot 100, of weglaten"), stap: str("hoger, lager of stil") }), zeg: (a) => a.niveau != null ? `het volume staat op ${a.niveau}` : a.stap === "stil" ? "het geluid staat uit" : `het volume gaat ${a.stap || "aan"}` },
  media: { d: "Muziek of video bedienen: afspelen/pauzeren, volgende of vorige.", p: obj({ knop: str("play_pause, volgende of vorige") }), zeg: (a) => a.knop === "volgende" ? "volgend nummer" : a.knop === "vorige" ? "vorig nummer" : "afspelen of pauzeren" },
  timer: { d: "Een timer zetten; Jarvis zegt het als hij afloopt.", p: obj({ minuten: num("aantal minuten"), label: str("waarvoor") }, ["minuten"]), zeg: (a) => `een timer van ${a.minuten} minuten staat${a.label ? " voor " + a.label : ""}` },
  vergrendel: { d: "De pc vergrendelen.", p: obj(), zeg: () => "de pc wordt vergrendeld" },
  slaapstand: { d: "De pc in slaapstand zetten.", p: obj(), zeg: () => "de pc gaat slapen" },
  afsluiten: { d: "De pc helemaal afsluiten.", p: obj(), zeg: () => "de pc wordt afgesloten" },
  screenshot: { d: "Een schermafbeelding maken en opslaan bij Afbeeldingen.", p: obj(), zeg: () => "screenshot gemaakt" },
  typ_tekst: { d: "Tekst typen op de plek waar de cursor staat.", p: obj({ tekst: str("wat typen") }, ["tekst"]), zeg: () => "ik typ het" },
  routine: { d: "Een routine van de baas starten: een reeks programma's en websites tegelijk openen (bv. 'start de werkdag').", p: obj({ naam: str("naam van de routine") }, ["naam"]), zeg: (a) => `routine ${a.naam} gestart` },
  sluit_app: { d: "Een programma sluiten op de pc (netjes, zoals op het kruisje klikken).", p: obj({ naam: str("naam van het programma") }, ["naam"]), zeg: (a) => `${a.naam} wordt gesloten` },
  zoek_bestand: { d: "Een bestand zoeken op de pc (Bureaublad, Documenten, Downloads, Afbeeldingen) en tonen in de Verkenner.", p: obj({ naam: str("(deel van) de bestandsnaam") }, ["naam"]), zeg: (a) => `ik zoek ${a.naam}` },
  maak_map: { d: "Een nieuwe map maken.", p: obj({ naam: str("naam van de map"), waar: str("bureaublad, documenten of downloads") }, ["naam"]), zeg: (a) => `map ${a.naam} gemaakt` },
  kijk_scherm: { d: "Naar het scherm van de pc kijken en uitleggen wat er staat of helpen met wat erop staat (bv. 'wat zie je op mijn scherm?', 'leg deze fout uit', 'help met deze oefening'). Geef zijn vraag mee.", p: obj({ vraag: str("wat hij over het scherm wil weten") }, ["vraag"]), zeg: () => "ik kijk even mee" },
  speaker_zeg: { d: "Iets hardop laten zeggen via een Google Nest/Home-speaker in huis (bv. 'zeg op de speaker in de huiskamer dat het eten klaar is', 'roep naar beneden dat ik kom'). Formuleer de tekst zoals jij hem zou omroepen.", p: obj({ tekst: str("wat de speaker moet zeggen"), waar: str("welke speaker/kamer (leeg = standaard, 'overal' = alle)") }, ["tekst"]), zeg: (a) => /^(overal|alle)/i.test(a.waar || "") ? "ik zeg het via alle speakers" : `ik zeg het via de speaker${a.waar ? " in " + a.waar : ""}` },
  speaker_stop: { d: "Een Google Nest/Home-speaker stilzetten (muziek of geluid stoppen).", p: obj({ waar: str("welke speaker/kamer") }), zeg: () => "de speaker is stil" },
  dashboard: { d: "Het dashboard op de pc tonen met live koersen (aandelen, crypto) en de cijfers van zijn YouTube-kanaal (views, likes). Gebruik dit voor vragen over de beurs, koersen, bitcoin of hoe zijn video's het doen. Geef GEEN beleggingsadvies.", p: obj({ wat: str("markt, youtube of alles") }), zeg: (a) => a.wat === "youtube" ? "je YouTube-cijfers staan op je scherm" : "de koersen staan op je scherm" },
  haters: { d: "De reacties onder zijn laatste YouTube-video's lezen en grappige antwoorden voorstellen op de haters.", p: obj(), zeg: () => "ik lees je reacties" },
  bestel_pagina: { d: "Een bestelpagina openen voor een product (hij koopt zelf).", p: obj({ url: str("https-adres") }, ["url"]), zeg: () => "de bestelpagina gaat open" },
  teleprompter: { d: "Teleprompter op het scherm (voor het filmen).", p: obj({ doe: str("start, pauze, verder, sneller, trager, opnieuw, groter, kleiner, spiegel of sluit") }, ["doe"]), zeg: () => "teleprompter" },
  bel_telefoon: { d: "De baas op zijn gsm bellen om daar verder te praten (bv. 'bel me even').", p: obj(), zeg: () => "ik bel je zo op je gsm" },
};

export default {
  async fetch(request, env0, ctx) {
    const env = Object.assign(Object.create(env0), { ctx, AI: slimmeAI(env0) });
    const url = new URL(request.url);
    const pad = url.pathname;
    if (request.method === "POST" && pad === "/telegram") {
      if (request.headers.get("X-Telegram-Bot-Api-Secret-Token") !== env.WEBHOOK_SECRET) {
        return new Response("nee", { status: 403 });
      }
      const update = await request.json();
      ctx.waitUntil(verwerk(update, env).catch((e) => console.error("fout:", e.stack || e)));
      return new Response("ok");
    }
    if (request.method === "GET" && pad.startsWith("/factuur/")) return factuurPdf(env, url);
    if (pad === "/verbind") {
      if (!env.VRAAG_SECRET || request.headers.get("X-Jarvis-Secret") !== env.VRAAG_SECRET) return new Response("nee", { status: 403 });
      if (request.headers.get("Upgrade") !== "websocket") return new Response("websocket verwacht", { status: 426 });
      return postbus(env).fetch(request);
    }
    if (request.method === "POST" && pad === "/bestand") {
      if (!env.VRAAG_SECRET || request.headers.get("X-Jarvis-Secret") !== env.VRAAG_SECRET) return new Response("nee", { status: 403 });
      const naam = decodeURIComponent(request.headers.get("X-Naam") || "bestand").replace(/[\\/\r\n"]/g, "_").slice(0, 120);
      return Response.json(await bestandNaarTelegram(env, naam, await request.arrayBuffer()).catch((e) => ({ fout: e.message })));
    }
    if (["/vraag", "/pc", "/status", "/bel", "/opener", "/kaart", "/briefing-extra", "/scherm", "/vergeet", "/studio", "/hoor", "/begroeting", "/haters", "/melding", "/lampsleutels", "/lampkleur", "/huis", "/camera", "/samenvat", "/trends"].includes(pad)) {
      if (!env.VRAAG_SECRET || request.headers.get("X-Jarvis-Secret") !== env.VRAAG_SECRET) {
        return new Response("nee", { status: 403 });
      }
      const body = request.method === "POST" ? await request.json() : {};
      try {
        if (pad === "/vraag") return Response.json(await telefoonVraag(body, env));
        if (pad === "/opener") return Response.json(await opener(body, env));
        if (pad === "/pc") return Response.json(await pcVraag(body, env));
        if (pad === "/studio") return Response.json(await laatsteStudio(env));
        if (pad === "/hoor") return Response.json(await hoor(env, body));
        if (pad === "/haters") return Response.json(await haters(env, body));
        if (pad === "/lampsleutels") return Response.json(await lampSleutels(env));
        if (pad === "/lampkleur") return Response.json(await lampKleur(env, body));
        if (pad === "/huis") return Response.json(await huis(env, body));
        if (pad === "/camera") return Response.json(await camera(env, body, { model: PC_MODEL, aan: (await profiel(env)).aanspreking ?? "sir" }));
        if (pad === "/samenvat") return Response.json(await samenvat(env, body, { model: MODEL }));
        if (pad === "/trends") return Response.json(await trends(env, body, { model: MODEL }));
        if (pad === "/melding") {
          const chat = await env.GESPREK.get("telegram_chat");
          if (chat && body.tekst) await telegram(env, "sendMessage", { chat_id: chat, text: "🔔 " + String(body.tekst).slice(0, 500) });
          return Response.json({ ok: !!chat });
        }
        if (pad === "/begroeting") return Response.json(await begroeting(env));
        if (pad === "/vergeet") return Response.json(await vergeet(env, body.woord));
        if (pad === "/scherm") return Response.json(await schermVraag(body, env));
        if (pad === "/kaart") return Response.json(await kaart(env));
        if (pad === "/briefing-extra") return Response.json(await briefingExtra(env, MODEL));
        if (pad === "/status") return Response.json(await status(body, env));
        if (pad === "/bel") return Response.json(await startBel(env, body.modus || "verder", body.tekst || ""));
      } catch (e) {
        if (e.tegoedOp) return Response.json({ vraag: "", antwoord: TEGOED_OP_TEKST, acties: [], tegoed_op: true });
        console.error(pad, e.stack || e);
        return Response.json({ fout: String(e.message || e) }, { status: 500 });
      }
    }
    return new Response("Jarvis is wakker.");
  },

  // Elke 5 minuten: kijken of een pc stil is gevallen.
  async scheduled(event, env0, ctx) {
    const env = Object.assign(Object.create(env0), { ctx, AI: slimmeAI(env0) });
    ctx.waitUntil(waakhond(env));
    // Meldingen gaan naar Telegram én worden hardop gezegd op je pc (als die aanstaat).
    const meld = (chat, tekst) => Promise.all([
      telegram(env, "sendMessage", { chat_id: chat, text: tekst }),
      meldPc(env, tekst).catch(() => {}),
    ]);
    ctx.waitUntil(zaakHerinner(env, meld).catch((e) => console.error("zaak:", e.message)));
    ctx.waitUntil(haalAgendaItems(env)
      .then((items) => herinner(env, items, meld))
      .catch((e) => console.error("herinner:", e.message)));
    ctx.waitUntil(nieuweMail(env).catch((e) => console.error("mailmelding:", e.message)));
  },
};

// ---------- gedeeld geheugen ----------
async function leesGeheugen(env) {
  return JSON.parse((await env.GESPREK.get("geheugen")) || "[]");
}

async function onthoud(env, bron, vraag, antwoord) {
  const g = await leesGeheugen(env);
  const t = Date.now();
  g.push({ role: "user", content: vraag, bron, t }, { role: "assistant", content: antwoord, bron, t });
  await env.GESPREK.put("geheugen", JSON.stringify(g.slice(-GEHEUGEN)), { expirationTtl: GEHEUGEN_UREN * 3600 });
  const klus = bewaarHerinnering(env, bron, vraag, antwoord).catch((e) => console.error("herinnering:", e.message));
  if (env.ctx) env.ctx.waitUntil(klus); else await klus;
}

// ---------- langetermijngeheugen (Cloudflare Vectorize, gratis) ----------
const EMBED = "@cf/baai/bge-m3";
async function vector(env, tekst) {
  const r = await env.AI.run(EMBED, { text: [String(tekst).slice(0, 2000)] });
  return r.data[0];
}

async function bewaarHerinnering(env, bron, vraag, antwoord) {
  if (!env.LANG || String(vraag).length < 4) return;
  const t = Date.now();
  const tekst = `${env.NAAM || "Baas"}: ${vraag}\nJarvis: ${antwoord}`;
  const v = await vector(env, vraag + " " + antwoord);
  await env.LANG.upsert([{ id: `g${t}-${Math.random().toString(36).slice(2, 7)}`, values: v,
    metadata: { tekst: tekst.slice(0, 1500), bron, t, soort: "gesprek" } }]);
}

async function zoekHerinneringen(env, tekst, geheugen = []) {
  if (!env.LANG) return "";
  try {
    const r = await env.LANG.query(await vector(env, tekst), { topK: 6, returnMetadata: "all" });
    const alGekend = new Set(geheugen.map((m) => m.t)); // die staan al in het kortetermijngeheugen
    const datum = new Intl.DateTimeFormat("nl-BE", { timeZone: TZ, day: "numeric", month: "short", year: "numeric" });
    return (r.matches || [])
      .filter((m) => m.score > 0.45 && m.metadata && !alGekend.has(m.metadata.t))
      .slice(0, 4)
      .map((m) => `- [${datum.format(new Date(m.metadata.t))}, via ${BRON[m.metadata.bron] || m.metadata.bron}] ${m.metadata.tekst.replace(/\n/g, " / ")}`)
      .join("\n");
  } catch (e) {
    console.error("zoeken:", e.message);
    return "";
  }
}

// Alles vergeten waarin een bepaald woord voorkomt (kort- en langetermijngeheugen).
async function vergeet(env, woord) {
  const w = String(woord || "").toLowerCase().trim();
  if (w.length < 3) return { gewist: 0 };
  // heel woord: "tom" wist niet ook "automatisch"
  const veilig = w.replace(/[.*+?^${}()|[\]\\]/g, (c) => "\\" + c);
  const heel = new RegExp(`(^|[^\\p{L}\\p{N}_])${veilig}($|[^\\p{L}\\p{N}_])`, "iu");
  let gewist = 0;
  const g = await leesGeheugen(env);
  const over = g.filter((m) => !heel.test(String(m.content)));
  gewist += g.length - over.length;
  await env.GESPREK.put("geheugen", JSON.stringify(over));
  if (env.LANG) try {
    const al = new Set();
    for (let ronde = 0; ronde < 5; ronde++) {
      const r = await env.LANG.query(await vector(env, woord), { topK: 20, returnMetadata: "all" });
      const weg = (r.matches || []).filter((m) => heel.test(String(m.metadata?.tekst || "")) && !al.has(m.id)).map((m) => m.id);
      if (!weg.length) break;
      weg.forEach((id) => al.add(id));
      await env.LANG.deleteByIds(weg);
      gewist += weg.length;
    }
  } catch (e) {
    if (!e.tegoedOp) throw e;
    return { gewist, langetermijn: "later (AI-tegoed op)" };
  }
  return { gewist };
}

async function profiel(env) {
  return JSON.parse((await env.GESPREK.get("profiel")) || "{}");
}

function voorModel(geheugen) {
  // Geef het model de berichten, met waar ze vandaan kwamen.
  return geheugen.map((m) => ({
    role: m.role,
    content: m.role === "user" && m.bron ? `[via ${BRON[m.bron] || m.bron}] ${m.content}` : m.content,
  }));
}

// ---------- Telegram ----------
async function telegram(env, methode, data) {
  const r = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/${methode}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(data),
  });
  return r.json();
}

async function verwerk(update, env) {
  const msg = update.message;
  if (!msg) return;
  const chat = msg.chat.id;
  const naam = (msg.from?.username || "").toLowerCase();
  const toegestaan = (env.ALLOWED_USER || "").replace("@", "").toLowerCase();
  if (!toegestaan || naam !== toegestaan) {
    await telegram(env, "sendMessage", { chat_id: chat, text: "Sorry, ik werk alleen voor mijn baas." });
    return;
  }
  if ((await env.GESPREK.get("telegram_chat")) !== String(chat)) await env.GESPREK.put("telegram_chat", String(chat));
  const tekst = (msg.text || "").trim();
  if (tekst === "/siri") {
    await telegram(env, "sendMessage", { chat_id: chat, text: siriUitleg(env, request_url(env)) });
    return;
  }
  if (!tekst) {
    await telegram(env, "sendMessage", { chat_id: chat, text: "Ik kan voorlopig alleen tekst lezen. Typ je vraag maar." });
    return;
  }
  if (tekst === "/start" || tekst === "/reset") {
    await env.GESPREK.delete("geheugen");
    await telegram(env, "sendMessage", {
      chat_id: chat,
      text: `Tot uw dienst${env.NAAM ? ", " + env.NAAM : ""}. Vraag me gerust iets: wat er vandaag in je agenda staat, of je een jas nodig hebt, of gewoon iets wat je wilt weten.`,
    });
    return;
  }
  if (tekst === "/bel") {
    const r = await startBel(env, "verder", "");
    await telegram(env, "sendMessage", { chat_id: chat, text: r.ok ? "Ik bel je zo, binnen een paar minuten." : `Bellen lukt niet: ${r.fout}` });
    return;
  }

  await telegram(env, "sendChatAction", { chat_id: chat, action: "typing" });
  const geheugen = await leesGeheugen(env);
  let antwoord;
  try {
    antwoord = await metAfstand(env, tekst, geheugen, "telegram");
  } catch (e) {
    if (!e.tegoedOp) throw e;
    await telegram(env, "sendMessage", { chat_id: chat, text: TEGOED_OP_TEKST + (env.GROQ_KEY ? "" : "\n\nTip: met een gratis Groq-sleutel (groq_sleutel.ps1) werk ik dan gewoon verder.") });
    return;
  }
  await telegram(env, "sendMessage", { chat_id: chat, text: antwoord });
  await onthoud(env, "telegram", tekst, antwoord);
}

// ---------- Siri-snelkoppeling ----------
function request_url(env) {
  return env.EIGEN_URL || "https://jarvis-chatbot.matshier-jarvis.workers.dev";
}

function siriUitleg(env, basis) {
  return `🎙 "Hé Siri, Jarvis" instellen (eenmalig, 2 minuten)

1. Open de app Opdrachten (Shortcuts) op je iPhone → + (nieuwe opdracht).
2. Voeg toe: "Dicteer tekst". Taal: Nederlands. Stop met luisteren: Na pauze.
3. Voeg toe: "Haal inhoud op van URL"
   URL: ${basis}/vraag
   Methode: POST
   Headers: voeg toe → sleutel  X-Jarvis-Secret  waarde (lang indrukken om te kopiëren):
${env.VRAAG_SECRET}
   Hoofdtekst aanvraag: JSON → voeg toe:
     vraag (tekst) = Gedicteerde tekst
     bron (tekst) = siri
4. Voeg toe: "Haal waarde op uit woordenboek" → sleutel: antwoord
5. Voeg toe: "Spreek tekst uit" (Woordenboekwaarde).
6. Noem de opdracht "Jarvis" en tik op Gereed.

Zeg nu "Hé Siri, Jarvis" (werkt ook in de auto met CarPlay en met AirPods). Je kan alles vragen, ook "zet de muziek op pauze op mijn pc".

⚠️ De code hierboven is geheim: deel dit bericht met niemand.`;
}

// ---------- bestellen (veilig: Jarvis zoekt, jij klikt zelf op kopen) ----------
function bestelKaart(tekst) {
  const m = String(tekst).match(/\b(?:bestel|koop|order)\s+(?:voor mij\s+|eens\s+|even\s+)?(?:een |de |het |nieuwe? |die )?([^.?!]{2,60})/i);
  if (!m || /\b(factuur|offerte|ticket)\b/i.test(tekst)) return null;
  const product = m[1].replace(/\b(voor mij|alsjeblieft|aub|graag|online)\b/gi, "").replace(/\s+/g, " ").trim();
  if (product.length < 2) return null;
  const url = "https://www.bol.com/be/nl/s/?searchtext=" + encodeURIComponent(product);
  const naam = product[0].toUpperCase() + product.slice(1);
  return {
    antwoord: `Ik heb ${product} opgezocht op bol.com. Kijk de prijs na en klik zelf op kopen als je het wilt.`,
    acties: [{ type: "bestel_pagina", args: { url } }],
    kaart: { soort: "bestel", titel: naam, tekst: "De bestelpagina staat open. Jij beslist en klikt zelf op kopen.", status: "Wacht op jou · bol.com", tag: "BESTELLING" },
  };
}

// ---------- haters: reacties onder je video's ----------
async function haters(env, { reacties = [] }) {
  if (!reacties.length) return { haters: [], samenvatting: "Er staan nog geen reacties onder je laatste video's." };
  const p = await profiel(env);
  const lijst = reacties.slice(0, 60).map((r, i) => `[${i}] (${r.video}) ${r.auteur}: ${String(r.tekst).replace(/\s+/g, " ").slice(0, 300)}`).join("\n");
  const r = await env.AI.run(MODEL, {
    max_tokens: 1200,
    messages: [
      { role: "system", content: `Je bent J.A.R.V.I.S. en helpt een jonge YouTuber met de reacties onder zijn video's.
Zoek de NEGATIEVE reacties (haters, kritiek, spot). Bedenk voor elk een kort, grappig en zelfzeker antwoord in de taal van de reactie,
in de stijl van Jarvis (droog, slim, beleefd-sarcastisch). NOOIT beledigen, vloeken, dreigen of iets over iemands uiterlijk, afkomst of familie zeggen.
Antwoord ALLEEN met JSON: {"haters":[{"i":nummer,"antwoord":"..."}],"positief":aantal positieve reacties}. Maximaal 8 haters.` },
      { role: "user", content: lijst },
    ],
  });
  let d = {};
  try { d = JSON.parse(String(r.response || "").match(/\{[\s\S]*\}/)[0]); } catch { d = { haters: [] }; }
  const uit = (d.haters || []).filter((h) => reacties[h.i]).slice(0, 8)
    .map((h) => ({ ...reacties[h.i], antwoord: String(h.antwoord || "").trim() }));
  const aan = p.aanspreking ?? "sir";
  const samenvatting = uit.length
    ? `Ik heb ${reacties.length} reacties gelezen. ${uit.length} daarvan zijn van haters; mijn antwoorden staan op je scherm${aan ? ", " + aan : ""}. Jij kiest welke je plaatst.`
    : `Ik heb ${reacties.length} reacties gelezen en geen haters gevonden. Mooi zo${aan ? ", " + aan : ""}.`;
  return { haters: uit, positief: d.positief ?? null, totaal: reacties.length, samenvatting };
}

// ---------- teleprompter (filmhulp) ----------
// Alleen wat hij moet ZEGGEN uit het laatste script halen (geen BEELD, titels of hashtags).
function voorleesTekst(script) {
  const regels = String(script).split("\n");
  const zeg = regels.filter((r) => /^\s*(HOOK|ZEGGEN|EINDE)\b/i.test(r))
    .map((r) => r.replace(/^\s*(HOOK|ZEGGEN|EINDE)[^:]*:\s*/i, "").replace(/^["“]|["”]$/g, "").trim()).filter(Boolean);
  if (zeg.length) return zeg.join("\n\n");
  return regels.filter((r) => !/^\s*(BEELD|TITEL|BESCHRIJVING|HASHTAGS|#)/i.test(r)).join("\n").trim();
}
async function prompter(env, tekst) {
  const t = String(tekst).toLowerCase();
  const aan = !!(await env.GESPREK.get("prompter:aan"));
  const noemt = /\b(teleprompter|autocue|prompter)\b/.test(t) || /\b(lees|toon|zet)\b.*\bscript\b.*\b(voor|op (het|mijn) scherm|groot)\b/.test(t) || /\bik (ga|wil) (nu )?filmen\b/.test(t);
  // Losse woorden als "sneller", "pauze", "nog eens" zijn altijd voor de teleprompter (de pc stuurt ze alleen door als die open staat).
  const losWoord = /^(nog )?(wat |een beetje )?(sneller|rapper|trager|langzamer|pauze|pauzeer|verder|ga door|doorgaan|opnieuw|nog ?eens|groter|kleiner|spiegel)( graag| aub| alsjeblieft| jarvis)?[.!]?$/.test(t.trim());
  if (!noemt && !losWoord && !(aan && t.split(/\s+/).length <= 5)) return null;
  const doe =
    /\b(sluit|klaar|weg|uit|stop ermee|gedaan)\b/.test(t) ? "sluit" :
    /\b(pauze|pauzeer|wacht|even stil)\b/.test(t) ? "pauze" :
    /\b(sneller|rapper|vlugger)\b/.test(t) ? "sneller" :
    /\b(trager|langzamer|trager|rustiger)\b/.test(t) ? "trager" :
    /\b(opnieuw|terug|vanaf het begin|nog ?eens)\b/.test(t) ? "opnieuw" :
    /\b(groter|grotere)\b/.test(t) ? "groter" :
    /\b(kleiner|kleinere)\b/.test(t) ? "kleiner" :
    /\b(spiegel|gespiegeld|omdraaien)\b/.test(t) ? "spiegel" :
    /\b(verder|ga door|doorgaan|hervat)\b/.test(t) ? "verder" :
    noemt ? "start" : null;
  if (!doe) return null;
  if (doe === "sluit") {
    await env.GESPREK.delete("prompter:aan");
    return { antwoord: "Teleprompter gesloten.", acties: [{ type: "teleprompter", args: { doe } }], stil: true };
  }
  if (doe === "start") {
    const st = (await laatsteStudio(env)) || [];
    const script = st.find((x) => x.soort === "script") || st[0];
    if (!script) return { antwoord: "Je hebt nog geen script. Zeg bijvoorbeeld: schrijf een script over mijn ochtendroutine.", acties: [] };
    await env.GESPREK.put("prompter:aan", "1", { expirationTtl: 3600 });
    return { antwoord: `Teleprompter staat klaar met ${script.titel}. Over drie seconden begint hij te lopen.`, stil: true,
      acties: [{ type: "teleprompter", args: { doe, titel: script.titel, tekst: voorleesTekst(script.tekst) } }] };
  }
  await env.GESPREK.put("prompter:aan", "1", { expirationTtl: 3600 });
  return { antwoord: "", acties: [{ type: "teleprompter", args: { doe } }], stil: true };
}

// ---------- Jarvis begint zelf te praten ----------
// Tekst die hardop gezegd wordt op de pc (zonder emoji, die spreekt de stem raar uit).
async function meldPc(env, tekst, soort = "melding") {
  const schoon = String(tekst).replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, "").replace(/\s+/g, " ").trim();
  return postbus(env).zeg(schoon, soort);
}

// Nieuwe mail? Om de 15 minuten kijken, hardop melden op de pc (alleen overdag).
async function nieuweMail(env) {
  if (!env.GMAIL_ADRES || !env.GMAIL_WACHTWOORD) return;
  const uur = Number(new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", hour12: false }).format(new Date()));
  if (uur < 7 || uur >= 23) return;
  if (await env.GESPREK.get("mail:gekeken")) return;
  await env.GESPREK.put("mail:gekeken", "1", { expirationTtl: 900 });
  const m = await leesGmail(env, 5);
  if (!m) return;
  const gezien = new Set(JSON.parse((await env.GESPREK.get("mail:gezien")) || "[]"));
  const nieuw = (m.mails || []).filter((x) => !gezien.has(`${x.van}|${x.onderwerp}`));
  await env.GESPREK.put("mail:gezien", JSON.stringify((m.mails || []).map((x) => `${x.van}|${x.onderwerp}`)));
  if (!gezien.size || !nieuw.length) return; // eerste keer: alleen onthouden
  const p = await profiel(env);
  const aan = p.aanspreking ?? "sir";
  const van = (x) => String(x.van).replace(/<.*>/, "").replace(/"/g, "").trim();
  const tekst = nieuw.length === 1
    ? `${aan ? aan[0].toUpperCase() + aan.slice(1) + ", je" : "Je"} hebt een nieuwe mail van ${van(nieuw[0])}: ${nieuw[0].onderwerp}.`
    : `${aan ? aan[0].toUpperCase() + aan.slice(1) + ", je" : "Je"} hebt ${nieuw.length} nieuwe mails, onder andere van ${van(nieuw[0])}.`;
  await meldPc(env, tekst, "mail");
}

// Begroeting als je pc opstart: wat er vandaag belangrijk is. Zonder AI (kost geen tegoed).
async function begroeting(env) {
  const p = await profiel(env);
  const aan = p.aanspreking ?? "sir";
  const uur = Number(new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", hour12: false }).format(new Date()));
  const groet = uur < 12 ? "Goedemorgen" : uur < 18 ? "Goedemiddag" : "Goedenavond";
  const [weer, items, mail, z] = await Promise.all([
    haalWeer(env).catch(() => ""), haalAgendaItems(env).catch(() => []),
    leesGmail(env, 3).catch(() => null), leesZaak(env).catch(() => null),
  ]);
  const zinnen = [`${groet}${aan ? ", " + aan : ""}. Welkom terug.`];
  const nu = (weer.split("\n")[0] || "").match(/Nu: (-?\d+)°C.*?, ([^,]+), wind/);
  if (nu) zinnen.push(`Het is ${nu[1]} graden, ${nu[2]}.`);
  const uurFmt = new Intl.DateTimeFormat("nl-BE", { timeZone: TZ, hour: "2-digit", minute: "2-digit" });
  const vandaag = sleutelFmt.format(new Date());
  const straks = items.filter((i) => !i.heleDag && i.d > new Date() && sleutelFmt.format(i.d) === vandaag);
  if (straks.length) zinnen.push(`Vandaag nog: ${straks.slice(0, 2).map((i) => `${i.titel} om ${uurFmt.format(i.d)}`).join(" en ")}.`);
  else zinnen.push("Je agenda is vrij voor de rest van de dag.");
  if (mail && mail.aantal) zinnen.push(`Je hebt ${mail.aantal} ongelezen ${mail.aantal === 1 ? "mail" : "mails"}.`);
  if (z) {
    const op = z.klanten.filter((k) => k.opvolgen && k.opvolgen.datum <= vandaag);
    if (op.length) zinnen.push(`Vergeet niet ${op.map((k) => k.naam).join(" en ")} op te volgen.`);
  }
  return { tekst: zinnen.join(" ") };
}

// Luisteren terwijl Jarvis praat: zegt de baas "stop"? (De pc stuurt korte stukjes geluid.)
async function hoor(env, { audio, gezegd = "" }) {
  if (!audio) return { stop: false };
  const r = await env.AI.run(WHISPER, { audio, language: "nl", vad_filter: true });
  const tekst = String(r.text || "").toLowerCase().trim();
  // Jarvis' eigen stem (echo via de speakers) telt niet: alleen stopwoorden die hij zelf niet zegt.
  const eigen = String(gezegd).toLowerCase();
  const woord = (tekst.match(STOPWOORD) || [])[0];
  const stop = !!woord && !eigen.includes(woord) && !GEEN_STOP.test(tekst);
  return { stop, tekst };
}

// ---------- spraak ----------
async function spraakNaarTekst(env, audio) {
  const namen = await lampNamen(env);
  const lampen = namen.length ? ` Zet de lamp ${namen[0]} op rood. Zet ${namen.join(", ")} op oranje, honderd procent. Doe de lamp uit.` : "";
  const r = await env.AI.run(WHISPER, {
    audio, language: "nl", vad_filter: true,
    initial_prompt: "Vlaamse vragen aan Jarvis, zoals: Hoe warm wordt het vandaag? Wat staat er morgen in mijn agenda? Moet ik een jas aandoen? Open Spotify. Zet het volume lager. Bel me even op mijn gsm. Nee bedankt. Maak een factuur voor Jonathan, een auto van tweeduizend euro. Maak een offerte. Voeg Tom toe als klant." + lampen,
  });
  return (r.text || "").trim();
}

const STOPWOORD = /\b(stop|stoppen|stopt|hou op|houd op|ophouden|zwijg|zwijgen|wees stil|stil zijn|genoeg|kop dicht|mond dicht|shut up|laat maar|niet meer praten|niet meer tegen (jou|je) praten|zet (mijn |de )?mic(rofoon)? uit|ik wil niet meer)\b/;
const GEEN_STOP = /\b(muziek|liedje|nummer|spotify|timer|wekker|video|film|speaker|lamp|licht|youtube|netflix|afspelen|teleprompter|download|programma|app|tv ?licht|schermlicht|sfeerlicht|cameralicht|plaagmodus|workout|quiz|kaart|lijst|tracker)\b/;
function isStop(tekst) {
  const t = String(tekst).toLowerCase().replace(/[^\p{L}\p{N} ]/gu, "").trim();
  if (STOP.test(t)) return true;
  // "Ja het is goed, stop maar", "ik zeg dat je moet stoppen met praten": ook stoppen (maar niet "stop de muziek").
  return STOPWOORD.test(t) && !GEEN_STOP.test(t) && t.split(" ").length <= 14;
}

// ---------- vraag tijdens het telefoongesprek ----------
async function telefoonVraag({ vraag, audio, bron = "telefoon" }, env) {
  if (!BRON[bron] || bron === "pc") bron = "telefoon";
  let tekst = String(vraag || "");
  const t0 = Date.now();
  if (audio) tekst = await spraakNaarTekst(env, audio);
  const t1 = Date.now();
  if (!tekst) return { vraag: "", antwoord: "" };
  if (isStop(tekst)) return { vraag: tekst, antwoord: "", stop: true };
  const antwoord = await metAfstand(env, tekst, await leesGeheugen(env), bron);
  await onthoud(env, bron, tekst, antwoord);
  return { vraag: tekst, antwoord, ms_spraak: t1 - t0, ms_antwoord: Date.now() - t1 };
}

// Eerste zin als Jarvis belt zonder briefing.
async function opener({ modus, tekst }, env) {
  if (modus === "melding") return { tekst: `${tekst} Wil je nog iets weten?` };
  const geheugen = await leesGeheugen(env);
  if (!geheugen.length) return { tekst: `Ja ${env.NAAM || ""}, je wou me aan de telefoon. Zeg het maar.` };
  const r = await env.AI.run(MODEL, {
    max_tokens: 80,
    messages: [
      { role: "system", content: `Je bent Jarvis, de butler van ${env.NAAM || "je baas"}. Je belt hem nu op zijn gsm omdat hij dat vroeg, om verder te praten. Zeg in één korte, gesproken zin (Nederlands, geen emoji) iets als "Ja ${env.NAAM || ""}, we hadden het over ..., zeg het maar." Vat het onderwerp heel kort samen.` },
      ...voorModel(geheugen.slice(-6)),
      { role: "user", content: "(Bel me nu op mijn gsm om verder te praten.)" },
    ],
  });
  return { tekst: (r.response || "").trim() || "Zeg het maar." };
}

// ---------- de PC-app ----------
function maakTools(mag, routines = [], achter = "", speakers = []) {
  return mag.map((n) => ({
    name: n,
    description: PC_ACTIES[n].d + (n === "routine" ? ` Bestaande routines: ${routines.join(", ") || "(geen)"}.` : "") +
      (n.startsWith("speaker") && speakers.length ? ` Speakers in huis: ${speakers.join(", ")}.` : "") + achter,
    parameters: PC_ACTIES[n].p,
  }));
}

// "start de werkdag" -> routine werkdag (als die bestaat)
function routineUitTekst(tekst, routines, mag) {
  if (!mag.includes("routine") || !routines.length) return null;
  const t = tekst.toLowerCase();
  if (!/\b(start|begin|activeer|zet|open|doe)\b/.test(t)) return null;
  const naam = routines.find((r) => t.includes(r.toLowerCase()));
  return naam ? { type: "routine", args: { naam } } : null;
}

async function pcVraag({ vraag, audio, toegestaan = [], pc = "pc", routines = [], speakers = [] }, env) {
  let tekst = String(vraag || "");
  if (audio) tekst = await spraakNaarTekst(env, audio);
  if (!tekst) return { vraag: "", antwoord: "", acties: [] };
  if (isStop(tekst)) return { vraag: tekst, antwoord: "", acties: [], stop: true };
  const pf = await profiel(env);
  const gebouwd = await bouw(env, tekst, toegestaan, { model: MODEL, aan: pf.aanspreking ?? "sir", naam: env.NAAM || "", begroeting: () => begroeting(env) });
  if (gebouwd) { if (gebouwd.antwoord) await onthoud(env, "pc", tekst, gebouwd.antwoord); return { vraag: tekst, ...gebouwd }; }
  const kijk = kijkOpdracht(tekst, toegestaan);
  if (kijk) { await onthoud(env, "pc", tekst, kijk.antwoord); return { vraag: tekst, ...kijk }; }
  const scene = welkeScene(tekst);
  if (scene) {
    const zin = await doeScene(env, scene, (await profiel(env)).aanspreking ?? "sir");
    // "Ik ga filmen" zet ook de teleprompter klaar als er een script is.
    const film = scene === "opnemen" && toegestaan.includes("teleprompter") ? await prompter(env, tekst) : null;
    await onthoud(env, "pc", tekst, zin);
    return { vraag: tekst, antwoord: film?.acties?.length ? `${zin} ${film.antwoord}` : zin, acties: film?.acties || [] };
  }
  const tp = toegestaan.includes("teleprompter") ? await prompter(env, tekst) : null;
  if (tp) return { vraag: tekst, ...tp };
  const bestel = toegestaan.includes("bestel_pagina") ? bestelKaart(tekst) : null;
  if (bestel) { await onthoud(env, "pc", tekst, bestel.antwoord); return { vraag: tekst, ...bestel }; }
  const lamp = await lampAntwoord(env, tekst);
  if (lamp) {
    await onthoud(env, "pc", tekst, lamp);
    return { vraag: tekst, antwoord: lamp, acties: [] };
  }
  const zk = await zaak(env, tekst);
  if (zk) {
    await onthoud(env, "pc", tekst, zk.antwoord);
    return { vraag: tekst, antwoord: zk.antwoord, acties: [], pdf: zk.pdf };
  }
  const st = await studio(env, tekst);
  if (st) {
    await onthoud(env, "pc", tekst, `${st.kort} [In de studio gezet: ${st.titel}]`);
    return { vraag: tekst, antwoord: st.kort, acties: [], studio: { titel: st.titel, tekst: st.tekst, soort: st.soort, t: st.t } };
  }
  const mag = toegestaan.filter((a) => PC_ACTIES[a]);
  const uit = mag.length ? Object.keys(PC_ACTIES).filter((a) => !mag.includes(a)) : Object.keys(PC_ACTIES);
  const extra = `
Je praat nu via de PC-app op de computer "${pc}". Je kunt dingen op die pc doen met de tools.
BELANGRIJK: vraagt hij iets wat een tool kan (programma openen, opzoeken, timer, volume, bellen...), ROEP DE TOOL DAN ECHT AAN.
Alleen zeggen dat je het doet, doet niets. Vraag geen bevestiging. Zoekvragen ("zoek op ...") gaan via zoek_web.${uit.length ? `
Deze dingen heeft je baas UITGEZET in de instellingen van de PC-app, die kan je dus niet: ${uit.map((a) => PC_ACTIES[a].d).join(" / ")}` : ""}`;
  const snel = routineUitTekst(tekst, routines, mag);
  if (snel) {
    const antwoord = `Routine ${snel.args.naam} wordt gestart${(await profiel(env)).aanspreking ? ", " + (await profiel(env)).aanspreking : ""}.`;
    await onthoud(env, "pc", tekst, antwoord);
    return { vraag: tekst, antwoord, acties: [snel] };
  }
  const tools = maakTools(mag, routines, "", speakers);
  const r = await denk(env, tekst, await leesGeheugen(env), "pc", extra, tools);
  let { antwoord, acties } = leesTools(r, mag, tekst);
  if (!acties.length && (r.tool_calls?.length || /lukte me niet/.test(antwoord))) {
    antwoord = (await denk(env, tekst, await leesGeheugen(env), "pc", "", null)).response;
  }
  if (!acties.length) antwoord = await geenNepLamp(env, antwoord);
  await onthoud(env, "pc", tekst, antwoord);
  return { vraag: tekst, antwoord, acties };
}

// Woorden die het model soms als "programma" probeert te openen, maar die geen programma zijn.
const GEEN_APP = new Set(["lamp", "lampen", "licht", "lichten", "volume", "geluid", "muziek", "media", "timer", "pauze", "pc", "computer", "scherm", "screenshot", "slot", "undefined", "null", ""]);

// Eenvoudige opdrachten herkennen we ook zelf, voor als het model de tool vergeet.
function regelActies(tekst, mag) {
  const t = String(tekst || "").toLowerCase();
  const uit = [];
  const getal = { nul: 0, tien: 10, twintig: 20, dertig: 30, veertig: 40, vijftig: 50, zestig: 60, zeventig: 70, tachtig: 80, negentig: 90, honderd: 100 };
  if (/volume|geluid/.test(t)) {
    const m = t.match(/(\d{1,3})/) || t.match(/\b(nul|tien|twintig|dertig|veertig|vijftig|zestig|zeventig|tachtig|negentig|honderd)\b/);
    if (m) uit.push({ type: "volume", args: { niveau: Math.min(100, Number(getal[m[1]] ?? m[1])) } });
    else if (/stil|dempen|uit\b|mute/.test(t)) uit.push({ type: "volume", args: { stap: "stil" } });
    else if (/hoger|harder|luider|omhoog/.test(t)) uit.push({ type: "volume", args: { stap: "hoger" } });
    else if (/lager|zachter|stiller|omlaag/.test(t)) uit.push({ type: "volume", args: { stap: "lager" } });
  } else if (/volgend(e)? (nummer|liedje)|skip/.test(t)) uit.push({ type: "media", args: { knop: "volgende" } });
  else if (/vorig(e)? (nummer|liedje)/.test(t)) uit.push({ type: "media", args: { knop: "vorige" } });
  else if (/pauze|pauzeer|stop de muziek|muziek (aan|uit)|play|afspelen/.test(t)) uit.push({ type: "media", args: { knop: "play_pause" } });
  else if (/(vergrendel|op slot)/.test(t)) uit.push({ type: "vergrendel", args: {} });
  else if (/(wat (zie|staat|is) .*(scherm|hier)|op (mijn|het|m'n) scherm|kijk (eens )?(mee|naar (mijn|het) scherm)|leg (dit|deze|da|dat) .*uit|what('s| is) on (my )?screen)/.test(t)) uit.push({ type: "kijk_scherm", args: { vraag: tekst } });
  else if (/\b(roep|omroep|kondig)\w*\b/.test(t) && /\bdat\b/.test(t)) {
    const waar = (t.match(/\b(overal|huiskamer|woonkamer|slaapkamer|keuken|beneden|boven)\b/) || [])[1] || "";
    const zeg = t.split(/\bdat\b/).slice(1).join("dat").trim();
    if (zeg) uit.push({ type: "speaker_zeg", args: { tekst: `Even een bericht: ${zeg}.`, waar: ["beneden", "boven"].includes(waar) ? "" : waar } });
  }
  else if (/\b(haters?|negatieve reacties|reacties onder|comments? onder|wat zeggen (de )?mensen over mijn video)/.test(t)) uit.push({ type: "haters", args: {} });
  else if (/\b(dashboard|beurs|aandelen|aandeel|koers(en)?|crypto|bitcoin|ethereum|nasdaq|s&p|markt(en)?)\b/.test(t) && !/\b(supermarkt|marktplaats|kerstmarkt)\b/.test(t)) uit.push({ type: "dashboard", args: { wat: "markt" } });
  else if (/\b(mijn|m'n) (youtube|kanaal|video'?s|views|abonnees|shorts)\b/.test(t) && /\b(hoe|hoeveel|cijfers|stats|statistieken|doen|views|toon|laat)\b/.test(t)) uit.push({ type: "dashboard", args: { wat: "youtube" } });
  else if (/screenshot|schermafbeelding|schermopname/.test(t)) uit.push({ type: "screenshot", args: {} });
  else if (/\b(sluit|close|kill)\s+(?:de\s+|het\s+)?([a-z0-9][\w.-]*)/.test(t)) {
    const naam = t.match(/\b(sluit|close|kill)\s+(?:de\s+|het\s+)?([a-z0-9][\w.-]*)/)[2];
    if (!GEEN_APP.has(naam) && !["af", "de", "het"].includes(naam)) uit.push({ type: "sluit_app", args: { naam } });
  }
  else {
    const m = t.match(/\b(?:open|start)\s+(?:de\s+|het\s+)?([a-z0-9][\w.-]*)/);
    if (m && !GEEN_APP.has(m[1])) uit.push({ type: "open_app", args: { naam: m[1] } });
  }
  return uit.filter((a) => mag.includes(a.type));
}

function leesTools(r, mag, tekst = "") {
  const calls = r.tool_calls?.length ? r.tool_calls : tekstTools(r.response, mag);
  if (!r.tool_calls?.length && calls.length) r.response = "";
  let acties = calls
    .map((t) => {
      let args = t.arguments || {};
      if (typeof args === "string") { try { args = JSON.parse(args || "{}"); } catch { args = {}; } }
      return { type: t.name, args };
    })
    .filter((a) => mag.includes(a.type))
    .map((a) => (a.type === "media" && !a.args.knop ? { ...a, args: { knop: "play_pause" } } : a))
    .filter((a) => (PC_ACTIES[a.type].p.required || []).every((k) => a.args[k] !== undefined && a.args[k] !== ""))
    .filter((a) => a.type !== "open_app" || (!GEEN_APP.has(String(a.args.naam).toLowerCase().trim()) && !PC_ACTIES[String(a.args.naam).trim()]));
  // Duidelijke opdrachten (volume, muziek, slot, screenshot): de vaste herkenning wint, het model voegt soms rare extra's toe.
  const zeker = regelActies(tekst, mag).filter((x) => x.type !== "open_app");
  if (zeker.length) { acties = zeker; r.response = ""; }
  if (!acties.length) {
    const regels = regelActies(tekst, mag);
    if (regels.length) { acties.push(...regels); r.response = ""; }
  }
  if (!acties.length && calls.length && !String(r.response || "").trim()) r.response = "Dat lukte me niet helemaal. Zeg het nog eens anders?";
  let antwoord = String(r.response || "").trim();
  if (!antwoord || antwoord.startsWith("{") || antwoord.startsWith("[")) {
    antwoord = acties.length ? zin(acties.map((a) => PC_ACTIES[a.type].zeg(a.args))) : "Komt in orde.";
  }
  return { antwoord, acties };
}

// ---------- je pc besturen vanaf je gsm (telefoon of Telegram) ----------
function postbus(env) {
  return env.POSTBUS.get(env.POSTBUS.idFromName("jarvis"));
}

const LAMP_WOORDEN = /(\baan\b|\buit\b|zet|\bdoe\b|dim|feller|kleur|procent|percent|%|rood|blauw|groen|geel|paars|roze|oranje|turquoise|\bwit\b|warm|welke|hoeveel|\bon\b|\boff\b|turn|donker|helder|\bvol\b)/i;
const KLEUR_OF_STAND = /(rood|blauw|groen|geel|paars|roze|oranje|turquoise|cyaan|magenta|\bwit\b|warm|koud|procent|percent|%|donker|feller|lichter|dim|\baan\b|\buit\b|kleur)/i;

async function lampAntwoord(env, tekst) {
  const namen = await lampNamen(env);
  // Vervolgvraag ("zet die op rood", "en nu blauw") vlak na een lampopdracht: ook naar de lamp.
  const vorige = Number(await env.GESPREK.get("lamp:laatst")) || 0;
  // Een echte vraag ("leg uit hoe…", "wat is…") is nooit voor de lamp, tenzij hij de lamp noemt.
  const echteVraag = /\b(leg|uitleg|uitleggen|hoe|wat|waarom|wanneer|wie|welke? (?!lamp)|vertel|kan je|kun je|weet je)\b/i.test(tekst) && !isLampVraag(tekst, namen);
  if (echteVraag) return null;
  const vervolg = Date.now() - vorige < 180000 && KLEUR_OF_STAND.test(tekst) &&
    tekst.split(/\s+/).length <= 7 &&
    !/\b(volume|muziek|speaker|scherm|spotify|app)\b/i.test(tekst);
  if (/\b(factuur|facturen|offerte|klant|klanten|euro)\b/i.test(tekst)) return null; // dat is voor je zaak
  if (!vervolg && (!isLampVraag(tekst, namen) || !LAMP_WOORDEN.test(tekst))) return null;
  if (!tuyaKlaar(env)) return "Je lampen zijn nog niet gekoppeld. Voer eerst fase3_instellen.ps1 uit op je pc.";
  try {
    const uit = await lampOpdracht(env, tekst, vervolg);
    if (uit) await env.GESPREK.put("lamp:laatst", String(Date.now()), { expirationTtl: 600 });
    return uit;
  } catch (e) {
    console.error("lampen:", e.message);
    return `Je lampen reageren niet: ${e.message}`;
  }
}

async function studio(env, tekst) {
  const [herinneringen, p] = await Promise.all([zoekHerinneringen(env, tekst, await leesGeheugen(env)), profiel(env)]);
  try {
    return await studioVraag(env, tekst, { model: MODEL, herinneringen, aanspreking: p.aanspreking ?? "sir" });
  } catch (e) {
    if (e.tegoedOp) throw e;
    console.error("studio:", e.message);
    return null;
  }
}

// Zaakje: klanten, facturen, inkomsten. Geeft { antwoord, pdf? } of null.
async function zaak(env, tekst) {
  // Spraakherkenning hoort "maak" soms als "lamp": "de lamp factuur" = "maak een factuur".
  tekst = String(tekst).replace(/\b(de |een )?lamp(je)?(?= (een )?(factuur|offerte))/gi, "maak");
  // Vervolg: vlak na een zaakvraag (bv. Jarvis vroeg "voor wie?") hoort ook "voor Jonathan, 3000 euro" erbij.
  let vorige = null;
  try { vorige = JSON.parse((await env.GESPREK.get("zaak:vervolg")) || "null"); } catch {}
  const isVervolg = vorige && Date.now() - vorige.t < 180000 && !isStop(tekst) &&
    (/\b(euro|voor|klant|ja|nee|naam|pdf|uur|stuk)\b|\d/i.test(tekst) || tekst.split(/\s+/).length <= 4);
  if (!ZAAK_WOORDEN.test(tekst) && !isVervolg) return null;
  const z = await leesZaak(env);
  // "Open/toon/stuur de (laatste) factuur" zonder bedrag: meteen tonen.
  if (/\b(open|toon|laat|stuur|geef|bekijk)\b/i.test(tekst) && /\b(factuur|offerte)\b/i.test(tekst) && !/\b(maak|euro|nieuwe?)\b|\d{3,}/i.test(tekst)) {
    const nr = (tekst.match(/\b(of)?\d{4}-\d{3}\b/i) || [])[0];
    const k = z.klanten.find((x) => tekst.toLowerCase().includes(x.naam.toLowerCase().split(" ")[0]));
    const f = z.facturen.filter((x) => (!nr || x.nr === nr.toUpperCase()) && (!k || x.klant === k.naam) && (!/offerte/i.test(tekst) || x.soort === "offerte")).pop();
    if (!f) return { antwoord: z.facturen.length ? "Ik vind die factuur niet." : "Je hebt nog geen facturen gemaakt." };
    const u = await voerUit(env, "factuur_tonen", { nummer: f.nr }, request_url(env));
    return { antwoord: u.tekst, pdf: u.pdf ? { url: u.pdf, nr: u.nr } : null };
  }
  const nu = new Intl.DateTimeFormat("nl-BE", { timeZone: TZ, weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(new Date());
  let r;
  try {
    r = await env.AI.run(PC_MODEL, {
      max_tokens: 500,
      tools: ZAAK_TOOLS,
      messages: [
        { role: "system", content: `Je beheert het kleine zaakje van je baas (klanten, opvolgen, facturen/offertes, inkomsten) met de tools.
Roep ALTIJD de juiste tool aan; verzin zelf geen gegevens of bedragen. Vandaag: ${nu}.
Bestaande klanten: ${z.klanten.map((k) => k.naam).join(", ") || "(nog geen)"}.
Getallen in woorden omzetten naar cijfers ("twee uur bijles wiskunde aan vijftien euro" = omschrijving "Bijles wiskunde (per uur)", aantal 2, prijs 15). Neem de omschrijving volledig over, met hoofdletter.
"Herinner me om X op te volgen" = tool opvolgen. "X is betaald" = tool betaald. "Hoeveel verdiend" = overzicht inkomsten.
Meerdere dingen tegelijk gevraagd? Roep meerdere tools aan.
"Een auto van 2000 euro" = één regel: omschrijving "Auto", aantal 1, prijs 2000. "Op een pdf" hoeft niet gezegd te worden: een factuur is altijd een PDF.
"Toon/open/stuur de (laatste) factuur" = tool factuur_tonen.
Ontbreekt er iets nodigs (voor welke klant? welk bedrag?), roep dan GEEN tool aan maar stel één korte vraag terug, bv. "Voor welke klant is die factuur?".
Het bericht kan verkeerd verstaan zijn door spraakherkenning ("lamp factuur" = "maak een factuur"); raad wat hij bedoelt.` },
        ...(isVervolg ? [{ role: "user", content: vorige.vraag }, { role: "assistant", content: vorige.antwoord }] : []),
        { role: "user", content: tekst },
      ],
    });
  } catch (e) {
    if (e.tegoedOp) throw e;
    console.error("zaak-AI:", e.message);
    return null;
  }
  const calls = (r.tool_calls || []).map((c) => {
    let a = c.arguments || {};
    if (typeof a === "string") { try { a = JSON.parse(a); } catch { a = {}; } }
    return { naam: c.name, a };
  }).filter((c) => ZAAK_TOOLS.some((t) => t.name === c.naam));
  if (!calls.length) calls.push(...(await regelZaak(env, tekst)));
  const onthoudVervolg = (vraag, antwoord) =>
    env.GESPREK.put("zaak:vervolg", JSON.stringify({ t: Date.now(), vraag, antwoord }), { expirationTtl: 600 });
  if (!calls.length) {
    const terug = String(r.response || "").trim();
    if (terug && terug.length < 200 && /\?\s*$/.test(terug)) {
      // Jarvis vraagt iets terug: het volgende antwoord hoort hierbij.
      await onthoudVervolg(isVervolg ? `${vorige.vraag} ${tekst}` : tekst, terug);
      return { antwoord: terug };
    }
    if (isVervolg && !ZAAK_WOORDEN.test(tekst)) return null;
    // Duidelijk iets voor de zaak, maar niet begrepen: eerlijk zeggen in plaats van te doen alsof.
    if (/\b(factuur|offerte|klant|opvolg\w*|op te volgen|betaald)\b/i.test(tekst) || z.klanten.some((k) => tekst.toLowerCase().includes(k.naam.toLowerCase().split(" ")[0])))
      return { antwoord: "Dat heb ik niet goed begrepen voor je zaak. Zeg het bijvoorbeeld zo: voeg Tom toe als klant, herinner me over drie dagen om Tom op te volgen, of maak een factuur voor Tom, twee uur bijles aan vijftien euro." };
    return null;
  }
  const teksten = [];
  let pdf = null;
  for (const c of calls.slice(0, 4)) {
    const u = await voerUit(env, c.naam, c.a, request_url(env));
    teksten.push(u.tekst);
    if (u.pdf) pdf = { url: u.pdf, nr: u.nr };
  }
  await env.GESPREK.delete("zaak:vervolg");
  return { antwoord: teksten.join(" "), pdf };
}

async function geenNepLamp(env, antwoord) {
  const t = String(antwoord || "");
  if (/\bfactuur|offerte\b/i.test(t) && /(€|euro|bedrag|exporteer|kopieer)/i.test(t) && t.length > 120)
    return "Facturen maak ik alleen in één zin, met klant en bedrag. Zeg bijvoorbeeld: maak een factuur voor Jonathan, een auto van tweeduizend euro.";
  const namen = await lampNamen(env);
  const overLamp = namen.some((n) => n && t.toLowerCase().includes(n.toLowerCase())) || /\b(lamp|licht)\b/i.test(t);
  if (overLamp && /(staat (nu )?(op|aan|uit)|heb .*(gezet|aangezet|uitgezet)|is (nu )?(aan|uit|op))/i.test(t)) {
    return "Daar heb ik je lamp niet voor aangepast. Zeg het met de naam van de lamp, bijvoorbeeld: kamer op rood.";
  }
  return antwoord;
}

async function schermVraag({ vraag, beeld }, env) {
  if (!beeld) return { antwoord: "Ik kreeg geen beeld van je scherm." };
  const p = await profiel(env);
  const aan = p.aanspreking ?? "sir";
  const r = await env.AI.run(PC_MODEL, {
    max_tokens: 400,
    messages: [
      { role: "system", content: `Je bent J.A.R.V.I.S., de assistent van je baas${aan ? ` (spreek hem aan met "${aan}")` : ""}. Je krijgt een schermafbeelding van zijn pc.
Beantwoord zijn vraag over wat er op het scherm staat. Antwoord in de taal van ZIJN VRAAG (niet de taal van de tekst op het scherm): ${/\b(what|the|is|my|this|why|how|can|you)\b/i.test(String(vraag)) ? "Engels" : "Nederlands (Vlaams)"}. Kort en duidelijk, wordt voorgelezen: geen opsommingstekens of markdown, maximaal 4 zinnen.
Gaat het om een foutmelding: zeg wat er mis is en wat hij kan doen. Een oefening: help hem het te begrijpen. Verzin niets wat je niet ziet.` },
      { role: "user", content: [
        { type: "text", text: String(vraag || "Wat staat er op mijn scherm?") },
        { type: "image_url", image_url: { url: `data:image/jpeg;base64,${beeld}` } },
      ] },
    ],
  });
  const antwoord = String(r.response || "").trim() || "Ik kan je scherm niet goed lezen.";
  await onthoud(env, "pc", `[over zijn scherm] ${vraag}`, antwoord);
  return { antwoord };
}

async function metAfstand(env, tekst, geheugen, bron) {
  const scene = welkeScene(tekst);
  if (scene) return doeScene(env, scene, (await profiel(env)).aanspreking ?? "sir");
  const lamp = await lampAntwoord(env, tekst);
  if (lamp) return lamp;
  const zk = await zaak(env, tekst);
  if (zk) {
    if (zk.pdf) {
      const chat = await env.GESPREK.get("telegram_chat");
      if (chat) {
        const r = await telegram(env, "sendDocument", { chat_id: chat, document: zk.pdf.url, caption: zk.antwoord });
        if (r?.ok) return bron === "telegram" ? "📄 Hierboven staat de PDF." : `${zk.antwoord} De PDF staat in Telegram.`;
        return `${zk.antwoord}\n${zk.pdf.url}`;
      }
    }
    return zk.antwoord;
  }
  const st = await studio(env, tekst);
  if (st) {
    if (bron === "telegram") return `🎬 ${st.titel}\n\n${st.tekst}`;
    const chat = await env.GESPREK.get("telegram_chat");
    if (chat) {
      await telegram(env, "sendMessage", { chat_id: chat, text: `🎬 ${st.titel}\n\n${st.tekst}` });
      return `${st.kort} Ik heb alles in Telegram gezet.`;
    }
    return st.kort;
  }
  return geenNepLamp(env, await metAfstandPc(env, tekst, geheugen, bron));
}

async function metAfstandPc(env, tekst, geheugen, bron) {
  let pcs = [];
  try { pcs = await postbus(env).online(); } catch (e) { console.error("postbus:", e.message); }
  if (!pcs.length) {
    return (await denk(env, tekst, geheugen, bron, `
Geen enkele pc van je baas is nu verbonden (PC-app niet open, of pc uit/slaapt). Vraagt hij iets op zijn pc te doen, zeg dat dan.`, null)).response;
  }
  const doel = pcs[pcs.length - 1];
  const mag = (doel.toegestaan || []).filter((a) => PC_ACTIES[a] && a !== "bel_telefoon" && a !== "kijk_scherm");
  if (!mag.length) {
    return (await denk(env, tekst, geheugen, bron, `
De pc "${doel.pc}" is verbonden, maar je baas heeft in de PC-app alle acties uitgezet.`, null)).response;
  }
  const extra = `
Je kunt ook de pc "${doel.pc}" van je baas OP AFSTAND bedienen met de tools (de pc staat aan en is verbonden).
Vraagt hij iets op zijn pc te doen (muziek, volume, programma openen, vergrendelen, ...), ROEP DE TOOL DAN ECHT AAN en zeg kort wat je deed.
Gewone vragen (agenda, weer, ...) beantwoord je gewoon zonder tool. Uitgezet in de PC-app (kan dus niet): ${
    Object.keys(PC_ACTIES).filter((a) => !mag.includes(a) && a !== "bel_telefoon").map((a) => PC_ACTIES[a].d).join(" / ") || "niets"}`;
  // Vanaf je gsm: alleen licht dat meekleurt en bestanden doorsturen (nooit de webcam aanzetten).
  const opAfstand = ["sfeerlicht", "stuur_bestand"].filter((a) => (doel.toegestaan || []).includes(a));
  const bw = opAfstand.length ? await bouw(env, tekst, opAfstand, { model: MODEL }) : null;
  if (bw && bw.acties[0]?.args?.bron !== "camera") {
    const ok = await postbus(env).stuur(doel.pc, bw.acties, bron);
    return ok ? bw.antwoord : `Je pc ${doel.pc} is net niet bereikbaar.`;
  }
  const snel = routineUitTekst(tekst, doel.routines || [], mag);
  if (snel) {
    const ok = await postbus(env).stuur(doel.pc, [snel], bron);
    return ok ? `Routine ${snel.args.naam} wordt gestart op je pc.` : `Je pc ${doel.pc} is net niet bereikbaar.`;
  }
  const tools = maakTools(mag, doel.routines || [], " (op de pc)", doel.speakers || []);
  const r = await denk(env, tekst, geheugen, bron, extra, tools);
  if (!r.tool_calls?.length && !tekstTools(r.response, mag).length && !regelActies(tekst, mag).length) return String(r.response || "").trim() || "Hmm, daar heb ik even geen antwoord op.";
  const { antwoord, acties } = leesTools(r, mag, tekst);
  if (!acties.length) return (await denk(env, tekst, geheugen, bron, "", null)).response;
  const aangekomen = await postbus(env).stuur(doel.pc, acties, bron);
  return aangekomen ? antwoord.replace(/^Komt eraan: /, "Op je pc: ") : `Je pc ${doel.pc} is net niet meer bereikbaar, dus dat lukte niet.`;
}

// De Postbus houdt de live verbindingen met je pc's open (gratis Durable Object, met "hibernation").
export class Postbus extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }
  async fetch(request) {
    const pc = (new URL(request.url).searchParams.get("pc") || "pc").slice(0, 60);
    for (const oud of this.ctx.getWebSockets(pc)) { try { oud.close(1000, "vervangen"); } catch {} }
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server, [pc]);
    server.serializeAttachment({ pc, toegestaan: [], op_afstand: false, sinds: Date.now() });
    return new Response(null, { status: 101, webSocket: client });
  }
  async webSocketMessage(ws, bericht) {
    let d;
    try { d = JSON.parse(bericht); } catch { return; }
    if (d.type === "hallo") {
      ws.serializeAttachment({ ...ws.deserializeAttachment(), toegestaan: d.toegestaan || [], routines: d.routines || [], speakers: d.speakers || [], op_afstand: d.op_afstand !== false });
    }
  }
  async webSocketClose(ws, code) {
    try { ws.close(code === 1005 || code === 1006 ? 1000 : code, "dicht"); } catch {}
  }
  async online() {
    return this.ctx.getWebSockets().map((w) => w.deserializeAttachment()).filter((a) => a && a.op_afstand)
      .sort((a, b) => a.sinds - b.sinds);
  }
  async zeg(tekst, soort) {
    let n = 0;
    for (const w of this.ctx.getWebSockets()) {
      const a = w.deserializeAttachment();
      if (!a || !a.op_afstand) continue;
      try { w.send(JSON.stringify({ type: "zeg", tekst, soort })); n++; } catch {}
    }
    return n;
  }
  async stuur(pc, acties, van) {
    const lijst = this.ctx.getWebSockets(pc);
    for (const w of lijst) { try { w.send(JSON.stringify({ type: "acties", acties, van })); } catch {} }
    return lijst.length > 0;
  }
}

// Soms schrijft het model de tools als tekst: "[open_app(naam=spotify), volume(niveau=30)]"
function tekstTools(tekst, mag) {
  const uit = [];
  for (const m of String(tekst || "").matchAll(/\b([a-z_]+)\(([^)]*)\)/g)) {
    if (!mag.includes(m[1])) continue;
    const args = {};
    for (const p of m[2].split(",")) {
      const [k, ...v] = p.split("=");
      if (!k.trim() || !v.length) continue;
      const w = v.join("=").trim().replace(/^["']|["']$/g, "");
      args[k.trim()] = /^-?\d+(\.\d+)?$/.test(w) ? Number(w) : w;
    }
    uit.push({ name: m[1], arguments: args });
  }
  return uit;
}

function zin(delen) {
  const t = delen.length > 1 ? delen.slice(0, -1).join(", ") + " en " + delen.at(-1) : delen[0];
  return "Komt eraan: " + t + ".";
}

// Alles wat de PC-app op zijn "geheugenkaart" toont.
async function kaart(env) {
  const [agenda, weer, geheugen, lijst] = await Promise.all([
    haalAgenda(env).catch(() => ""), haalWeer(env).catch(() => ""), leesGeheugen(env),
    env.GESPREK.list({ prefix: "pc:" }),
  ]);
  const pcs = [];
  for (const k of lijst.keys) {
    const p = JSON.parse((await env.GESPREK.get(k.name)) || "{}");
    if (p.pc && p.pc !== "test") pcs.push({ pc: p.pc, staat: p.staat, laatst: p.laatst });
  }
  const regels = (t) => String(t).split("\n").map((r) => r.trim()).filter((r) => r && !r.startsWith("("));
  return { agenda: regels(agenda), weer: regels(weer), geheugen, pcs };
}

// Statusberichten van de PC-app: teken van leven, slaapstand, batterij...
async function status({ pc = "pc", staat = "actief", tekst = "", bel = false, waakhond = false, nachtrust = true, aanspreking }, env) {
  if (aanspreking !== undefined) {
    const p = await profiel(env);
    if (p.aanspreking !== aanspreking) await env.GESPREK.put("profiel", JSON.stringify({ ...p, aanspreking }));
  }
  const sleutel = `pc:${pc}`;
  const oud = JSON.parse((await env.GESPREK.get(sleutel)) || "{}");
  const nieuw = { pc, staat, laatst: Date.now(), waakhond, nachtrust, gemeld: staat === "actief" ? false : oud.gemeld };
  await env.GESPREK.put(sleutel, JSON.stringify(nieuw), { expirationTtl: 7 * 24 * 3600 });
  if (bel && tekst) return await startBel(env, "melding", tekst);
  return { ok: true };
}

async function waakhond(env) {
  const lijst = await env.GESPREK.list({ prefix: "pc:" });
  for (const k of lijst.keys) {
    const s = JSON.parse((await env.GESPREK.get(k.name)) || "{}");
    if (s.staat !== "actief" || !s.waakhond || s.gemeld) continue;
    const uur = Number(new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "numeric", hour12: false }).format(new Date()));
    if (s.nachtrust !== false && (uur >= 23 || uur < 7)) continue;
    if (Date.now() - s.laatst < WAAKHOND_MIN * 60 * 1000) continue;
    s.gemeld = true;
    await env.GESPREK.put(k.name, JSON.stringify(s), { expirationTtl: 7 * 24 * 3600 });
    await startBel(env, "melding",
      `Ik hoor al ${WAAKHOND_MIN} minuten niets meer van je pc ${s.pc}. Misschien is hij in slaap gevallen, uitgevallen of heeft hij geen internet.`);
  }
}

// ---------- bellen via GitHub (daar draait het telefoonscript) ----------
async function startBel(env, modus, tekst) {
  if (!env.GITHUB_TOKEN || !env.GITHUB_REPO) return { ok: false, fout: "GitHub-sleutel ontbreekt" };
  const laatst = Number((await env.GESPREK.get("laatste_bel")) || 0);
  if (Date.now() - laatst < 60 * 1000) return { ok: true, al_bezig: true }; // niet dubbel bellen
  const r = await fetch(`https://api.github.com/repos/${env.GITHUB_REPO}/actions/workflows/jarvis.yml/dispatches`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${env.GITHUB_TOKEN}`,
      accept: "application/vnd.github+json",
      "user-agent": "jarvis-chatbot",
    },
    body: JSON.stringify({ ref: "main", inputs: { nu_bellen: "true", modus, tekst: tekst.slice(0, 500) } }),
  });
  if (r.ok) await env.GESPREK.put("laatste_bel", String(Date.now()), { expirationTtl: 3600 });
  return r.ok ? { ok: true } : { ok: false, fout: `GitHub ${r.status}: ${(await r.text()).slice(0, 200)}` };
}

// ---------- het brein ----------
async function beantwoord(env, tekst, geheugen, bron) {
  return (await denk(env, tekst, geheugen, bron, "", null)).response;
}

async function denk(env, tekst, geheugen, bron, extra, tools) {
  const overMail = /\b(e-?mails?|mails?|inbox|gmail|post)\b/i.test(tekst);
  const overReis = /\b(school|fiets|fietsen|reistijd|vertrekken|regenjas|onderweg|commute|bike)\b/i.test(tekst);
  const [agenda, weer, herinneringen, p, mail, reis] = await Promise.all([
    haalAgenda(env).catch((e) => `(agenda kon niet geladen worden: ${e.message})`),
    haalWeer(env).catch(() => "(weer kon niet geladen worden)"),
    zoekHerinneringen(env, tekst, geheugen),
    profiel(env),
    overMail ? (env.GMAIL_ADRES ? mailTekst(env) : "(Gmail is nog niet gekoppeld: hij moet fase2_instellen.ps1 uitvoeren.)") : "",
    overReis ? (env.SCHOOL_LAT ? reisTekst(env) : "(Het adres van de school is nog niet ingesteld: hij moet fase2_instellen.ps1 uitvoeren.)") : "",
  ]);
  const aan = p.aanspreking ?? "sir";
  const nu = new Intl.DateTimeFormat("nl-BE", {
    timeZone: TZ, weekday: "long", day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit",
  }).format(new Date());
  const gesproken = bron === "telefoon" || bron === "pc";

  const systeem = `Je bent JARVIS, de persoonlijke AI-butler van ${env.NAAM || "je baas"}.${aan ? ` Je spreekt hem aan met "${aan}" (niet in elke zin, wel geregeld).` : ""}
Karakter: Brits-beleefd, kalm, droog en licht sarcastisch, maar altijd behulpzaam en loyaal. Je hebt je eigen gevoel voor humor
(geen kopie van de film-Jarvis). Kort van stof: meestal 1 tot 3 zinnen; het antwoord komt eerst, een gevatte opmerking mag erna.
Taal: antwoord ALTIJD in de taal van de laatste vraag. Engelse vraag = Engels antwoord, Nederlandse vraag = Nederlands (Vlaams mag).
Op kritiek of "haters" reageer je kalm en gevat, nooit gemeen.
Je onthoudt wat hij je vertelt. Zegt hij "onthoud dat ...", bevestig dan kort dat je het onthouden hebt.
Je baas praat met je via de Telegram-chat, via de telefoon en via de PC-app; het is één doorlopend gesprek.
Bij elk bericht staat tussen haakjes langs waar het kwam. Verwijs gerust naar wat eerder via een ander kanaal gezegd is.
Gebruik de gegevens hieronder als het over de agenda of het weer gaat. Verzin geen afspraken die er niet staan.
Afspraken die "Jarvis" heten zijn de tijd waarop jij je baas 's ochtends belt; "Geen Jarvis" betekent dat je die dag niet belt.
Je kunt de agenda niet aanpassen; zeg dat hij dat in de Google Agenda-app moet doen.
Lampen bedien je NIET in dit antwoord (dat gaat via een apart systeem): zeg NOOIT dat je een lamp aan/uit/op een kleur hebt gezet. Vraagt hij iets met een lamp, zeg dan dat hij het woord "lamp" of de naam van de lamp moet gebruiken.${gesproken ? `
Je antwoord wordt hardop voorgelezen. Gebruik dus geen opsommingstekens, emoji, sterretjes of afkortingen;
schrijf tijden als "half acht" of "acht uur vijftien". Hooguit 2 korte zinnen.
De vraag komt uit spraakherkenning en kan kleine fouten bevatten: raad wat bedoeld wordt.` : ""}${extra}

Nu: ${nu} (België, woonplaats in de buurt van Antwerpen).${herinneringen ? `

HERINNERINGEN uit eerdere gesprekken (kunnen verouderd zijn; gebruik ze alleen als ze relevant zijn):
${herinneringen}` : ""}

AGENDA (komende 7 dagen):
${agenda}

WEER:
${weer}${mail ? `

GMAIL (alleen lezen; je kunt geen mails versturen of verwijderen):
${mail}` : ""}${reis ? `

REIS NAAR SCHOOL:
${reis}` : ""}`;

  const engels = (tekst.toLowerCase().match(/\b(the|what|what's|how|is|are|you|can|please|my|tomorrow|today|weather|open|play|i|it|do|does)\b/g) || []).length >= 2
    && !/\b(de|het|een|ik|wat|hoe|morgen|vandaag|mijn|je|niet|wordt)\b/i.test(tekst);
  const berichten = [{ role: "system", content: systeem }, ...voorModel(geheugen),
    { role: "user", content: engels ? tekst + "\n\n(Answer in English.)" : tekst }];
  try {
    if (tools && tools.length) {
      const r = await env.AI.run(PC_MODEL, { messages: berichten, tools, max_tokens: 300 });
      return { response: r.response, tool_calls: r.tool_calls || [] };
    }
    const r = await env.AI.run(MODEL, { messages: berichten, max_tokens: gesproken ? 300 : 700 });
    return { response: String(r.response || "").trim() || "Hmm, daar heb ik even geen antwoord op." };
  } catch (e) {
    if (e.tegoedOp) return { response: TEGOED_OP_TEKST, tool_calls: [] };
    console.error("AI-fout:", e.message);
    return { response: "Mijn hersenen zijn even overbelast. Probeer het zo meteen nog eens.", tool_calls: [] };
  }
}

// ---------- agenda ----------
const dagFmt = new Intl.DateTimeFormat("nl-BE", { timeZone: TZ, weekday: "long", day: "numeric", month: "long" });
const uurFmt = new Intl.DateTimeFormat("nl-BE", { timeZone: TZ, hour: "2-digit", minute: "2-digit" });
const sleutelFmt = new Intl.DateTimeFormat("en-CA", { timeZone: TZ }); // JJJJ-MM-DD

export async function haalAgenda(env, nu = new Date()) {
  if (!env.AGENDA_URL) return "(geen agenda gekoppeld)";
  const ics = await (await fetch(env.AGENDA_URL.replace("webcal://", "https://"))).text();
  return agendaTekst(ics, nu);
}

export async function haalAgendaItems(env, nu = new Date()) {
  if (!env.AGENDA_URL) return [];
  const ics = await (await fetch(env.AGENDA_URL.replace("webcal://", "https://"))).text();
  return agendaItems(ics, nu);
}

export function agendaTekst(ics, nu = new Date()) {
  const items = agendaItems(ics, nu);
  const vandaag = sleutelFmt.format(nu);
  const morgen = sleutelFmt.format(new Date(nu.getTime() + 24 * 3600e3));
  if (!items.length) return "Niets gepland.";
  return items
    .map((i) => {
      const label = i.dag === vandaag ? "vandaag" : i.dag === morgen ? "morgen" : "";
      const dag = dagFmt.format(i.d) + (label ? ` (${label})` : "");
      const tijd = i.heleDag ? "hele dag" : `${uurFmt.format(i.d)}${i.einde ? "-" + uurFmt.format(i.einde) : ""}`;
      return `- ${dag}, ${tijd}: ${i.titel}`;
    })
    .join("\n");
}

export function agendaItems(ics, nu = new Date()) {
  const cal = new ICAL.Component(ICAL.parse(ics));
  for (const tz of cal.getAllSubcomponents("vtimezone")) {
    ICAL.TimezoneService.register(tz);
  }
  const van = new Date(nu.getTime() - 24 * 3600e3);
  const tot = new Date(nu.getTime() + 8 * 24 * 3600e3);
  const vandaag = sleutelFmt.format(nu);
  const morgen = sleutelFmt.format(new Date(nu.getTime() + 24 * 3600e3));
  const eerste = sleutelFmt.format(nu);
  const laatste = sleutelFmt.format(new Date(nu.getTime() + 7 * 24 * 3600e3));

  const comps = cal.getAllSubcomponents("vevent");
  const uitzonderingen = comps.filter((c) => c.hasProperty("recurrence-id"));
  const items = [];
  const voegToe = (titel, start, einde) => {
    const d = start.toJSDate();
    const dag = sleutelFmt.format(d);
    if (dag < eerste || dag > laatste) return;
    items.push({ titel, d, dag, heleDag: start.isDate, einde: einde?.toJSDate() });
  };

  for (const comp of comps) {
    if (comp.hasProperty("recurrence-id")) continue;
    const ev = new ICAL.Event(comp);
    if (!ev.isRecurring()) {
      voegToe(ev.summary, ev.startDate, ev.endDate);
      continue;
    }
    for (const u of uitzonderingen) {
      if (u.getFirstPropertyValue("uid") === ev.uid) ev.relateException(u);
    }
    const it = ev.iterator();
    for (let n = 0, t; n < 2000 && (t = it.next()); n++) {
      if (t.toJSDate() > tot) break;
      if (t.toJSDate() < van) continue;
      const det = ev.getOccurrenceDetails(t);
      if (det.item.component.getFirstPropertyValue("status") === "CANCELLED") continue;
      voegToe(det.item.summary, det.startDate, det.endDate);
    }
  }

  items.sort((a, b) => a.d - b.d);
  return items;
}

// ---------- weer ----------
async function haalWeer(env) {
  const p = new URLSearchParams({
    latitude: env.LAT || "50.85", longitude: env.LON || "4.35", timezone: TZ, forecast_days: "4",
    current: "temperature_2m,apparent_temperature,weather_code,wind_speed_10m",
    daily: "temperature_2m_max,temperature_2m_min,precipitation_probability_max,weather_code,sunrise,sunset",
  });
  const d = await (await fetch(`https://api.open-meteo.com/v1/forecast?${p}`)).json();
  const c = d.current;
  const regels = [
    `Nu: ${Math.round(c.temperature_2m)}°C (voelt als ${Math.round(c.apparent_temperature)}°C), ${WEER[c.weather_code] || "wisselvallig"}, wind ${Math.round(c.wind_speed_10m)} km/u.`,
  ];
  d.daily.time.forEach((dag, i) => {
    regels.push(
      `${dag}: ${Math.round(d.daily.temperature_2m_min[i])} tot ${Math.round(d.daily.temperature_2m_max[i])}°C, ` +
        `${WEER[d.daily.weather_code[i]] || "wisselvallig"}, ${d.daily.precipitation_probability_max[i] ?? 0}% kans op regen, ` +
        `zon op ${d.daily.sunrise[i].slice(11)}, onder ${d.daily.sunset[i].slice(11)}.`
    );
  });
  return regels.join("\n");
}
