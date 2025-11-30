// services/softVoteAggregator.js
// Aggregate soft votes from comments (analysis_score.score) and write back to tweets/{tweet_id}.vote_counts.soft_votes

const { VoteSummaryGenerator } = require('./voteSummaryGenerator');

class SoftVoteAggregator {
  /**
   * @param {FirebaseFirestore.Firestore} db admin.firestore() instance
   */
  constructor(db) {
    this.db = db;
    // Initialize summary generator instance without depending on commentService
    this.voteSummaryGenerator = new VoteSummaryGenerator(db);
  }

  /**
   * Aggregate soft votes for a single tweet (conversation_id==tweet_id) and write back to tweets/{tweet_id}.vote_counts.soft_votes
   * Rules:
   *  - score > 0 → supports_truth_sum += score, pos_count++
   *  - score < 0 → supports_fake_sum += |score|,  neg_count++
   *  - score = 0 → zero_count++
   *  - net_score = supports_truth_sum - supports_fake_sum
   * @param {string} tweetId
   * @returns {Promise<object>} statistics object after writing
   */
  async updateSoftVotesForTweet(tweetId) {
    if (!tweetId) throw new Error('tweetId is required');

    // Retrieve all comments with completed analysis for the tweet
    const snap = await this.db.collection('comments')
      .where('conversation_id', '==', tweetId)
      .where('is_analysis_complete', '==', true)
      .get();

    let posCount = 0, negCount = 0, zeroCount = 0;
    let posSum = 0, negSum = 0;

    snap.forEach(doc => {
      const d = doc.data() || {};
      const s = Number(d.analysis_score?.score);
      if (!Number.isFinite(s)) return;

      if (s > 0) { posCount++; posSum += s; }
      else if (s < 0) { negCount++; negSum += Math.abs(s); }
      else { zeroCount++; }
    });

    const total = posCount + negCount + zeroCount;
    const round3 = (x) => Number((x ?? 0).toFixed(3));

    const totalWeighted = posSum + negSum;
    const percentTruth = totalWeighted > 0 ? (posSum / totalWeighted) * 100 : 0;
    const percentFake  = totalWeighted > 0 ? (negSum / totalWeighted) * 100 : 0;

    const result = {
      pos_count: posCount,
      neg_count: negCount,
      zero_count: zeroCount,
      total_comments: total,
      supports_truth_sum: round3(posSum),
      supports_fake_sum: round3(negSum),
      net_score: round3(posSum - negSum),
      percent_truth: Number(percentTruth.toFixed(2)),
      percent_fake: Number(percentFake.toFixed(2)),
      updated_at: this.db.Timestamp ? this.db.Timestamp.now() : new Date()
    };

    // Write back to tweets/{tweetId}.vote_counts.soft_votes
    const tweetRef = this.db.collection('tweets').doc(tweetId);
    await tweetRef.set({
      vote_counts: {
        soft_votes: result
      }
    }, { merge: true });

    // Automatically generate soft vote summary
    try {
      await this.voteSummaryGenerator.generateVoteSummary(tweetId);
      console.log(`Soft vote summary generated successfully for tweet ${tweetId}`);
    } catch (error) {
      console.error(`Failed to generate soft vote summary for tweet ${tweetId}:`, error);
      // Do not interrupt the main flow
    }

    return result;
  }

  /**
   * Batch aggregate soft votes for all documents in tweets collection (supports pagination)
   * @param {{limit?:number, offset?:number}} opts
   * @returns {Promise<{count:number, results:Array<object>}>}
   */
  async updateAllTweetsSoftVotes(opts = {}) {
    const limit = Number(opts.limit || 200);
    const offset = Number(opts.offset || 0);

    // Iterate tweets ordered by tweet_id
    const tweetsSnap = await this.db.collection('tweets')
      .orderBy('tweet_id')
      .offset(offset)
      .limit(limit)
      .get();

    const results = [];
    for (const doc of tweetsSnap.docs) {
      const data = doc.data() || {};
      const tweetId = data.tweet_id || doc.id;
      const r = await this.updateSoftVotesForTweet(tweetId);
      results.push({ tweet_id: tweetId, ...r });
    }
    return { count: results.length, results };
  }
}

module.exports = { SoftVoteAggregator };
