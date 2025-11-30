const { onRequest } = require('firebase-functions/v2/https');
const admin = require('firebase-admin');
const { FieldValue } = require('firebase-admin/firestore');
const OpenAI = require('openai');
const { corsMiddleware, setCorsHeaders } = require('../utils/corss');
const { buildQuantifyIdentity } = require('../services/ai/identity_score');
const { buildQuantifyCredibility } = require('../services/ai/credibility_score');

const db = admin.firestore();
const getOpenAIApiKey = () => {
  const key = process.env.OPENAI_API_KEY || '';
  return key.trim().replace(/\r\n/g, '').replace(/\n/g, ''); // Clean newline characters and spaces
};
const openai = new OpenAI({ 
  apiKey: getOpenAIApiKey()
});
try {
  const { callOpenAI } = require('../utils/openaiLimiter');
  const _origCreate = openai.chat.completions.create.bind(openai.chat.completions);
  const mapModel = (m) => {
    if (!m) return m;
    if (String(m).toLowerCase() === 'gpt-4o' && process.env.OPENAI_KEEP_4O !== 'true') {
      return 'gpt-4o-mini';
    }
    return m;
  };
  openai.chat.completions.create = (opts) => {
    const patched = { ...opts, model: mapModel(opts?.model) };
    return callOpenAI(() => _origCreate(patched));
  };
  console.log('[scoreAPI] OpenAI wrapped by limiter');
} catch (e) {
  console.warn('[scoreAPI] limiter not applied:', e?.message || e);
}
const quantifyIdentity = buildQuantifyIdentity(openai);
const quantifyCredibility = buildQuantifyCredibility(openai);

const getIdentityScore = onRequest({
  cors: true
}, async (req, res) => {
  if (req.method === 'OPTIONS') { setCorsHeaders(res); res.status(204).send(''); return; }
  return corsMiddleware(req, res, async () => {
    try {
      const { label, topic } = req.body || {};
      if (!label) { setCorsHeaders(res); return res.status(400).json({ error: "Missing 'label' in request body" }); }
      const score = await quantifyIdentity(label, topic || 'general');
      if (req.query && req.query.save === '1') {
        await db.collection('identity_scores').add({ label, topic: topic || 'general', score, created_at: FieldValue.serverTimestamp() });
      }
      setCorsHeaders(res);
      res.json({ label, topic: topic || 'general', score });
    } catch (err) {
      console.error('Error computing identity score:', err);
      setCorsHeaders(res);
      res.status(500).json({ error: 'Error computing identity score' });
    }
  });
});

const getCredibilityScore = onRequest({
  cors: true
}, async (req, res) => {
  if (req.method === 'OPTIONS') { setCorsHeaders(res); res.status(204).send(''); return; }
  return corsMiddleware(req, res, async () => {
    try {
      const { profile } = req.body || {};
      if (!profile) { setCorsHeaders(res); return res.status(400).json({ error: "Missing 'profile' in request body" }); }
      const score = await quantifyCredibility(profile);
      if (req.query && req.query.save === '1') {
        await db.collection('credibility_scores').add({ profile, score, created_at: FieldValue.serverTimestamp() });
      }
      setCorsHeaders(res);
      res.json({ score });
    } catch (err) {
      console.error('Error computing credibility score:', err);
      setCorsHeaders(res);
      res.status(500).json({ error: 'Error computing credibility score' });
    }
  });
});

module.exports = {
  getIdentityScore,
  getCredibilityScore
};


