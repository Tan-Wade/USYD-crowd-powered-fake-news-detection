// functions/identity_score.js  —— CommonJS + reuse externally provided OpenAI instance

/**
 * Factory function: pass in an already initialized OpenAI client and get quantifyIdentity(label, topic)
 * Avoids reinitializing OpenAI in multiple files.
 */
function buildQuantifyIdentity(openaiClient) {
  if (!openaiClient) {
    throw new Error("openaiClient is required");
  }

  /**
   * Quantify how authoritative/relevant an identity_label is for a topic
   * @param {string} label  e.g. "nutrition professor"
   * @param {string} topic  e.g. "childhood obesity"
   * @returns {Promise<number>} number between 0 and 1 with two decimal places
   */
  return async function quantifyIdentity(label, topic = "general") {
    if (!label || typeof label !== "string") {
      throw new Error("label is required and must be a string");
    }

    const prompt = `
You are given an identity label and a topic.
Please output only one number between 0 and 1 (with 2 decimal places).
This number represents how authoritative and relevant the identity is
to the topic.

Identity: "${label}"
Topic: "${topic}"
Output:`;

    const completion = await openaiClient.chat.completions.create({
      model: "gpt-4o-mini",
      messages: [{ role: "user", content: prompt }],
      temperature: 0, // stable output
    });

    const raw =
      (completion.choices &&
        completion.choices[0] &&
        completion.choices[0].message &&
        completion.choices[0].message.content) ||
      "";
    const text = String(raw).trim();

    const num = Number(text);
    if (Number.isNaN(num) || num < 0 || num > 1) {
      throw new Error(`Model returned invalid score: "${text}"`);
    }

    // Return number with two decimal places
    return Number(num.toFixed(2));
  };
}

module.exports = { buildQuantifyIdentity };
