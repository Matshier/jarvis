// Fase 2: Gmail, fietstijd naar school, regen onderweg, herinneringen via Telegram.
import { connect } from "cloudflare:sockets";

const TZ = "Europe/Brussels";

// ---------------------------------------------------------------- Gmail (IMAP, alleen lezen)
// Werkt met een Google "app-wachtwoord" (GMAIL_ADRES + GMAIL_WACHTWOORD als geheimen in Cloudflare).
// We openen de inbox met EXAMINE (alleen-lezen): mails worden NIET als gelezen gemarkeerd.
export async function leesGmail(env, max = 8) {
  if (!env.GMAIL_ADRES || !env.GMAIL_WACHTWOORD) return null;
  const sock = connect({ hostname: "imap.gmail.com", port: 993 }, { secureTransport: "on" });
  const w = sock.writable.getWriter();
  const r = sock.readable.getReader();
  const dec = new TextDecoder();
  const enc = new TextEncoder();
  let buf = "";
  let n = 0;

  const lees = async (klaar) => {
    const eind = Date.now() + 15000;
    while (!klaar(buf)) {
      if (Date.now() > eind) throw new Error("IMAP: geen antwoord");
      const { value, done } = await r.read();
      if (done) throw new Error("IMAP: verbinding dicht");
      buf += dec.decode(value, { stream: true });
    }
    const uit = buf;
    buf = "";
    return uit;
  };
  const opdracht = async (tekst) => {
    const tag = `a${++n}`;
    await w.write(enc.encode(`${tag} ${tekst}\r\n`));
    const antw = await lees((b) => new RegExp(`(^|\\r\\n)${tag} (OK|NO|BAD)[^\\r\\n]*\\r\\n`).test(b));
    const status = antw.match(new RegExp(`(?:^|\\r\\n)${tag} (OK|NO|BAD)([^\\r\\n]*)`));
    if (status[1] !== "OK") throw new Error(`IMAP ${tekst.split(" ")[0]}: ${status[2].trim()}`);
    return antw;
  };
  const q = (s) => `"${String(s).replace(/(["\\])/g, "\\$1")}"`;

  try {
    await lees((b) => b.includes("\r\n"));
    await opdracht(`LOGIN ${q(env.GMAIL_ADRES)} ${q(String(env.GMAIL_WACHTWOORD).replace(/\s+/g, ""))}`);
    await opdracht("EXAMINE INBOX");
    const sinds = new Date(Date.now() - 3 * 24 * 3600e3);
    const mnd = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][sinds.getUTCMonth()];
    const zoek = await opdracht(`SEARCH UNSEEN SINCE ${sinds.getUTCDate()}-${mnd}-${sinds.getUTCFullYear()}`);
    const ids = ((zoek.match(/\* SEARCH([^\r\n]*)/) || [])[1] || "").trim().split(/\s+/).filter(Boolean);
    const mails = [];
    if (ids.length) {
      const laatste = ids.slice(-max).join(",");
      const antw = await opdracht(`FETCH ${laatste} (BODY.PEEK[HEADER.FIELDS (FROM SUBJECT DATE)])`);
      for (const blok of antw.split(/\r\n\* \d+ FETCH|^\* \d+ FETCH/).slice(1)) {
        const kop = blok.replace(/\r\n[ \t]+/g, " ");
        const veld = (naam) => decodeer((kop.match(new RegExp(`\\r\\n${naam}: ?([^\\r\\n]*)`, "i")) || [])[1] || "");
        const van = veld("From").replace(/<[^>]+>/, "").replace(/"/g, "").trim() || veld("From");
        mails.push({ van, onderwerp: veld("Subject") || "(geen onderwerp)", datum: veld("Date") });
      }
      mails.reverse(); // nieuwste eerst
    }
    try { await opdracht("LOGOUT"); } catch {}
    return { aantal: ids.length, mails };
  } finally {
    try { await sock.close(); } catch {}
  }
}

// =?UTF-8?B?...?= en =?UTF-8?Q?...?= in mailkoppen leesbaar maken
function decodeer(s) {
  return s.replace(/=\?([^?]+)\?([BbQq])\?([^?]*)\?=\s*/g, (_, cs, soort, data) => {
    try {
      let bytes;
      if (soort.toUpperCase() === "B") {
        bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
      } else {
        const t = data.replace(/_/g, " ").replace(/=([0-9A-F]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));
        bytes = Uint8Array.from(t, (c) => c.charCodeAt(0));
      }
      return new TextDecoder(cs.toLowerCase() === "utf8" ? "utf-8" : cs).decode(bytes);
    } catch {
      return data;
    }
  }).trim();
}

export async function mailTekst(env) {
  try {
    const m = await leesGmail(env);
    if (!m) return "";
    if (!m.aantal) return "Geen ongelezen mails (laatste 3 dagen).";
    return `${m.aantal} ongelezen mail(s) van de laatste 3 dagen. Nieuwste:\n` +
      m.mails.map((x) => `- van ${x.van}: "${x.onderwerp}"`).join("\n");
  } catch (e) {
    console.error("gmail:", e.message);
    return `(Gmail kon niet gelezen worden: ${e.message})`;
  }
}

// ---------------------------------------------------------------- fietstijd naar school
// BRouter (gratis fietsrouteplanner, geen sleutel nodig). De route verandert niet: 7 dagen bewaren.
export async function fietstijd(env) {
  if (!env.SCHOOL_LAT || !env.SCHOOL_LON) return null;
  const sleutel = `fiets:${env.SCHOOL_LAT},${env.SCHOOL_LON}`;
  const oud = await env.GESPREK.get(sleutel);
  if (oud) return JSON.parse(oud);
  const url = `https://brouter.de/brouter?lonlats=${env.LON},${env.LAT}|${env.SCHOOL_LON},${env.SCHOOL_LAT}` +
    `&profile=trekking&alternativeidx=0&format=geojson`;
  const r = await fetch(url, { headers: { "user-agent": "jarvis-assistent" } });
  if (!r.ok) throw new Error(`fietsroute ${r.status}`);
  const p = (await r.json()).features[0].properties;
  const uit = { minuten: Math.max(1, Math.round(Number(p["total-time"]) / 60)), km: Math.round(Number(p["track-length"]) / 100) / 10 };
  await env.GESPREK.put(sleutel, JSON.stringify(uit), { expirationTtl: 7 * 24 * 3600 });
  return uit;
}

// Regen in de komende uren (per uur), voor "neem je regenjas mee"
export async function regenStraks(env, uren = 4) {
  const p = new URLSearchParams({
    latitude: env.LAT, longitude: env.LON, timezone: TZ, forecast_hours: String(uren),
    hourly: "precipitation,precipitation_probability,temperature_2m",
  });
  const d = await (await fetch(`https://api.open-meteo.com/v1/forecast?${p}`)).json();
  return d.hourly.time.map((t, i) => ({
    uur: Number(t.slice(11, 13)), mm: d.hourly.precipitation[i], kans: d.hourly.precipitation_probability[i],
    temp: d.hourly.temperature_2m[i],
  }));
}

export async function reisTekst(env) {
  try {
    const [f, regen] = await Promise.all([fietstijd(env), regenStraks(env)]);
    if (!f) return "";
    const nat = regen.filter((u) => u.kans >= 50 || u.mm >= 0.3);
    const school = env.SCHOOL_NAAM || "school";
    return `Fietsen naar ${school}: ${f.km} km, ongeveer ${f.minuten} minuten. ` +
      (nat.length ? `Regen verwacht rond ${nat.map((u) => u.uur + " uur").join(", ")} (neem je regenjas mee).`
        : `Komende uren droog.`) + ` Temperatuur: ${Math.round(regen[0].temp)}°C.`;
  } catch (e) {
    console.error("reis:", e.message);
    return "";
  }
}

// ---------------------------------------------------------------- extra's voor de ochtendbriefing
export async function briefingExtra(env, AI_MODEL) {
  const [mail, reis] = await Promise.all([mailTekst(env), reisTekst(env)]);
  if (!mail && !reis) return { tekst: "" };
  const r = await env.AI.run(AI_MODEL, {
    max_tokens: 160,
    messages: [{
      role: "system",
      content: `Je bent Jarvis. Maak van de gegevens hieronder 2 tot 3 korte gesproken zinnen voor een ochtendbriefing aan de telefoon (Nederlands, geen opsommingstekens, geen emoji, getallen als woorden mag).
Vertel: hoe lang fietsen naar school duurt en of hij een regenjas nodig heeft; hoeveel nieuwe mails er zijn en van wie de belangrijkste lijken (reclame en nieuwsbrieven negeren). Niets verzinnen.`,
    }, { role: "user", content: [reis, mail].filter(Boolean).join("\n\n") }],
  });
  return { tekst: String(r.response || "").trim() };
}

// ---------------------------------------------------------------- herinneringen via Telegram
// Elke 5 minuten (cron): afspraken die binnen 10-20 minuten beginnen -> berichtje van de bot.
export async function herinner(env, items, stuur) {
  const chat = await env.GESPREK.get("telegram_chat");
  if (!chat) return;
  const nu = Date.now();
  const uurFmt = new Intl.DateTimeFormat("nl-BE", { timeZone: TZ, hour: "2-digit", minute: "2-digit" });
  for (const i of items) {
    if (i.heleDag || /^(geen )?jarvis$/i.test(String(i.titel).trim())) continue;
    const over = (i.d.getTime() - nu) / 60000;
    if (over < 9 || over > 20) continue;
    const sleutel = `herinnerd:${i.titel}:${i.d.getTime()}`;
    if (await env.GESPREK.get(sleutel)) continue;
    await env.GESPREK.put(sleutel, "1", { expirationTtl: 24 * 3600 });
    await stuur(chat, `⏰ Over ${Math.round(over)} minuten: ${i.titel} (${uurFmt.format(i.d)}).`);
  }
}
