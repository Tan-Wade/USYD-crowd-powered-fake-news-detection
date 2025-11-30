// ========================================
// api/commentAPI.js - API routing layer (integrated into index.js)
// ========================================

const { onRequest } = require('firebase-functions/v2/https');
const admin = require('firebase-admin');
const { corsMiddleware, setCorsHeaders } = require('../utils/corss');
const { DatabaseService } = require('../services/databaseService');
const { CommentService } = require('../services/commentService');
const { buildAnalyzeStance } = require('../services/comment_stance');
const OpenAI = require('openai');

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
  console.log('[commentAPI] OpenAI wrapped by limiter');
} catch (e) {
  console.warn('[commentAPI] limiter not applied:', e?.message || e);
}
const analyzeStance = buildAnalyzeStance(openai);

// Initialize service instances
const databaseService = new DatabaseService(db);
const commentService = new CommentService(databaseService, { analyzeStance });

// === API endpoint definitions ===

// Store comment API
exports.storeComment = onRequest({
  cors: true
}, async (req, res) => {
    if (req.method === 'OPTIONS') {
        setCorsHeaders(res);
        return res.status(204).send('');
    }

    return corsMiddleware(req, res, async () => {
        try {
            const result = await commentService.storeComment(req.body, {
                autoAnalyze: req.body.auto_analyze || false,
                createTweetIfMissing: req.body.create_tweet_if_missing || false
            });

            setCorsHeaders(res);
            res.json(result);
        } catch (error) {
            setCorsHeaders(res);
            res.status(500).json({ error: error.message });
        }
    });
});

// Get comment API
exports.getComment = onRequest({
  cors: true
}, async (req, res) => {
    if (req.method === 'OPTIONS') {
        setCorsHeaders(res);
        return res.status(204).send('');
    }

    return corsMiddleware(req, res, async () => {
        try {
            const { comment_id } = req.query;
            if (!comment_id) {
                setCorsHeaders(res);
                return res.status(400).json({ error: 'comment_id is required' });
            }

            const options = {
                includeAuthor: req.query.include_author === 'true',
                includeReplies: req.query.include_replies === 'true'
            };

            const result = await commentService.getComment(comment_id, options);

            setCorsHeaders(res);
            res.json({
                success: true,
                comment: result
            });
        } catch (error) {
            setCorsHeaders(res);
            res.status(404).json({ error: error.message });
        }
    });
});

// Get tweet comments API
exports.getComments = onRequest({
  cors: true
}, async (req, res) => {
    if (req.method === 'OPTIONS') {
        setCorsHeaders(res);
        return res.status(204).send('');
    }

    return corsMiddleware(req, res, async () => {
        try {
            const { conversation_id } = req.query;
            if (!conversation_id) {
                setCorsHeaders(res);
                return res.status(400).json({ error: 'conversation_id is required' });
            }

            const options = {
                limit: parseInt(req.query.limit) || 20,
                offset: parseInt(req.query.offset) || 0,
                orderBy: req.query.order_by || 'created_at',
                order: req.query.order || 'desc',
                filterBy: {
                    stance: req.query.stance,
                    sentiment: req.query.sentiment,
                    credibility: req.query.credibility
                },
                includeAnalysis: req.query.include_analysis !== 'false',
                includeAuthors: req.query.include_authors === 'true'
            };

            const result = await commentService.getComments(conversation_id, options);

            setCorsHeaders(res);
            res.json({
                success: true,
                ...result
            });
        } catch (error) {
            setCorsHeaders(res);
            res.status(500).json({ error: error.message });
        }
    });
});

// Update comment API
exports.updateComment = onRequest({
  cors: true
}, async (req, res) => {
    if (req.method === 'OPTIONS') {
        setCorsHeaders(res);
        return res.status(204).send('');
    }

    return corsMiddleware(req, res, async () => {
        try {
            const { comment_id, ...updateData } = req.body;
            if (!comment_id) {
                setCorsHeaders(res);
                return res.status(400).json({ error: 'comment_id is required' });
            }

            const result = await commentService.updateComment(comment_id, updateData);

            setCorsHeaders(res);
            res.json(result);
        } catch (error) {
            setCorsHeaders(res);
            res.status(500).json({ error: error.message });
        }
    });
});

// Search comments API
exports.searchComments = onRequest({
  cors: true
}, async (req, res) => {
    if (req.method === 'OPTIONS') {
        setCorsHeaders(res);
        return res.status(204).send('');
    }

    return corsMiddleware(req, res, async () => {
        try {
            const searchParams = {
                conversation_id: req.query.conversation_id,
                author_id: req.query.author_id,
                stance: req.query.stance,
                sentiment: req.query.sentiment,
                credibility: req.query.credibility,
                limit: parseInt(req.query.limit) || 20,
                offset: parseInt(req.query.offset) || 0
            };

            const results = await commentService.searchComments(searchParams);

            setCorsHeaders(res);
            res.json({
                success: true,
                comments: results,
                search_params: searchParams
            });
        } catch (error) {
            setCorsHeaders(res);
            res.status(500).json({ error: error.message });
        }
    });
});

// Analyze comment API
exports.analyzeCommentStance = onRequest({
  cors: true
}, async (req, res) => {
    if (req.method === 'OPTIONS') {
        setCorsHeaders(res);
        return res.status(204).send('');
    }

    return corsMiddleware(req, res, async () => {
        try {
            const { comment_id } = req.body;
            if (!comment_id) {
                setCorsHeaders(res);
                return res.status(400).json({ error: 'comment_id is required' });
            }

            const result = await commentService.analyzeComment(comment_id, {
                analyzer: req.body.analyzer || 'system'
            });

            setCorsHeaders(res);
            res.json(result);
        } catch (error) {
            setCorsHeaders(res);
            res.status(500).json({ error: error.message });
        }
    });
});

// Get conversation statistics API
exports.getConversationStats = onRequest({
  cors: true
}, async (req, res) => {
    if (req.method === 'OPTIONS') {
        setCorsHeaders(res);
        return res.status(204).send('');
    }

    return corsMiddleware(req, res, async () => {
        try {
            const { conversation_id } = req.query;
            if (!conversation_id) {
                setCorsHeaders(res);
                return res.status(400).json({ error: 'conversation_id is required' });
            }

            const stats = await commentService.getConversationStats(conversation_id);

            setCorsHeaders(res);
            res.json({
                success: true,
                conversation_id,
                stats
            });
        } catch (error) {
            setCorsHeaders(res);
            res.status(500).json({ error: error.message });
        }
    });
});
