"""Jarvis voor op de pc.

- Zeg "Hey Jarvis" (of druk Ctrl+Alt+J, of typ in het venster) en stel je vraag.
- Deelt zijn geheugen met de Jarvis die je belt en met de Telegram-chat.
- Kan dingen op je pc doen; in Instellingen zet je per actie aan of uit wat mag.
- Zeg "bel me even" en Jarvis belt je gsm om daar verder te praten.
- Belt je gsm als je pc in slaap valt, de batterij bijna leeg is, of de pc onbereikbaar wordt.
"""
import asyncio
import base64
import ctypes
import io
import json
import os
import platform
import queue
import re
import subprocess
import sys
import threading
import time
import traceback
import wave
import webbrowser
from datetime import datetime
from pathlib import Path

import httpx
import numpy as np

import extra

VERSIE = "1.0"
MAP = Path.home() / ".jarvis-pc"
MAP.mkdir(exist_ok=True)
INSTELLINGEN = MAP / "instellingen.json"
LOG = MAP / "log.txt"
BUNDEL = Path(getattr(sys, "_MEIPASS", Path(__file__).parent))
RATE = 16000
BLOK = 1280  # 80 ms, wat het wake-word-model wil
STEM = dict(voice="nl-BE-ArnaudNeural", rate="+18%", pitch="-14Hz")  # op de pc iets vlotter dan aan de telefoon

ACTIES = {
    "open_app": ("Programma's openen", True),
    "open_website": ("Websites openen", True),
    "zoek_web": ("Iets opzoeken op Google", True),
    "volume": ("Volume aanpassen", True),
    "media": ("Muziek bedienen (pauze, volgende)", True),
    "timer": ("Timers zetten", True),
    "screenshot": ("Schermafbeelding maken", True),
    "bel_telefoon": ("Je gsm bellen om verder te praten", True),
    "kijk_scherm": ("Meekijken op je scherm (stuurt een schermafbeelding naar het brein)", True),
    "speaker_zeg": ("Praten via je Google Nest-speakers", True),
    "speaker_stop": ("Je Google Nest-speakers stilzetten", True),
    "routine": ("Routines starten (bv. 'start de werkdag')", True),
    "teleprompter": ("Teleprompter tonen om te filmen", True),
    "dashboard": ("Dashboard met koersen en YouTube-cijfers tonen", True),
    "huis_scherm": ("Smart home-scherm tonen", True),
    "camera": ("Eén foto met je webcam maken als je het vraagt (gaat naar het AI-brein)", True),
    "handbediening": ("Bedienen met je handen via de webcam (blijft op je pc)", True),
    "video_samenvatten": ("YouTube-video's samenvatten", True),
    "trends": ("Populaire video's zoeken op YouTube", True),
    "haters": ("Reacties onder je YouTube-video's lezen (haters)", True),
    "hud": ("Lijstjes, recepten, quizzen, workouts, kaarten en hologrammen op je scherm", True),
    "sfeerlicht": ("Je lamp laten meekleuren met je scherm of tv", True),
    "deurbel": ("Je deurbel bekijken", True),
    "stuur_bestand": ("Bestanden van deze pc naar je eigen Telegram sturen", True),
    "bestel_pagina": ("Bestelpagina openen (jij klikt zelf op kopen)", True),
    "sluit_app": ("Programma's sluiten", True),
    "zoek_bestand": ("Bestanden zoeken", True),
    "maak_map": ("Mappen maken", True),
    "vergrendel": ("Pc vergrendelen", True),
    "typ_tekst": ("Tekst voor je typen", False),
    "slaapstand": ("Pc in slaapstand zetten", False),
    "afsluiten": ("Pc afsluiten", False),
}
STANDAARD = {
    "koppelcode": "",
    "pc_naam": platform.node() or "pc",
    "acties": {k: v[1] for k, v in ACTIES.items()},
    "wakeword": True,
    "wake_gevoeligheid": 0.5,
    "sneltoets": "ctrl+alt+j",
    "spreken": True,
    "verder_luisteren": True,
    "bel_bij_slaap": True,
    "bel_bij_batterij": True,
    "waakhond": True,
    "nachtrust": True,
    "opstarten_met_windows": True,
    "op_afstand": True,
    "aanspreking": "sir",
    "begroeten": True,          # begroeting als de pc opstart (1x per dag)
    "meldingen_hardop": True,   # nieuwe mail, afspraken, opvolgen: hardop zeggen
    "stop_luisteren": True,     # terwijl hij praat luisteren of je "stop" zegt
    "markt": "NVDA, AAPL, TSLA, ^GSPC, BTC, ETH",
    "youtube_meldingen": True,  # zeggen als er een nieuwe video staat of een video 1K, 10K... views haalt
    "wakker_houden": True,      # laptop niet in slaapstand en scherm aan zolang Jarvis open is
    "youtube_kanaal": "",       # bv. @mijnkanaal
    "youtube_sleutel": "",      # gratis YouTube Data API-sleutel (voor abonnees en reacties)
    "tv_naam": "",              # welke tv volgt het licht (leeg = elke tv die speelt)
    "bel_beweging": False,      # ook iets zeggen bij beweging (niet alleen bij aanbellen)
    "routines": "werkdag: outlook, https://calendar.google.com, https://mail.google.com, spotify\n"
                "gamen: steam, discord\n"
                "school: https://smartschool.be, word",
}


def lees_routines(tekst: str) -> dict:
    """'werkdag: outlook, https://..., spotify' (één routine per regel) -> {'werkdag': [...]}"""
    uit = {}
    for regel in str(tekst or "").splitlines():
        if ":" in regel:
            naam, rest = regel.split(":", 1)
            if naam.strip().lower().startswith("http"):
                continue
            stappen = [x.strip() for x in rest.split(",") if x.strip()]
            if naam.strip() and stappen:
                uit[naam.strip().lower()] = stappen
    return uit


LOGBOEK = MAP / "logboek.jsonl"


def logboek(soort: str, tekst: str):
    """Alles wat Jarvis op deze pc doet, voor in het logboek."""
    try:
        with open(LOGBOEK, "a", encoding="utf-8") as f:
            f.write(json.dumps({"t": time.time(), "soort": soort, "tekst": tekst}, ensure_ascii=False) + "\n")
        if LOGBOEK.stat().st_size > 500_000:
            regels = LOGBOEK.read_text(encoding="utf-8").splitlines()[-500:]
            LOGBOEK.write_text("\n".join(regels) + "\n", encoding="utf-8")
    except Exception:
        pass


def log(*a):
    regel = f"[{datetime.now():%H:%M:%S}] " + " ".join(str(x) for x in a)
    print(regel)
    try:
        with open(LOG, "a", encoding="utf-8") as f:
            f.write(regel + "\n")
        if LOG.stat().st_size > 2_000_000:
            LOG.write_text("", encoding="utf-8")
    except Exception:
        pass


class Instellingen(dict):
    def __init__(self):
        super().__init__(json.loads(json.dumps(STANDAARD)))
        if INSTELLINGEN.exists():
            try:
                oud = json.loads(INSTELLINGEN.read_text(encoding="utf-8"))
                acties = {**self["acties"], **oud.pop("acties", {})}
                self.update(oud)
                self["acties"] = acties
            except Exception as e:
                log("instellingen kapot, standaard genomen:", e)

    def bewaar(self):
        INSTELLINGEN.write_text(json.dumps(self, indent=2, ensure_ascii=False), encoding="utf-8")

    def koppeling(self):
        code = self.get("koppelcode", "").strip()
        if not code.startswith("JARVIS-"):
            return None
        try:
            d = json.loads(base64.urlsafe_b64decode(code[7:] + "==").decode())
            return d["u"].rstrip("/"), d["s"]
        except Exception:
            return None


# ---------------------------------------------------------------- brein (Cloudflare)
class Brein:
    def __init__(self, inst: Instellingen):
        self.inst = inst

    def _post(self, pad, body, timeout=45):
        k = self.inst.koppeling()
        if not k:
            raise RuntimeError("Nog niet gekoppeld: vul je koppelcode in bij Instellingen.")
        r = httpx.post(k[0] + pad, headers={"X-Jarvis-Secret": k[1]}, json=body, timeout=timeout)
        r.raise_for_status()
        return r.json()

    speakers_namen = staticmethod(lambda: [])

    def vraag(self, tekst=None, pcm=None):
        body = {"toegestaan": [a for a, aan in self.inst["acties"].items() if aan], "pc": self.inst["pc_naam"],
                "routines": list(lees_routines(self.inst["routines"])), "speakers": self.speakers_namen()}
        if pcm is not None:
            body["audio"] = naar_wav(pcm)
        else:
            body["vraag"] = tekst
        return self._post("/pc", body)

    def hoor(self, wav_b64, gezegd):
        return self._post("/hoor", {"audio": wav_b64, "gezegd": gezegd}, timeout=10)

    def begroeting(self):
        return self._post("/begroeting", {}, timeout=20)

    def status(self, staat, tekst="", bel=False):
        try:
            return self._post("/status", {
                "pc": self.inst["pc_naam"], "staat": staat, "tekst": tekst, "bel": bel,
                "waakhond": bool(self.inst["waakhond"]), "nachtrust": bool(self.inst["nachtrust"]),
                "aanspreking": self.inst["aanspreking"],
            }, timeout=8)
        except Exception as e:
            log("status mislukt:", e)

    def bel(self, modus="verder", tekst=""):
        return self._post("/bel", {"modus": modus, "tekst": tekst}, timeout=20)


def naar_wav(pcm: np.ndarray) -> str:
    b = io.BytesIO()
    with wave.open(b, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(RATE)
        w.writeframes(pcm.astype(np.int16).tobytes())
    return base64.b64encode(b.getvalue()).decode()


# ---------------------------------------------------------------- stem
class Mond:
    """Spreekt zinnen uit met dezelfde diepe stem als aan de telefoon."""

    def __init__(self):
        self.bezig = threading.Event()
        self._stop = threading.Event()
        self.lock = threading.Lock()
        self.op_niveau = lambda x: None
        self.huidig = ""

    @staticmethod
    def _maak(zin: str) -> bytes:
        import edge_tts

        async def go():
            buf = bytearray()
            async for stuk in edge_tts.Communicate(zin, **STEM).stream():
                if stuk["type"] == "audio":
                    buf += stuk["data"]
            return bytes(buf)

        return asyncio.run(go())

    def zeg(self, tekst: str):
        import miniaudio
        import sounddevice as sd

        zinnen = [z.strip() for z in re.split(r"(?<=[.!?])\s+", tekst) if z.strip()] or [tekst]
        with self.lock:
            self.huidig = tekst
            self.bezig.set()
            self._stop.clear()
            try:
                # Alle zinnen tegelijk laten maken, de eerste afspelen zodra die klaar is.
                resultaten = [None] * len(zinnen)
                klaar = [threading.Event() for _ in zinnen]

                def maak(i):
                    try:
                        resultaten[i] = self._maak(zinnen[i])
                    except Exception as e:
                        log("stem mislukt:", e)
                    klaar[i].set()

                for i in range(len(zinnen)):
                    threading.Thread(target=maak, args=(i,), daemon=True).start()
                for i in range(len(zinnen)):
                    klaar[i].wait(30)
                    if self._stop.is_set():
                        break
                    if not resultaten[i]:
                        continue
                    try:
                        sr = int(sd.query_devices(kind="output")["default_samplerate"]) or 48000
                    except Exception:
                        sr = 48000
                    d = miniaudio.decode(resultaten[i], output_format=miniaudio.SampleFormat.SIGNED16,
                                         nchannels=1, sample_rate=sr)
                    data = np.frombuffer(d.samples, dtype=np.int16)
                    sd.play(data, sr)
                    eind = time.time() + len(data) / sr + 0.2
                    begin = time.time()
                    while time.time() < eind and not self._stop.is_set():
                        i = int((time.time() - begin) * sr)
                        stuk = data[i:i + sr // 20]
                        if len(stuk):
                            self.op_niveau(min(1.0, float(np.abs(stuk).mean()) / 4000))
                        time.sleep(0.06)
                    sd.stop()
            finally:
                time.sleep(0.25)  # galm uit laten sterven voor we weer luisteren
                self.bezig.clear()

    def stil(self):
        self._stop.set()


def piep(hoog=True):
    try:
        import sounddevice as sd
        t = np.linspace(0, 0.12, int(24000 * 0.12), False)
        f = 880 if hoog else 520
        toon = (np.sin(2 * np.pi * f * t) * 0.25 * np.hanning(len(t)) * 32767).astype(np.int16)
        sd.play(toon, 24000)
    except Exception:
        pass


# ---------------------------------------------------------------- oor
class Oor(threading.Thread):
    """Luistert naar de microfoon: eerst naar "Hey Jarvis", daarna naar je vraag."""

    def __init__(self, app):
        super().__init__(daemon=True)
        self.app = app
        self.q = queue.Queue()
        self.stopbuf = []          # geluid terwijl Jarvis praat (om "stop" te horen)
        self.stop_bezig = threading.Event()
        self.model = None
        self.opnemen = threading.Event()
        self.ruis = 300.0
        self.fout = None

    def laad_model(self):
        from openwakeword.model import Model
        d = BUNDEL / "modellen"
        if not d.exists():
            import openwakeword
            d = Path(openwakeword.__file__).parent / "resources" / "models"
        self.model = Model(
            wakeword_models=[str(d / "hey_jarvis_v0.1.onnx")], inference_framework="onnx",
            melspec_model_path=str(d / "melspectrogram.onnx"), embedding_model_path=str(d / "embedding_model.onnx"),
        )

    def run(self):
        import sounddevice as sd
        try:
            self.laad_model()
        except Exception as e:
            log("wake word laden mislukt:", e)
        while True:
            try:
                with sd.InputStream(samplerate=RATE, channels=1, dtype="int16", blocksize=BLOK,
                                    callback=lambda d, *_: self.q.put(d[:, 0].copy())):
                    self.fout = None
                    self.app.zet_status("klaar")
                    self._lus()
            except Exception as e:
                self.fout = str(e)
                log("microfoon:", e)
                self.app.ui(lambda: self.app.zet_status("Geen microfoon gevonden."))
                time.sleep(5)

    def _lus(self):
        while True:
            blok = self.q.get()
            if self.app.mond.bezig.is_set() and self.model and self.app.inst["wakeword"]:
                # Onderbreken: "Hey Jarvis" terwijl hij praat (strengere drempel, zijn eigen stem mag hem niet wekken)
                voorspelling = self.model.predict(blok)
                score = max(voorspelling.values()) if voorspelling else 0
                if score >= max(0.75, float(self.app.inst["wake_gevoeligheid"]) + 0.2):
                    log(f"onderbroken ({score:.2f})")
                    logboek("stem", "Onderbroken met Hey Jarvis")
                    self.app.mond.stil()
                    self.model.reset()
                    while self.app.mond.bezig.is_set():
                        time.sleep(0.05)
                    piep(True)
                    self._leeg()
                    self._neem_op(eerste=None, wacht=6)
                    continue
                self._hoor_stop(blok)
                continue
            self.stopbuf = []
            if self.app.mond.bezig.is_set() or self.app.denkt.is_set():
                if self.model:
                    self.model.reset()
                continue
            if self.opnemen.is_set():
                self.opnemen.clear()
                self._neem_op(eerste=None, wacht=6)
                continue
            energie = float(np.abs(blok).mean())
            if self.model and self.app.inst["wakeword"]:
                voorspelling = self.model.predict(blok)
                score = max(voorspelling.values()) if voorspelling else 0
                if score >= float(self.app.inst["wake_gevoeligheid"]):
                    log(f"Hey Jarvis gehoord ({score:.2f})")
                    self.model.reset()
                    piep(True)
                    self._leeg()
                    self._neem_op(eerste=None, wacht=6)
                    continue
            if energie < self.ruis * 2:
                self.ruis = self.ruis * 0.98 + energie * 0.02

    def _hoor_stop(self, blok):
        """Terwijl Jarvis praat: stukjes van ~1,6 s naar het brein sturen. Hoort het "stop", "hou op"... dan zwijgt hij."""
        if not self.app.inst.get("stop_luisteren", True):
            return
        self.stopbuf.append(blok)
        if len(self.stopbuf) * BLOK / RATE < 1.6:
            return
        stuk, self.stopbuf = np.concatenate(self.stopbuf), self.stopbuf[-4:]  # beetje overlap
        if self.stop_bezig.is_set() or float(np.abs(stuk).mean()) < self.ruis * 2.5:
            return
        self.stop_bezig.set()

        def check():
            try:
                r = self.app.brein.hoor(naar_wav(stuk), self.app.mond.huidig)
                if r.get("stop") and self.app.mond.bezig.is_set():
                    log("stop gehoord:", r.get("tekst"))
                    logboek("stem", f"Gestopt: \"{r.get('tekst', '').strip()}\"")
                    self.app.mond.stil()
                    self.app.chat("Jarvis", "⏹ Oké, ik stop.")
                    self.app.zet_status("klaar")
            except Exception as e:
                log("stop-check:", e)
            finally:
                self.stop_bezig.clear()

        threading.Thread(target=check, daemon=True).start()

    def _leeg(self):
        while not self.q.empty():
            self.q.get_nowait()

    def _neem_op(self, eerste, wacht):
        """Neem op tot je stil valt. wacht = seconden om te beginnen praten."""
        self.app.ui(lambda: self.app.zet_status("Ik luister..."))
        drempel = max(450.0, self.ruis * 3)
        stukken, gesproken, stil, begin = [], 0.0, 0.0, time.time()
        while True:
            try:
                blok = self.q.get(timeout=1)
            except queue.Empty:
                continue
            stukken.append(blok)
            self.app.niveau(min(1.0, float(np.abs(blok).mean()) / (drempel * 4)))
            luid = float(np.abs(blok).mean()) > drempel
            if luid:
                gesproken += 0.08
                stil = 0.0
            else:
                stil += 0.08
            if gesproken < 0.3:
                if time.time() - begin > wacht:
                    self.app.ui(lambda: self.app.zet_status("Klaar. Zeg \"Hey Jarvis\"."))
                    return
                stukken = stukken[-6:]  # een halve seconde aanloop bewaren
                continue
            if stil > 0.8 or len(stukken) * 0.08 > 15:
                break
        piep(False)
        self.app.vraag(pcm=np.concatenate(stukken))

    def luister_nu(self):
        self._leeg()
        self.opnemen.set()


# ---------------------------------------------------------------- handen (acties op de pc)
APPS = {
    "rekenmachine": "calc", "calculator": "calc", "kladblok": "notepad", "notepad": "notepad",
    "verkenner": "explorer", "bestanden": "explorer", "explorer": "explorer", "paint": "mspaint",
    "instellingen": "ms-settings:", "taakbeheer": "taskmgr", "opdrachtprompt": "cmd", "terminal": "wt",
    "edge": "msedge", "spotify": "spotify:", "word": "winword", "excel": "excel", "powerpoint": "powerpnt",
    "klok": "ms-clock:", "camera": "microsoft.windows.camera:", "store": "ms-windows-store:",
}
SITES = {
    "youtube": "https://youtube.com", "netflix": "https://netflix.com", "gmail": "https://mail.google.com",
    "google": "https://google.com", "instagram": "https://instagram.com", "tiktok": "https://tiktok.com",
    "whatsapp": "https://web.whatsapp.com", "chatgpt": "https://chatgpt.com", "smartschool": "https://smartschool.be",
}


def snelkoppelingen():
    mappen = [Path(os.environ.get("APPDATA", "")) / "Microsoft/Windows/Start Menu/Programs",
              Path(os.environ.get("PROGRAMDATA", "C:/ProgramData")) / "Microsoft/Windows/Start Menu/Programs",
              Path.home() / "Desktop", Path(os.environ.get("PUBLIC", "C:/Users/Public")) / "Desktop"]
    uit = {}
    for m in mappen:
        if m.exists():
            for p in m.rglob("*.lnk"):
                uit.setdefault(p.stem.lower(), p)
    return uit


class Handen:
    def __init__(self, app):
        self.app = app
        self.timers = []

    def doe(self, actie: dict):
        t, a = actie.get("type"), actie.get("args") or {}
        if not self.app.inst["acties"].get(t):
            log("actie geweigerd (uitgezet):", t)
            return
        log("actie:", t, a)
        logboek("actie", (f"{ACTIES.get(t, (t,))[0]}" + (f": {', '.join(str(v) for v in a.values() if v)}" if a else ""))[:140])
        try:
            getattr(self, t)(**a)
        except Exception as e:
            log("actie mislukt:", t, e)
            self.app.ui(lambda: self.app.chat("Jarvis", f"(Dat lukte niet: {e})"))

    def open_app(self, naam="", **_):
        n = str(naam).lower().strip()
        if n in SITES:
            return webbrowser.open(SITES[n])
        if n in APPS:
            return os.startfile(APPS[n])
        links = snelkoppelingen()
        treffer = links.get(n) or next((p for k, p in links.items() if n in k), None) \
            or next((p for k, p in links.items() if k.split()[0] in n), None)
        if treffer:
            return os.startfile(str(treffer))
        try:
            return os.startfile(n)
        except OSError:
            raise RuntimeError(f"ik vind geen programma '{naam}'")

    def open_website(self, url="", **_):
        if not str(url).startswith("http"):
            url = "https://" + str(url)
        webbrowser.open(url)

    def zoek_web(self, zoekterm="", **_):
        from urllib.parse import quote_plus
        webbrowser.open("https://www.google.com/search?q=" + quote_plus(str(zoekterm)))

    def volume(self, niveau=None, stap=None, **_):
        from pycaw.pycaw import AudioUtilities
        ev = AudioUtilities.GetSpeakers().EndpointVolume
        if niveau is not None:
            ev.SetMute(0, None)
            ev.SetMasterVolumeLevelScalar(max(0, min(100, float(niveau))) / 100, None)
        elif stap == "stil":
            ev.SetMute(1, None)
        else:
            nu = ev.GetMasterVolumeLevelScalar()
            ev.SetMute(0, None)
            ev.SetMasterVolumeLevelScalar(max(0.0, min(1.0, nu + (0.15 if stap != "lager" else -0.15))), None)

    def media(self, knop="play_pause", **_):
        toets = {"play_pause": 0xB3, "volgende": 0xB0, "vorige": 0xB1}.get(knop, 0xB3)
        ctypes.windll.user32.keybd_event(toets, 0, 0, 0)
        ctypes.windll.user32.keybd_event(toets, 0, 2, 0)

    def timer(self, minuten=1, label="", **_):
        sec = max(1, float(minuten) * 60)
        tekst = f"Je timer{(' voor ' + label) if label else ''} is afgelopen."

        def af():
            log("timer af:", label)
            self.app.ui(lambda: self.app.chat("Jarvis", "⏰ " + tekst))
            for _ in range(3):
                piep(True)
                time.sleep(0.3)
            self.app.mond.zeg(tekst)

        tm = threading.Timer(sec, af)
        tm.daemon = True
        tm.start()
        self.timers.append(tm)
        self.app.js(f"jarvis.timer({sec}, {json.dumps(str(label))})")

    def noodstop(self):
        """Alles stoppen: praten, luisteren, lopende timers."""
        self.app.js("jarvis.timer(0)")
        self.app.js("jarvis.stilte()")
        self.app.mond.stil()
        for tm in self.timers:
            tm.cancel()
        self.timers.clear()
        self.app.js("jarvis.prompter({doe: 'pauze'})")
        logboek("stop", "Noodstop: alles gestopt")
        log("noodstop")

    def routine(self, naam="", **_):
        r = lees_routines(self.app.inst["routines"])
        stappen = r.get(str(naam).lower().strip())
        if not stappen:
            raise RuntimeError(f"ik ken geen routine '{naam}'")
        for stap in stappen:
            try:
                if stap.startswith("http") or "." in stap and " " not in stap and not stap.endswith(".exe"):
                    self.open_website(stap)
                else:
                    self.open_app(stap)
            except Exception as e:
                log("routine-stap mislukt:", stap, e)
            time.sleep(0.6)

    def teleprompter(self, doe="start", titel="", tekst="", **_):
        self.app.js(f"jarvis.prompter({json.dumps({'doe': doe, 'titel': titel, 'tekst': tekst})})")
        if doe == "start":
            self.app.toon()

    def dashboard(self, wat="alles", **_):
        self.app.toon()
        self.app.js(f"jarvis.dashboard({json.dumps(wat)})")

    def haters(self, **_):
        r = self.app.dashboard.reacties()
        if r.get("fout"):
            self.app.chat("Jarvis", r["fout"])
            if self.app.inst["spreken"]:
                self.app.mond.zeg(r["fout"])
            return
        try:
            uit = self.app.brein._post("/haters", {"reacties": r["reacties"][:60]}, timeout=60)
        except Exception as e:
            self.app.chat("Jarvis", f"De reacties kon ik niet beoordelen: {e}")
            return
        self.app.toon()
        self.app.js(f"jarvis.haters({json.dumps(uit)})")
        if uit.get("samenvatting"):
            self.app.chat("Jarvis", uit["samenvatting"])
            if self.app.inst["spreken"]:
                self.app.mond.zeg(uit["samenvatting"])

    # -- fase 7: camera, handen, huis, video's
    def huis_scherm(self, **_):
        self.app.toon()
        self.app.js("jarvis.huis()")

    def handbediening(self, aan=True, **_):
        self.app.toon()
        self.app.js(f"jarvis.handen({json.dumps(bool(aan))})")

    def camera(self, doe="kijk", vraag="", **_):
        self.app.toon()
        self.app.js(f"jarvis.foto({json.dumps(doe)}, {json.dumps(vraag)})")

    def _vertel(self, tekst):
        self.app.chat("Jarvis", tekst)
        if self.app.inst["spreken"]:
            self.app.zet_status("spreekt")
            self.app.mond.zeg(tekst)
        self.app.zet_status("klaar")

    def foto_klaar(self, beeld, doe, vraag):
        self.app.zet_status("denkt")
        try:
            r = self.app.brein._post("/camera", {"beeld": beeld, "doe": doe, "vraag": vraag}, timeout=90)
            self._vertel(r.get("antwoord") or "Ik kan het niet goed zien.")
        except Exception as e:
            log("camera:", e)
            self._vertel("Ik kon de foto niet bekijken. Probeer het zo nog eens.")

    def video_samenvatten(self, url="", **_):
        if not url:  # niets gezegd? dan de link die je net gekopieerd hebt
            try:
                import win32clipboard
                win32clipboard.OpenClipboard()
                try:
                    url = str(win32clipboard.GetClipboardData(win32clipboard.CF_UNICODETEXT))
                finally:
                    win32clipboard.CloseClipboard()
            except Exception:
                url = ""
        vid = video_id(url)
        if not vid:
            return self._vertel("Kopieer eerst de link van de YouTube-video en vraag het dan opnieuw.")
        self.app.zet_status("denkt")
        try:
            tekst = ondertitels(vid)
        except Exception as e:
            log("ondertitels:", type(e).__name__, str(e)[:200])
            return self._vertel("Van deze video kan ik geen ondertitels lezen, dus samenvatten lukt niet.")
        titel = "YouTube-video"
        try:
            titel = httpx.get("https://www.youtube.com/oembed", params={"url": f"https://www.youtube.com/watch?v={vid}", "format": "json"}, timeout=10).json()["title"]
        except Exception as e:
            log("titel:", e)
        try:
            r = self.app.brein._post("/samenvat", {"titel": titel, "tekst": tekst}, timeout=90)
        except Exception as e:
            log("samenvat:", e)
            return self._vertel("Samenvatten lukte niet. Probeer het zo nog eens.")
        if not r.get("tekst"):
            return self._vertel(r.get("antwoord") or "Samenvatten lukte niet.")
        self.app.toon_studio({"titel": "Samenvatting: " + titel, "tekst": r["tekst"], "soort": "samenvatting", "t": int(time.time() * 1000)})
        self._vertel(r.get("kort") or "De samenvatting staat op je scherm.")

    def trends(self, onderwerp="", **_):
        self.app.zet_status("denkt")
        d = self.app.dashboard.trends(onderwerp)
        if d.get("fout"):
            return self._vertel(d["fout"])
        try:
            r = self.app.brein._post("/trends", d, timeout=90)
        except Exception as e:
            log("trends:", e)
            return self._vertel("Trends zoeken lukte niet. Probeer het zo nog eens.")
        if r.get("tekst"):
            self.app.toon_studio({k: r[k] for k in ("titel", "tekst", "soort", "t")})
        self._vertel(r.get("kort") or r.get("antwoord") or "Ik vond niets.")

    def hud(self, doe="", **data):
        if doe != "uit":
            self.app.toon()
        self.app.js(f"jarvis.hud({json.dumps(doe)}, {json.dumps(data)})")

    def sfeerlicht(self, bron="scherm", **_):
        if bron == "uit":
            self.app.sfeer.stop()
        elif bron in ("scherm", "tv", "camera"):
            if bron == "camera" and not self.app.inst["acties"].get("camera"):
                raise RuntimeError("de webcam staat uit bij Instellingen")
            self.app.sfeer.start(bron)
        self.app.js(f"jarvis.sfeer({json.dumps(self.app.sfeer.bron)})")

    def deurbel(self, **_):
        if not self.app.bel.gekoppeld:
            self.app.toon()
            self.app.js('jarvis.hud("bel", {})')
            return self._vertel("Je deurbel is nog niet gekoppeld. Log hier één keer in met je eufy-account.")
        self.app.zet_status("denkt")
        foto, live = self.app.bel.foto(vers=True)
        if not foto:
            return self._vertel("Ik krijg nu geen beeld van de deurbel. Probeer het zo nog eens.")
        self.app.toon()
        self.app.js(f"jarvis.hud('deur', {json.dumps({'foto': foto, 'naam': 'Voordeur', 'oud': not live})})")
        self.foto_klaar(foto, "kijk", ("Dit is het beeld van mijn deurbel." if live else "Dit is de LAATSTE BEWAARDE foto van mijn deurbel, niet live. Zeg dat erbij.") + " Staat er iemand of ligt er een pakje? Beschrijf kort wat je ziet, zonder te raden wie het is.")

    GEHEIM = re.compile(r"(\.env|\.pem|\.key|\.kdbx|\.session|config\.json|sessie\.txt|koppelcode|wachtwoord|password|id_rsa)", re.I)

    def stuur_bestand(self, naam="", **_):
        """Zoekt het bestand en stuurt het naar je eigen Telegram (nooit naar iemand anders)."""
        from urllib.parse import quote
        n = re.sub(r"\s+", " ", str(naam).lower()).strip()
        if len(n) < 2:
            raise RuntimeError("welk bestand bedoel je?")
        gevonden = []
        for m in ("Desktop", "Documents", "Downloads", "Pictures", "Videos", "OneDrive"):
            for basis, mappen, namen in os.walk(Path.home() / m):
                mappen[:] = [d for d in mappen if not d.startswith((".", "$")) and d not in ("node_modules", "__pycache__")]
                gevonden += [Path(basis) / f for f in namen if n in f.lower() and not self.GEHEIM.search(f)]
        if not gevonden:
            return self._vertel(f"Ik vind geen bestand met de naam {naam}.")
        # precies dezelfde naam gaat voor, anders het nieuwste
        p = max(gevonden, key=lambda x: (x.stem.lower() == n or x.name.lower() == n, x.stat().st_mtime))
        if p.stat().st_size > 49_000_000:
            return self._vertel(f"{p.name} is te groot voor Telegram. Het maximum is 49 megabyte.")
        k = self.app.inst.koppeling()
        r = httpx.post(k[0] + "/bestand", headers={"X-Jarvis-Secret": k[1], "X-Naam": quote(p.name)}, content=p.read_bytes(), timeout=120).json()
        self._vertel(f"{p.name} staat in je Telegram." if r.get("ok") else f"Versturen lukte niet: {r.get('fout')}")

    def bestel_pagina(self, url="", **_):
        if url.startswith("https://"):
            webbrowser.open(url)

    def sluit_app(self, naam="", **_):
        import psutil
        n = str(naam).lower().replace(" ", "")
        bescherm = {"explorer.exe", "jarvispc.exe", "python.exe", "pythonw.exe", "svchost.exe", "csrss.exe",
                    "winlogon.exe", "dwm.exe", "system", "lsass.exe", "services.exe"}
        namen = {p.info["name"] for p in psutil.process_iter(["name"]) if p.info["name"]}
        doel = [x for x in namen if n in x.lower().replace(" ", "") and x.lower() not in bescherm]
        if not doel:
            raise RuntimeError(f"'{naam}' draait niet")
        for x in doel:  # netjes vragen om te sluiten (geen /F), zodat je werk kan bewaren
            subprocess.run(["taskkill", "/IM", x], capture_output=True, creationflags=0x08000000)

    def zoek_bestand(self, naam="", **_):
        n = str(naam).lower()
        mappen = [Path.home() / m for m in ("Desktop", "Documents", "Downloads", "Pictures", "OneDrive")]
        gevonden = []
        for m in mappen:
            if not m.exists():
                continue
            for p in m.rglob("*"):
                if n in p.name.lower():
                    gevonden.append(p)
                    if len(gevonden) > 30:
                        break
        if not gevonden:
            raise RuntimeError(f"geen bestand gevonden met '{naam}'")
        nieuwste = max(gevonden, key=lambda p: p.stat().st_mtime)
        subprocess.run(["explorer", "/select,", str(nieuwste)])
        self.app.chat("Jarvis", f"Gevonden: {nieuwste.name}" + (f" (en nog {len(gevonden) - 1} andere)" if len(gevonden) > 1 else ""))

    def maak_map(self, naam="", waar="bureaublad", **_):
        basis = {"bureaublad": "Desktop", "desktop": "Desktop", "documenten": "Documents", "documents": "Documents",
                 "downloads": "Downloads"}.get(str(waar).lower().strip(), "Desktop")
        veilig = re.sub(r'[<>:"/\\|?*]', "", str(naam)).strip() or "Nieuwe map"
        pad = Path.home() / basis / veilig
        pad.mkdir(parents=True, exist_ok=True)
        os.startfile(str(pad))

    def vergrendel(self, **_):
        ctypes.windll.user32.LockWorkStation()

    def slaapstand(self, **_):
        threading.Timer(4, lambda: subprocess.run(["rundll32.exe", "powrprof.dll,SetSuspendState", "0,1,0"])).start()

    def afsluiten(self, **_):
        subprocess.run(["shutdown", "/s", "/t", "30", "/c", "Jarvis sluit de pc af. Annuleren: shutdown /a"])

    def screenshot(self, **_):
        from PIL import ImageGrab
        map_ = Path.home() / "Pictures" / "Jarvis"
        map_.mkdir(parents=True, exist_ok=True)
        pad = map_ / f"screenshot {datetime.now():%Y-%m-%d %H.%M.%S}.png"
        ImageGrab.grab(all_screens=True).save(pad)
        log("screenshot:", pad)

    def kijk_scherm(self, vraag="Wat staat er op mijn scherm?", **_):
        import base64
        import io
        from PIL import ImageGrab
        self.app.zet_status("denkt")
        beeld = ImageGrab.grab()  # hoofdscherm
        beeld.thumbnail((1600, 1600))
        buf = io.BytesIO()
        beeld.convert("RGB").save(buf, "JPEG", quality=72)
        r = self.app.brein._post("/scherm", {"vraag": vraag, "beeld": base64.b64encode(buf.getvalue()).decode()}, timeout=90)
        antwoord = r.get("antwoord") or "Ik kan je scherm niet goed lezen."
        self.app.chat("Jarvis", "🖥 " + antwoord)
        if self.app.inst["spreken"]:
            self.app.zet_status("spreekt")
            self.app.mond.zeg(antwoord)
        self.app.zet_status("klaar")

    def speaker_zeg(self, tekst="", waar="", **_):
        self.app.speakers.zeg(str(tekst), str(waar))

    def speaker_stop(self, waar="", **_):
        self.app.speakers.stop(str(waar))

    def typ_tekst(self, tekst="", **_):
        import keyboard
        time.sleep(0.5)
        keyboard.write(str(tekst), delay=0.01)

    def bel_telefoon(self, **_):
        r = self.app.brein.bel("verder")
        if not r.get("ok"):
            raise RuntimeError(r.get("fout", "bellen lukt niet"))


# ---------------------------------------------------------------- wachter (slaap, batterij, waakhond)
class Wachter(threading.Thread):
    def __init__(self, app):
        super().__init__(daemon=True)
        self.app = app
        self.batterij_gemeld = False

    def nacht(self):
        return self.app.inst["nachtrust"] and (datetime.now().hour >= 23 or datetime.now().hour < 7)

    def run(self):
        threading.Thread(target=self._stroom_venster, daemon=True).start()
        while True:
            self.app.brein.status("actief")
            self._batterij()
            time.sleep(120)

    def _batterij(self):
        try:
            import psutil
            b = psutil.sensors_battery()
        except Exception:
            return
        if not b:
            return
        if b.power_plugged or b.percent > 15:
            self.batterij_gemeld = b.percent < 20 and not b.power_plugged and self.batterij_gemeld
            return
        if self.app.inst["bel_bij_batterij"] and not self.batterij_gemeld and not self.nacht():
            self.batterij_gemeld = True
            log("batterij bijna leeg:", b.percent)
            self.app.brein.status("actief", f"De batterij van je pc {self.app.inst['pc_naam']} is bijna leeg: nog {int(b.percent)} procent. Steek de lader erin.", bel=True)

    def _stroom_venster(self):
        """Onzichtbaar venster dat van Windows hoort wanneer de pc gaat slapen of afsluiten."""
        import win32api
        import win32con
        import win32gui

        def wndproc(hwnd, msg, wparam, lparam):
            if msg == win32con.WM_POWERBROADCAST:
                if wparam == win32con.PBT_APMSUSPEND:
                    log("pc gaat slapen")
                    bel = bool(self.app.inst["bel_bij_slaap"]) and not self.nacht()
                    self.app.brein.status("slaap", f"Je pc {self.app.inst['pc_naam']} is net in slaapmodus gegaan.", bel=bel)
                elif wparam in (win32con.PBT_APMRESUMEAUTOMATIC, win32con.PBT_APMRESUMESUSPEND):
                    log("pc is wakker")
                    threading.Thread(target=lambda: (time.sleep(8), self.app.brein.status("actief")), daemon=True).start()
                return True
            if msg == win32con.WM_QUERYENDSESSION:
                log("pc sluit af")
                self.app.brein.status("uit")
                return True
            return win32gui.DefWindowProc(hwnd, msg, wparam, lparam)

        wc = win32gui.WNDCLASS()
        wc.lpfnWndProc = wndproc
        wc.lpszClassName = "JarvisStroom"
        wc.hInstance = win32api.GetModuleHandle(None)
        win32gui.RegisterClass(wc)
        win32gui.CreateWindow(wc.lpszClassName, "Jarvis", 0, 0, 0, 0, 0, 0, 0, wc.hInstance, None)
        win32gui.PumpMessages()


# ---------------------------------------------------------------- afstandsbediening (vanaf je gsm)
class Verbinding(threading.Thread):
    """Houdt een live verbinding open met het brein, zodat je deze pc vanaf je gsm kan besturen."""

    def __init__(self, app):
        super().__init__(daemon=True)
        self.app = app
        self.ws = None
        self.verbonden = False

    def hallo(self):
        """Vertel het brein wat het op deze pc mag (opnieuw sturen na elke wijziging in de instellingen)."""
        try:
            if self.ws:
                self.ws.send(json.dumps({
                    "type": "hallo", "op_afstand": bool(self.app.inst["op_afstand"]),
                    "routines": list(lees_routines(self.app.inst["routines"])), "speakers": self.app.speakers.namen(),
                    "toegestaan": [a for a, aan in self.app.inst["acties"].items() if aan],
                }))
        except Exception as e:
            log("hallo:", e)

    def run(self):
        from urllib.parse import quote
        from websockets.sync.client import connect
        wacht = 3
        while True:
            k = self.app.inst.koppeling()
            if not k:
                time.sleep(10)
                continue
            url = k[0].replace("https://", "wss://").replace("http://", "ws://") + "/verbind?pc=" + quote(self.app.inst["pc_naam"])
            try:
                with connect(url, additional_headers={"X-Jarvis-Secret": k[1]}, open_timeout=15,
                             ping_interval=None) as ws:
                    self.ws, self.verbonden, wacht = ws, True, 3
                    log("verbonden met het brein (afstandsbediening)")
                    self.app.systeem()
                    self.hallo()
                    laatste_ping = time.time()
                    while True:
                        try:
                            bericht = ws.recv(timeout=30)
                        except TimeoutError:
                            ws.send("ping")  # wakker houden, kost bijna niets
                            laatste_ping = time.time()
                            continue
                        if bericht == "pong":
                            continue
                        self._verwerk(json.loads(bericht))
                        if time.time() - laatste_ping > 30:
                            ws.send("ping")
                            laatste_ping = time.time()
            except Exception as e:
                log("verbinding weg:", e)
            self.ws, self.verbonden = None, False
            self.app.systeem()
            time.sleep(wacht)
            wacht = min(wacht * 2, 60)

    def _verwerk(self, d):
        if d.get("type") == "zeg":
            threading.Thread(target=self.app.meld, args=(d.get("tekst", ""), d.get("soort", "melding")), daemon=True).start()
            return
        if d.get("type") != "acties" or not self.app.inst["op_afstand"]:
            return
        van = {"telefoon": "je telefoongesprek", "telegram": "Telegram"}.get(d.get("van"), "je gsm")
        acties = d.get("acties") or []
        log(f"opdracht via {van}:", acties)
        namen = ", ".join(ACTIES.get(a.get("type"), (a.get("type"),))[0].lower() for a in acties)
        self.app.chat("Jarvis", f"📱 Via {van}: {namen}.")
        self.app.niveau(1.0)
        for a in acties:
            threading.Thread(target=self.app.handen.doe, args=(a,), daemon=True).start()


# ---------------------------------------------------------------- dashboard: koersen en YouTube
UA = {"user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131 Safari/537.36",
      "accept-language": "nl-BE,nl;q=0.9"}
CRYPTO = {"BTC": "bitcoin", "ETH": "ethereum", "SOL": "solana", "XRP": "ripple", "DOGE": "dogecoin", "ADA": "cardano", "BNB": "binancecoin"}
NAMEN = {"^GSPC": "S&P 500", "^IXIC": "Nasdaq", "^DJI": "Dow Jones", "^BFX": "BEL 20", "NVDA": "Nvidia", "AAPL": "Apple",
         "TSLA": "Tesla", "MSFT": "Microsoft", "AMZN": "Amazon", "GOOGL": "Google", "META": "Meta"}


def video_id(url):
    m = re.search(r"(?:youtu\.be/|[?&]v=|/shorts/|/live/|/embed/)([\w-]{11})", str(url))
    return m.group(1) if m else None


def ondertitels(vid, maximaal=16000):
    from youtube_transcript_api import YouTubeTranscriptApi
    lijst = YouTubeTranscriptApi().list(vid)
    try:
        t = lijst.find_transcript(["nl", "en"])
    except Exception:
        t = next(iter(lijst))
    tekst = " ".join(x.text.replace("\n", " ") for x in t.fetch())
    if not tekst.strip():
        raise ValueError("lege ondertitels")
    if len(tekst) <= maximaal:
        return tekst
    n = 8  # lange video: stukken verspreid over de hele video, niet alleen het begin
    stap, stuk = len(tekst) // n, maximaal // n - 5
    return " ... ".join(tekst[i * stap:i * stap + stuk] for i in range(n))


class Dashboard:
    def __init__(self, app):
        self.app = app
        self._cache = {}

    def _bewaard(self, sleutel, sec, maak):
        t, v = self._cache.get(sleutel, (0, None))
        if time.time() - t < sec and v is not None:
            return v
        v = maak()
        self._cache[sleutel] = (time.time(), v)
        return v

    # -- koersen
    def markt(self):
        return self._bewaard("markt:" + self.app.inst["markt"], 60, self._markt)

    def _markt(self):
        lijst = [x.strip().upper() for x in str(self.app.inst["markt"]).split(",") if x.strip()][:10]
        uit = []
        crypto = [CRYPTO[x] for x in lijst if x in CRYPTO]
        cg = {}
        if crypto:
            try:
                r = httpx.get("https://api.coingecko.com/api/v3/coins/markets", headers=UA, timeout=15, params={
                    "vs_currency": "eur", "ids": ",".join(crypto), "sparkline": "true", "price_change_percentage": "24h"})
                cg = {c["id"]: c for c in r.json()}
            except Exception as e:
                log("coingecko:", e)
        for sym in lijst:
            try:
                if sym in CRYPTO:
                    c = cg.get(CRYPTO[sym])
                    if not c:
                        continue
                    punten = (c.get("sparkline_in_7d") or {}).get("price") or []
                    uit.append({"symbool": sym, "naam": c["name"], "prijs": c["current_price"], "munt": "EUR",
                                "pct": c.get("price_change_percentage_24h") or 0, "punten": punten[-48:], "periode": "24u"})
                else:
                    r = httpx.get(f"https://query1.finance.yahoo.com/v8/finance/chart/{sym}", headers=UA, timeout=15,
                                  params={"range": "1d", "interval": "15m"})
                    res = r.json()["chart"]["result"][0]
                    m = res["meta"]
                    prijs, vorig = m.get("regularMarketPrice"), m.get("chartPreviousClose") or m.get("previousClose")
                    punten = [x for x in (res.get("indicators", {}).get("quote", [{}])[0].get("close") or []) if x is not None]
                    uit.append({"symbool": sym, "naam": NAMEN.get(sym, m.get("shortName") or sym), "prijs": prijs,
                                "munt": m.get("currency", ""), "pct": (prijs / vorig - 1) * 100 if prijs and vorig else 0,
                                "punten": punten, "periode": "vandaag"})
            except Exception as e:
                log("koers", sym, e)
        return uit

    # -- YouTube
    def _kanaal_id(self):
        k = str(self.app.inst.get("youtube_kanaal", "")).strip()
        if not k:
            return None
        if re.fullmatch(r"UC[\w-]{22}", k):
            return k
        m = re.search(r"(UC[\w-]{22})", k)
        if m:
            return m.group(1)
        handle = k.split("youtube.com/")[-1].strip("/")
        if not handle.startswith("@"):
            handle = "@" + handle
        def zoek():
            r = httpx.get(f"https://www.youtube.com/{handle}", headers=UA, cookies={"SOCS": "CAI"}, follow_redirects=True, timeout=20)
            m = re.search(r'<link rel="canonical" href="https://www\.youtube\.com/channel/(UC[\w-]{22})"', r.text)
            return m.group(1) if m else None
        return self._bewaard("ytid:" + handle, 86400, zoek)

    def youtube(self):
        return self._bewaard("yt:" + str(self.app.inst.get("youtube_kanaal")), 300, self._youtube)

    def _youtube(self):
        kid = self._kanaal_id()
        if not kid:
            return {"fout": "Vul je YouTube-kanaal in bij Instellingen (bv. @jouwnaam)."}
        r = httpx.get(f"https://www.youtube.com/feeds/videos.xml?channel_id={kid}", headers=UA, timeout=20)
        kanaal = (re.search(r"<title>([^<]+)</title>", r.text) or [None, ""])[1]
        videos = []
        for blok in r.text.split("<entry>")[1:]:
            g = lambda pat: (re.search(pat, blok) or [None, ""])[1]
            videos.append({"id": g(r"<yt:videoId>([^<]+)"), "titel": g(r"<title>([^<]+)</title>"),
                           "datum": g(r"<published>([^<]+)")[:10], "views": int(g(r'views="(\d+)"') or 0),
                           "likes": int(g(r'<media:starRating count="(\d+)"') or 0)})
        views = sum(v["views"] for v in videos)
        likes = sum(v["likes"] for v in videos)
        uit = {"kanaal": kanaal.replace("&amp;", "&"), "id": kid, "videos": videos, "views": views, "likes": likes,
               "per1000": round(likes / views * 1000, 1) if views else 0}
        sleutel = str(self.app.inst.get("youtube_sleutel", "")).strip()
        if sleutel:
            try:
                st = httpx.get("https://www.googleapis.com/youtube/v3/channels", timeout=15,
                               params={"part": "statistics", "id": kid, "key": sleutel}).json()["items"][0]["statistics"]
                uit["abonnees"] = int(st.get("subscriberCount", 0))
                uit["totaal_views"] = int(st.get("viewCount", 0))
                uit["aantal_videos"] = int(st.get("videoCount", 0))
            except Exception as e:
                log("youtube api:", e)
        return uit

    def trends(self, onderwerp=""):
        """Wat wordt nu veel bekeken? Met onderwerp: zoeken in de laatste 2 weken, anders populair in België."""
        sleutel = str(self.app.inst.get("youtube_sleutel", "")).strip()
        if not sleutel:
            return {"fout": "Voor trends heb ik je YouTube-sleutel nodig. Vul die in bij Instellingen."}
        api = "https://www.googleapis.com/youtube/v3/"
        try:
            vraag = {"part": "snippet,statistics", "key": sleutel, "maxResults": 15}
            if onderwerp:
                sinds = datetime.fromtimestamp(time.time() - 14 * 86400).strftime("%Y-%m-%dT00:00:00Z")
                z = httpx.get(api + "search", timeout=15, params={
                    "part": "id", "q": onderwerp, "type": "video", "order": "viewCount", "videoDuration": "short",
                    "publishedAfter": sinds, "maxResults": 15, "safeSearch": "strict", "key": sleutel})
                z.raise_for_status()
                ids = [i["id"]["videoId"] for i in z.json().get("items", [])]
                if not ids:
                    return {"fout": f"Ik vond geen populaire video's over {onderwerp}."}
                vraag["id"] = ",".join(ids)
            else:
                vraag.update(chart="mostPopular", regionCode="BE")
            r = httpx.get(api + "videos", timeout=15, params=vraag)
            r.raise_for_status()
            videos = [{"titel": v["snippet"]["title"], "kanaal": v["snippet"]["channelTitle"],
                       "views": int(v.get("statistics", {}).get("viewCount", 0))} for v in r.json().get("items", [])]
        except Exception as e:
            log("trends:", getattr(getattr(e, "response", None), "status_code", type(e).__name__))  # nooit de url: daar zit de sleutel in
            return {"fout": "YouTube weigert je sleutel of gaf geen antwoord. Kijk op console.cloud.google.com of YouTube Data API v3 aanstaat in het project van je sleutel."}
        videos.sort(key=lambda v: -v["views"])
        eigen = []
        try:
            eigen = [v["titel"] for v in self.youtube().get("videos", [])[:8]]
        except Exception:
            pass
        return {"onderwerp": onderwerp, "videos": videos, "eigen": eigen}

    def reacties(self, max_videos=4):
        """Reacties onder je laatste video's (vraagt een YouTube-sleutel)."""
        sleutel = str(self.app.inst.get("youtube_sleutel", "")).strip()
        if not sleutel:
            return {"fout": "Voor reacties heb ik een gratis YouTube-sleutel nodig. Vul die in bij Instellingen."}
        yt = self.youtube()
        if yt.get("fout"):
            return yt
        lijst = []
        for v in yt["videos"][:max_videos]:
            try:
                d = httpx.get("https://www.googleapis.com/youtube/v3/commentThreads", timeout=15, params={
                    "part": "snippet", "videoId": v["id"], "maxResults": 25, "order": "time", "textFormat": "plainText", "key": sleutel}).json()
                for it in d.get("items", []):
                    c = it["snippet"]["topLevelComment"]["snippet"]
                    lijst.append({"video": v["titel"], "video_id": v["id"], "auteur": c.get("authorDisplayName", ""),
                                  "tekst": c.get("textDisplay", "")[:400], "id": it["id"]})
            except Exception as e:
                log("reacties:", e)
        return {"reacties": lijst}


MIJLPALEN = [1_000, 5_000, 10_000, 50_000, 100_000, 500_000, 1_000_000]


def mooi_getal(n):
    if n >= 1_000_000:
        return "een miljoen" if n < 2_000_000 else f"{n // 1_000_000} miljoen"
    if n >= 1000:
        return "duizend" if n < 2000 else f"{n // 1000} duizend"
    return str(n)


class YoutubeWacht(threading.Thread):
    """Kijkt elke 5 minuten naar je kanaal: nieuwe video online? Een video over 1K, 10K, ... views? Dan zegt Jarvis het."""
    def __init__(self, app):
        super().__init__(daemon=True)
        self.app = app
        self.bestand = MAP / "youtube_stand.json"

    def run(self):
        time.sleep(30)
        while True:
            try:
                self.kijk()
            except Exception as e:
                log("youtube-wacht:", e)
            time.sleep(300)

    def kijk(self):
        inst = self.app.inst
        if not inst.get("youtube_meldingen", True) or not str(inst.get("youtube_kanaal", "")).strip():
            return
        self.app.dashboard._cache.pop("yt:" + str(inst.get("youtube_kanaal")), None)  # altijd verse cijfers
        yt = self.app.dashboard.youtube()
        if yt.get("fout") or not yt.get("videos"):
            return
        try:
            stand = json.loads(self.bestand.read_text(encoding="utf-8"))
        except Exception:
            stand = {}
        eerste_keer = stand.get("kanaal") != yt["id"]
        if eerste_keer:  # eerste keer: alleen onthouden, niets melden over oude video's
            stand = {"kanaal": yt["id"], "videos": {}}
        meldingen = []
        aan = inst.get("aanspreking") or ""
        for v in yt["videos"]:
            oud = stand["videos"].get(v["id"])
            gehaald = max([m for m in MIJLPALEN if v["views"] >= m], default=0)
            if oud is None:
                stand["videos"][v["id"]] = {"mijlpaal": gehaald}
                if not eerste_keer:
                    meldingen.append(("video", f"Je nieuwe video staat online{', ' + aan if aan else ''}: {v['titel']}. Ik hou de views voor je in de gaten."))
                continue
            if gehaald > oud.get("mijlpaal", 0):
                oud["mijlpaal"] = gehaald
                meldingen.append(("views", f"Proficiat{', ' + aan if aan else ''}! Je video {v['titel']} heeft {mooi_getal(gehaald)} views gehaald."))
        self.bestand.write_text(json.dumps(stand), encoding="utf-8")
        for soort, tekst in meldingen:
            log("youtube:", tekst)
            self.app.meld(tekst, soort)
            try:  # ook naar je gsm (Telegram), als de pc niemand hoort
                self.app.brein._post("/melding", {"tekst": tekst}, timeout=15)
            except Exception:
                pass


def wakker_houden(app):
    """Zolang Jarvis open is gaat de pc niet vanzelf in slaapstand en blijft het scherm aan."""
    ES_CONTINUOUS, ES_SYSTEM_REQUIRED, ES_DISPLAY_REQUIRED = 0x80000000, 0x00000001, 0x00000002
    aan = None
    while True:
        wil = bool(app.inst.get("wakker_houden", True))
        if wil != aan:
            ctypes.windll.kernel32.SetThreadExecutionState(ES_CONTINUOUS | (ES_SYSTEM_REQUIRED | ES_DISPLAY_REQUIRED if wil else 0))
            log("slaapstand", "tegengehouden" if wil else "weer toegestaan")
            aan = wil
        time.sleep(10)


# ---------------------------------------------------------------- Google Nest-speakers (Chromecast)
class Speakers:
    """Laat Jarvis met zijn eigen stem praten via de Google Nest/Home-speakers in huis."""

    def __init__(self, app):
        self.app = app
        self.casts = []
        self.zoeker = None
        self.lock = threading.Lock()
        self.server = None
        self.bestanden = {}

    def zoek(self, vers=False):
        import pychromecast
        with self.lock:
            if self.casts and not vers:
                return self.casts
            casts, browser = pychromecast.get_chromecasts(timeout=6)
            # de zoeker moet blijven draaien: speakers en tv's maken er later verbinding mee
            if self.zoeker:
                self.zoeker.stop_discovery()
            self.zoeker = browser
            self.casts = casts
            log("speakers:", [c.cast_info.friendly_name for c in casts])
            return casts

    def namen(self):
        try:
            return [c.cast_info.friendly_name for c in self.zoek()]
        except Exception as e:
            log("speakers zoeken mislukt:", repr(e))
            return []

    @staticmethod
    def _is_tv(c):
        i = c.cast_info
        return bool(re.search(r"\b(tv|decoder|chromecast|televisie)\b", f"{i.friendly_name} {i.model_name}".lower()))

    def _kies(self, waar):
        casts = self.zoek()
        if not casts:
            raise RuntimeError("geen Google-speakers gevonden op je wifi")
        w = waar.lower().strip()
        tv_mag = bool(re.search(r"\b(tv|televisie)\b", w))
        kandidaten = [c for c in casts if tv_mag or not self._is_tv(c)] or casts
        if w in ("overal", "alle", "alles", "iedereen", "everywhere", "alle speakers"):
            return kandidaten
        if w and w not in ("speaker", "google", "nest", "de speaker", "huis"):
            alle = [c for c in kandidaten if w in c.cast_info.friendly_name.lower()
                    or any(len(x) > 3 and x in c.cast_info.friendly_name.lower() for x in w.split())]
            if alle:
                return alle[:1] if not tv_mag else alle
        # standaard: de eerste echte speaker (geen tv)
        return [next((c for c in kandidaten if c.cast_info.cast_type == "audio"), kandidaten[0])]

    def _server(self):
        """Klein webservertje zodat de speaker het geluidsbestand kan ophalen."""
        if self.server:
            return self.server
        import http.server
        import socket
        bestanden = self.bestanden

        class H(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                data = bestanden.get(self.path.strip("/"))
                if not data:
                    self.send_response(404); self.end_headers(); return
                self.send_response(200)
                self.send_header("Content-Type", "audio/mpeg")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def log_message(self, *a):
                pass

        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        try:
            s.connect(("8.8.8.8", 80))
            ip = s.getsockname()[0]
        finally:
            s.close()
        srv = http.server.ThreadingHTTPServer((ip, 0), H)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        self.server = (srv, ip, srv.server_address[1])
        return self.server

    def zeg(self, tekst, waar=""):
        import uuid
        if not tekst.strip():
            raise RuntimeError("niets om te zeggen")
        data = Mond._maak(tekst)
        sleutel = uuid.uuid4().hex + ".mp3"
        self.bestanden[sleutel] = data
        _, ip, poort = self._server()
        for c in self._kies(waar):
            c.wait(timeout=10)
            c.media_controller.play_media(f"http://{ip}:{poort}/{sleutel}", "audio/mpeg", title="J.A.R.V.I.S.")
            log("speaker:", c.cast_info.friendly_name, tekst[:60])
        threading.Timer(120, lambda: self.bestanden.pop(sleutel, None)).start()

    def stop(self, waar=""):
        for c in self._kies(waar):
            c.wait(timeout=10)
            c.media_controller.stop()


# ---------------------------------------------------------------- opstarten met Windows
def zet_autostart(aan: bool):
    import winreg
    sleutel = r"Software\Microsoft\Windows\CurrentVersion\Run"
    with winreg.OpenKey(winreg.HKEY_CURRENT_USER, sleutel, 0, winreg.KEY_SET_VALUE) as k:
        if aan:
            cmd = f'"{sys.executable}" --achtergrond' if getattr(sys, "frozen", False) \
                else f'"{Path(sys.executable).with_name("pythonw.exe")}" "{Path(__file__).resolve()}" --achtergrond'
            winreg.SetValueEx(k, "JarvisPC", 0, winreg.REG_SZ, cmd)
        else:
            try:
                winreg.DeleteValue(k, "JarvisPC")
            except FileNotFoundError:
                pass


# ---------------------------------------------------------------- venster (HTML-interface)
class Api:
    """Wat de interface (ui/index.html) mag aanroepen."""

    def __init__(self, app):
        self._app = app

    def start(self):
        return {"instellingen": dict(self._app.inst), "labels": {k: v[0] for k, v in ACTIES.items()}}

    def vraag(self, tekst):
        self._app.vraag(tekst=tekst)

    def luister(self):
        self._app.oor.luister_nu()

    def bel(self):
        def werk():
            try:
                r = self._app.brein.bel("verder")
                self._app.chat("Jarvis", "Ik bel je zo op je gsm." if r.get("ok") else f"Bellen lukt niet: {r.get('fout')}")
            except Exception as e:
                self._app.chat("Jarvis", f"Bellen lukt niet: {e}")
        threading.Thread(target=werk, daemon=True).start()

    def studio_lijst(self):
        try:
            return self._app.brein._post("/studio", {}, timeout=15)[::-1]
        except Exception as e:
            log("studio laden mislukt:", e)
            return []

    def studio_map(self):
        map_ = Path.home() / "Documents" / "Jarvis Studio"
        map_.mkdir(parents=True, exist_ok=True)
        os.startfile(str(map_))

    def verberg(self):
        """EXIT-knop: venster weg, Jarvis blijft luisteren in het systeemvak."""
        if self._app.venster:
            self._app.venster.hide()
            self._app.zichtbaar = False

    def noodstop(self):
        self._app.handen.noodstop()
        self._app.chat("Jarvis", "⏹ Gestopt.")
        self._app.zet_status("klaar")

    def logboek(self):
        try:
            regels = LOGBOEK.read_text(encoding="utf-8").splitlines()[-40:]
            return [json.loads(r) for r in regels if r.strip()][::-1]
        except Exception:
            return []

    def systeem_status(self):
        import psutil
        b = None
        try:
            b = psutil.sensors_battery()
        except Exception:
            pass
        return {
            "cpu": psutil.cpu_percent(interval=None), "ram": psutil.virtual_memory().percent,
            "batterij": None if not b else round(b.percent), "laden": bool(b and b.power_plugged),
            "gsm": self._app.verbinding.verbonden, "brein": bool(self._app.inst.koppeling()),
            "mic": not self._app.oor.fout, "pc": self._app.inst["pc_naam"],
        }

    def markt(self):
        try:
            return self._app.dashboard.markt()
        except Exception as e:
            log("markt:", e)
            return []

    def youtube(self):
        try:
            return self._app.dashboard.youtube()
        except Exception as e:
            log("youtube:", e)
            return {"fout": f"YouTube lukte niet: {e}"}

    def haters(self):
        threading.Thread(target=self._app.handen.haters, daemon=True).start()

    def zeg(self, tekst):
        """De coach en de quiz op het scherm praten met Jarvis zijn stem."""
        if self._app.inst["spreken"]:
            threading.Thread(target=self._app.mond.zeg, args=(str(tekst)[:300],), daemon=True).start()

    def timer(self, minuten, label=""):
        self._app.handen.timer(minuten, label)

    def doe(self, soort, args=None):
        """Menu-knoppen van sfeerlicht en deurbel (zelfde regels als met je stem)."""
        if soort in ("sfeerlicht", "deurbel"):
            threading.Thread(target=self._app.handen.doe, args=({"type": soort, "args": args or {}},), daemon=True).start()

    def camera_kleur(self, r, g, b):
        self._app.sfeer.camera_kleur(float(r), float(g), float(b))

    def bel_status(self):
        r = self._app.bel
        return {"status": r.status, "gekoppeld": r.gekoppeld, "bellen": [d["naam"] for d in r.bellen]}

    def bel_koppel(self, mail, wachtwoord, code=""):
        return self._app.bel.koppel(str(mail).strip(), str(wachtwoord), str(code).strip())

    def bel_ontkoppel(self):
        self._app.bel.ontkoppel()
        return self.bel_status()

    def lijstjes(self, nieuw=None):
        """Je lijstjes en trackers blijven bewaard op deze pc."""
        p = MAP / "lijstjes.json"
        if nieuw is not None:
            p.write_text(json.dumps(nieuw, ensure_ascii=False), encoding="utf-8")
            return True
        try:
            return json.loads(p.read_text(encoding="utf-8"))
        except Exception:
            return []

    def huis(self, doe=None):
        """Lijst met lampen en scènes, of een scène/lamp bedienen."""
        try:
            return self._app.brein._post("/huis", doe or {}, timeout=30)
        except Exception as e:
            log("huis:", e)
            return {"fout": "Je huis is even niet bereikbaar."}

    def foto_klaar(self, beeld, doe, vraag):
        if self._app.inst["acties"].get("camera"):
            threading.Thread(target=self._app.handen.foto_klaar, args=(beeld, doe, vraag), daemon=True).start()

    def open_url(self, url):
        if str(url).startswith(("https://www.youtube.com/", "https://mail.google.com/mail/?view=cm", "https://www.google.com/maps/")):
            webbrowser.open(url)

    def kaart(self):
        try:
            return self._app.brein._post("/kaart", {}, timeout=20)
        except Exception as e:
            log("kaart:", e)
            return None

    def bewaar(self, nieuw):
        acties = {**self._app.inst["acties"], **(nieuw.get("acties") or {})}
        self._app.inst.update(nieuw)
        self._app.inst["acties"] = acties
        self._app.inst.bewaar()
        try:
            zet_autostart(self._app.inst["opstarten_met_windows"])
        except Exception as e:
            log("autostart:", e)
        threading.Thread(target=lambda: self._app.brein.status("actief"), daemon=True).start()
        self._app.verbinding.hallo()
        self._app.systeem()
        return True


STATEN = {"Ik luister...": ("luistert", "luistert"), "Even denken...": ("denkt", "denkt na"),
          "Spreekt": ("spreekt", "spreekt")}


class App:
    def __init__(self):
        self.inst = Instellingen()
        self.brein = Brein(self.inst)
        self.speakers = Speakers(self)
        self.brein.speakers_namen = self.speakers.namen
        threading.Thread(target=self.speakers.namen, daemon=True).start()
        self.mond = Mond()
        self.dashboard = Dashboard(self)
        self.mond.op_niveau = self.niveau
        self.handen = Handen(self)
        self.sfeer = extra.SfeerLicht(self, log)
        self.bel = extra.DeurBel(self, log)
        self.denkt = threading.Event()
        self.venster = None
        self.zichtbaar = True
        self.oor = Oor(self)
        self.verbinding = Verbinding(self)

    # -- naar de interface
    def js(self, code):
        if self.venster:
            try:
                self.venster.evaluate_js(code)
            except Exception:
                pass

    def ui(self, f):
        f()

    def zet_status(self, t):
        s, label = STATEN.get(t, ("uit" if "microfoon" in t.lower() else "klaar",
                                  "geen microfoon" if "microfoon" in t.lower() else "klaar"))
        self.js(f"jarvis.staat({json.dumps(s)}, {json.dumps(label)})")

    def open_pdf(self, pdf):
        """Factuur/offerte bewaren in Documenten\\Jarvis Zaak en openen."""
        try:
            map_ = Path.home() / "Documents" / "Jarvis Zaak"
            map_.mkdir(parents=True, exist_ok=True)
            nr = re.sub(r"[^\w-]", "", str(pdf.get("nr", "document")))
            pad = map_ / f"{'Offerte' if nr.startswith('OF') else 'Factuur'} {nr}.pdf"
            r = httpx.get(pdf["url"], timeout=30)
            r.raise_for_status()
            pad.write_bytes(r.content)
            logboek("zaak", f"{pad.stem} bewaard")
            os.startfile(str(pad))
        except Exception as e:
            log("pdf openen mislukt:", e)
            self.chat("Jarvis", f"De PDF kon ik niet openen: {e}")

    def toon_studio(self, st):
        """Ideeën/scripts in het studiovenster tonen en bewaren in Documenten\\Jarvis Studio."""
        try:
            map_ = Path.home() / "Documents" / "Jarvis Studio"
            map_.mkdir(parents=True, exist_ok=True)
            naam = re.sub(r'[<>:"/\\|?*]', "", f"{datetime.now():%Y-%m-%d %H.%M} {st.get('titel', 'Studio')}")
            pad = map_ / f"{naam}.txt"
            pad.write_text(f"{st.get('titel', '')}\n\n{st.get('tekst', '')}\n", encoding="utf-8")
            st = {**st, "bestand": str(pad)}
            logboek("studio", f"{st.get('titel')} bewaard")
        except Exception as e:
            log("studio bewaren mislukt:", e)
        self.js(f"jarvis.studio({json.dumps(st)})")

    def nacht(self):
        return self.inst["nachtrust"] and (datetime.now().hour >= 23 or datetime.now().hour < 7)

    def meld(self, tekst, soort="melding"):
        """Jarvis begint zelf te praten (nieuwe mail, afspraak, opvolgen...)."""
        if not tekst:
            return
        self.chat("Jarvis", tekst)
        self.js(f"jarvis.kaartje({json.dumps({'soort': soort, 'titel': {'mail': 'Nieuwe mail', 'deurbel': 'Deurbel', 'begroeting': 'Welkom terug'}.get(soort, 'Melding'), 'tekst': tekst[:220], 'status': 'Jarvis meldt', 'tag': soort.upper()})})")
        logboek("melding", tekst[:120])
        if not self.inst["spreken"] or not self.inst.get("meldingen_hardop", True) or self.nacht():
            return
        for _ in range(60):  # niet door een ander antwoord heen praten
            if not self.mond.bezig.is_set() and not self.denkt.is_set():
                break
            time.sleep(0.5)
        piep(True)
        self.zet_status("Spreekt")
        self.mond.zeg(tekst)
        self.zet_status("klaar")

    def deurbel(self, naam, beweging=False):
        """Iemand belt aan: meteen zeggen en daarna de foto tonen."""
        logboek("deurbel", f"{'beweging' if beweging else 'aangebeld'} ({naam})")
        threading.Thread(target=self.meld, args=("Er beweegt iets aan de voordeur." if beweging else "Er staat iemand aan de deur.", "deurbel"), daemon=True).start()
        foto, _ = self.bel.foto()
        if foto:
            self.toon()
            self.js(f"jarvis.hud('deur', {json.dumps({'foto': foto, 'naam': naam})})")

    def begroet(self):
        """Bij het opstarten (1x per dag): wat er vandaag belangrijk is."""
        if not self.inst.get("begroeten", True) or self.nacht():
            return
        vlag = MAP / "begroet.txt"
        vandaag = datetime.now().strftime("%Y-%m-%d")
        try:
            if vlag.exists() and vlag.read_text().strip() == vandaag:
                return
            r = self.brein.begroeting()
            vlag.write_text(vandaag)
            self.meld(r.get("tekst", ""), "begroeting")
        except Exception as e:
            log("begroeting:", e)

    def chat(self, wie, tekst):
        self.js(f"jarvis.zeg({json.dumps(wie)}, {json.dumps(tekst)})")

    def niveau(self, x):
        self.js(f"jarvis.niveau({float(x):.2f})")

    def systeem(self):
        k = self.inst.koppeling()
        regels = [f"PC      {self.inst['pc_naam']}", f"BREIN   {'verbonden' if k else 'niet gekoppeld'}",
                  f"MIC     {'fout' if self.oor.fout else 'ok'}",
                  f"GSM     {'verbonden' if self.verbinding.verbonden else 'niet verbonden'}", f"SNEL    {self.inst['sneltoets'].upper()}",
                  f"VERSIE  {VERSIE}"]
        self.js(f"jarvis.systeem({json.dumps(regels)})")

    # -- vraag stellen
    def vraag(self, tekst=None, pcm=None):
        def werk():
            self.denkt.set()
            self.zet_status("Even denken...")
            if tekst:
                self.chat("Jij", tekst)
            try:
                r = self.brein.vraag(tekst=tekst, pcm=pcm)
            except Exception as e:
                log("vraag mislukt:", e)
                r = {"vraag": tekst or "?", "antwoord": f"Ik kan mijn brein niet bereiken. ({e})", "acties": []}
            finally:
                self.denkt.clear()
            vraag, antwoord = r.get("vraag", ""), r.get("antwoord", "")
            if not vraag:
                self.zet_status("klaar")
                self.chat("Jarvis", "Ik verstond je niet.")
                return
            if pcm is not None:
                self.chat("Jij", vraag)
            logboek("vraag", vraag)
            if r.get("stop"):
                # Noodstop / einde gesprek: alles stil, niets meer zeggen.
                self.handen.noodstop()
                self.chat("Jarvis", "⏹ Gestopt.")
                self.zet_status("klaar")
                return
            if antwoord:
                self.chat("Jarvis", antwoord)
            if r.get("kaart"):
                self.js(f"jarvis.kaartje({json.dumps(r['kaart'])})")
            if r.get("studio"):
                self.toon_studio(r["studio"])
            if r.get("pdf"):
                threading.Thread(target=self.open_pdf, args=(r["pdf"],), daemon=True).start()
            for a in r.get("acties", []):
                threading.Thread(target=self.handen.doe, args=(a,), daemon=True).start()
            if self.inst["spreken"] and antwoord and not r.get("stil"):  # stil = tijdens het filmen niets zeggen
                self.zet_status("Spreekt")
                self.mond.zeg(antwoord)
            self.js("jarvis.vernieuw()")
            if pcm is not None and self.inst["verder_luisteren"] and not r.get("stop") \
                    and not any(a.get("type") == "bel_telefoon" for a in r.get("acties", [])):
                self.oor.luister_nu()  # gewoon verder praten, zonder opnieuw "Hey Jarvis"
            else:
                self.zet_status("klaar")

        threading.Thread(target=werk, daemon=True).start()

    def toon(self):
        if self.venster:
            self.venster.show()
            self.venster.restore()
            self.zichtbaar = True

    # -- starten
    def start(self, achtergrond=False):
        import webview
        if self.inst["opstarten_met_windows"]:
            try:
                zet_autostart(True)
            except Exception as e:
                log("autostart:", e)
        html = BUNDEL / "ui" / "index.html"
        self.venster = webview.create_window(
            "J.A.R.V.I.S.", url=str(html), js_api=Api(self), width=1400, height=860, min_size=(1000, 640),
            background_color="#061358", hidden=achtergrond, text_select=False)

        def sluiten():
            # Kruisje = naar het systeemvak, Jarvis blijft luisteren.
            self.venster.hide()
            self.zichtbaar = False
            return False

        self.venster.events.closing += sluiten

        def gemaakt():
            # Het hele scherm vullen, behalve de taakbalk.
            try:
                import win32api
                import win32con
                import win32gui
                h = win32gui.FindWindow(None, "J.A.R.V.I.S.")
                if h and not achtergrond:
                    x1, y1, x2, y2 = win32api.GetMonitorInfo(win32api.MonitorFromWindow(h))["Work"]
                    win32gui.SetWindowPos(h, 0, x1, y1, x2 - x1, y2 - y1, win32con.SWP_NOZORDER)
            except Exception as e:
                log("maximaliseren:", e)

        self.venster.events.shown += gemaakt

        def geladen():
            self.oor.start()
            Wachter(self).start()
            YoutubeWacht(self).start()
            threading.Thread(target=self.bel.start, daemon=True).start()
            threading.Thread(target=wakker_houden, args=(self,), daemon=True).start()
            self.verbinding.start()
            threading.Thread(target=self._tray, daemon=True).start()
            try:
                import keyboard
                keyboard.add_hotkey(self.inst["sneltoets"], lambda: self.oor.luister_nu())
                keyboard.add_hotkey("ctrl+alt+s", lambda: Api(self).noodstop())
            except Exception as e:
                log("sneltoets:", e)
            time.sleep(1.5)
            self.systeem()
            threading.Timer(4, self.begroet).start()
            self.chat("Jarvis", f"Tot uw dienst. Zeg \"Hey Jarvis\", druk {self.inst['sneltoets'].upper()}, of typ hieronder.")

        webview.start(geladen, private_mode=False, storage_path=str(MAP / "webview"))

    def _tray(self):
        import pystray
        from PIL import Image
        beeld = Image.open(io.BytesIO(base64.b64decode(icoon_png(64))))

        def stop(icon, *_):
            self.brein.status("uit")
            self.sfeer.stop()  # lamp terugzetten zoals ze stond
            icon.stop()
            os._exit(0)

        menu = pystray.Menu(
            pystray.MenuItem("Jarvis openen", lambda *_: self.toon(), default=True),
            pystray.MenuItem("Nu luisteren", lambda *_: self.oor.luister_nu()),
            pystray.MenuItem("Bel mijn gsm", lambda *_: Api(self).bel()),
            pystray.MenuItem("Afsluiten", stop),
        )
        pystray.Icon("Jarvis", beeld, "Jarvis", menu).run()


def icoon_png(grootte=64) -> str:
    """Een simpel Jarvis-icoontje (blauwe ring), als base64 PNG."""
    from PIL import Image, ImageDraw
    s = grootte * 4
    im = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    d.ellipse((4, 4, s - 4, s - 4), fill=(11, 18, 32, 255))
    d.ellipse((s * .14, s * .14, s * .86, s * .86), outline=(79, 195, 247, 255), width=int(s * .07))
    d.ellipse((s * .36, s * .36, s * .64, s * .64), fill=(79, 195, 247, 255))
    im = im.resize((grootte, grootte), Image.LANCZOS)
    b = io.BytesIO()
    im.save(b, "PNG")
    return base64.b64encode(b.getvalue()).decode()


def een_tegelijk():
    """Niet twee keer Jarvis tegelijk laten draaien."""
    ctypes.windll.kernel32.CreateMutexW(None, False, "JarvisPC_een_keer")
    return ctypes.windll.kernel32.GetLastError() != 183


if __name__ == "__main__":
    if not een_tegelijk():
        # Jarvis draait al (venster verborgen): dat venster terug tonen in plaats van niets te doen.
        try:
            import win32con
            import win32gui
            h = win32gui.FindWindow(None, "J.A.R.V.I.S.")
            if h:
                win32gui.ShowWindow(h, win32con.SW_SHOW)
                win32gui.ShowWindow(h, win32con.SW_RESTORE)
                win32gui.SetForegroundWindow(h)
        except Exception:
            pass
        sys.exit(0)
    try:
        App().start(achtergrond="--achtergrond" in sys.argv)
    except Exception:
        log(traceback.format_exc())
        raise
