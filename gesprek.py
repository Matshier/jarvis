"""Gesprek-modus: na de briefing luistert Jarvis en beantwoordt hij gesproken vragen.

Flow: luisteren -> opname naar de Jarvis-chatbot op Cloudflare (die herkent de spraak en bedenkt
      een antwoord) -> antwoord zin per zin inspreken en afspelen -> opnieuw luisteren.
"""
import asyncio
import re
import time
from pathlib import Path

import os

import httpx
import numpy as np

DEBUG = bool(os.environ.get("JARVIS_DEBUG"))
_t0 = time.monotonic()


def log(tekst: str):
    print(f"[{time.monotonic() - _t0:6.1f}s] {tekst}", flush=True)

RATE = 16000                  # we vragen 16 kHz mono aan
STIL_NA_SPRAAK = 0.7          # seconden stilte = einde van je zin
MIN_SPRAAK = 0.35             # korter dan dit is ruis
MAX_ZIN = 10                  # seconden
WACHT_OP_VRAAG = 25           # seconden zonder vraag -> ophangen
MAX_GESPREK = 8 * 60          # seconden
STOP = re.compile(r"(nee|neen|nee dank je( wel)?|nee bedankt|nee merci|niks|nee niks|dat is alles|dat was het|"
                  r"bedankt|merci|dank je( wel)?|doei|dag|salut|stop|ophangen|tot later)( jarvis)?")


def is_stop(tekst: str) -> bool:
    return bool(STOP.fullmatch(re.sub(r"[^\w ]", "", tekst.lower()).strip()))

class Oor:
    """Zet binnenkomende geluidsframes om in losse zinnen."""

    def __init__(self, rate: int):
        self.rate = rate
        self.zinnen: asyncio.Queue[bytes] = asyncio.Queue()
        self.doof = True          # tijdens het praten van Jarvis niet luisteren
        self.doof_tot = 0.0
        self.ruis = 300.0
        self._reset()

    def _reset(self):
        self.buf = bytearray()
        self.voor = bytearray()   # klein stukje van vlak voor je begon te praten
        self.spraak_s = 0.0
        self.stil_s = 0.0
        self.bezig = False
        self.luid_op_rij = 0

    async def lees_bestand(self, pad: Path, stop: asyncio.Event):
        """Lees het binnenkomende geluid uit het bestand waar ffmpeg het naartoe schrijft."""
        pos = 0
        rest = b""
        while not stop.is_set():
            await asyncio.sleep(0.1)
            try:
                with open(pad, "rb") as f:
                    f.seek(pos)
                    nieuw = f.read()
            except FileNotFoundError:
                continue
            pos += len(nieuw)
            data = rest + nieuw
            stuk = 320  # 10 ms
            n = len(data) // stuk * stuk
            for i in range(0, n, stuk):
                self.frame(data[i:i + stuk])
            rest = data[n:]

    def luister(self, aan: bool):
        if aan:
            self.doof_tot = time.monotonic() + 0.4   # galm van Jarvis' eigen stem negeren
            self._reset()
        self.doof = not aan

    def frame(self, data: bytes):
        s = np.frombuffer(data[: len(data) // 2 * 2], np.int16) if data else np.zeros(0, np.int16)
        rms = float(np.sqrt(np.mean(s.astype(np.float32) ** 2))) if s.size else 0.0
        drempel = max(700.0, self.ruis * 3)
        luid = rms > drempel
        if not luid and not self.bezig and s.size:
            self.ruis = 0.98 * self.ruis + 0.02 * rms   # ruisniveau van de lijn bijhouden
        if DEBUG:
            self._dbg_max = max(getattr(self, "_dbg_max", 0.0), rms)
            if time.monotonic() - getattr(self, "_dbg_t", 0) > 3:
                log(f"[oor] max_volume={self._dbg_max:.0f} ruis={self.ruis:.0f} drempel={drempel:.0f} "
                    f"{'DOOF' if self.doof else 'luistert'}{' (je praat)' if self.bezig else ''}")
                self._dbg_t, self._dbg_max = time.monotonic(), 0.0
        if self.doof or time.monotonic() < self.doof_tot or s.size == 0:
            return
        duur = s.size / self.rate
        if not self.bezig:
            self.voor += data
            self.voor = self.voor[-int(self.rate * 0.4) * 2:]
            self.luid_op_rij = self.luid_op_rij + 1 if luid else 0
            if self.luid_op_rij >= 3:
                self.bezig = True
                self.buf = bytearray(self.voor)
            return
        self.buf += data
        if luid:
            self.spraak_s += duur
            self.stil_s = 0.0
        else:
            self.stil_s += duur
        lengte = len(self.buf) / 2 / self.rate
        if self.stil_s >= STIL_NA_SPRAAK or lengte >= MAX_ZIN:
            if self.spraak_s >= MIN_SPRAAK:
                log(f"Zin gehoord: {lengte:.1f}s opname, {self.spraak_s:.1f}s spraak")
                self.zinnen.put_nowait(bytes(self.buf))
            self._reset()


def naar_wav(pcm: bytes) -> str:
    import base64, io, wave
    b = io.BytesIO()
    with wave.open(b, "wb") as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(RATE); w.writeframes(pcm)
    return base64.b64encode(b.getvalue()).decode()


async def vraag_jarvis(cfg: dict, pcm: bytes, geschiedenis: list) -> dict:
    """Stuur je opgenomen vraag naar de Jarvis-chatbot: die herkent de spraak en bedenkt het antwoord."""
    async with httpx.AsyncClient(timeout=45) as http:
        r = await http.post(cfg["vraag_url"], headers={"X-Jarvis-Secret": cfg["vraag_secret"]},
                            json={"audio": naar_wav(pcm), "geschiedenis": geschiedenis})
        r.raise_for_status()
        return r.json()


def in_zinnen(tekst: str) -> list:
    zinnen = [z.strip() for z in re.split(r"(?<=[.!?])\s+", tekst) if z.strip()]
    return zinnen or [tekst]


async def voer_gesprek(calls, wie, cfg: dict, spreek, klaar: asyncio.Event, opgehangen: asyncio.Event,
                       oor: Oor, map_: Path):
    """Draait na de briefing: luisteren, vraag naar Cloudflare, antwoord zin per zin uitspreken."""
    geschiedenis: list = []
    start = time.monotonic()
    teller = 0

    async def zeg(tekst: str):
        # Alle zinnen tegelijk laten inspreken, en de eerste afspelen zodra die klaar is.
        nonlocal teller
        taken = []
        for zin in in_zinnen(tekst):
            teller += 1
            pad = map_ / f"zin{teller % 8}.mp3"
            taken.append((asyncio.ensure_future(spreek(zin, pad)), pad))
        oor.luister(False)
        for taak, pad in taken:
            await taak
            if opgehangen.is_set():
                break
            await speel_af(calls, wie, pad, opgehangen)
        oor.luister(True)
        log("Luisteren...")

    moment = map_ / "momentje.mp3"
    if not moment.exists():
        await spreek("Momentje.", moment)
    log("Luisteren naar je vraag...")
    oor.luister(True)
    while not opgehangen.is_set() and time.monotonic() - start < MAX_GESPREK:
        zin_taak = asyncio.ensure_future(oor.zinnen.get())
        weg_taak = asyncio.ensure_future(opgehangen.wait())
        done, _ = await asyncio.wait({zin_taak, weg_taak}, timeout=WACHT_OP_VRAAG,
                                     return_when=asyncio.FIRST_COMPLETED)
        weg_taak.cancel()
        if opgehangen.is_set():
            zin_taak.cancel()
            log("Je hebt opgehangen.")
            return
        if zin_taak not in done:
            zin_taak.cancel()
            log("Geen vraag gehoord, ophangen.")
            await zeg("Ik hoor niets meer. Een fijne dag gewenst.")
            return
        pcm = zin_taak.result()
        oor.luister(False)
        await calls.play(wie, str(moment))
        t = time.monotonic()
        try:
            r = await vraag_jarvis(cfg, pcm, geschiedenis)
        except Exception as fout:
            log(f"Vraag mislukt: {fout}")
            r = {"vraag": "?", "antwoord": "Sorry, mijn hersenen zijn even onbereikbaar."}
        vraag, antwoord = r.get("vraag", ""), r.get("antwoord", "")
        log(f"Jij: {vraag!r} -> Jarvis: {antwoord!r} ({time.monotonic() - t:.1f}s)")
        if r.get("stop"):
            await zeg("Prima. Een fijne dag gewenst.")
            return
        if not antwoord:
            oor.luister(True)
            continue
        geschiedenis += [{"role": "user", "content": vraag}, {"role": "assistant", "content": antwoord}]
        await zeg(antwoord + " Nog iets?")
    log("Gesprek klaar" + (" (opgehangen)." if opgehangen.is_set() else "."))


def opname_stream(pad: Path):
    """Laat ntgcalls jouw stem via ffmpeg als ruwe 16 kHz-audio naar een bestand schrijven."""
    from ntgcalls import MediaSource
    from pytgcalls.list_to_cmd import list_to_cmd
    from pytgcalls.types.raw import AudioParameters, AudioStream, Stream
    pad.unlink(missing_ok=True)
    cmd = ["ffmpeg", "-y", "-loglevel", "quiet", "-f", "s16le", "-ar", str(RATE), "-ac", "1", "-i", "pipe:0",
           "-f", "s16le", "-flush_packets", "1", str(pad)]
    return Stream(
        microphone=AudioStream(media_source=MediaSource.SHELL, path=list_to_cmd(cmd),
                               parameters=AudioParameters(RATE, 1)),
        speaker=None, camera=None, screen=None)


def duur(pad) -> float:
    """Lengte van een mp3 in seconden (via ffprobe)."""
    import subprocess
    uit = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(pad)],
                         capture_output=True, text=True).stdout.strip()
    try:
        return float(uit)
    except ValueError:
        return 10.0


async def speel_af(calls, wie, pad, opgehangen: asyncio.Event):
    """Speel een mp3 af in het gesprek en wacht tot hij gedaan is (of tot er opgehangen wordt)."""
    await calls.play(wie, str(pad))
    await wacht_op(opgehangen, duur(pad) + 0.4)


async def wacht_op(ev: asyncio.Event, timeout: float):
    try:
        await asyncio.wait_for(ev.wait(), timeout)
    except asyncio.TimeoutError:
        pass
