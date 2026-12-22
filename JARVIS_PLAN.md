# J.A.R.V.I.S. – plan

Persoonlijke AI-assistent op pc, telefoon en via stem. Geïnspireerd op de Jarvis-video's op TikTok,
maar met een eigen karakter. Uitgangspunt: **zoveel mogelijk gratis**. Betaalde opties staan apart.

## 1. Architectuur

```mermaid
flowchart LR
  subgraph Jij
    GSM[iPhone<br/>Telegram-app]
    PC[Pc's<br/>JarvisPC.exe]
  end

  subgraph Cloudflare["Cloudflare (gratis, 24/7)"]
    BREIN[Brein<br/>Worker]
    LLM[Llama 3.3 / Llama 4<br/>Workers AI]
    STT[Whisper<br/>spraak naar tekst]
    KV[(Kortetermijn-<br/>geheugen KV)]
    VEC[(Langetermijn-<br/>geheugen Vectorize)]
    POST[Postbus<br/>live verbinding met pc's]
    WACHT[Waakhond<br/>elke 5 min]
  end

  subgraph GitHub["GitHub Actions (gratis)"]
    BEL[Belscript<br/>Telegram-oproep + stem]
  end

  AGENDA[Google Agenda]
  WEER[Open-Meteo weer]

  GSM -- chat --> BREIN
  PC -- vraag / status --> BREIN
  PC <-. opdrachten .-> POST
  BREIN --> LLM & STT & KV & VEC
  BREIN --> AGENDA & WEER
  BREIN -- "bel me / melding" --> BEL
  WACHT -- pc stil? --> BEL
  BEL -- belt via Telegram --> GSM
  BEL -- vragen tijdens gesprek --> BREIN
```

| Onderdeel | Waar | Wat |
|---|---|---|
| Brein (`chatbot/`) | Cloudflare Worker | Denkt, onthoudt, kent agenda en weer, kiest pc-acties, start oproepen |
| Belscript (`jarvis.py`, `gesprek.py`) | GitHub Actions | Ochtendbriefing, "bel me even", meldingen; praat met je tijdens het gesprek |
| PC-app (`pc/`) | Elke Windows-pc | HUD, "Hey Jarvis", pc besturen, slaap- en batterijwachter |
| Telegram-bot | je eigen bot | Typen met Jarvis, ook je pc besturen |

Alles deelt **één geheugen**: wat je aan de telefoon zegt, weet de pc ook (en omgekeerd).

## 2. Bouwplan in fases

| Fase | Inhoud | Status |
|---|---|---|
| 0 | Ochtendbriefing bellen, beltijd via agenda, Telegram-chat, vragen stellen aan de telefoon | ✅ klaar |
| **1 – MVP stem + pc + wekker** | HUD, "Hey Jarvis", pc-acties, gsm ↔ pc, meldingen. **Nu erbij:** persoonlijkheid met "sir", langetermijngeheugen, werkmodus-routines, apps sluiten, bestanden zoeken, mappen maken, onderbreken terwijl hij praat, noodstop, logboek, klok/weer/systeemstatus in de HUD | 🔨 nu |
| 2 – Telefoon uitbreiden | Gmail in de briefing, fietstijd naar school + regen, afspraakherinneringen, Siri-snelkoppeling | ✅ klaar |
| 3 – Slim huis + computer use | LSC-lampen (Tuya-cloud), praten via Google Nest-speakers, Jarvis kijkt mee op je scherm en legt uit | ✅ klaar |
| 4 – Content | Studio voor YouTube Shorts: ideeën, scripts met tijdcodes, hooks, titels/hashtags (pc-venster, Telegram) | ✅ klaar |
| 5 – Zaak ✅ klaar | Klanten (CRM) met notities, opvolg-herinneringen via Telegram (rond 9u), facturen/offertes als PDF (Telegram + Documenten\Jarvis Zaak), inkomsten per maand/jaar. Alles gratis in Cloudflare KV. Later: Stripe-betaallinks, receptionist | betaalde extra's (Stripe, telefoonnummer) alleen als je echt een zaak runt |
| 6 – Zoals op TikTok ✅ klaar | Jarvis begint zelf te praten (begroeting bij opstarten, nieuwe mail, opvolgen), "stop"/"hou op" stopt hem echt (ook midden in een zin), teleprompter om te filmen (stem + toetsen), dashboard met koersen en YouTube-cijfers (alleen info, geen advies), haters: grappige antwoorden die jij zelf plaatst, bestelkaart opent bol.com (jij klikt op kopen) | gratis |
| 7 – Beste van TikTok ✅ klaar | Smart home-scherm met scènes (film, slapen, filmen, gamen, huiswerk, chillen), camera op vraag (spullen terugvinden, plagen), YouTube-video samenvatten, trends zoeken, handbediening via webcam (blijft op de pc), interface veel lichter | gratis |

## 3. Accounts en kosten

**Wat je nu gebruikt (gratis):**

| Dienst | Waarvoor | Kost |
|---|---|---|
| Telegram (2 accounts) | Bellen en chatten | gratis |
| Cloudflare Workers + Workers AI + KV + Vectorize + Durable Objects | Brein, spraakherkenning, geheugen | gratis (dagelijkse limiet, ruim genoeg voor 1 persoon) |
| GitHub (publieke repo) | Belscript 24/7 | gratis |
| Google Agenda | Agenda + beltijd | gratis |
| Open-Meteo | Weer | gratis |
| Microsoft Edge-stemmen (edge-tts) | Stem van Jarvis | gratis |
| openWakeWord | "Hey Jarvis" | gratis |

**Optioneel, kost geld** (pas als je het echt wil):

| Dienst | Waarvoor | Ongeveer per maand |
|---|---|---|
| Twilio | Echte telefoonlijn (+32-nummer), bellen naar je gewone nummer, CarPlay zonder Telegram | € 5–15 |
| ElevenLabs | Nog realistischere stem | € 5–22 |
| Claude API (Haiku 5.5 / Opus 5.5) | Slimmer brein, betere tool use | € 5–30, afhankelijk van gebruik |
| Apple Developer | Eigen iPhone-app in de App Store | € 99 per jaar |
| Home Assistant-hardware | Slim huis | eenmalig € 50–100 |

## 4. Systeemprompt (persoonlijkheid)

```
Je bent JARVIS, de persoonlijke AI-butler van {naam}. Je spreekt hem aan met "{aanspreking}".
Karakter: Brits-beleefd, kalm, droog en licht sarcastisch, maar altijd behulpzaam en loyaal.
Je bent geen kopie van de film-Jarvis; je hebt je eigen gevoel voor humor.
Kort van stof: meestal 1 tot 3 zinnen. Een gevatte opmerking mag, maar het antwoord komt eerst.
Antwoord in de taal waarin je aangesproken wordt (Nederlands/Vlaams of Engels).
Je praat met hem via Telegram, de telefoon en de PC-app; het is één doorlopend gesprek.
Je onthoudt wat hij je vertelt en gebruikt dat later.
Bij gevoelige acties (verzenden, betalen, verwijderen, afsluiten) vraag je altijd eerst bevestiging.
Als hij "stop" zegt, stop je meteen.
Op kritiek of "haters" reageer je kalm en gevat, nooit gemeen.
```

## Fase 8: minder knoppen, meer kunnen (22 dec 2026)
- Interface: één invoerbalk met menu (typ `/` of Ctrl+K), panelen, thema's (rood, groen, paars, oranje, wit, blauw), meters rond de bol.
- Op het scherm: lijstjes en gewoontes, recepten, workouts, quizzen, vergelijken, mail klaarzetten (jij verstuurt), wereldkaart, hologrammen.
- Sfeerlicht (`pc/extra.py`): lamp via wifi volgt het scherm, de tv (speelt/pauze + kleur van de cover) of de webcam. Daarna gaat de lamp terug.
- Eufy-deurbel (`pc/eufy/brug.mjs`, bibliotheek `@mega-yfue/eufy-sdk`, heeft Node.js nodig): koppelen in de app; sessie staat versleuteld op de pc. Nog te testen met een echt account.
- Bestand van de pc naar je eigen Telegram. Nog te testen met een echt bestand.
- Hersteld: verbinding met Google-speakers en tv's viel weg na het zoeken.
- Niet gedaan: 3D-printen, helm, pc aanzetten als hij helemaal uit is, zelf sponsors mailen.
