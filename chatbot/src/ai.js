// Slimme AI-schakelaar.
// Normaal: Cloudflare Workers AI (gratis 10.000 "neurons" per dag, reset om 00:00 UTC).
// Is dat tegoed op en is er een GROQ_KEY (gratis account op console.groq.com)? Dan neemt Groq het over.
// Geen Groq? Dan een duidelijke melding in plaats van een foutcode.

export class TegoedOp extends Error {
  constructor() {
    super("tegoed op");
    this.tegoedOp = true;
  }
}

export const TEGOED_OP_TEKST = "Mijn gratis denkkracht voor vandaag is op. Om 1 uur 's nachts krijg ik nieuw tegoed, dan werk ik weer.";

// Per Cloudflare-model een rij Groq-modellen: bestaat de eerste niet (meer), dan de volgende.
const GROQ_MODEL = {
  "@cf/meta/llama-3.3-70b-instruct-fp8-fast": ["llama-3.3-70b-versatile", "openai/gpt-oss-120b", "llama-3.1-8b-instant"],
  "@cf/meta/llama-4-scout-17b-16e-instruct": ["meta-llama/llama-4-scout-17b-16e-instruct", "meta-llama/llama-4-maverick-17b-128e-instruct", "llama-3.3-70b-versatile", "openai/gpt-oss-120b", "llama-3.1-8b-instant"],
};
const GROQ_BEELD = ["meta-llama/llama-4-scout-17b-16e-instruct", "meta-llama/llama-4-maverick-17b-128e-instruct"];
const GROQ_WHISPER = "whisper-large-v3-turbo";

const vandaagUtc = () => new Date().toISOString().slice(0, 10);
const isOp = (e) => /\b4006\b|daily free allocation/i.test(String(e?.message || e));

export function slimmeAI(env) {
  const echt = env.AI;
  return {
    async run(model, input) {
      const opSinds = await env.GESPREK.get("ai:op");
      if (opSinds !== vandaagUtc()) {
        try {
          return await echt.run(model, input);
        } catch (e) {
          if (!isOp(e)) throw e;
          await env.GESPREK.put("ai:op", vandaagUtc(), { expirationTtl: 2 * 86400 });
        }
      }
      if (env.GROQ_KEY) {
        if (model.includes("whisper")) return groqWhisper(env, input);
        if (GROQ_MODEL[model]) return groqChat(env, GROQ_MODEL[model], input);
      }
      throw new TegoedOp();
    },
  };
}

const ontbreekt = new Set(); // Groq-modellen die er niet (meer) zijn: niet telkens opnieuw proberen

async function groqChat(env, modellen, input) {
  const metBeeld = input.messages.some((m) => Array.isArray(m.content) && m.content.some((c) => c.type === "image_url"));
  const rij = metBeeld ? modellen.filter((m) => GROQ_BEELD.includes(m)) : modellen;
  let fout;
  for (const model of rij) {
    if (ontbreekt.has(model) && model !== rij[rij.length - 1]) continue;
    try {
      return await groqChatEen(env, model, input);
    } catch (e) {
      fout = e;
      if (/\b(404|model_not_found|decommissioned)\b/.test(String(e.message))) ontbreekt.add(model);
      if (!/\b(404|model_not_found|decommissioned)\b/.test(String(e.message))) throw e;
    }
  }
  throw fout || new Error("geen Groq-model met beeld beschikbaar");
}

async function groqChatEen(env, model, { messages, tools, max_tokens }) {
  const body = { model, messages, max_tokens: max_tokens || 500, temperature: 0.6 };
  if (tools?.length) body.tools = tools.map((t) => ({ type: "function", function: t }));
  const r = await fetch("https://api.groq.com/openai/v1/chat/completions", {
    method: "POST",
    headers: { authorization: `Bearer ${env.GROQ_KEY}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (r.status === 429) throw new TegoedOp();
  if (!r.ok) throw new Error(`groq ${r.status}: ${(await r.text()).slice(0, 200)}`);
  const m = (await r.json()).choices?.[0]?.message || {};
  return {
    response: String(m.content || "").replace(/[\u2010-\u2013]/g, "-").replace(/\u202f|\u00a0/g, " "),
    tool_calls: (m.tool_calls || []).map((c) => ({ name: c.function?.name, arguments: c.function?.arguments })),
  };
}

async function groqWhisper(env, { audio, language, initial_prompt }) {
  const bytes = Uint8Array.from(atob(audio), (c) => c.charCodeAt(0));
  const f = new FormData();
  f.append("file", new Blob([bytes], { type: "audio/wav" }), "vraag.wav");
  f.append("model", GROQ_WHISPER);
  if (language) f.append("language", language);
  f.append("prompt", "Vlaamse vragen en opdrachten aan Jarvis.");
  const r = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", {
    method: "POST",
    headers: { authorization: `Bearer ${env.GROQ_KEY}` },
    body: f,
  });
  if (r.status === 429) throw new TegoedOp();
  if (!r.ok) throw new Error(`groq-whisper ${r.status}: ${(await r.text()).slice(0, 200)}`);
  return { text: (await r.json()).text || "" };
}
