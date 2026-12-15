"""Jarvis belproef: je tweede Telegram-account belt je hoofdaccount en spreekt een bericht in.

Starten (in de jarvis-map):  .venv\\Scripts\\python.exe belproef.py
"""
import asyncio
import json
import os
from getpass import getpass
from pathlib import Path

import edge_tts
from telethon import TelegramClient
from telethon.sessions import StringSession
from pytgcalls import PyTgCalls, filters
from pytgcalls.types import CallConfig

MAP = Path(__file__).parent
os.environ["PATH"] = str(MAP / "bin") + os.pathsep + os.environ["PATH"]  # ffmpeg/ffprobe

CONFIG = MAP / "config.json"      # api_id, api_hash, wie gebeld wordt (blijft op je pc)
SESSIE = MAP / "sessie.txt"       # inlogsessie van je tweede account: deel dit met niemand!
GELUID = MAP / "proef.mp3"
STEM = "nl-BE-ArnaudNeural"
TEKST = "Goeiemorgen. Hier is Jarvis. Als je dit hoort, werkt de belproef. Tot morgenvroeg!"


def laad_config() -> dict:
    if CONFIG.exists():
        return json.loads(CONFIG.read_text(encoding="utf-8"))
    print("Eerste keer: vul je gegevens van my.telegram.org in (van je TWEEDE account).")
    cfg = {
        "api_id": int(input("api_id: ").strip()),
        "api_hash": getpass("api_hash (je ziet niet wat je typt): ").strip(),
        "bellen_naar": input("Wie moet gebeld worden? (gebruikersnaam hoofdaccount, bv. @naam): ").strip(),
    }
    CONFIG.write_text(json.dumps(cfg, indent=2), encoding="utf-8")
    return cfg


async def main():
    cfg = laad_config()

    print("Stem maken...")
    await edge_tts.Communicate(TEKST, STEM, rate="-6%", pitch="-18Hz").save(str(GELUID))

    sessie = SESSIE.read_text().strip() if SESSIE.exists() else ""
    client = TelegramClient(StringSession(sessie), cfg["api_id"], cfg["api_hash"])
    print("Inloggen met je TWEEDE account (gebruik het telefoonnummer van dat account).")
    await client.start()
    SESSIE.write_text(client.session.save())
    ik = await client.get_me()
    print(f"Ingelogd als {ik.first_name}.")

    calls = PyTgCalls(client)
    klaar = asyncio.Event()

    @calls.on_update(filters.stream_end())
    async def _einde(_, update):
        klaar.set()

    await calls.start()
    print(f"Bellen naar {cfg['bellen_naar']}... neem op je iPhone op!")
    try:
        await calls.play(cfg["bellen_naar"], str(GELUID), CallConfig(timeout=45))
        print("Opgenomen, bericht wordt afgespeeld.")
        try:
            await asyncio.wait_for(klaar.wait(), timeout=60)
        except asyncio.TimeoutError:
            pass
        await asyncio.sleep(1)
        await calls.leave_call(cfg["bellen_naar"])
        print("Klaar! Hoorde je de stem?")
    except Exception as fout:
        print(f"Het bellen lukte niet: {type(fout).__name__}: {fout}")
    finally:
        await client.disconnect()


if __name__ == "__main__":
    asyncio.run(main())
