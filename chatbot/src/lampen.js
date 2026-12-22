// Fase 3: LSC-lampen (Tuya) via de Tuya-cloud. Werkt ook als je pc uit staat.
// Geheimen: TUYA_ID, TUYA_SECRET, TUYA_REGIO (eu). Gratis "Trial"-project op iot.tuya.com.

const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

async function sha256(tekst) {
  return hex(await crypto.subtle.digest("SHA-256", enc.encode(tekst)));
}
async function hmac(sleutel, tekst) {
  const k = await crypto.subtle.importKey("raw", enc.encode(sleutel), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", k, enc.encode(tekst))).toUpperCase();
}

export function tuyaKlaar(env) {
  return Boolean(env.TUYA_ID && env.TUYA_SECRET);
}

function basis(env) {
  const r = String(env.TUYA_REGIO || "eu").toLowerCase();
  return { eu: "https://openapi.tuyaeu.com", us: "https://openapi.tuyaus.com", cn: "https://openapi.tuyacn.com", in: "https://openapi.tuyain.com", weu: "https://openapi-weaz.tuyaeu.com" }[r] || "https://openapi.tuyaeu.com";
}

async function tuya(env, methode, pad, body, token = "") {
  const t = String(Date.now());
  const tekst = body ? JSON.stringify(body) : "";
  const teTekenen = [methode, await sha256(tekst), "", pad].join("\n");
  const sign = await hmac(env.TUYA_SECRET, env.TUYA_ID + token + t + teTekenen);
  const headers = { client_id: env.TUYA_ID, sign, t, sign_method: "HMAC-SHA256", "Content-Type": "application/json" };
  if (token) headers.access_token = token;
  const r = await fetch(basis(env) + pad, { method: methode, headers, body: tekst || undefined });
  const d = await r.json();
  if (!d.success) throw new Error(`Tuya: ${d.msg || d.code}`);
  return d.result;
}

async function sleutel(env) {
  const oud = await env.GESPREK.get("tuya:token");
  if (oud) return oud;
  const r = await tuya(env, "GET", "/v1.0/token?grant_type=1");
  await env.GESPREK.put("tuya:token", r.access_token, { expirationTtl: Math.max(60, (r.expire_time || 7200) - 300) });
  return r.access_token;
}

// Lijst met lampen (en stekkers), 10 minuten bewaard.
export async function apparaten(env, vers = false) {
  if (!vers) {
    const oud = await env.GESPREK.get("tuya:apparaten");
    if (oud) return JSON.parse(oud);
  }
  const token = await sleutel(env);
  let lijst = [];
  try {
    const r = await tuya(env, "GET", "/v1.0/iot-01/associated-users/devices?size=100", null, token);
    lijst = r.devices || [];
  } catch (e) {
    const r = await tuya(env, "GET", "/v2.0/cloud/thing/device?page_size=20", null, token);
    lijst = Array.isArray(r) ? r : [];
  }
  const uit = await Promise.all(lijst.map(async (d) => {
    const codes = (d.status || []).map((s) => s.code);
    const aan = (d.status || []).find((s) => /^switch(_led|_1)?$/.test(s.code));
    // Welke waarden begrijpt deze lamp? (de ene rekent tot 255, de andere tot 1000)
    const bereik = {};
    try {
      const f = await tuya(env, "GET", `/v1.0/iot-03/devices/${d.id}/functions`, null, token);
      for (const fn of f.functions || []) {
        let v = {};
        try { v = JSON.parse(fn.values || "{}"); } catch {}
        if (fn.code.startsWith("bright_value")) bereik.helder = { code: fn.code, min: v.min ?? 10, max: v.max ?? 1000 };
        if (fn.code.startsWith("temp_value")) bereik.temp = { code: fn.code, min: v.min ?? 0, max: v.max ?? 1000 };
        if (fn.code.startsWith("colour_data")) bereik.kleur = { code: fn.code, s: v.s?.max ?? 1000, v: v.v?.max ?? 1000 };
        if (fn.code === "work_mode") bereik.modus = true;
      }
    } catch (e) {
      console.error("tuya functies:", e.message);
    }
    return {
      id: d.id, naam: d.name, online: d.online !== false, codes, bereik,
      aan: aan ? Boolean(aan.value) : null,
      huidig: (() => {
        const st = Object.fromEntries((d.status || []).map((x) => [x.code, x.value]));
        let k = st.colour_data_v2 ?? st.colour_data;
        try { if (typeof k === "string") k = JSON.parse(k); } catch { k = null; }
        return { modus: st.work_mode, kleur: k && typeof k === "object" ? k : null };
      })(),
      lamp: codes.some((c) => c.startsWith("bright_value") || c === "switch_led" || c.startsWith("colour_data")),
    };
  }));
  await env.GESPREK.put("tuya:apparaten", JSON.stringify(uit), { expirationTtl: 600 });
  return uit;
}

const KLEUREN = {
  rood: 0, red: 0, oranje: 30, orange: 30, geel: 55, yellow: 55, groen: 120, green: 120,
  turquoise: 175, cyaan: 185, cyan: 185, blauw: 230, blue: 230, paars: 275, purple: 275,
  roze: 320, pink: 320, magenta: 300,
};
const WIT = /\b(wit|white|normaal|gewoon licht)\b/;
const WARM = /\b(warm|gezellig|warm wit)\b/;
const KOUD = /\b(koud|koel|fel wit|daglicht)\b/;

// Zit er een lampopdracht in deze zin?
export function isLampVraag(tekst, namen = []) {
  const t = String(tekst).toLowerCase();
  // geen \b: ook "lampkamer", "kamerlamp", "bureaulamp", "plafondlicht"
  return /(lamp|licht|verlichting|\blights?\b|stekker|ledstrip|led-strip|\bleds?\b)/i.test(t) ||
    namen.some((n) => {
      const naam = String(n || "").toLowerCase().trim();
      if (naam.length < 3) return false;
      return naam.includes(" ") ? t.includes(naam) : t.split(/[^a-z0-9à-ÿ]+/).includes(naam);
    });
}

export async function lampNamen(env) {
  if (!tuyaKlaar(env)) return [];
  try { return (await apparaten(env)).map((d) => d.naam); } catch { return []; }
}

function zoekApparaten(lijst, t) {
  const genoemd = lijst.filter((d) => {
    const n = d.naam.toLowerCase();
    return t.includes(n) || n.split(/\s+/).some((w) => w.length > 3 && !/^(lamp|licht|smart|light|bulb)$/.test(w) && t.includes(w));
  });
  if (genoemd.length) return genoemd;
  const lampen = lijst.filter((d) => d.lamp);
  return lampen.length ? lampen : lijst;
}

// Voert de opdracht uit en geeft een korte zin terug (of null als het geen lampopdracht is).
export async function lampOpdracht(env, tekst, zeker = false) {
  if (!tuyaKlaar(env)) return null;
  const t = tekst.toLowerCase();
  const lijst = await apparaten(env);
  if (!zeker && !isLampVraag(tekst, lijst.map((d) => d.naam))) return null;
  if (!lijst.length) return "Ik zie geen lampen in je Tuya-account. Zijn ze gekoppeld?";
  if (/\b(welke|hoeveel|lijst)\b/.test(t)) {
    return `Ik ken ${lijst.length} ${lijst.length === 1 ? "apparaat" : "apparaten"}: ` + lijst.map((d) => `${d.naam}${d.online ? (d.aan === null ? "" : d.aan ? " (aan)" : " (uit)") : " (offline)"}`).join(", ") + ".";
  }
  const doel = zoekApparaten(lijst, t);
  const WOORD = { tien: 10, twintig: 20, vijfentwintig: 25, dertig: 30, veertig: 40, vijftig: 50, zestig: 60,
    zeventig: 70, vijfenzeventig: 75, tachtig: 80, negentig: 90, honderd: 100, "honderd procent": 100 };
  let pct = t.match(/(\d{1,3})\s*(%|procent|percent)/);
  if (!pct) {
    const w = t.match(/\b(tien|twintig|vijfentwintig|dertig|veertig|vijftig|zestig|zeventig|vijfenzeventig|tachtig|negentig|honderd)\s*(%|procent|percent)/);
    if (w) pct = [w[0], String(WOORD[w[1]])];
    else if (/\b(vol|volle|maximaal|maximum|max|helemaal fel)\b/.test(t)) pct = ["", "100"];
  }
  const kleur = Object.keys(KLEUREN).find((k) => new RegExp(`\\b${k}\\b`).test(t));
  const uit = /\b(uit|off|uitzetten|doof)\b/.test(t);
  const dimmer = /(dimmer|donkerder|zachter|minder fel|dimmen|\bdim\b)/.test(t);
  const feller = /\b(feller|lichter|helderder|meer licht)\b/.test(t);

  const gedaan = [];
  const mis = [];
  const token = await sleutel(env);
  for (const d of doel) {
    const cmd = [];
    const schakel = d.codes.find((c) => /^switch(_led|_1)?$/.test(c)) || "switch_led";
    const b = d.bereik || {};
    const helder = b.helder?.code || d.codes.find((c) => c.startsWith("bright_value")) || null;
    const max = b.helder?.max ?? (helder === "bright_value_v2" ? 1000 : 255);
    const min = b.helder?.min ?? (helder === "bright_value_v2" ? 10 : 25);
    if (uit) {
      cmd.push({ code: schakel, value: false });
    } else {
      cmd.push({ code: schakel, value: true });
      if (kleur && (b.kleur || d.codes.some((c) => c.startsWith("colour_data")))) {
        const v = pct ? Math.max(1, Math.min(100, Number(pct[1]))) : dimmer ? 35 : 100;
        const kc = b.kleur || { code: d.codes.includes("colour_data_v2") ? "colour_data_v2" : "colour_data", s: d.codes.includes("colour_data_v2") ? 1000 : 255, v: d.codes.includes("colour_data_v2") ? 1000 : 255 };
        cmd.push({ code: "work_mode", value: "colour" });
        cmd.push({ code: kc.code, value: { h: KLEUREN[kleur], s: kc.s, v: Math.max(1, Math.round((v / 100) * kc.v)) } });
      } else {
        if (WIT.test(t) || WARM.test(t) || KOUD.test(t)) {
          if (d.codes.includes("work_mode")) cmd.push({ code: "work_mode", value: "white" });
          const temp = b.temp?.code || d.codes.find((c) => c.startsWith("temp_value"));
          if (temp && (WARM.test(t) || KOUD.test(t))) {
            const tmax = b.temp?.max ?? (temp === "temp_value_v2" ? 1000 : 255);
            cmd.push({ code: temp, value: WARM.test(t) ? 0 : tmax });
          }
        }
        if (helder && pct) cmd.push({ code: helder, value: Math.max(min, Math.round((Number(pct[1]) / 100) * max)) });
        if (pct && b.kleur && d.huidig?.modus === "colour" && !WIT.test(t) && !WARM.test(t) && !KOUD.test(t) && d.huidig?.kleur) {
          cmd.push({ code: b.kleur.code, value: { ...d.huidig.kleur, v: Math.max(1, Math.round((Number(pct[1]) / 100) * b.kleur.v)) } });
        }
        else if (helder && dimmer) cmd.push({ code: helder, value: Math.round(max * 0.25) });
        else if (helder && feller) cmd.push({ code: helder, value: max });
      }
    }
    try {
      await tuya(env, "POST", `/v1.0/iot-03/devices/${d.id}/commands`, { commands: cmd }, token);
      gedaan.push(d.naam);
    } catch (e) {
      mis.push(`${d.naam} (${d.online ? e.message : "offline"})`);
    }
  }
  await env.GESPREK.delete("tuya:apparaten");
  const wat = uit ? "uit" : kleur ? `op ${kleur}` : pct ? `op ${pct[1]}%` : dimmer ? "gedimd" : feller ? "feller" : WARM.test(t) ? "op warm wit" : "aan";
  let zin = gedaan.length ? `${gedaan.join(" en ")} ${gedaan.length > 1 ? "staan" : "staat"} ${wat}.` : "";
  if (mis.length) zin += ` Niet gelukt: ${mis.join(", ")}.`;
  return zin.trim();
}

// Voor de pc: sleutels om je lampen rechtstreeks via wifi te bedienen (snel genoeg om met je scherm mee te kleuren).
export async function lampSleutels(env) {
  if (!tuyaKlaar(env)) return [];
  const token = await sleutel(env);
  const lampen = (await apparaten(env)).filter((d) => d.lamp && d.bereik?.kleur);
  return Promise.all(lampen.map(async (d) => {
    try {
      const r = await tuya(env, "GET", `/v1.0/devices/${d.id}`, null, token);
      return { id: d.id, naam: d.naam, sleutel: r.local_key || "" };
    } catch (e) { return { id: d.id, naam: d.naam, sleutel: "", fout: e.message }; }
  }));
}

// Kleur rechtstreeks zetten (reserve als wifi niet lukt). h 0-360, s en v 0-100.
export async function lampKleur(env, { naam, h = 0, s = 100, v = 50 }) {
  const d = (await apparaten(env)).find((x) => x.naam === naam && x.bereik?.kleur);
  if (!d) throw new Error("lamp niet gevonden");
  const k = d.bereik.kleur, n = (x, m) => Math.max(0, Math.min(m, Math.round(Number(x) || 0)));
  await tuya(env, "POST", `/v1.0/iot-03/devices/${d.id}/commands`, { commands: [
    { code: d.codes.find((c) => /^switch(_led|_1)?$/.test(c)) || "switch_led", value: true },
    { code: "work_mode", value: "colour" },
    { code: k.code, value: { h: n(h, 360), s: Math.round(n(s, 100) / 100 * k.s), v: Math.max(10, Math.round(n(v, 100) / 100 * k.v)) } },
  ] }, await sleutel(env));
  return { ok: true };
}
