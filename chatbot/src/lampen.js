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
  const uit = lijst.map((d) => {
    const codes = (d.status || []).map((s) => s.code);
    const aan = (d.status || []).find((s) => /^switch(_led|_1)?$/.test(s.code));
    return {
      id: d.id, naam: d.name, online: d.online !== false, codes,
      aan: aan ? Boolean(aan.value) : null,
      lamp: codes.some((c) => c.startsWith("bright_value") || c === "switch_led" || c.startsWith("colour_data")),
    };
  });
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
export function isLampVraag(tekst) {
  return /\b(lamp|lampen|licht|lichten|verlichting|lights?|stekker|ledstrip|led-strip|leds?)\b/i.test(tekst);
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

function kleurVan(d, h, s, v) {
  const v2 = d.codes.includes("colour_data_v2");
  return v2 ? { h, s: s * 10, v: v * 10 } : { h, s: Math.round(s * 2.55), v: Math.round(v * 2.55) };
}

// Voert de opdracht uit en geeft een korte zin terug (of null als het geen lampopdracht is).
export async function lampOpdracht(env, tekst) {
  if (!tuyaKlaar(env) || !isLampVraag(tekst)) return null;
  const t = tekst.toLowerCase();
  const lijst = await apparaten(env);
  if (!lijst.length) return "Ik zie geen lampen in je Tuya-account. Zijn ze gekoppeld?";
  if (/\b(welke|hoeveel|lijst)\b/.test(t)) {
    return `Ik ken ${lijst.length} ${lijst.length === 1 ? "apparaat" : "apparaten"}: ` + lijst.map((d) => `${d.naam}${d.online ? (d.aan === null ? "" : d.aan ? " (aan)" : " (uit)") : " (offline)"}`).join(", ") + ".";
  }
  const doel = zoekApparaten(lijst, t);
  const pct = t.match(/(\d{1,3})\s*(%|procent)/);
  const kleur = Object.keys(KLEUREN).find((k) => new RegExp(`\\b${k}\\b`).test(t));
  const uit = /\b(uit|off|uitzetten|doof)\b/.test(t);
  const dimmer = /\b(dimmer|donkerder|zachter|minder fel)\b/.test(t);
  const feller = /\b(feller|lichter|helderder|meer licht)\b/.test(t);

  const gedaan = [];
  const mis = [];
  const token = await sleutel(env);
  for (const d of doel) {
    const cmd = [];
    const schakel = d.codes.find((c) => /^switch(_led|_1)?$/.test(c)) || "switch_led";
    const helder = d.codes.find((c) => c.startsWith("bright_value")) || null;
    const max = helder === "bright_value_v2" ? 1000 : 255;
    const min = helder === "bright_value_v2" ? 10 : 25;
    if (uit) {
      cmd.push({ code: schakel, value: false });
    } else {
      cmd.push({ code: schakel, value: true });
      if (kleur && d.codes.some((c) => c.startsWith("colour_data"))) {
        const v = pct ? Math.max(1, Math.min(100, Number(pct[1]))) : 100;
        cmd.push({ code: "work_mode", value: "colour" });
        cmd.push({ code: d.codes.includes("colour_data_v2") ? "colour_data_v2" : "colour_data", value: kleurVan(d, KLEUREN[kleur], 100, v) });
      } else {
        if (WIT.test(t) || WARM.test(t) || KOUD.test(t)) {
          if (d.codes.includes("work_mode")) cmd.push({ code: "work_mode", value: "white" });
          const temp = d.codes.find((c) => c.startsWith("temp_value"));
          if (temp && (WARM.test(t) || KOUD.test(t))) {
            const tmax = temp === "temp_value_v2" ? 1000 : 255;
            cmd.push({ code: temp, value: WARM.test(t) ? 0 : tmax });
          }
        }
        if (helder && pct) cmd.push({ code: helder, value: Math.max(min, Math.round((Number(pct[1]) / 100) * max)) });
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
