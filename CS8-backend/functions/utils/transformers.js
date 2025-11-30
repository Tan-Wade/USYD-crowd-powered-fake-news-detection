// ========================================
// utils/transformers.js - Data transformation utilities
// ========================================



function transformXAPIToFirestore(data, type) {
  const timestamp = require('firebase-admin/firestore').FieldValue.serverTimestamp();

  if (type === 'comment') {
    // return {
    //   // Clean undefined values
    //   ..._cleanUndefinedValues({
    //     comment_id: data.comment_id || data.id,
    //     conversation_id: data.conversation_id,
    //     content: data.content || data.text || "",
    //     author_id: data.author_id || "unknown",
    //     created_at: data.created_at ? new Date(data.created_at) : timestamp,

    //     // Optional fields
    //     ...(data.in_reply_to_user_id && { in_reply_to_user_id: data.in_reply_to_user_id }),
    //     ...(data.parent_reply_id && { parent_reply_id: data.parent_reply_id }),
    //     ...(data.referenced_tweets && { referenced_tweets: data.referenced_tweets }),

    //     reply_level: data.reply_level || 1,
    //     root_tweet_id: data.root_tweet_id || data.conversation_id,

    //     analysis_result: data.analysis_result || null,
    //     is_analysis_complete: !!data.analysis_result,

    //     public_metrics: data.public_metrics || {
    //       like_count: 0,
    //       reply_count: 0,
    //       retweet_count: 0,
    //       quote_count: 0
    //     },

    //     status: data.status || "active",
    //     visibility: data.visibility || "public",
    //     updated_at: timestamp
    //   })
    // };
    const now = new Date().toISOString();

    data._processing_start = Date.now();

    const processedData = {
      // Required fields
      comment_id: data.comment_id || data.id || `frontend_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
      conversation_id: data.conversation_id || data.tweet_id,
      content: (data.content || data.text || '').trim(),
      author_id: data.author_id || data.user_id || 'anonymous',
      username: data.username || data.user_name || 'anonymous',

      // Timestamp fields
      created_at: data.created_at || now,

      // X API compatibility fields (included only when present)
      ...(data.in_reply_to_user_id && {
        in_reply_to_user_id: data.in_reply_to_user_id
      }),
      ...(data.parent_reply_id && {
        parent_reply_id: data.parent_reply_id
      }),
      ...(data.referenced_tweets && {
        referenced_tweets: data.referenced_tweets
      }),

      // Hierarchy information
      reply_level: data.reply_level || 1,
      root_tweet_id: data.root_tweet_id || data.conversation_id || data.tweet_id,

      // Engagement metrics
      public_metrics: {
        like_count: parseInt(data.public_metrics?.like_count) || 0,
        reply_count: parseInt(data.public_metrics?.reply_count) || 0,
        retweet_count: parseInt(data.public_metrics?.retweet_count) || 0,
        quote_count: parseInt(data.public_metrics?.quote_count) || 0,
        ...data.public_metrics
      },

      // Status information
      status: data.status || 'active',
      visibility: data.visibility || 'public',

      // Source identifier
      source: 'frontend_submission',
      submitted_at: now
    };

    // Handle analysis results (when pre-analysis data is provided)
    if (data.analysis_result || data.stance || data.sentiment) {
      processedData.analysis_result = {
        // Stance analysis
        stance: data.analysis_result?.stance || data.stance,
        stance_confidence: data.analysis_result?.stance_confidence || data.confidence || 0.5,

        // Credibility
        credibility: data.analysis_result?.credibility || data.credibility,
        credibility_confidence: data.analysis_result?.credibility_confidence || 0.5,

        // Sentiment analysis
        sentiment: data.analysis_result?.sentiment || data.sentiment,
        sentiment_score: data.analysis_result?.sentiment_score || 0,

        // Evidence strength
        evidence_tone: data.analysis_result?.evidence_tone || 'medium',
        evidence_quality: data.analysis_result?.evidence_quality || 1,

        // Content attributes
        flags: data.analysis_result?.flags || data.flags || [],
        toxicity: data.analysis_result?.toxicity || data.toxicity || 0,
        argument_strength: data.analysis_result?.argument_strength || 0.5,

        // Analysis metadata
        analyzed_at: data.analysis_result?.analyzed_at || now,
        analyzed_by: data.analysis_result?.analyzed_by || 'frontend_preprocessed',
        analysis_version: data.analysis_result?.analysis_version || '1.0'
      };
    }
    return _cleanUndefinedValues(processedData);
  }

  if (type === 'tweet') {
    return _cleanUndefinedValues({
      tweet_id: data.tweet_id || data.id,
      id: data.tweet_id || data.id,
      content: data.content || data.text || "",
      text: data.content || data.text || "",
      conversation_id: data.conversation_id || data.tweet_id || data.id,
      author_id: data.author_id || "unknown",
      created_at: data.created_at ? new Date(data.created_at) : timestamp,

      // X API fields
      public_metrics: data.public_metrics || {
        retweet_count: 0,
        reply_count: 0,
        like_count: 0,
        quote_count: 0
      },

      // Optional fields
      ...(data.entities && { entities: data.entities }),
      ...(data.referenced_tweets && { referenced_tweets: data.referenced_tweets }),
      ...(data.lang && { lang: data.lang }),
      ...(data.source && { source: data.source }),

      // Project-specific fields
      vote_counts: data.vote_counts || { fake: 0, non_fake: 0, neutral: 0 },
      keywords: data.keywords || { 
        key_stakeholders: [],
        key_activity: [],
        location_info: [],
        topic: "None"
      },
      voter_demographics: data.voter_demographics || {},
      comment_stats: data.comment_stats || {
        total_comments: 0,
        analyzed_comments: 0,
        pending_analysis: 0
      },
      comment_analysis: data.comment_analysis || null,

      updated_at: timestamp
    });
  }

  return data;
}

function transformFirestoreToAPI(data, type) {
  if (!data) return null;

  if (type === 'comment') {
    return {
      comment_id: data.comment_id || data.id,
      conversation_id: data.conversation_id,
      content: data.content,
      author_id: data.author_id,
      created_at: data.created_at,
      reply_level: data.reply_level,

      // Optional fields
      ...(data.in_reply_to_user_id && { in_reply_to_user_id: data.in_reply_to_user_id }),
      ...(data.parent_reply_id && { parent_reply_id: data.parent_reply_id }),
      ...(data.analysis_result && { analysis_result: data.analysis_result }),

      public_metrics: data.public_metrics,
      status: data.status,
      is_analysis_complete: data.is_analysis_complete
    };
  }

  if (type === 'tweet') {
    return {
      tweet_id: data.tweet_id || data.id,
      content: data.content || data.text,
      author_id: data.author_id,
      conversation_id: data.conversation_id,
      created_at: data.created_at,

      public_metrics: data.public_metrics,
      vote_counts: data.vote_counts,
      keywords: data.keywords,
      voter_demographics: data.voter_demographics,
      comment_stats: data.comment_stats,
      comment_analysis: data.comment_analysis
    };
  }

  return data;
}

function _cleanUndefinedValues(obj) {
  const cleaned = {};

  Object.entries(obj).forEach(([key, value]) => {
    if (value !== undefined && value !== null) {
      if (typeof value === 'object' && !Array.isArray(value) && !value._seconds) {
        // Recursively clean nested objects, skip Firestore Timestamps
        const cleanedNested = _cleanUndefinedValues(value);
        if (Object.keys(cleanedNested).length > 0) {
          cleaned[key] = cleanedNested;
        }
      } else {
        cleaned[key] = value;
      }
    }
  });

  return cleaned;
}

/**
 * Map finalScore from [-1, 1] to [0, 100]% using a sigmoid function
 * Compared to linear mapping, sigmoid offers more contrast near the center
 *
 * @param {number} finalScore - raw score in [-1, 1]
 * @param {number} k - steepness parameter (default 4). Larger values increase steepness
 * @returns {number|null} - percentage in [0, 100], or null on invalid input
 *
 * Mapping examples (k=4):
 * - finalScore = -1.0 → ~2%
 * - finalScore = -0.5 → ~12%
 * - finalScore = 0.0 → 50%
 * - finalScore = 0.5 → ~88%
 * - finalScore = 1.0 → ~98%
 */
function mapScoreToPercentSigmoid(finalScore, k = 4) {
  if (typeof finalScore !== 'number' || isNaN(finalScore)) {
    return null;
  }
  
  // Sigmoid function: σ(x) = 1 / (1 + e^(-k*x))
  // Multiply by 100 to convert to percentage
  const sigmoidValue = 1 / (1 + Math.exp(-k * finalScore));
  const percent = Math.round(sigmoidValue * 100);
  
  // Clamp result to [0, 100]
  return Math.max(0, Math.min(100, percent));
}

exports.transformXAPIToFirestore = transformXAPIToFirestore;
exports.transformFirestoreToAPI = transformFirestoreToAPI;
exports.mapScoreToPercentSigmoid = mapScoreToPercentSigmoid;