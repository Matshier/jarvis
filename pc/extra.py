"""Fase 8: lamp via wifi, licht dat meekleurt met scherm/tv/camera, en de eufy-deurbel."""
import colorsys
import io
import json
import os
import queue
import shutil
import subprocess
import sys
import threading
import time
from pathlib import Path

import httpx

MAP = Path.home() / ".jarvis-pc"


# ---------------------------------------------------------------- lamp rechtstreeks via wifi (Tuya lokaal)
class Lamp:
    """Eén LSC-lamp. Snel via wifi; lukt dat niet, dan traag via de cloud."""

    def __init__(self, brein, log):
        self.brein, self.log = brein, log
        self.d = None
        self.info = None
        self.cloud_t = 0

    def verbind(self, naam=""):
        import tinytuya
        lijst = [x for x in self.brein._post("/lampsleutels", {}, timeout=30) if isinstance(x, dict)]
        if not lijst:
            raise RuntimeError("Ik vind geen kleurenlamp.")
        self.info = next((x for x in lijst if x["naam"].lower() == naam.lower()), lijst[0])
        self.d = None
        if self.info.get("sleutel"):
            r = tinytuya.find_device(self.info["id"])
            if r and r.get("ip"):
                d = tinytuya.BulbDevice(self.info["id"], r["ip"], self.info["sleutel"], version=float(r.get("version") or 3.3))
                d.set_socketPersistent(True)
                d.set_socketTimeout(3)
                if (d.status() or {}).get("dps"):
                    self.d = d
        self.log("lamp:", self.info["naam"], "via wifi" if self.d else "via de cloud (trager)")
        return self

    def stand(self):
        return dict((self.d.status() or {}).get("dps") or {}) if self.d else {}

    def herstel(self, stand):
        if not self.d:
            return
        # eerst kleur/helderheid terug, dan pas aan/uit
        rest = {k: v for k, v in stand.items() if k in ("21", "22", "23", "24")}
        if rest:
            self.d.set_multiple_values(rest)
            time.sleep(.3)
        if "20" in stand:
            self.d.set_value("20", stand["20"])

    def kleur(self, h, s, v):
        """h, s, v van 0 tot 1"""
        v = max(.02, min(1, v))
        if self.d:
            r = self.d.set_hsv(h, s, v)
            if r and r.get("Error"):
                raise RuntimeError(r["Error"])
        elif time.time() - self.cloud_t > 5:  # de gratis cloud heeft een maandlimiet
            self.cloud_t = time.time()
            self.brein._post("/lampkleur", {"naam": self.info["naam"], "h": h * 360, "s": s * 100, "v": v * 100}, timeout=15)

    def aan(self):
        if self.d:
            self.d.turn_on()

    def sluit(self):
        if self.d:
            self.d.close()
        self.d = None


def hoofdkleur(beeld):
    """PIL-beeld -> (h, s, v). Felle kleuren tellen zwaarder dan grijs, zodat de sfeer klopt."""
    import numpy as np
    a = np.asarray(beeld.convert("RGB").resize((48, 27)), dtype=float).reshape(-1, 3) / 255
    mx, mn = a.max(1), a.min(1)
    w = (mx - mn) * mx + .02
    r, g, b = (a * w[:, None]).sum(0) / w.sum()
    h, s, _ = colorsys.rgb_to_hsv(r, g, b)
    return h, min(1, s * 1.5), float(mx.mean())


class SfeerLicht:
    """Lamp volgt je scherm, je tv of een kleur van de webcam. Zet daarna alles terug zoals het stond."""

    def __init__(self, app, log):
        self.app, self.log = app, log
        self.bron = None
        self.stop_nu = threading.Event()
        self.draad = None
        self.slot = threading.Lock()
        self.cam = None

    def start(self, bron):
        with self.slot:
            self._stop()
            self.stop_nu = threading.Event()
            self.bron, self.cam = bron, None
            self.draad = threading.Thread(target=self._draai, args=(bron, self.stop_nu), daemon=True)
            self.draad.start()

    def stop(self):
        with self.slot:
            return self._stop()

    def _stop(self):
        was = self.bron
        self.bron = None
        self.stop_nu.set()
        if self.draad and self.draad is not threading.current_thread():
            self.draad.join(timeout=8)
        self.draad = None
        return was

    def _draai(self, bron, stop):
        lamp, stand = Lamp(self.app.brein, self.log), {}
        try:
            lamp.verbind()
            stand = lamp.stand()
            lamp.aan()
            {"scherm": self._scherm, "tv": self._tv, "camera": self._camera}[bron](lamp, stop)
        except Exception as e:
            self.log("sfeerlicht:", type(e).__name__, e)
            if not stop.is_set():
                self.app.chat("Jarvis", f"Het sfeerlicht stopte: {e}")
        finally:
            try:
                if stand:
                    lamp.herstel(stand)
                lamp.sluit()
            except Exception as e:
                self.log("lamp terugzetten:", e)
            if self.bron == bron and self.stop_nu is stop:
                self.bron = None
            self.app.js(f"jarvis.sfeer({json.dumps(self.bron)})")

    def _volg(self, lamp, stop, haal, pauze, vloei=.35, helder=.75):
        nu, laatst, fouten = None, None, 0
        while not stop.wait(pauze):
            doel = haal()
            if doel is None:
                continue
            h, s, v = doel
            r = colorsys.hsv_to_rgb(h, s, v * helder)
            nu = r if nu is None else tuple(a + (b - a) * vloei for a, b in zip(nu, r))
            if laatst and max(abs(a - b) for a, b in zip(nu, laatst)) < .025:
                continue
            try:
                lamp.kleur(*colorsys.rgb_to_hsv(*nu))
                laatst, fouten = nu, 0
            except Exception:
                fouten += 1
                if fouten > 8:
                    raise RuntimeError("je lamp antwoordt niet meer")

    def _scherm(self, lamp, stop):
        import mss
        from PIL import Image
        with mss.mss() as m:
            vak = m.monitors[1]

            def haal():
                b = m.grab(vak)
                return hoofdkleur(Image.frombuffer("RGB", b.size, b.bgra, "raw", "BGRX", 0, 1).reduce(8))
            self._volg(lamp, stop, haal, .25)

    def camera_kleur(self, r, g, b):
        self.cam = (time.time(), r / 255, g / 255, b / 255)

    def _camera(self, lamp, stop):
        def haal():
            if not self.cam or time.time() - self.cam[0] > 3:
                return None
            h, s, v = colorsys.rgb_to_hsv(*self.cam[1:])
            return h, min(1, s * 1.7), v
        self._volg(lamp, stop, haal, .25)

    def _tv(self, lamp, stop):
        """Speelt de tv iets af: lamp zacht in de kleur van de film/video. Pauze: licht gaat aan."""
        from PIL import Image
        wens = str(self.app.inst.get("tv_naam", "")).strip().lower()
        tvs = [c for c in self.app.speakers.zoek() if self.app.speakers._is_tv(c)]
        tvs = [c for c in tvs if wens in c.cast_info.friendly_name.lower()] or tvs
        if not tvs:
            raise RuntimeError("ik vind geen tv op je wifi. Staat hij aan?")
        for c in tvs:
            try:
                c.wait(timeout=6)
            except Exception as e:
                self.log("tv:", c.cast_info.friendly_name, e)
        kleur, vorig, toestand = None, None, None
        while not stop.wait(2):
            st = None
            for c in tvs:
                m = c.media_controller.status
                if m.player_state in ("PLAYING", "BUFFERING", "PAUSED"):
                    st = m
                    break
            nieuw = "uit" if st is None else "pauze" if st.player_state == "PAUSED" else "speelt"
            plaat = st.images[0].url if st and st.images else None
            if nieuw == toestand and plaat == vorig:
                continue
            if plaat and plaat != vorig:
                try:
                    kleur = hoofdkleur(Image.open(io.BytesIO(httpx.get(plaat, timeout=8, follow_redirects=True).content)))
                except Exception as e:
                    self.log("tv-beeld:", e)
                    kleur = None
            toestand, vorig = nieuw, plaat
            if nieuw == "speelt":
                h, s, _ = kleur or (.7, .8, 1)
                lamp.kleur(h, max(.5, s), .22)
            else:
                lamp.kleur(.09, .45, .7 if nieuw == "pauze" else .45)
            self.log("tv-licht:", nieuw)


# ---------------------------------------------------------------- eufy-deurbel
class DeurBel:
    """Zegt het als er iemand aanbelt. Praat met eufy via eufy/brug_klaar.mjs (Node.js).
    De sessie staat versleuteld op deze pc (Windows DPAPI). Het wachtwoord wordt niet bewaard."""
    BESTAND = MAP / "eufy.bin"
    BRUG = Path(getattr(sys, "_MEIPASS", Path(__file__).parent)) / "eufy" / "brug_klaar.mjs"

    def __init__(self, app, log):
        self.app, self.log = app, log
        self.p = None
        self.bellen, self.gezien, self.fotos = [], {}, {}
        self.gekoppeld = False
        self.status = "niet gekoppeld"
        self.antwoord = queue.Queue()
        self.vraagt = None       # "code" of "captcha" tijdens het koppelen
        self.mail, self.data, self.nr = "", {}, 0
        self.slot = threading.Lock()

    # -- geheim bewaren
    def _bewaar(self):
        import win32crypt
        d = json.dumps({"mail": self.mail, "data": self.data}).encode()
        self.BESTAND.write_bytes(win32crypt.CryptProtectData(d, "jarvis-eufy", None, None, None, 0))

    def _lees(self):
        if not self.BESTAND.exists():
            return None
        import win32crypt
        return json.loads(win32crypt.CryptUnprotectData(self.BESTAND.read_bytes(), None, None, None, 0)[1])

    # -- de brug
    def _open(self, wachtwoord=""):
        node = shutil.which("node") or r"C:\Program Files\nodejs\node.exe"
        if not Path(node).exists():
            raise RuntimeError("Installeer eerst Node.js (gratis, nodejs.org) voor de deurbel.")
        self._dicht()
        ff = shutil.which("ffmpeg") or ""
        self.p = subprocess.Popen([node, str(self.BRUG)], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                  text=True, encoding="utf-8", creationflags=0x08000000, env={**os.environ, "FFMPEG": ff})
        threading.Thread(target=self._luister, args=(self.p,), daemon=True).start()
        threading.Thread(target=self._fouten, args=(self.p,), daemon=True).start()
        self._stuur({"doe": "login", "mail": self.mail, "wachtwoord": wachtwoord, "land": "BE", "data": self.data})

    def _dicht(self):
        p, self.p, self.gekoppeld = self.p, None, False
        if p and p.poll() is None:
            p.kill()

    def _stuur(self, d):
        with self.slot:
            self.p.stdin.write(json.dumps(d) + "\n")
            self.p.stdin.flush()

    def _fouten(self, p):
        for r in p.stderr:
            self.log("deurbel:", r.strip()[:80])

    def _luister(self, p):
        for regel in p.stdout:
            try:
                d = json.loads(regel)
            except ValueError:
                continue
            if p is not self.p:
                return
            s = d.get("soort")
            if s == "bewaar":
                self.data = d["data"]
                if self.gekoppeld:
                    self._bewaar()
            elif s in ("bel", "beweging"):
                self._gebeurt(s, d.get("sn"), d.get("naam") or "Voordeur")
            elif s == "foto":
                self.fotos[d["id"]] = d
            elif s == "meldingen":
                self.log("deurbel: meldingen", d.get("staat"))
            elif s in ("code", "captcha", "verbonden", "fout", "verlopen"):
                if s == "verbonden":
                    self.bellen, self.gekoppeld, self.status = d["bellen"], True, "gekoppeld"
                    self.log("deurbel: gekoppeld,", len(self.bellen), "bel(len) van", d.get("toestellen"), "toestel(len)")
                    self._bewaar()
                elif s == "verlopen":
                    self.gekoppeld, self.status = False, "opnieuw koppelen nodig"
                    self.log("deurbel: eufy heeft ons uitgelogd")
                self.antwoord.put(d)
        # gestopt zonder dat wij dat vroegen: na een minuut opnieuw proberen
        if p is self.p and self.gekoppeld:
            self.gekoppeld, self.status = False, "even niet bereikbaar"
            threading.Timer(60, self.start).start()

    def _wacht(self, timeout=60):
        try:
            return self.antwoord.get(timeout=timeout)
        except queue.Empty:
            return {"soort": "fout", "naam": "duurt te lang"}

    def start(self):
        if self.gekoppeld:
            return
        try:
            d = self._lees()
            if d:
                self.mail, self.data = d["mail"], d["data"]
                self._open()
        except Exception as e:
            self.status = "even niet bereikbaar"
            self.log("deurbel starten:", type(e).__name__)

    def koppel(self, mail, wachtwoord, code=""):
        """Van het koppelscherm. Geeft code_nodig, captcha, fout of ok terug."""
        while not self.antwoord.empty():
            self.antwoord.get_nowait()
        try:
            if code and self.vraagt and self.p and self.p.poll() is None:
                self._stuur({"doe": self.vraagt, "code": code})
            else:
                self.mail, self.data, self.vraagt = mail, {}, None
                self._open(wachtwoord)
            d = self._wacht()
        except Exception as e:
            self.log("deurbel koppelen:", type(e).__name__)
            return {"fout": str(e) if isinstance(e, RuntimeError) else "Er ging iets mis. Probeer het nog eens."}
        if d["soort"] in ("code", "captcha"):
            self.vraagt = d["soort"]
            return {"code_nodig": True, "captcha": d.get("beeld"), "opnieuw": d.get("opnieuw", False)}
        self.vraagt = None
        if d["soort"] != "verbonden":
            self._dicht()
            return {"fout": "Inloggen lukte niet. Kijk je e-mail, wachtwoord of code na. Lukt het na twee keer niet, wacht dan een uur."}
        if not self.bellen:
            self.ontkoppel()
            return {"fout": "Ingelogd, maar op dit account staat geen deurbel. Is hij al gedeeld en heb je de uitnodiging aanvaard?"}
        # Verder zonder wachtwoord in het geheugen: zo logt Jarvis nooit vanzelf opnieuw in en vecht hij niet met je gsm-app.
        time.sleep(1)
        self._open()
        if self._wacht()["soort"] != "verbonden":
            return {"fout": "Ingelogd, maar de verbinding viel weg. Probeer het nog eens."}
        return {"ok": True}

    def ontkoppel(self):
        p = self.p
        try:
            if p and p.poll() is None:
                self._stuur({"doe": "weg"})
                p.wait(timeout=8)
        except Exception as e:
            self.log("deurbel ontkoppelen:", type(e).__name__)
        self._dicht()
        self.bellen, self.data = [], {}
        self.BESTAND.unlink(missing_ok=True)
        self.status = "niet gekoppeld"

    def _gebeurt(self, soort, sn, naam):
        beweging = soort == "beweging"
        if beweging and not self.app.inst.get("bel_beweging", False):
            return
        sleutel, nu = (sn, soort), time.time()
        if nu - self.gezien.get(sleutel, 0) < (90 if beweging else 25):  # zelfde bel niet dubbel melden
            return
        self.gezien[sleutel] = nu
        self.log("deurbel:", soort)
        threading.Thread(target=self.app.deurbel, args=(naam, beweging), daemon=True).start()

    def foto(self, vers=False):
        """(base64, live) van de deurbel, of (None, False). vers=True maakt de bel even wakker voor een nieuw beeld."""
        if not (self.gekoppeld and self.bellen):
            return None, False
        self.nr += 1
        nr = self.nr
        try:
            self._stuur({"doe": "foto", "id": nr, "sn": self.bellen[0]["sn"], "vers": vers})
        except OSError:
            return None, False
        for _ in range(180):
            if nr in self.fotos:
                d = self.fotos.pop(nr)
                return d.get("beeld"), bool(d.get("live"))
            time.sleep(.25)
        return None, False
