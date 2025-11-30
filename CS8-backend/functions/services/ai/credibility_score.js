// functions/credibility_score.js —— CommonJS + reuse externally provided OpenAI instance

/**
 * Factory function: pass in an already initialized OpenAI client and get quantifyCredibility(userProfile)
 * Avoids reinitializing OpenAI in multiple files.
 */
function buildQuantifyCredibility(openaiClient) {
  if (!openaiClient) {
    throw new Error("openaiClient is required");
  }

  /**
   * Quantify the credibility of a user profile
   * @param {object} profile Example:
   * {
   *   identity_label: "nutrition professor",
   *   verified: true,
   *   protected: false,
   *   created_at: "2015-03-20T12:00:00Z",
   *   public_metrics: {
   *     followers_count: 2000,
   *     following_count: 300,
   *     tweet_count: 1500,
   *     like_count: 5000,
   *     media_count: 120,
   *     listed_count: 10
   *   },
   *   description: "Professor of Nutrition at XYZ University",
   *   location: "Sydney, Australia"
   * }
   * @returns {Promise<number>} number between 0 and 1 with two decimal places
   */
  return async function quantifyCredibility(profile) {
    if (!profile || typeof profile !== "object") {
      throw new Error("profile is required and must be an object");
    }

    const prompt = `
You are given a social media user's profile information.
Please output only one number between 0 and 1 (with 2 decimal places).
This number represents how credible and trustworthy this account is,
considering factors such as account age, verification, follower/following ratio,
listed_count, posting activity, and semantic consistency of the identity_label.

Profile JSON:
${JSON.stringify(profile, null, 2)}

Output:
`;

    const completion = await openaiClient.chat.completions.create({
      model: "gpt-4o-mini",
      messages: [{ role: "user", content: prompt }],
      temperature: 0, // stable output
      response_format: { type: "text" }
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
      throw new Error(`Model returned invalid credibility score: "${text}"`);
    }

    return Number(num.toFixed(2));
  };
}

module.exports = { buildQuantifyCredibility };
