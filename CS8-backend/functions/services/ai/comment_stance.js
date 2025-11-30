// comment_stance.js —— Comment stance detection and scoring (CommonJS, compatible with existing SDK)

/**
 * Build a stance detector using OpenAI Chat Completions
 * @param {OpenAI} openai Initialized OpenAI client (from index.js)
 * @returns {Function} analyze({ tweet, comment }) -> { stance, evidence_tone, confidence, flags }
 */
function buildAnalyzeStance(openai) {
  const { callOpenAI } = require('../../utils/openaiLimiter');
  // Construct messages
  function buildMessages(tweet, comment) {
    return [
      {
        role: "system",
        content:
          "You are a stance detector for social media. Classify a COMMENT's stance about the truthfulness of a TWEET. Output JSON only."
      },
      {
        role: "user",
        content: `TWEET:
${tweet}

COMMENT:
${comment}

OUTPUT JSON SCHEMA (no extra text):
{
  "stance": "supports_truth | supports_fake | unclear",
  "evidence_tone": "strong | medium | weak",
  "confidence": 0.0-1.0,
  "flags": ["sarcasm","rhetorical","meme","offtopic","low_quality","translation_needed","uncivil"]
}

Rules:
- supports_truth: argues the tweet is true / debunks 'fake' claims about it.
- supports_fake: argues the tweet is false/misleading.
- unclear: off-topic, sarcasm, only emotion, insufficient info.
- evidence_tone: strong (links/data/institutions), medium (some reasons), weak (bare assertion).
- confidence is your certainty [0,1].
- flags as applicable.
Return JSON ONLY.`
      }
    ];
  }

  // Safely parse JSON to avoid errors caused by extra model output
  function safeParseJson(text) {
    if (!text) return null;
    try {
      return JSON.parse(text);
    } catch (_) {
      // Extract the first JSON block wrapped in {}
      const start = text.indexOf("{");
      const end = text.lastIndexOf("}");
      if (start >= 0 && end > start) {
        try {
          return JSON.parse(text.slice(start, end + 1));
        } catch (_) {
          return null;
        }
      }
      return null;
    }
  }

  return async function analyze({ tweet, comment }) {
    if (!tweet || !comment) throw new Error("tweet/comment is required");

    const resp = await openai.chat.completions.create({
      model: "gpt-4o", // or "gpt-4" / "gpt-4o-mini", depending on available models for your key
      messages: buildMessages(tweet, comment),
      temperature: 0.2
    });

    const raw = resp.choices?.[0]?.message?.content || "";
    const parsed = safeParseJson(raw);

    if (!parsed) {
      throw new Error("Failed to parse stance JSON: " + raw);
    }
    return parsed; // { stance, evidence_tone, confidence, flags }
  };
}

/**
 * Convert stance detection results into numeric form for downstream aggregation
 * @param {{ stance:string, evidence_tone:string, confidence:number, flags?:string[] }} r
 * @returns {{ y:number, w:number, score:number }}
 */
function scoreFromStance(r) {
  const { stance, evidence_tone, confidence, flags = [] } = r || {};

  const y =
    stance === "supports_truth" ? 1 :
    stance === "supports_fake"  ? -1 : 0;

  const alpha = { strong: 1.0, medium: 0.7, weak: 0.4 }[evidence_tone] ?? 0.4;

  const penalties = {
    sarcasm: 0.7, rhetorical: 0.8, meme: 0.6,
    offtopic: 0.3, low_quality: 0.5,
    translation_needed: 0.6, uncivil: 0.7
  };
  const penaltyRaw = (flags || []).reduce((p, f) => p * (penalties[f] ?? 1), 1);
  const penalty = Math.max(0.2, Math.min(1, penaltyRaw)); 

  let w = Math.max(0, Math.min(1, (alpha * (confidence ?? 0)) * penalty));
  w=Number(w.toFixed(3));
  let score = y * w; // [-1, 1]
  //Keep only the score and w to three decimal places
  score = Number(score.toFixed(3));
  return { y, w, score };
}

module.exports = { buildAnalyzeStance, scoreFromStance };
