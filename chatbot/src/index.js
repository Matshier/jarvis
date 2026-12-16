// Jarvis-chatbot: beantwoordt je vragen in Telegram, met je Google Agenda en het weer.
// Draait gratis op Cloudflare Workers en gebruikt Cloudflare Workers AI.
import ICAL from "ical.js";

const TZ = "Europe/Brussels";
const MODEL = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
const GEHEUGEN = 12; // aantal berichten dat Jarvis onthoudt
// Zinnen waarmee je het telefoongesprek afsluit
const STOP = /^(nee|neen|nee dank je( wel)?|nee bedankt|nee merci|niks|nee niks|dat is alles|dat was het|bedankt|merci|dank je( wel)?|doei|dag|salut|stop|ophangen|tot later)( jarvis)?$/;

const WEER = {
  0: "helder", 1: "grotendeels helder", 2: "half bewolkt", 3: "bewolkt", 45: "mist", 48: "mist met rijp",
  51: "lichte motregen", 53: "motregen", 55: "dichte motregen", 56: "ijzel", 57: "ijzel",
  61: "lichte regen", 63: "regen", 65: "zware regen", 66: "ijzel", 67: "ijzel",
  71: "lichte sneeuw", 73: "sneeuw", 75: "zware sneeuw", 77: "sneeuwkorrels",
  80: "regenbuien", 81: "regenbuien", 82: "zware regenbuien", 85: "sneeuwbuien", 86: "zware sneeuwbuien",
  95: "onweer", 96: "onweer met hagel", 99: "onweer met hagel",
};

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (request.method === "POST" && url.pathname === "/telegram") {
      if (request.headers.get("X-Telegram-Bot-Api-Secret-Token") !== env.WEBHOOK_SECRET) {
        return new Response("nee", { status: 403 });
      }
      const update = await request.json();
      ctx.waitUntil(verwerk(update, env).catch((e) => console.error("fout:", e.stack || e)));
      return new Response("ok");
    }
    if (request.method === "POST" && url.pathname === "/vraag") {
      return telefoonVraag(request, env);
    }
    return new Response("Jarvis is wakker.");
  },
};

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
  const tekst = (msg.text || "").trim();
  if (!tekst) {
    await telegram(env, "sendMessage", { chat_id: chat, text: "Ik kan voorlopig alleen tekst lezen. Typ je vraag maar." });
    return;
  }
  const sleutel = `gesprek:${chat}`;
  if (tekst === "/start" || tekst === "/reset") {
    await env.GESPREK.delete(sleutel);
    await telegram(env, "sendMessage", {
      chat_id: chat,
      text: `Tot uw dienst${env.NAAM ? ", " + env.NAAM : ""}. Vraag me gerust iets: wat er vandaag in je agenda staat, of je een jas nodig hebt, of gewoon iets wat je wilt weten.`,
    });
    return;
  }

  await telegram(env, "sendChatAction", { chat_id: chat, action: "typing" });
  const geschiedenis = JSON.parse((await env.GESPREK.get(sleutel)) || "[]");
  const antwoord = await beantwoord(env, tekst, geschiedenis, false);

  await telegram(env, "sendMessage", { chat_id: chat, text: antwoord });
  const nieuw = [...geschiedenis, { role: "user", content: tekst }, { role: "assistant", content: antwoord }].slice(-GEHEUGEN);
  await env.GESPREK.put(sleutel, JSON.stringify(nieuw), { expirationTtl: 60 * 60 * 6 });
}

// ---------- vraag tijdens het telefoongesprek ----------
async function telefoonVraag(request, env) {
  if (!env.VRAAG_SECRET || request.headers.get("X-Jarvis-Secret") !== env.VRAAG_SECRET) {
    return new Response("nee", { status: 403 });
  }
  const { vraag, audio, geschiedenis = [], alleen_tekst = false } = await request.json();
  let tekst = String(vraag || "");
  const t0 = Date.now();
  if (audio) {
    // Spraak -> tekst op Cloudflare (veel sneller dan op de pc)
    const r = await env.AI.run("@cf/openai/whisper-large-v3-turbo", {
      audio, language: "nl", vad_filter: true,
      initial_prompt: "Vlaamse vragen aan Jarvis, zoals: Hoe warm wordt het vandaag? Wat staat er morgen in mijn agenda? Moet ik een jas aandoen? Hoe laat bel je me morgen? Nee bedankt.",
    });
    tekst = (r.text || "").trim();
  }
  const t1 = Date.now();
  if (!tekst || alleen_tekst) return Response.json({ vraag: tekst, antwoord: "" });
  const kaal = tekst.toLowerCase().replace(/[^\p{L}\p{N} ]/gu, "").trim();
  if (STOP.test(kaal)) return Response.json({ vraag: tekst, antwoord: "", stop: true });
  const antwoord = await beantwoord(env, tekst, geschiedenis.slice(-GEHEUGEN), true);
  return Response.json({ vraag: tekst, antwoord, ms_spraak: t1 - t0, ms_antwoord: Date.now() - t1 });
}

// ---------- het brein ----------
async function beantwoord(env, tekst, geschiedenis, gesproken) {
  const [agenda, weer] = await Promise.all([
    haalAgenda(env).catch((e) => `(agenda kon niet geladen worden: ${e.message})`),
    haalWeer(env).catch(() => "(weer kon niet geladen worden)"),
  ]);
  const nu = new Intl.DateTimeFormat("nl-BE", {
    timeZone: TZ, weekday: "long", day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit",
  }).format(new Date());

  const systeem = `Je bent Jarvis, de persoonlijke AI-butler van ${env.NAAM || "je baas"}, zoals Jarvis van Iron Man:
beleefd, slim, een tikje droog-grappig, en kort van stof. Antwoord in het Nederlands (Vlaams mag), meestal in 1 tot 4 zinnen.
Gebruik de gegevens hieronder als het over de agenda of het weer gaat. Verzin geen afspraken die er niet staan.
Afspraken die "Jarvis" heten zijn de tijd waarop jij je baas 's ochtends belt; "Geen Jarvis" betekent dat je die dag niet belt.
Je kunt de agenda niet aanpassen; zeg dat hij dat in de Google Agenda-app moet doen.${gesproken ? `
Je zit nu in een TELEFOONGESPREK: je antwoord wordt hardop voorgelezen. Gebruik dus geen opsommingstekens,
emoji, sterretjes of afkortingen; schrijf tijden als "half acht" of "acht uur vijftien". Hooguit 2 korte zinnen.
De vraag komt uit spraakherkenning en kan kleine fouten bevatten: raad wat bedoeld wordt.` : ""}

Nu: ${nu} (België, woonplaats in de buurt van Antwerpen).

AGENDA (komende 7 dagen):
${agenda}

WEER:
${weer}`;

  const berichten = [{ role: "system", content: systeem }, ...geschiedenis, { role: "user", content: tekst }];
  try {
    const r = await env.AI.run(MODEL, { messages: berichten, max_tokens: gesproken ? 250 : 700 });
    return (r.response || "").trim() || "Hmm, daar heb ik even geen antwoord op.";
  } catch (e) {
    console.error("AI-fout:", e.message);
    return "Mijn hersenen zijn even overbelast. Probeer het zo meteen nog eens.";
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

export function agendaTekst(ics, nu = new Date()) {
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

  if (!items.length) return "Niets gepland.";
  items.sort((a, b) => a.d - b.d);
  return items
    .map((i) => {
      const label = i.dag === vandaag ? "vandaag" : i.dag === morgen ? "morgen" : "";
      const dag = dagFmt.format(i.d) + (label ? ` (${label})` : "");
      const tijd = i.heleDag ? "hele dag" : `${uurFmt.format(i.d)}${i.einde ? "-" + uurFmt.format(i.einde) : ""}`;
      return `- ${dag}, ${tijd}: ${i.titel}`;
    })
    .join("\n");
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
