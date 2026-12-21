"""Jarvis: belt je 's ochtends met het weer en je Google Agenda.

Gebruik (vanuit deze map, met de python uit .venv):
  python jarvis.py tekst   -> toont de briefing en maakt briefing.mp3 (belt niet)
  python jarvis.py bel     -> belt nu meteen met de briefing
  python jarvis.py wacht   -> wacht tot de beltijd van vandaag en belt dan
  python jarvis.py online  -> voor GitHub: belt als de beltijd binnen het komende uur valt
                              en er vandaag nog niet gebeld is

Beltijd aanpassen: zet in Google Agenda een afspraak met de naam "Jarvis" op het uur
dat hij moet bellen. Geen afspraak = standaardtijd. Een afspraak "Geen Jarvis" = die dag niet bellen.
"""
import asyncio
import json
import os
import sys
from datetime import date, datetime, time, timedelta
from getpass import getpass
from pathlib import Path
from zoneinfo import ZoneInfo

import edge_tts
import httpx
import icalendar
import recurring_ical_events

MAP = Path(__file__).parent
os.environ["PATH"] = str(MAP / "bin") + os.pathsep + os.environ["PATH"]  # ffmpeg/ffprobe
CONFIG = MAP / "config.json"
SESSIE = MAP / "sessie.txt"
GELUID = MAP / "briefing.mp3"

TZ = ZoneInfo("Europe/Brussels")
MERK = "🤖 Jarvis: "  # begin van elk bericht, zo weet Jarvis dat hij vandaag al gebeld heeft
STEM, TEMPO, TOON = "nl-BE-ArnaudNeural", "-6%", "-18Hz"

DAGEN = ["maandag", "dinsdag", "woensdag", "donderdag", "vrijdag", "zaterdag", "zondag"]
MAANDEN = ["januari", "februari", "maart", "april", "mei", "juni", "juli", "augustus",
           "september", "oktober", "november", "december"]
WEER = {0: "helder", 1: "grotendeels helder", 2: "half bewolkt", 3: "bewolkt", 45: "mistig", 48: "mistig met rijp",
        51: "lichte motregen", 53: "motregen", 55: "dichte motregen", 56: "ijzel", 57: "ijzel",
        61: "lichte regen", 63: "regen", 65: "zware regen", 66: "ijzel", 67: "ijzel",
        71: "lichte sneeuw", 73: "sneeuw", 75: "zware sneeuw", 77: "sneeuwkorrels",
        80: "regenbuien", 81: "regenbuien", 82: "zware regenbuien", 85: "sneeuwbuien", 86: "zware sneeuwbuien",
        95: "onweer", 96: "onweer met hagel", 99: "onweer met hagel"}


# ---------- instellingen ----------
def laad_config() -> dict:
    cfg = json.loads(CONFIG.read_text(encoding="utf-8-sig")) if CONFIG.exists() else {}
    # Online (GitHub) komen de gegevens uit geheime omgevingsvariabelen.
    for sleutel in ["api_id", "api_hash", "bellen_naar", "naam", "agenda_url", "standaard_tijd", "lat", "lon",
                    "vraag_url", "vraag_secret"]:
        if os.environ.get("JARVIS_" + sleutel.upper()):
            cfg[sleutel] = os.environ["JARVIS_" + sleutel.upper()]
    if os.environ.get("JARVIS_SESSIE"):
        cfg["sessie"] = os.environ["JARVIS_SESSIE"]
    gewijzigd = False
    if sys.stdin.isatty():
        if "naam" not in cfg:
            cfg["naam"] = input("Hoe moet Jarvis je noemen? ").strip(); gewijzigd = True
        if "agenda_url" not in cfg:
            print("Plak je geheime iCal-adres van Google Agenda (rechtermuisklik = plakken),")
            cfg["agenda_url"] = getpass("of druk Enter om over te slaan (je ziet niet wat je plakt): ").strip(); gewijzigd = True
    cfg.setdefault("standaard_tijd", "07:00")
    cfg.setdefault("lat", 50.85); cfg.setdefault("lon", 4.35)
    if gewijzigd:
        CONFIG.write_text(json.dumps(cfg, indent=2), encoding="utf-8")
    return cfg


# ---------- weer ----------
def haal_weer(cfg: dict) -> str:
    r = httpx.get("https://api.open-meteo.com/v1/forecast", timeout=20, params={
        "latitude": cfg["lat"], "longitude": cfg["lon"], "timezone": "Europe/Brussels", "forecast_days": 1,
        "current": "temperature_2m,weather_code",
        "daily": "temperature_2m_max,temperature_2m_min,precipitation_probability_max,weather_code"})
    d = r.json()
    nu, dag = d["current"], d["daily"]
    temp, tmax, tmin = round(nu["temperature_2m"]), round(dag["temperature_2m_max"][0]), round(dag["temperature_2m_min"][0])
    regen = dag["precipitation_probability_max"][0] or 0
    zin = (f"Buiten is het nu {graden(temp)} en {WEER.get(nu['weather_code'], 'wisselvallig')}. "
           f"Vandaag wordt het tussen {graden(tmin)} en {graden(tmax)}, {WEER.get(dag['weather_code'][0], 'wisselvallig')}")
    zin += f", met {regen} procent kans op regen. " if regen >= 20 else ". "
    if regen >= 50:
        zin += "Neem best een regenjas mee. "
    if tmax <= 3:
        zin += "Kleed je warm aan, het is koud. "
    return zin


def graden(t: int) -> str:
    return f"min {abs(t)} graden" if t < 0 else ("1 graad" if t == 1 else f"{t} graden")


# ---------- agenda ----------
def afspraken_vandaag(cfg: dict, dag: date) -> list:
    if not cfg.get("agenda_url"):
        return []
    url = cfg["agenda_url"].replace("webcal://", "https://")
    cal = icalendar.Calendar.from_ical(httpx.get(url, timeout=20, follow_redirects=True).content)
    begin = datetime.combine(dag, time(0), TZ)
    items = []
    for ev in recurring_ical_events.of(cal).between(begin, begin + timedelta(days=1)):
        start = ev["DTSTART"].dt
        hele_dag = not isinstance(start, datetime)
        if not hele_dag:
            start = start.astimezone(TZ) if start.tzinfo else start.replace(tzinfo=TZ)
        items.append({"titel": str(ev.get("SUMMARY", "afspraak")).strip(), "start": start, "hele_dag": hele_dag})
    items.sort(key=lambda e: (not e["hele_dag"], e["start"] if not e["hele_dag"] else begin))
    return items


def is_jarvis(item: dict) -> bool:
    """Alleen afspraken die precies 'Jarvis' of 'Geen Jarvis' heten zijn instellingen."""
    return item["titel"].strip().lower() in ("jarvis", "geen jarvis")


def beltijd(cfg: dict, items: list, dag: date) -> datetime | None:
    """Wanneer moet Jarvis vandaag bellen? None = vandaag niet."""
    for it in items:
        if it["titel"].strip().lower() == "geen jarvis":
            return None
    for it in items:
        if is_jarvis(it) and not it["hele_dag"]:
            return it["start"]
    u, m = map(int, cfg["standaard_tijd"].split(":"))
    return datetime.combine(dag, time(u, m), TZ)


def uur(t: datetime) -> str:
    return f"{t.hour} uur" if t.minute == 0 else f"{t.hour} uur {t.minute}"


def agenda_tekst(items: list) -> str:
    items = [i for i in items if not is_jarvis(i)]
    if not items:
        return "Er staat vandaag niets in je agenda. "
    delen = [f"om {uur(i['start'])} {i['titel']}" if not i["hele_dag"] else f"de hele dag: {i['titel']}" for i in items]
    if len(delen) == 1:
        return f"In je agenda staat vandaag: {delen[0]}. "
    return f"Je hebt vandaag {len(delen)} dingen in je agenda: " + ", ".join(delen[:-1]) + f", en {delen[-1]}. "


# ---------- briefing ----------
def maak_briefing(cfg: dict, items: list) -> str:
    nu = datetime.now(TZ)
    tekst = (f"Goeiemorgen {cfg.get('naam', '')}. Het is {DAGEN[nu.weekday()]} {nu.day} {MAANDEN[nu.month - 1]}, "
             f"{uur(nu)}. ")
    try:
        tekst += haal_weer(cfg)
    except Exception:
        tekst += "Het weerbericht kon ik even niet ophalen. "
    tekst += agenda_tekst(items)
    tekst += "Een fijne dag gewenst."
    return tekst


async def briefing_extra(cfg: dict) -> str:
    """Fietstijd naar school, regen onderweg en nieuwe mails (van het brein op Cloudflare)."""
    if not (cfg.get("vraag_url") and cfg.get("vraag_secret")):
        return ""
    try:
        async with httpx.AsyncClient(timeout=40) as http:
            r = await http.post(cfg["vraag_url"].rsplit("/", 1)[0] + "/briefing-extra",
                                headers={"X-Jarvis-Secret": cfg["vraag_secret"]}, json={})
            r.raise_for_status()
            return (r.json().get("tekst") or "").strip()
    except Exception as fout:
        print(f"Briefing-extra mislukt: {fout}")
        return ""


async def spreek(tekst: str, pad: Path = GELUID) -> bool:
    for poging in range(3):
        try:
            await edge_tts.Communicate(tekst, STEM, rate=TEMPO, pitch=TOON).save(str(pad))
            return True
        except Exception as fout:
            print(f"Stem maken lukte niet ({type(fout).__name__}), opnieuw proberen...")
            await asyncio.sleep(10)
    return False


# ---------- bellen ----------
def telegram(cfg: dict):
    from telethon import TelegramClient
    from telethon.sessions import StringSession
    sessie = cfg.get("sessie") or (SESSIE.read_text().strip() if SESSIE.exists() else "")
    return TelegramClient(StringSession(sessie), int(cfg["api_id"]), cfg["api_hash"])


async def al_gebeld_vandaag(cfg: dict) -> bool:
    client = telegram(cfg)
    await client.start()
    vandaag = datetime.now(TZ).date()
    gevonden = False
    async for bericht in client.iter_messages(cfg["bellen_naar"], from_user="me", limit=30):
        if bericht.date.astimezone(TZ).date() < vandaag:
            break
        if (bericht.message or "").startswith(MERK):
            gevonden = True
            break
    await client.disconnect()
    return gevonden


async def opener(cfg: dict, modus: str, extra: str) -> str:
    """Eerste zin als Jarvis belt zonder briefing (het brein weet waar jullie het over hadden)."""
    try:
        async with httpx.AsyncClient(timeout=30) as http:
            r = await http.post(cfg["vraag_url"].rsplit("/", 1)[0] + "/opener",
                                headers={"X-Jarvis-Secret": cfg["vraag_secret"]},
                                json={"modus": modus, "tekst": extra})
            r.raise_for_status()
            return r.json()["tekst"]
    except Exception as fout:
        print(f"Opener mislukt: {fout}")
        return (extra + " " if modus == "melding" else "") + "Zeg het maar."


async def bel(cfg: dict, tekst: str, met_geluid: bool = True, bericht: str | None = None):
    from pytgcalls import PyTgCalls, filters
    from pytgcalls.types import CallConfig

    client = telegram(cfg)
    await client.start()
    if not met_geluid:
        await client.send_message(cfg["bellen_naar"], MERK + "(bellen lukte niet, de stem was stuk) " + tekst)
        await client.disconnect()
        return
    from pytgcalls.types import ChatUpdate
    import gesprek

    praten = bool(cfg.get("vraag_url") and cfg.get("vraag_secret"))

    calls = PyTgCalls(client)
    klaar = asyncio.Event()
    opgehangen = asyncio.Event()
    oor = gesprek.Oor(gesprek.RATE)

    @calls.on_update(filters.stream_end())
    async def _einde(_, update):
        klaar.set()

    @calls.on_update(filters.chat_update(ChatUpdate.Status.DISCARDED_CALL | ChatUpdate.Status.LEFT_CALL))
    async def _weg(_, update):
        opgehangen.set()

    await calls.start()
    wie = cfg["bellen_naar"]
    gelukt = False
    for poging in (1, 2):
        try:
            print(f"Bellen (poging {poging})...")
            klaar.clear()
            opgehangen.clear()
            await calls.play(wie, str(GELUID), CallConfig(timeout=45))
            gelukt = True
            gesprek.log(f"Opgenomen, briefing speelt ({gesprek.duur(GELUID):.0f}s)")
            if praten:
                await calls.record(wie, gesprek.opname_stream(MAP / "binnen.raw"))
                asyncio.ensure_future(oor.lees_bestand(MAP / "binnen.raw", opgehangen))
            await gesprek.wacht_op(opgehangen, gesprek.duur(GELUID) + 0.4)
            if praten and not opgehangen.is_set():
                await gesprek.voer_gesprek(calls, wie, cfg, spreek, klaar, opgehangen, oor, MAP)
            await asyncio.sleep(1)
            try:
                await calls.leave_call(wie)
            except Exception:
                pass  # al opgehangen
            break
        except Exception as fout:
            print(f"Niet gelukt: {type(fout).__name__}: {fout}")
            if gelukt:
                break  # het gesprek liep al: niet opnieuw bellen
            if poging == 1:
                await asyncio.sleep(120)
    # Altijd ook als bericht sturen, zodat je de briefing kan nalezen.
    if bericht is None:
        await client.send_message(cfg["bellen_naar"], MERK + ("" if gelukt else "Ik kon je niet bereiken. ") + tekst)
    elif bericht or not gelukt:
        # (geen MERK: dit telt niet als de ochtendbriefing)
        await client.send_message(cfg["bellen_naar"], "🤖 " + ("" if gelukt else "Ik kon je niet bereiken. ") + (bericht or tekst))
    await client.disconnect()


async def main():
    modus = sys.argv[1] if len(sys.argv) > 1 else "tekst"
    cfg = laad_config()

    if modus in ("verder", "melding"):
        # Gevraagd vanaf de pc of Telegram: meteen bellen, zonder goeiemorgen-briefing.
        extra = os.environ.get("JARVIS_TEKST") or " ".join(sys.argv[2:])
        tekst = await opener(cfg, modus, extra)
        print("\n" + tekst + "\n")
        stem_ok = await spreek(tekst)
        await bel(cfg, tekst, met_geluid=stem_ok, bericht=extra if modus == "melding" else "")
        return

    vandaag = datetime.now(TZ).date()
    items = afspraken_vandaag(cfg, vandaag)

    if modus in ("wacht", "online"):
        wanneer = beltijd(cfg, items, vandaag)
        if wanneer is None:
            print("Vandaag staat er 'Geen Jarvis' in de agenda: niet bellen.")
            return
        wachten = (wanneer - datetime.now(TZ)).total_seconds()
        print(f"Beltijd vandaag: {wanneer:%H:%M} (nog {int(wachten // 60)} minuten)")
        if wachten < -45 * 60:
            print("Die tijd is al lang voorbij: niet bellen.")
            return
        if modus == "online":
            if wachten > 70 * 60:
                print("Nog meer dan een uur: een volgende run belt.")
                return
            if await al_gebeld_vandaag(cfg):
                print("Vandaag al gebeld.")
                return
        await asyncio.sleep(max(0, wachten))
        items = afspraken_vandaag(cfg, vandaag)  # nog eens ophalen, misschien is er iets veranderd

    tekst = maak_briefing(cfg, items)
    extra = await briefing_extra(cfg)
    if extra:
        tekst = tekst.replace("Een fijne dag gewenst.", extra + " Een fijne dag gewenst.")
    print("\n" + tekst + "\n")
    gesproken = tekst + (" Heb je nog vragen? Zeg het maar." if cfg.get("vraag_url") else "")
    stem_ok = await spreek(gesproken)
    if modus in ("bel", "wacht", "online"):
        await bel(cfg, tekst, met_geluid=stem_ok)
    else:
        w = beltijd(cfg, items, vandaag)
        print(f"Beltijd vandaag: {'niet bellen' if w is None else f'{w:%H:%M}'}. Briefing staat in {GELUID.name}.")


if __name__ == "__main__":
    asyncio.run(main())
