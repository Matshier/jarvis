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
import tkinter as tk
import traceback
import wave
import webbrowser
from datetime import datetime
from pathlib import Path
from tkinter import messagebox, simpledialog, ttk

import httpx
import numpy as np

VERSIE = "1.0"
MAP = Path.home() / ".jarvis-pc"
MAP.mkdir(exist_ok=True)
INSTELLINGEN = MAP / "instellingen.json"
LOG = MAP / "log.txt"
BUNDEL = Path(getattr(sys, "_MEIPASS", Path(__file__).parent))
RATE = 16000
BLOK = 1280  # 80 ms, wat het wake-word-model wil
STEM = dict(voice="nl-BE-ArnaudNeural", rate="-6%", pitch="-18Hz")

ACTIES = {
    "open_app": ("Programma's openen", True),
    "open_website": ("Websites openen", True),
    "zoek_web": ("Iets opzoeken op Google", True),
    "volume": ("Volume aanpassen", True),
    "media": ("Muziek bedienen (pauze, volgende)", True),
    "timer": ("Timers zetten", True),
    "screenshot": ("Schermafbeelding maken", True),
    "bel_telefoon": ("Je gsm bellen om verder te praten", True),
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
}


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

    def vraag(self, tekst=None, pcm=None):
        body = {"toegestaan": [a for a, aan in self.inst["acties"].items() if aan], "pc": self.inst["pc_naam"]}
        if pcm is not None:
            body["audio"] = naar_wav(pcm)
        else:
            body["vraag"] = tekst
        return self._post("/pc", body)

    def status(self, staat, tekst="", bel=False):
        try:
            return self._post("/status", {
                "pc": self.inst["pc_naam"], "staat": staat, "tekst": tekst, "bel": bel,
                "waakhond": bool(self.inst["waakhond"]), "nachtrust": bool(self.inst["nachtrust"]),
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
                    d = miniaudio.decode(resultaten[i], output_format=miniaudio.SampleFormat.SIGNED16,
                                         nchannels=1, sample_rate=24000)
                    data = np.frombuffer(d.samples, dtype=np.int16)
                    sd.play(data, 24000)
                    eind = time.time() + len(data) / 24000 + 0.2
                    while time.time() < eind and not self._stop.is_set():
                        time.sleep(0.05)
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
                    self.app.ui(lambda: self.app.zet_status("Klaar. Zeg \"Hey Jarvis\"."))
                    self._lus()
            except Exception as e:
                self.fout = str(e)
                log("microfoon:", e)
                self.app.ui(lambda: self.app.zet_status("Geen microfoon gevonden."))
                time.sleep(5)

    def _lus(self):
        while True:
            blok = self.q.get()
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

    def doe(self, actie: dict):
        t, a = actie.get("type"), actie.get("args") or {}
        if not self.app.inst["acties"].get(t):
            log("actie geweigerd (uitgezet):", t)
            return
        log("actie:", t, a)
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

        threading.Timer(sec, af).start()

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


# ---------------------------------------------------------------- venster
DONKER, PANEEL, TEKST, ACCENT, GRIJS = "#0b1220", "#131c2e", "#e6edf7", "#4fc3f7", "#7d8aa3"


class App:
    def __init__(self):
        self.inst = Instellingen()
        self.brein = Brein(self.inst)
        self.mond = Mond()
        self.handen = Handen(self)
        self.denkt = threading.Event()
        self.root = tk.Tk()
        self.root.title("Jarvis")
        self.root.geometry("460x620")
        self.root.configure(bg=DONKER)
        self.root.protocol("WM_DELETE_WINDOW", self.root.withdraw)
        try:
            self.root.iconphoto(True, tk.PhotoImage(data=icoon_png(64)))
        except Exception:
            pass
        self._bouw()
        self.oor = Oor(self)

    # -- hulp
    def ui(self, f):
        self.root.after(0, f)

    def zet_status(self, t):
        self.status.config(text=t)

    def chat(self, wie, tekst):
        self.log.config(state="normal")
        self.log.insert("end", f"{wie}\n", "jarvis" if wie == "Jarvis" else "jij")
        self.log.insert("end", tekst + "\n\n", "tekst")
        self.log.config(state="disabled")
        self.log.see("end")

    def _bouw(self):
        top = tk.Frame(self.root, bg=DONKER)
        top.pack(fill="x", padx=16, pady=(14, 4))
        tk.Label(top, text="J.A.R.V.I.S.", fg=ACCENT, bg=DONKER, font=("Segoe UI Semibold", 18)).pack(side="left")
        tk.Button(top, text="⚙", command=self.open_instellingen, bg=DONKER, fg=GRIJS, bd=0,
                  activebackground=DONKER, activeforeground=TEKST, font=("Segoe UI", 15), cursor="hand2").pack(side="right")
        self.status = tk.Label(self.root, text="Opstarten...", fg=GRIJS, bg=DONKER, font=("Segoe UI", 10), anchor="w")
        self.status.pack(fill="x", padx=18)
        self.log = tk.Text(self.root, bg=PANEEL, fg=TEKST, bd=0, wrap="word", padx=12, pady=10,
                           font=("Segoe UI", 11), state="disabled", highlightthickness=0)
        self.log.tag_config("jarvis", foreground=ACCENT, font=("Segoe UI Semibold", 10))
        self.log.tag_config("jij", foreground=GRIJS, font=("Segoe UI Semibold", 10))
        self.log.pack(fill="both", expand=True, padx=16, pady=10)
        onder = tk.Frame(self.root, bg=DONKER)
        onder.pack(fill="x", padx=16, pady=(0, 16))
        self.invoer = tk.Entry(onder, bg=PANEEL, fg=TEKST, insertbackground=TEKST, bd=0, font=("Segoe UI", 11))
        self.invoer.pack(side="left", fill="x", expand=True, ipady=8, padx=(0, 8))
        self.invoer.bind("<Return>", lambda e: self._typ())
        tk.Button(onder, text="🎤", command=lambda: self.oor.luister_nu(), bg=ACCENT, fg=DONKER, bd=0,
                  font=("Segoe UI", 12), width=3, cursor="hand2").pack(side="right")
        tk.Button(onder, text="➤", command=self._typ, bg=PANEEL, fg=TEKST, bd=0,
                  font=("Segoe UI", 12), width=3, cursor="hand2").pack(side="right", padx=(0, 6))

    def _typ(self):
        t = self.invoer.get().strip()
        if t:
            self.invoer.delete(0, "end")
            self.vraag(tekst=t)

    # -- vraag stellen
    def vraag(self, tekst=None, pcm=None):
        def werk():
            self.denkt.set()
            self.ui(lambda: self.zet_status("Even denken..."))
            try:
                r = self.brein.vraag(tekst=tekst, pcm=pcm)
            except Exception as e:
                log("vraag mislukt:", e)
                r = {"vraag": tekst or "?", "antwoord": f"Ik kan mijn brein niet bereiken. ({e})", "acties": []}
            finally:
                self.denkt.clear()
            vraag, antwoord = r.get("vraag", ""), r.get("antwoord", "")
            if not vraag:
                self.ui(lambda: self.zet_status("Ik verstond je niet."))
                return
            self.ui(lambda: self.chat("Jij", vraag))
            if r.get("stop"):
                antwoord = "Tot straks."
            self.ui(lambda: self.chat("Jarvis", antwoord))
            for a in r.get("acties", []):
                threading.Thread(target=self.handen.doe, args=(a,), daemon=True).start()
            if self.inst["spreken"] and (pcm is not None or not self.root.winfo_viewable()):
                self.mond.zeg(antwoord)
            if pcm is not None and self.inst["verder_luisteren"] and not r.get("stop") \
                    and not any(a.get("type") == "bel_telefoon" for a in r.get("acties", [])):
                self.oor.luister_nu()  # gewoon verder praten, zonder opnieuw "Hey Jarvis"
            else:
                self.ui(lambda: self.zet_status("Klaar. Zeg \"Hey Jarvis\"."))

        threading.Thread(target=werk, daemon=True).start()

    # -- instellingen
    def open_instellingen(self):
        w = tk.Toplevel(self.root)
        w.title("Jarvis - instellingen")
        w.configure(bg=DONKER)
        w.geometry("440x720")
        canvas = tk.Canvas(w, bg=DONKER, highlightthickness=0)
        balk = ttk.Scrollbar(w, orient="vertical", command=canvas.yview)
        f = tk.Frame(canvas, bg=DONKER)
        f.bind("<Configure>", lambda e: canvas.configure(scrollregion=canvas.bbox("all")))
        canvas.create_window((0, 0), window=f, anchor="nw")
        canvas.configure(yscrollcommand=balk.set)
        canvas.pack(side="left", fill="both", expand=True)
        balk.pack(side="right", fill="y")
        canvas.bind_all("<MouseWheel>", lambda e: canvas.yview_scroll(-e.delta // 120, "units"))
        vars_ = {}

        def kop(t):
            tk.Label(f, text=t, fg=ACCENT, bg=DONKER, font=("Segoe UI Semibold", 12)).pack(anchor="w", padx=16, pady=(14, 4))

        def vink(sleutel, t, bron=None):
            v = tk.BooleanVar(value=(bron or self.inst)[sleutel])
            vars_[(bron is not None, sleutel)] = v
            tk.Checkbutton(f, text=t, variable=v, bg=DONKER, fg=TEKST, selectcolor=PANEEL, activebackground=DONKER,
                           activeforeground=TEKST, font=("Segoe UI", 10), anchor="w").pack(fill="x", padx=22)

        kop("Wat mag Jarvis op deze pc doen?")
        for k, (t, _) in ACTIES.items():
            vink(k, t, self.inst["acties"])
        kop("Luisteren en praten")
        vink("wakeword", 'Luisteren naar "Hey Jarvis"')
        vink("verder_luisteren", 'Na een antwoord gewoon verder luisteren (zonder "Hey Jarvis")')
        vink("spreken", "Antwoorden hardop uitspreken")
        tk.Label(f, text="Gevoeligheid \"Hey Jarvis\" (lager = sneller reageren)", fg=GRIJS, bg=DONKER,
                 font=("Segoe UI", 9)).pack(anchor="w", padx=24, pady=(6, 0))
        gev = tk.Scale(f, from_=0.2, to=0.9, resolution=0.05, orient="horizontal", bg=DONKER, fg=TEKST,
                       highlightthickness=0, troughcolor=PANEEL)
        gev.set(self.inst["wake_gevoeligheid"])
        gev.pack(fill="x", padx=24)
        kop("Je gsm bellen als er iets mis is")
        vink("bel_bij_slaap", "Als deze pc in slaapmodus gaat")
        vink("bel_bij_batterij", "Als de batterij bijna leeg is (15%)")
        vink("waakhond", "Als deze pc 10 minuten niets meer van zich laat horen")
        vink("nachtrust", "Niet bellen tussen 23 en 7 uur")
        kop("Algemeen")
        vink("opstarten_met_windows", "Jarvis starten als Windows opstart")
        tk.Label(f, text="Naam van deze pc", fg=GRIJS, bg=DONKER, font=("Segoe UI", 9)).pack(anchor="w", padx=24, pady=(6, 0))
        naam = tk.Entry(f, bg=PANEEL, fg=TEKST, insertbackground=TEKST, bd=0, font=("Segoe UI", 10))
        naam.insert(0, self.inst["pc_naam"])
        naam.pack(fill="x", padx=24, ipady=4)
        tk.Label(f, text="Koppelcode (verbindt deze pc met jouw Jarvis)", fg=GRIJS, bg=DONKER,
                 font=("Segoe UI", 9)).pack(anchor="w", padx=24, pady=(6, 0))
        code = tk.Entry(f, bg=PANEEL, fg=TEKST, insertbackground=TEKST, bd=0, font=("Segoe UI", 10), show="•")
        code.insert(0, self.inst["koppelcode"])
        code.pack(fill="x", padx=24, ipady=4)

        def bewaar():
            for (is_actie, k), v in vars_.items():
                (self.inst["acties"] if is_actie else self.inst)[k] = bool(v.get())
            self.inst["wake_gevoeligheid"] = float(gev.get())
            self.inst["pc_naam"] = naam.get().strip() or platform.node()
            self.inst["koppelcode"] = code.get().strip()
            self.inst.bewaar()
            try:
                zet_autostart(self.inst["opstarten_met_windows"])
            except Exception as e:
                log("autostart:", e)
            threading.Thread(target=lambda: self.brein.status("actief"), daemon=True).start()
            canvas.unbind_all("<MouseWheel>")
            w.destroy()
            self.zet_status("Instellingen bewaard.")

        tk.Button(f, text="Bewaren", command=bewaar, bg=ACCENT, fg=DONKER, bd=0, font=("Segoe UI Semibold", 11),
                  cursor="hand2").pack(fill="x", padx=24, pady=18, ipady=6)

    # -- starten
    def start(self, achtergrond=False):
        if not self.inst.koppeling():
            code = simpledialog.askstring("Jarvis koppelen", "Plak je koppelcode (begint met JARVIS-):", parent=self.root)
            if code:
                self.inst["koppelcode"] = code.strip()
                self.inst.bewaar()
        if self.inst["opstarten_met_windows"]:
            try:
                zet_autostart(True)
            except Exception as e:
                log("autostart:", e)
        self.oor.start()
        Wachter(self).start()
        threading.Thread(target=self._tray, daemon=True).start()
        try:
            import keyboard
            keyboard.add_hotkey(self.inst["sneltoets"], lambda: self.oor.luister_nu())
        except Exception as e:
            log("sneltoets:", e)
        self.chat("Jarvis", f"Tot uw dienst. Zeg \"Hey Jarvis\", druk {self.inst['sneltoets'].upper()}, of typ hieronder.")
        if achtergrond:
            self.root.withdraw()
        self.root.mainloop()

    def _tray(self):
        import pystray
        from PIL import Image
        beeld = Image.open(io.BytesIO(base64.b64decode(icoon_png(64))))

        def toon(*_):
            self.ui(lambda: (self.root.deiconify(), self.root.lift(), self.root.focus_force()))

        def stop(icon, *_):
            self.brein.status("uit")
            icon.stop()
            self.ui(self.root.destroy)
            os._exit(0)

        menu = pystray.Menu(
            pystray.MenuItem("Jarvis openen", toon, default=True),
            pystray.MenuItem("Nu luisteren", lambda *_: self.oor.luister_nu()),
            pystray.MenuItem("Bel mijn gsm", lambda *_: threading.Thread(target=lambda: self.brein.bel("verder"), daemon=True).start()),
            pystray.MenuItem("Instellingen", lambda *_: self.ui(self.open_instellingen)),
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
        sys.exit(0)
    try:
        App().start(achtergrond="--achtergrond" in sys.argv)
    except Exception:
        log(traceback.format_exc())
        raise
