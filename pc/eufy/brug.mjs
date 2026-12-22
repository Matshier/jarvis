// Brug tussen Jarvis (Python) en de eufy-cloud. Praat via stdin/stdout, één JSON per regel.
// Er komt nooit een wachtwoord of sleutel in een logboek: alleen de naam van een fout gaat naar stderr.
import { createInterface } from "node:readline";
import { EufyMega } from "@mega-yfue/eufy-sdk";

const uit = (o) => process.stdout.write(JSON.stringify(o) + "\n");
const wacht = (ms) => new Promise((r) => setTimeout(r, ms));
let eufy = null, namen = {}, bewaard = {}, timer = null;

// Sessie en meldsleutels gaan naar Python, dat ze versleuteld bewaart.
const doos = (deel) => ({
  load: () => bewaard[deel] ?? null,
  save: (x) => { bewaard[deel] = x; bewaar(); },
  clear: () => { delete bewaard[deel]; bewaar(); },
});
const bewaar = () => { clearTimeout(timer); timer = setTimeout(() => uit({ soort: "bewaar", data: bewaard }), 300); };

async function uitslag(r) {
  if (r.status === "captcha") return uit({ soort: "captcha", beeld: r.image, opnieuw: !!r.retry });
  if (r.status === "2fa") return uit({ soort: "code" });
  const alle = await eufy.getDevices();
  const bel = (d) => /doorbell/i.test(`${d.category} ${d.deviceClass}`);
  namen = Object.fromEntries(alle.map((d) => [d.sn, d.name || "Voordeur"]));
  bewaard.bellen = alle.filter(bel).map((d) => ({ sn: d.sn, naam: d.name || "Voordeur" }));
  bewaar();
  uit({ soort: "verbonden", bellen: bewaard.bellen, toestellen: alle.length });
}

async function foto(id, sn, vers) {
  let data = null, live = false;
  try {
    const cam = (await eufy.getDevice(sn)).camera?.();
    if (vers && process.env.FFMPEG) try { data = await cam?.snapshotLive?.(); live = !!data && !data.retained; } catch (e) { fout(e); }
    for (let i = 0; !data && i < (vers ? 1 : 16); i++) { // de foto bij een melding komt soms wat later
      try { data = await cam?.snapshotStored?.(); } catch {}
      if (!data) await wacht(1000);
    }
  } catch (e) { fout(e); }
  const b = data?.jpeg ?? data;
  uit({ soort: "foto", id, live, beeld: b?.length ? Buffer.from(b).toString("base64") : null });
}
const fout = (e) => process.stderr.write(`${e?.name || "Fout"} ${e?.code ?? ""}\n`);

const DOE = {
  async login({ mail, wachtwoord, land, data }) {
    bewaard = data || {};
    eufy = new EufyMega({ email: mail, password: wachtwoord || "", countryCode: land || "BE", store: doos("sessie"), pushStore: doos("meldingen"), noBroadcast: false, ffmpegPath: process.env.FFMPEG || undefined });
    eufy.on("doorbellPress", (e) => uit({ soort: "bel", sn: e.deviceSn, naam: namen[e.deviceSn] || "Voordeur" }));
    for (const s of ["motion", "personDetected"]) eufy.on(s, (e) => bewaard.bellen?.some((b) => b.sn === e.deviceSn) && uit({ soort: "beweging", sn: e.deviceSn, naam: namen[e.deviceSn] }));
    eufy.on("sessionExpired", () => uit({ soort: "verlopen" }));
    eufy.on("error", fout);
    // Zonder wachtwoord én zonder geldige sessie niet blijven proberen: eufy blokkeert dan tijdelijk.
    if (!wachtwoord && !eufy.loggedIn) return uit({ soort: "verlopen" });
    await uitslag(await eufy.login());
    const klaar = await eufy.waitForRealtime({ timeoutMs: 25000 }).catch(() => null);
    if (klaar) uit({ soort: "meldingen", staat: klaar.push?.status ?? klaar.push });
  },
  async code({ code }) { await uitslag(await eufy.submitVerifyCode(code)); },
  async captcha({ code }) { await uitslag(await eufy.solveCaptcha(code)); },
  foto: ({ id, sn, vers }) => foto(id, sn, vers),
  async weg() { await eufy?.logout().catch(fout); process.exit(0); },
};
createInterface({ input: process.stdin }).on("line", (r) => {
  let d; try { d = JSON.parse(r); } catch { return; }
  Promise.resolve(DOE[d.doe]?.(d)).catch((e) => { fout(e); uit({ soort: "fout", naam: e?.name || "Fout", code: e?.code ?? null }); });
}).on("close", () => process.exit(0)); // Jarvis is weg: ook stoppen
process.on("unhandledRejection", fout);
uit({ soort: "klaar", node: process.versions.node });
