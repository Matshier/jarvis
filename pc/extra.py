"""Fase 8: lamp via wifi, licht dat meekleurt met scherm/tv/camera, en de Ring-deurbel."""
import asyncio
import base64
import colorsys
import io
import json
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


# ---------------------------------------------------------------- Ring-deurbel
class RingBel:
    """Zegt het als er iemand aanbelt. De inlogsleutel staat versleuteld op deze pc (Windows DPAPI)."""
    BESTAND = MAP / "ring.bin"

    def __init__(self, app, log):
        self.app, self.log = app, log
        self.lus = None
        self.ring = self.auth = self.luisteraar = None
        self.gezien = {}
        self.status = "niet gekoppeld"
        self._wacht = None

    # -- geheim bewaren
    def _bewaar(self, token):
        import win32crypt
        self.BESTAND.write_bytes(win32crypt.CryptProtectData(json.dumps(token).encode(), "jarvis-ring", None, None, None, 0))

    def _lees(self):
        if not self.BESTAND.exists():
            return None
        import win32crypt
        return json.loads(win32crypt.CryptUnprotectData(self.BESTAND.read_bytes(), None, None, None, 0)[1])

    # -- eigen async-lus
    def _doe(self, coro, timeout=40):
        if not self.lus:
            self.lus = asyncio.new_event_loop()
            threading.Thread(target=self.lus.run_forever, daemon=True).start()
        return asyncio.run_coroutine_threadsafe(coro, self.lus).result(timeout)

    def start(self):
        try:
            token = self._lees()
            if token:
                self._doe(self._begin(token), 60)
        except Exception as e:
            self.status = "opnieuw koppelen nodig" if "Auth" in type(e).__name__ else "even niet bereikbaar"
            self.log("ring:", type(e).__name__)

    def koppel(self, mail, wachtwoord, code=""):
        """Van het koppelscherm. Het wachtwoord wordt nergens bewaard."""
        from ring_doorbell import Requires2FAError

        async def log_in():
            from ring_doorbell import Auth
            auth = Auth("JarvisPC/1.0")
            try:
                return await auth.async_fetch_token(mail, wachtwoord, code or None)
            finally:
                await auth.async_close()
        try:
            token = self._doe(log_in())
        except Requires2FAError:
            return {"code_nodig": True}
        except Exception as e:
            self.log("ring koppelen:", type(e).__name__)
            return {"fout": "Inloggen lukte niet. Kijk je e-mail, wachtwoord of code na."}
        self._bewaar(token)
        try:
            self._doe(self._begin(token), 60)
        except Exception as e:
            self.log("ring starten:", type(e).__name__)
            return {"fout": "Ingelogd, maar Ring reageert even niet. Start Jarvis straks opnieuw."}
        return {"ok": True, "bellen": [d.name for d in self._bellen()]}

    def ontkoppel(self):
        async def dicht():
            if self._wacht:
                self._wacht.cancel()
            if self.luisteraar:
                await self.luisteraar.stop()
            if self.auth:
                await self.auth.async_close()
        try:
            if self.lus:
                self._doe(dicht(), 15)
        except Exception as e:
            self.log("ring ontkoppelen:", type(e).__name__)
        self.ring = self.auth = self.luisteraar = self._wacht = None
        self.BESTAND.unlink(missing_ok=True)
        self.status = "niet gekoppeld"

    def _bellen(self):
        return list(self.ring.video_devices()) if self.ring else []

    async def _begin(self, token):
        from ring_doorbell import Auth, Ring, RingEventListener
        self.auth = Auth("JarvisPC/1.0", token, self._bewaar)
        self.ring = Ring(self.auth)
        await self.ring.async_create_session()
        await self.ring.async_update_data()
        self.status = "gekoppeld"
        self.log("ring: gekoppeld,", len(self._bellen()), "toestel(len)")
        try:  # meteen een seintje bij aanbellen
            fcm = MAP / "ring_melding.bin"
            import win32crypt
            oud = json.loads(win32crypt.CryptUnprotectData(fcm.read_bytes(), None, None, None, 0)[1]) if fcm.exists() else None
            self.luisteraar = RingEventListener(self.ring, oud, lambda c: fcm.write_bytes(
                win32crypt.CryptProtectData(json.dumps(c).encode(), "jarvis-ring", None, None, None, 0)))
            self.luisteraar.add_notification_callback(lambda ev: self._gebeurt(ev.kind, ev.doorbot_id, ev.device_name, ev.id))
            await self.luisteraar.start()
            self.log("ring: directe meldingen aan")
        except Exception as e:
            self.luisteraar = None
            self.log("ring: geen directe meldingen, ik kijk elke 20 s:", type(e).__name__)
        self._wacht = self.lus.create_task(self._kijk())

    async def _kijk(self):
        """Reserve: elke 20 s in de geschiedenis kijken (de eerste keer alleen onthouden)."""
        laatste = {}
        while True:
            for d in self._bellen():
                try:
                    h = await d.async_history(limit=1, kind="ding")
                    if h:
                        if d.id in laatste and laatste[d.id] != h[0]["id"]:
                            self._gebeurt("ding", d.id, d.name, h[0]["id"])
                        laatste[d.id] = h[0]["id"]
                    else:
                        laatste.setdefault(d.id, None)
                except Exception as e:
                    self.log("ring kijken:", type(e).__name__)
            await asyncio.sleep(20 if not (self.luisteraar and self.luisteraar.started) else 120)

    def _gebeurt(self, soort, bel_id, naam, nr):
        beweging = soort == "motion"
        if beweging and not self.app.inst.get("ring_beweging", False):
            return
        if soort not in ("ding", "motion"):
            return
        sleutel, nu = (bel_id, soort), time.time()
        if nu - self.gezien.get(sleutel, 0) < (90 if beweging else 25):  # zelfde bel niet dubbel melden
            return
        self.gezien[sleutel] = nu
        self.log("ring:", soort)
        threading.Thread(target=self.app.deurbel, args=(naam, beweging), daemon=True).start()

    def foto(self):
        """Foto van de deurbel als base64, of None."""
        bellen = self._bellen()
        if not bellen:
            return None
        try:
            b = self._doe(bellen[0].async_get_snapshot(retries=4, delay=2), 25)
            return base64.b64encode(b).decode() if b else None
        except Exception as e:
            self.log("ring foto:", type(e).__name__)
            return None
