const admin = require('firebase-admin');


class VoteSummaryGenerator {
  /**
   * @param {FirebaseFirestore.Firestore} db admin.firestore() instance
   * @param {Object} commentService 
   */
  constructor(db, commentService = null) {
    this.db = db;
    // Keep commentService for backward compatibility but prefer direct DB access
    this.commentService = commentService;
  }

  /**
   * Generate comprehensive voting summary for a tweet
   * @param {string} tweetId - Tweet ID
   * @param {boolean} autoUpdate - Whether this is an auto-update (skip storage)
   * @returns {Promise<object>} Voting summary with credibility assessment
   */
  async generateVoteSummary(tweetId, autoUpdate = false) {
    if (!tweetId) throw new Error('tweetId is required');

    try {
      // Get tweet data
      const tweetDoc = await this.db.collection('tweets').doc(tweetId).get();
      if (!tweetDoc.exists) {
        throw new Error(`Tweet ${tweetId} not found`);
      }

      const tweetData = tweetDoc.data();
      const softVotes = tweetData.vote_counts?.soft_votes || {};

      // Get comment analysis details directly from comments collection
      let commentsAnalysis = [];
      try {
        const commentsSnapshot = await this.db.collection('comments')
          .where('conversation_id', '==', tweetId)
          .where('is_analysis_complete', '==', true)
          .get();

        commentsAnalysis = commentsSnapshot.docs
          .map(doc => doc.data())
          .filter(comment => comment.analysis_result && comment.analysis_result.stance)
          .map(comment => comment.analysis_result);
      } catch (error) {
        console.warn('Error fetching comment analysis data:', error);
        // Continue without comment analysis details
      }

      // Calculate summary statistics
      const summary = this.calculateVoteSummary(softVotes, commentsAnalysis);

      // Generate credibility assessment
      const credibility = this.assessCredibility(summary);

      // Generate human-readable summary using only soft votes
      const textSummary = this.generateTextSummary(summary, credibility, commentsAnalysis);

      const result = {
        tweet_id: tweetId,
        summary: summary,
        credibility: credibility,
        text_summary: textSummary,
        generated_at: this.db.Timestamp ? this.db.Timestamp.now() : new Date()
      };

      // Store the summary in the database (skip if auto-update)
      if (!autoUpdate) {
        await this.storeVoteSummary(tweetId, result);
      }

      return result;

    } catch (error) {
      console.error('Error generating vote summary:', error);
      throw error;
    }
  }

  /**
   * Calculate voting statistics from soft votes and comment analysis
   * @param {object} softVotes - Soft voting statistics
   * @param {Array} commentsAnalysis - Comment analysis data from commentService
   * @returns {object} Calculated summary
   */
  calculateVoteSummary(softVotes, commentsAnalysis = []) {
    const totalSoftVotes = softVotes.total_comments || 0;

    // Analyze comment credibility levels based on commentService metrics
    let highCredibility = 0;
    let mediumCredibility = 0;
    let lowCredibility = 0;
    let supportsTruth = 0;
    let supportsFake = 0;
    let unclear = 0;

    // Process comment analysis data
    if (commentsAnalysis && commentsAnalysis.length > 0) {
      commentsAnalysis.forEach(analysis => {
        // Calculate credibility based on confidence, evidence_tone, and penalty
        const confidence = analysis.confidence || 0;
        const evidenceTone = analysis.evidence_tone || 'weak';
        const penalty = analysis.penalty || 0;
        
        // Credibility calculation: confidence + evidence_tone weight - penalty
        const evidenceWeight = this.getEvidenceToneWeight(evidenceTone);
        const credibilityScore = Math.max(0, Math.min(1, confidence + evidenceWeight - penalty));
        
        // Categorize credibility
        if (credibilityScore >= 0.8) {
          highCredibility++;
        } else if (credibilityScore >= 0.5) {
          mediumCredibility++;
        } else {
          lowCredibility++;
        }

        // Categorize stance
        const stance = analysis.stance || 'unclear';
        if (stance === 'supports_truth') {
          supportsTruth++;
        } else if (stance === 'supports_fake') {
          supportsFake++;
        } else {
          unclear++;
        }
      });
    }

    // Soft vote analysis - use pre-calculated percentages from SoftVoteAggregator
    const softVoteAnalysis = {
      net_score: softVotes.net_score || 0,
      supports_truth_ratio: softVotes.percent_truth ? softVotes.percent_truth.toString() : 
        (totalSoftVotes > 0 ? ((softVotes.pos_count || 0) / totalSoftVotes * 100).toFixed(1) : "0.0"),
      supports_fake_ratio: softVotes.percent_fake ? softVotes.percent_fake.toString() :
        (totalSoftVotes > 0 ? ((softVotes.neg_count || 0) / totalSoftVotes * 100).toFixed(1) : "0.0"),
      neutral_ratio: totalSoftVotes > 0 ?
        ((softVotes.zero_count || 0) / totalSoftVotes * 100).toFixed(1) : "0.0",
      credibility_breakdown: {
        high_credibility: highCredibility,
        medium_credibility: mediumCredibility,
        low_credibility: lowCredibility
      },
      stance_breakdown: {
        supports_truth: supportsTruth,
        supports_fake: supportsFake,
        unclear: unclear
      }
    };

    return {
      total_soft_votes: totalSoftVotes,
      soft_vote_analysis: softVoteAnalysis,
      data_quality: this.assessDataQuality(totalSoftVotes)
    };
  }

  /**
   * Get evidence tone weight for credibility calculation
   * @param {string} evidenceTone - Evidence tone from commentService
   * @returns {number} Weight value
   */
  getEvidenceToneWeight(evidenceTone) {
    const toneWeights = {
      'strong': 0.3,
      'medium': 0.2,
      'weak': 0.1
    };
    return toneWeights[evidenceTone] || 0.1;
  }

  /**
   * Assess data quality based on vote counts
   * @param {number} softVotes - Number of soft votes
   * @returns {string} Data quality assessment
   */
  assessDataQuality(softVotes) {
    const totalVotes = softVotes;

    if (totalVotes === 0) return 'No Data';
    if (totalVotes < 5) return 'Very Low';
    if (totalVotes < 10) return 'Low';
    if (totalVotes < 20) return 'Medium';
    if (totalVotes < 50) return 'Good';
    return 'High';
  }

  /**
   * Assess overall credibility of the voting result
   * @param {object} summary - Vote summary data
   * @returns {object} Credibility assessment
   */
  assessCredibility(summary) {
    const { data_quality } = summary;

    // Base credibility score (0-100)
    let credibilityScore = 0;

    // Data quality contribution (0-40 points)
    const qualityScores = {
      'No Data': 0,
      'Very Low': 10,
      'Low': 20,
      'Medium': 30,
      'Good': 35,
      'High': 40
    };
    credibilityScore += qualityScores[data_quality] || 0;

    // Soft vote distribution contribution (0-60 points)
    const softVoteAnalysis = summary.soft_vote_analysis;
    const maxPercentage = Math.max(
      parseFloat(softVoteAnalysis.supports_truth_ratio),
      parseFloat(softVoteAnalysis.supports_fake_ratio),
      parseFloat(softVoteAnalysis.neutral_ratio)
    );
    credibilityScore += Math.min(60, maxPercentage * 0.6);

    // Determine credibility level
    let credibilityLevel;
    if (credibilityScore >= 80) credibilityLevel = 'Very High';
    else if (credibilityScore >= 60) credibilityLevel = 'High';
    else if (credibilityScore >= 40) credibilityLevel = 'Medium';
    else if (credibilityScore >= 20) credibilityLevel = 'Low';
    else credibilityLevel = 'Very Low';

    return {
      score: Math.round(credibilityScore),
      level: credibilityLevel,
      factors: {
        data_quality: data_quality
      }
    };
  }

  /**
   * Generate human-readable text summary based on AI-analyzed comments
   * @param {object} summary - Vote summary data
   * @param {object} credibility - Credibility assessment
   * @param {Array} commentsAnalysis - Optional comments analysis data
   * @returns {string} Text summary
   */
  generateTextSummary(summary, credibility, commentsAnalysis = []) {
    const { soft_vote_analysis, data_quality } = summary;
    const { level, score } = credibility;

    // Get credibility breakdown from the summary
    const { credibility_breakdown, stance_breakdown } = soft_vote_analysis;
    const highCredibility = credibility_breakdown?.high_credibility || 0;
    const mediumCredibility = credibility_breakdown?.medium_credibility || 0;
    const lowCredibility = credibility_breakdown?.low_credibility || 0;

    // Determine overall sentiment based on stance analysis
    const supportsTruth = stance_breakdown?.supports_truth || 0;
    const supportsFake = stance_breakdown?.supports_fake || 0;
    const unclear = stance_breakdown?.unclear || 0;
    const totalAnalyzedComments = supportsTruth + supportsFake + unclear;

    let sentiment = '';
    if (totalAnalyzedComments === 0) {
      sentiment = 'Based on AI-analyzed comments, there is insufficient data to determine tweet authenticity';
    } else if (supportsTruth > supportsFake + 2) {
      sentiment = 'Based on AI-analyzed comments, this tweet appears to be authentic';
    } else if (supportsFake > supportsTruth + 2) {
      sentiment = 'Based on AI-analyzed comments, this tweet may be misleading';
    } else {
      sentiment = 'Based on AI-analyzed comments, there are mixed opinions about this tweet';
    }

    // Build credibility breakdown text
    let credibilityInfo = '';
    if (totalAnalyzedComments > 0) {
      credibilityInfo = `Among the analyzed comments, ${highCredibility} are high credibility, ${mediumCredibility} are medium credibility, and ${lowCredibility} are low credibility`;
    } else {
      credibilityInfo = 'No comments have been analyzed yet';
    }

    // Build stance breakdown
    let stanceInfo = '';
    if (totalAnalyzedComments > 0) {
      const stanceParts = [];
      if (supportsTruth > 0) stanceParts.push(`${supportsTruth} support authenticity`);
      if (supportsFake > 0) stanceParts.push(`${supportsFake} suggest it may be misleading`);
      if (unclear > 0) stanceParts.push(`${unclear} are unclear`);
      
      stanceInfo = `Stance analysis: ${stanceParts.join(', ')}`;
    }

    // Determine reliability assessment
    let reliability = '';
    if (level === 'Very High' || level === 'High') {
      reliability = 'This analysis has high reliability';
    } else if (level === 'Medium') {
      reliability = 'This analysis has moderate reliability';
    } else {
      reliability = 'This analysis has low reliability';
    }

    // Add recommendation based on data quality
    let recommendation = '';
    if (data_quality === 'Very Low' || data_quality === 'Low') {
      recommendation = ' More comments would strengthen the analysis';
    } else if (data_quality === 'Medium') {
      recommendation = ' Additional verification would be beneficial';
    }

    // Combine all parts
    let finalSummary = `${sentiment}. ${credibilityInfo}. ${stanceInfo}. ${reliability}.${recommendation}. Based on ${totalAnalyzedComments} AI-analyzed comments`;

    return finalSummary;
  }

  /**
   * Store vote summary in the database
   * @param {string} tweetId - Tweet ID
   * @param {object} summaryData - Summary data to store
   */
  async storeVoteSummary(tweetId, summaryData) {
    try {
      const tweetRef = this.db.collection('tweets').doc(tweetId);
      await tweetRef.update({
        vote_summary: {
          summary: summaryData.summary,
          credibility: summaryData.credibility,
          text_summary: summaryData.text_summary,
          generated_at: summaryData.generated_at
        }
      });
    } catch (error) {
      console.error('Error storing vote summary:', error);
      // Don't throw error to avoid breaking the main flow
    }
  }

  /**
   * Batch generate summaries for multiple tweets
   * @param {Array<string>} tweetIds - Array of tweet IDs
   * @returns {Promise<Array<object>>} Array of vote summaries
   */
  async generateBatchSummaries(tweetIds) {
    const summaries = [];

    for (const tweetId of tweetIds) {
      try {
        const summary = await this.generateVoteSummary(tweetId);
        summaries.push(summary);
      } catch (error) {
        console.error(`Error generating summary for tweet ${tweetId}:`, error);
        summaries.push({
          tweet_id: tweetId,
          error: error.message,
          generated_at: this.db.Timestamp ? this.db.Timestamp.now() : new Date()
        });
      }
    }

    return summaries;
  }
}

module.exports = { VoteSummaryGenerator };

// Initialize database instance for cloud functions
let db = null;
if (admin.apps.length === 0) {
  admin.initializeApp();
  db = admin.firestore();
} else {
  db = admin.firestore();
}

