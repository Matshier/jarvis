// Fase 4: content-studio voor YouTube Shorts: ideeën, scripts, hooks, titels, beschrijving en hashtags.
// Lange teksten gaan naar het studiovenster op de pc of naar Telegram; Jarvis zegt zelf alleen een korte samenvatting.

const INHOUD = /\b(ideeën|ideeen|ideetjes|idee|script|scripts|hook|hooks|caption|captions|titel|titels|hashtags?|beschrijving|thumbnail|tekst voor (een|mijn) (video|short))\b/i;
const MEDIUM = /\b(shorts?|video'?s?|youtube|kanaal|filmpjes?|content|reels?|tiktoks?|vlog)\b/i;
const VERVOLG = /\b(idee|nummer|script|hook|langer|korter|grappiger|anders|nog (een|eens|meer)|uitwerken|werk .* uit|verbeter|herschrijf|maak (het|er))\b/i;

export async function laatsteStudio(env) {
  try { return JSON.parse((await env.GESPREK.get("studio")) || "[]"); } catch { return []; }
}

// Gaat deze vraag over content maken?
export async function isStudioVraag(env, tekst) {
  const t = String(tekst || "");
  if (INHOUD.test(t) && (MEDIUM.test(t) || /\b(script|hooks?|captions?|hashtags?|thumbnail)\b/i.test(t))) return true;
  // vervolg: "werk idee 3 uit", "maak het grappiger" vlak na een studio-antwoord
  const lijst = await laatsteStudio(env);
  const laatste = lijst[lijst.length - 1];
  return Boolean(laatste && Date.now() - laatste.t < 30 * 60000 && VERVOLG.test(t));
}

function soortVan(t) {
  if (/\bscript|uitwerken|werk .* uit|teleprompter|tekst voor\b/i.test(t)) return "script";
  if (/\bhooks?\b/i.test(t)) return "hooks";
  if (/\b(titel|titels|beschrijving|hashtags?|caption|thumbnail)\b/i.test(t)) return "publiceren";
  return "ideeen";
}

const OPDRACHT = {
  ideeen: `Geef 5 ideeën voor YouTube Shorts (tenzij hij een ander aantal vraagt). Per idee, genummerd:
1. Titel van het idee (kort)
   Hook (eerste 2 seconden, letterlijk wat hij zegt of wat je ziet): ...
   Waarom het werkt: één zin
   Moeilijkheid: makkelijk / gemiddeld / moeilijk om te filmen`,
  script: `Schrijf een volledig script voor één YouTube Short van 30 tot 50 seconden (tenzij hij een andere lengte vraagt).
Opbouw:
HOOK (0-2 s): de eerste zin, die moet meteen nieuwsgierig maken
Dan blokken met tijdcodes, bv. "0:02-0:08", met per blok:
  ZEGGEN: letterlijk wat hij zegt (spreektaal, kort, Vlaams-Nederlands tenzij hij Engels vraagt)
  BEELD: wat je ziet / welke shot (close-up, scherm-opname, ...)
EINDE: een sterke afsluiter of loop terug naar het begin (Shorts worden vaak herhaald), plus een korte call-to-action.
Daarna: TITEL (max 60 tekens), BESCHRIJVING (1-2 zinnen) en 5 HASHTAGS (incl. #shorts).`,
  hooks: `Geef 10 verschillende hooks (openingszinnen van max 2 seconden) voor een YouTube Short over dit onderwerp.
Wissel af: een vraag, een gewaagde bewering, "POV:", een getal, een cliffhanger, iets visueels. Genummerd, één regel per hook.`,
  publiceren: `Maak alles om de Short te publiceren:
- 5 TITELS om uit te kiezen (max 60 tekens, nieuwsgierig makend, geen clickbait-leugens)
- BESCHRIJVING (2-3 zinnen)
- 8 HASHTAGS (incl. #shorts), de belangrijkste eerst
- THUMBNAIL/eerste-frame idee: wat staat er groot in beeld + max 4 woorden tekst`,
};

export async function studioVraag(env, tekst, { model, herinneringen = "", aanspreking = "sir" }) {
  if (!(await isStudioVraag(env, tekst))) return null;
  const lijst = await laatsteStudio(env);
  const vorige = lijst.slice(-2).map((x) => `### ${x.titel}\n${x.tekst}`).join("\n\n");
  const soort = soortVan(tekst);
  const r = await env.AI.run(model, {
    max_tokens: 1100,
    messages: [
      {
        role: "system",
        content: `Je bent J.A.R.V.I.S., de assistent van een jonge YouTuber uit Vlaanderen die YouTube Shorts maakt. Je bent een ervaren Shorts-strateeg: je weet dat de eerste 1-2 seconden alles bepalen, dat korte zinnen en snelle beeldwissels werken, en dat een goede loop kijktijd geeft.
${OPDRACHT[soort]}

Kwaliteit: wees CONCREET en ORIGINEEL. Geen vage ideeën als "mijn dag met X" of "een grap": elk idee heeft één duidelijk verrassend of visueel moment dat je in 1 seconde snapt.
Slechte hook: "Hey, ik heb een AI-assistent." Goede hook: "Mijn AI belt me elke ochtend op... en vandaag weigerde hij." of "Ik vroeg mijn AI om mijn kamer op te ruimen."
"Waarom het werkt" noemt iets specifieks (nieuwsgierigheid, herkenbaarheid, loop, verrassing), niet "het is interessant".
Hashtags zonder spaties (#jarvis, niet # Jarvis).

Regels: schrijf in het Nederlands (Vlaams mag), tenzij hij Engels vraagt. Geen inleiding of uitleg vooraf, begin meteen. Geen markdown-sterretjes of #-koppen (hashtags mogen wel). Verzin geen statistieken of feiten.
Weet je niet waarover zijn kanaal gaat (niet in de vraag, niet in de herinneringen hieronder) en vraagt hij ideeën, kies dan zelf een brede mix (tech/AI, school, sport, humor) en vraag op het einde in één zin waarover zijn kanaal gaat. Bij een script of hooks vraag je dat NIET.${herinneringen ? `

Wat je over hem weet uit eerdere gesprekken (gebruik als het past, bv. zijn kanaalonderwerp):
${herinneringen}` : ""}${vorige ? `

Wat je eerder in de studio voor hem maakte (hij kan ernaar verwijzen, bv. "idee 3" of "maak het grappiger"):
${vorige}` : ""}`,
      },
      { role: "user", content: tekst },
    ],
  });
  const inhoud = String(r.response || "").replace(/\*\*/g, "").trim();
  if (!inhoud) return null;
  const titels = { ideeen: "Ideeën voor Shorts", script: "Script voor een Short", hooks: "Hooks", publiceren: "Titels, beschrijving en hashtags" };
  const item = { t: Date.now(), soort, titel: titels[soort], vraag: tekst, tekst: inhoud };
  lijst.push(item);
  await env.GESPREK.put("studio", JSON.stringify(lijst.slice(-10)));
  const aan = aanspreking ? `, ${aanspreking}` : "";
  const kort = {
    ideeen: `Ik heb een paar ideeën voor je klaargezet${aan}. Kies er één en zeg bijvoorbeeld: werk idee twee uit.`,
    script: `Je script staat klaar${aan}, met hook, tijdcodes, titel en hashtags.`,
    hooks: `Tien hooks staan klaar${aan}. Kies de sterkste.`,
    publiceren: `Titels, beschrijving en hashtags staan klaar${aan}.`,
  }[soort];
  return { ...item, kort };
}
