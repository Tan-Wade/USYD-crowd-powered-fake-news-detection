const { onRequest } = require('firebase-functions/v2/https');
const admin = require('firebase-admin');
const { FieldValue } = require('firebase-admin/firestore');
const { corsMiddleware, setCorsHeaders } = require('../utils/corss');
const { FusionDataService } = require('../services/data/fusionDataService');
const { analyzeFromDatabase } = require('../voting_comment_fusion_model');
const { SummaryGenerator } = require('../services/aggregation/summaryGenerator');
const { mapScoreToPercentSigmoid } = require('../utils/transformers');

const db = admin.firestore();
const fusionDataService = new FusionDataService(db);
const summaryGenerator = new SummaryGenerator(db);

function interpretCredibilityScore(score) {
  const absScore = Math.abs(score);
  let level, confidence, interpretation;
  if (absScore >= 0.8) { level = 'very_high'; confidence = 'extremely confident'; }
  else if (absScore >= 0.6) { level = 'high'; confidence = 'very confident'; }
  else if (absScore >= 0.4) { level = 'medium'; confidence = 'moderately confident'; }
  else if (absScore >= 0.2) { level = 'low'; confidence = 'somewhat confident'; }
  else { level = 'very_low'; confidence = 'not confident'; }
  if (score > 0.2) interpretation = 'likely_true';
  else if (score < -0.2) interpretation = 'likely_fake';
  else interpretation = 'unclear';
  return {
    score,
    level,
    confidence,
    interpretation,
    description: `This tweet is ${interpretation.replace('_', ' ')} with ${confidence} (score: ${score.toFixed(3)})`
  };
}

const analyzeTweetCredibility = onRequest({
  cors: true,
  timeoutSeconds: 540,
  memory: '1GiB'
}, async (req, res) => {
  if (req.method === 'OPTIONS') { setCorsHeaders(res); res.status(204).send(''); return; }
  return corsMiddleware(req, res, async () => {
    try {
      const { tweet_id, config = {} } = req.body || {};
      if (!tweet_id) {
        setCorsHeaders(res);
        return res.status(400).json({ error: 'Missing tweet_id in request body' });
      }
      const dbData = await fusionDataService.getAllDataForTweet(tweet_id);
      // Compute aggregates for convenience
      const vote_counts = (() => {
        const vc = { fake: 0, non_fake: 0, neutral: 0 };
        try {
          (dbData.votes || []).forEach(v => {
            if (v?.vote === 1) vc.fake += 1;
            else if (v?.vote === 2) vc.non_fake += 1;
            else if (v?.vote === 0 || v?.vote === 3) vc.neutral += 1;
          });
        } catch (_) {}
        return vc;
      })();
      const comment_stance_distribution = (() => {
        const dist = { supports_truth: 0, supports_fake: 0, unclear: 0 };
        try {
          (dbData.comments || []).forEach(c => {
            const s = c?.analysis_result?.stance;
            if (s === 'supports_truth') dist.supports_truth += 1;
            else if (s === 'supports_fake') dist.supports_fake += 1;
            else dist.unclear += 1;
          });
        } catch (_) {}
        return dist;
      })();
      const analysisResult = await analyzeFromDatabase(dbData, config);
      if (!analysisResult.success) throw new Error(`Fusion analysis failed: ${analysisResult.error}`);
      if (config.save_result !== false) {
        try {
          // Map finalScore [-1,1] -> [0,100]% using sigmoid function for better discrimination
          const finalScore = analysisResult.result.finalScore;
          const finalPercent = mapScoreToPercentSigmoid(finalScore);
          const finalResultStr = typeof finalPercent === 'number' ? `${finalPercent}%` : undefined;
          const finalResultNum = typeof finalPercent === 'number' ? finalPercent : undefined;
          
          // Generate summary
          let summary = 'N/A';
          try {
            summary = await summaryGenerator.generateSummary(tweet_id, analysisResult, dbData);
          } catch (summaryError) {
            console.warn('Failed to generate summary:', summaryError.message);
            summary = 'N/A';
          }
          
          await db.collection('tweet_analysis').doc(tweet_id).set({
            ...analysisResult,
            final_result: finalResultStr,
            final_result_num: finalResultNum,
            summary: summary,
            vote_counts,
            comment_stance_distribution,
            data_summary: dbData?.data_summary,
            analysis_type: 'fusion_model_v1',
            updated_at: FieldValue.serverTimestamp()
          }, { merge: true });
        } catch (e) { console.warn('Failed to save analysis result:', e.message); }
      }
      // Calculate final result percentages for response using sigmoid mapping
      const finalScore = analysisResult.result.finalScore;
      const finalPercent = mapScoreToPercentSigmoid(finalScore);
      const finalResultStr = typeof finalPercent === 'number' ? `${finalPercent}%` : undefined;
      const finalResultNum = typeof finalPercent === 'number' ? finalPercent : undefined;
      
      // Generate summary for response (if not already saved)
      let responseSummary = '';
      if (config.save_result !== false) {
        // Summary already generated and saved, retrieve it
        try {
          const analysisDoc = await db.collection('tweet_analysis').doc(tweet_id).get();
          if (analysisDoc.exists) {
            responseSummary = analysisDoc.data().summary || '';
          }
        } catch (e) {
          console.warn('Failed to fetch saved summary:', e.message);
        }
      } else {
        // Generate summary on-the-fly
        try {
          responseSummary = await summaryGenerator.generateSummary(tweet_id, analysisResult, dbData);
        } catch (summaryError) {
          console.warn('Failed to generate summary:', summaryError.message);
          responseSummary = 'N/A';
        }
      }
      
      const response = {
        success: true,
        tweet_id,
        analysis_result: {
          final_score: analysisResult.result.finalScore,
          vote_score: analysisResult.result.S_vote,
          comment_score: analysisResult.result.S_comm,
          fusion_lambda: analysisResult.result.lambda,
          diagnostics: analysisResult.result.diagnostics
        },
        final_result: finalResultStr,      // Percentage string format (e.g., "80%")
        final_result_num: finalResultNum,  // Numeric format (e.g., 80)
        summary: responseSummary,  // Natural language summary
        vote_counts,
        comment_stance_distribution,
        data_summary: {
          ...dbData.data_summary,
          processed_voters: analysisResult.data_summary?.processed_votes || 0,
          processed_commenters: analysisResult.data_summary?.processed_comments || 0
        },
        config_used: analysisResult.config,
        timestamp: analysisResult.timestamp,
        interpretation: interpretCredibilityScore(analysisResult.result.finalScore)
      };
      setCorsHeaders(res);
      res.json(response);
    } catch (error) {
      console.error('Tweet credibility analysis failed:', error);
      setCorsHeaders(res);
      res.status(500).json({ error: 'Tweet credibility analysis failed', details: error.message });
    }
  });
});

const getTweetAnalysisResult = onRequest({
  cors: true
}, async (req, res) => {
  if (req.method === 'OPTIONS') { setCorsHeaders(res); res.status(204).send(''); return; }
  return corsMiddleware(req, res, async () => {
    try {
      const { tweet_id } = req.body || {}; const tweetId = tweet_id || req.query.tweet_id;
      if (!tweetId) { setCorsHeaders(res); return res.status(400).json({ error: 'tweet_id is required' }); }
      const analysisDoc = await db.collection('tweet_analysis').doc(tweetId).get();
      if (!analysisDoc.exists) { setCorsHeaders(res); return res.status(404).json({ error: 'Analysis result not found', tweet_id: tweetId }); }
      const analysisData = analysisDoc.data() || {};

      let voteCounts = analysisData.vote_counts || null;
      let commentStance = analysisData.comment_stance_distribution || null;

      if (!voteCounts) {
        try {
          const tweetDoc = await db.collection('tweets').doc(tweetId).get();
          if (tweetDoc.exists) {
            voteCounts = tweetDoc.data()?.vote_counts || null;
          }
        } catch (fallbackErr) {
          console.warn('fallback vote_counts fetch failed:', fallbackErr?.message || fallbackErr);
        }
      }

      if (!commentStance) {
        try {
          const convDoc = await db.collection('conversations').doc(tweetId).get();
          if (convDoc.exists) {
            const convData = convDoc.data();
            commentStance =
              convData?.aggregated_analysis?.stance_distribution ||
              null;
          }
        } catch (fallbackErr) {
          console.warn('fallback stance_distribution fetch failed:', fallbackErr?.message || fallbackErr);
        }
      }

      setCorsHeaders(res);
      // Note: voterDetails and commenterDetails have been removed from storage to reduce database size.
      res.json({ 
        success: true, 
        tweet_id: tweetId, 
        analysis_result: analysisData.result, 
        final_result: analysisData.final_result,  // Percentage string format (e.g., "80%")
        final_result_num: analysisData.final_result_num,  // Numeric format (e.g., 80)
        summary: analysisData.summary || '',  // Natural language summary
        vote_counts: voteCounts,
        comment_stance_distribution: commentStance,
        // Controversy-related fields (may be undefined if not yet computed by triggers)
        controversy_summary: analysisData.controversy_summary,
        controversy_risk: analysisData.controversy_risk,
        controversy_level: analysisData.controversy_level,
        controversy_entropy_score: analysisData.controversy_entropy_score,
        controversy_polarization_score: analysisData.controversy_polarization_score,
        data_summary: analysisData.data_summary, 
        config_used: analysisData.config, 
        created_at: analysisData.timestamp, 
        updated_at: analysisData.updated_at, 
        interpretation: interpretCredibilityScore(analysisData.result?.finalScore || 0) 
      });
    } catch (error) {
      console.error('Failed to fetch analysis result:', error);
      console.error('Error stack:', error.stack);
      setCorsHeaders(res);
      res.status(500).json({ error: 'Failed to fetch analysis result', details: error.message });
    }
  });
});

module.exports = {
  analyzeTweetCredibility,
  getTweetAnalysisResult
};

