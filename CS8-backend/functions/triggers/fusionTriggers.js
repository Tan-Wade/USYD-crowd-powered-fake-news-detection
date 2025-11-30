// triggers/fusionTriggers.js - Fusion triggers

const { onDocumentCreated, onDocumentUpdated } = require('firebase-functions/v2/firestore');
const admin = require('firebase-admin');
const { FieldValue } = require('firebase-admin/firestore');
const { FusionDataService } = require('../services/data/fusionDataService');
const { analyzeFromDatabase } = require('../voting_comment_fusion_model');
const { SummaryGenerator } = require('../services/aggregation/summaryGenerator');
const { mapScoreToPercentSigmoid } = require('../utils/transformers');

const db = admin.firestore();
const fusionDataService = new FusionDataService(db);
const summaryGenerator = new SummaryGenerator(db);

function cleanUndefinedValues(obj) {
  if (Array.isArray(obj)) {
    return obj.map(item => cleanUndefinedValues(item)).filter(item => item !== undefined);
  }
  
  if (obj && typeof obj === 'object' && !(obj instanceof Date) && !obj._seconds) {
    const cleaned = {};
    Object.entries(obj).forEach(([key, value]) => {
      if (value !== undefined) {
        cleaned[key] = cleanUndefinedValues(value);
      }
    });
    return cleaned;
  }
  
  return obj;
}

const onVoteCreatedComputeFusion = onDocumentCreated('votes/{voteId}', async (event) => {
  try {
    const vote = event.data.data() || {};
    const { tweet_id } = vote;
    if (!tweet_id) return null;
    
    console.log(`🗳️ [Vote Trigger] Vote created for tweet ${tweet_id}`);
    
    const dbData = await fusionDataService.getAllDataForTweet(tweet_id);
    const analysisResult = await analyzeFromDatabase(dbData, {});
    
    if (analysisResult.success) {
      const finalScore = analysisResult?.result?.finalScore;
      const finalPercent = mapScoreToPercentSigmoid(finalScore);
      const finalResultStr = typeof finalPercent === 'number' ? 
        `${finalPercent}%` : undefined;
      const finalResultNum = typeof finalPercent === 'number' ? 
        finalPercent : undefined;
      
      // Compute controversy summary based on conversation aggregates (if available)
      let controversy = null;
      try {
        const convDoc = await db.collection('conversations').doc(tweet_id).get();
        const aggregates = convDoc.exists ? (convDoc.data().aggregated_analysis || null) : null;
        controversy = summaryGenerator.generateControversySummary(aggregates || {});
        console.log(`✅[Vote Trigger] Controversy summary computed for tweet ${tweet_id}`);
      } catch (cErr) {
        console.warn(`⚠️ [Vote Trigger] Controversy summary computation failed:`, cErr?.message || cErr);
      }
      
      let summary = 'N/A';
      try {
        summary = await summaryGenerator.generateSummary(tweet_id, analysisResult, dbData);
        console.log(`✅ [Vote Trigger] Summary generated for tweet ${tweet_id}`);
      } catch (summaryError) {
        console.warn(`⚠️ [Vote Trigger] Summary generation failed:`, summaryError.message);
        summary = 'N/A';
      }
      
      await db.collection('tweet_analysis').doc(tweet_id).set(
        cleanUndefinedValues({
          ...analysisResult,
          final_result: finalResultStr,
          final_result_num: finalResultNum,
          summary: summary,
          controversy_summary: controversy?.controversy_summary,
          controversy_risk: controversy?.risk,
          controversy_level: controversy?.level,
          controversy_entropy_score: controversy?.entropy_score,
          controversy_polarization_score: controversy?.polarization_score,
          analysis_type: 'fusion_model_v1_auto',
          trigger_source: 'vote_created',
          updated_at: FieldValue.serverTimestamp()
        }), 
        { merge: true }
      );
      
      console.log(`✅ [Vote Trigger] Fusion analysis completed for tweet ${tweet_id}`);
    }
    return null;
  } catch (e) {
    console.error('onVoteCreatedComputeFusion failed:', e);
    return null;
  }
});

const onCommentAnalysisCompleteComputeFusion = onDocumentUpdated('comments/{commentId}', async (event) => {
    const commentId = event.params.commentId;
    
    try {
      const before = event.data.before.data();
      const after = event.data.after.data();
      
      // Key optimization: listen for commenter_identity changes instead of is_analysis_complete
      // Identity calculation requires an LLM call, which is the most time-consuming step
      const identityJustCalculated = !before.commenter_identity?.score && after.commenter_identity?.score;
      const analysisJustCompleted = !before.is_analysis_complete && after.is_analysis_complete;
      if (!identityJustCalculated && !analysisJustCompleted) {
        return null;
      }
      
      const tweetId = after.conversation_id;
      if (!tweetId) {
        console.log(`⚠️ [Comment Trigger] No conversation_id for comment ${commentId}`);
        return null;
      }
      
      console.log(`💬 [Comment Trigger] Comment ${commentId} update for tweet ${tweetId} (identity:${identityJustCalculated?'yes':'no'}, analysisDone:${analysisJustCompleted?'yes':'no'})`);
      
      // Wait briefly to allow other comment identity calculations to finish
      console.log(`⏳ [Comment Trigger] Waiting 5 seconds for other comments to complete...`);
      await new Promise(resolve => setTimeout(resolve, 100));
      
      // 获取最新数据并执行融合分析
      const dbData = await fusionDataService.getAllDataForTweet(tweetId);
      console.log(`📊 [Comment Trigger] Data collected: ${dbData.data_summary?.total_comments || 0} comments, ${dbData.data_summary?.analyzed_comments || 0} analyzed`);
      
      const analysisResult = await analyzeFromDatabase(dbData, {});
      
      if (analysisResult.success) {
        const finalScore = analysisResult?.result?.finalScore;
        const finalPercent = mapScoreToPercentSigmoid(finalScore);
        const finalResultStr = typeof finalPercent === 'number' ? 
          `${finalPercent}%` : undefined;
        const finalResultNum = typeof finalPercent === 'number' ? 
          finalPercent : undefined;
        
        // Compute controversy summary based on conversation aggregates (if available)
        let controversy = null;
        try {
          const convDoc = await db.collection('conversations').doc(tweetId).get();
          const aggregates = convDoc.exists ? (convDoc.data().aggregated_analysis || null) : null;
          controversy = summaryGenerator.generateControversySummary(aggregates || {});
          console.log(`✅[Comment Trigger] Controversy summary computed for tweet ${tweetId}`);
        } catch (cErr) {
          console.warn(`⚠️ [Comment Trigger] Controversy summary computation failed:`, cErr?.message || cErr);
        }
        
        let summary = 'N/A';
        try {
          summary = await summaryGenerator.generateSummary(tweetId, analysisResult, dbData);
          console.log(`✅ [Comment Trigger] Summary generated: ${summary.substring(0, 100)}...`);
        } catch (summaryError) {
          console.warn(`⚠️ [Comment Trigger] Summary generation failed:`, summaryError.message);
          summary = 'N/A';
        }
        
        await db.collection('tweet_analysis').doc(tweetId).set(
          cleanUndefinedValues({
            ...analysisResult,
            final_result: finalResultStr,
            final_result_num: finalResultNum,
            summary: summary,
            controversy_summary: controversy?.controversy_summary,
            controversy_risk: controversy?.risk,
            controversy_level: controversy?.level,
            controversy_entropy_score: controversy?.entropy_score,
            controversy_polarization_score: controversy?.polarization_score,
            analysis_type: 'fusion_model_v1_auto',
            trigger_source: 'comment_identity_complete',
            last_processed_comment: commentId,
            updated_at: FieldValue.serverTimestamp()
          }), 
          { merge: true }
        );
        
        console.log(`✅ [Comment Trigger] Fusion completed for tweet ${tweetId} (by comment ${commentId})`);
        console.log(`📈 [Comment Trigger] Final score: ${finalScore?.toFixed(3)}, Result: ${finalResultStr}`);
      } else {
        console.warn(`⚠️ [Comment Trigger] Fusion analysis failed:`, analysisResult.error);
      }
      
      return null;
    } catch (e) {
      console.error(`❌ onCommentAnalysisCompleteComputeFusion failed for comment ${commentId}:`, e);
      return null;
    }
  });

module.exports = {
  onVoteCreatedComputeFusion,
  onCommentAnalysisCompleteComputeFusion
};
