// services/fusionDataService.js - Fusion model data retrieval service

/**
 * Fusion model data access service
 * Responsible for retrieving the data required by the fusion model from Firebase collections
 */
class FusionDataService {
  constructor(db) {
    this.db = db;
  }

  /**
   * Fetch basic tweet information
   * @param {string} tweetId - tweet identifier
   * @returns {Promise<Object>} tweet data
   */
  async getTweetData(tweetId) {
    try {
      const tweetDoc = await this.db.collection('tweets').doc(tweetId).get();

      if (!tweetDoc.exists) {
        // For new tweets, return a default structure instead of throwing
        console.log(`Tweet ${tweetId} not found, returning default data structure`);
        return {
          tweet_id: tweetId,
          content: '',
          created_at: null,
          vote_counts: { fake: 0, non_fake: 0, neutral: 0 },
          keywords: {},
          voter_demographics: {}
        };
      }

      const tweetData = tweetDoc.data();
      return {
        tweet_id: tweetId,
        content: tweetData.content || '',
        created_at: tweetData.created_at,
        vote_counts: tweetData.vote_counts || { fake: 0, non_fake: 0, neutral: 0 },
        keywords: tweetData.keywords || {},
        voter_demographics: tweetData.voter_demographics || {}
      };
    } catch (error) {
      console.error(`Error getting tweet data for ${tweetId}:`, error);
      throw error;
    }
  }

  /**
   * Fetch all votes associated with a tweet
   * @param {string} tweetId - tweet identifier
   * @returns {Promise<Array>} vote records
   */
  async getVotesForTweet(tweetId) {
    try {
      const votesSnapshot = await this.db.collection('votes')
        .where('tweet_id', '==', tweetId)
        .get();

      const votes = [];
      votesSnapshot.forEach(doc => {
        const voteData = doc.data();
        votes.push({
          id: doc.id,
          tweet_id: voteData.tweet_id,
          user_name: voteData.user_name,
          vote: voteData.vote, // 0=neutral, 1=fake, 2=non_fake
          has_expanded: voteData.has_expanded || false,
          timestamp: voteData.timestamp,
          identity: voteData.identity || null // user identity analysis result
        });
      });

      return votes;
    } catch (error) {
      console.error(`Error getting votes for tweet ${tweetId}:`, error);
      throw error;
    }
  }

  /**
   * Fetch all comments associated with a tweet
   * @param {string} tweetId - tweet identifier
   * @returns {Promise<Array>} comment records
   */
  async getCommentsForTweet(tweetId) {
    try {
      const commentsSnapshot = await this.db.collection('comments')
        .where('conversation_id', '==', tweetId)
        .get();

      const comments = [];
      commentsSnapshot.forEach(doc => {
        const commentData = doc.data();
        comments.push({
          comment_id: doc.id,
          conversation_id: commentData.conversation_id,
          content: commentData.content,
          username: commentData.username,
          created_at: commentData.created_at,
          is_analysis_complete: commentData.is_analysis_complete || false,
          analysis_score: commentData.analysis_score || null,
          analysis_result: commentData.analysis_result || null,
          commenter_identity: commentData.commenter_identity || null
        });
      });

      return comments;
    } catch (error) {
      console.error(`Error getting comments for tweet ${tweetId}:`, error);
      throw error;
    }
  }

  /**
   * Batch fetch user data
  * @param {Array<string>} userNames - list of usernames
   * @returns {Promise<Array>} user dataset
   */
  async getUsersData(userNames) {
    try {
      if (!userNames || userNames.length === 0) {
        return [];
      }

      // Deduplicate usernames
      const uniqueUserNames = [...new Set(userNames)];

      const users = [];
      for (const userName of uniqueUserNames) {
        try {
          const userDoc = await this.db.collection('users').doc(userName).get();
          if (userDoc.exists) {
            const userData = userDoc.data();
            users.push({
              username: userName,
              name: userData.name,
              description: userData.description,
              location: userData.location,
              verified: userData.verified || false,
              public_metrics: userData.public_metrics || {},
              identity_label: userData.identity_label || 'unknown',
              credibility_profile: userData.credibility_profile || null,
              identity: userData.identity || null,
              last_updated: userData.last_updated
            });
          } else {
            console.warn(`User ${userName} not found in database`);
          }
        } catch (error) {
          console.error(`Error getting user ${userName}:`, error);
        }
      }

      return users;
    } catch (error) {
      console.error('Error getting users data:', error);
      throw error;
    }
  }

  /**
   * Batch fetch commenter data
   * @param {Array<string>} commenterNames - commenter usernames
   * @returns {Promise<Array>} commenter dataset
   */
  async getCommentersData(commenterNames) {
    try {
      if (!commenterNames || commenterNames.length === 0) {
        return [];
      }

      // Deduplicate commenters
      const uniqueCommenterNames = [...new Set(commenterNames)];

      const commenters = [];
      for (const commenterName of uniqueCommenterNames) {
        try {
          // console.log('commenter simple ID:', commenterName);
          const commenterDoc = await this.db.collection('commenters').doc(commenterName).get();
          // const commenterSnapshot  = await this.db.collection('commenters').where('username', '==', commenterName).get();

          if (commenterDoc.exists/*!commenterSnapshot.empty*/) {
            const commenterData = commenterDoc.data();
            // const commenterData = commenterSnapshot.docs[0].data();
            commenters.push({
              username: commenterName,
              name: commenterData.name,
              description: commenterData.description,
              location: commenterData.location,
              verified: commenterData.verified || false,
              public_metrics: commenterData.public_metrics || {},
              identity_label: commenterData.identity_label || 'unknown',
              credibility_profile: commenterData.credibility_profile || null,
              identity: commenterData.identity || null,
              last_updated: commenterData.last_updated
            });
          } else {
            console.warn(`Commenter ${commenterName} not found in database`);
          }
        } catch (error) {
          console.error(`Error getting commenter ${commenterName}:`, error);
        }
      }

      return commenters;
    } catch (error) {
      console.error('Error getting commenters data:', error);
      throw error;
    }
  }

  /**
   * Retrieve the full dataset required by the fusion model for a tweet
   * @param {string} tweetId - tweet identifier
   * @returns {Promise<Object>} fusion model dataset
   */
  async getAllDataForTweet(tweetId) {
    try {
      console.log(`🔍 Fetching fusion data for tweet ${tweetId}...`);

      // 1. Fetch tweet metadata
      const tweetData = await this.getTweetData(tweetId);
      console.log(`✅ Tweet data retrieved: ${tweetData.content.substring(0, 50)}...`);

      // 2. Fetch votes
      const votes = await this.getVotesForTweet(tweetId);
      console.log(`✅ Votes retrieved: ${votes.length} entries`);

      // 3. Fetch comments
      const comments = await this.getCommentsForTweet(tweetId);
      console.log(`✅ Comments retrieved: ${comments.length} entries`);

      // 4. Collect voter and commenter identifiers
      const voterNames = votes.map(vote => vote.user_name);
      const commenterNames = comments.map(comment => comment.username);
      // console.log('✅ Retrieved commenter identifiers:', commenterNames);


      // 5. Batch fetch voters (users collection)
      const voters = await this.getUsersData(voterNames);
      console.log(`✅ Voter profiles retrieved: ${voters.length}`);

      // 6. Batch fetch commenters (commenters collection)
      const commenters = await this.getCommentersData(commenterNames);
      console.log(`✅ Commenter profiles retrieved: ${commenters.length}`);

      // 7. Perform data integrity check
      const dataIntegrity = this.checkDataIntegrity({
        votes,
        comments,
        voters,
        commenters,
        tweetData
      });

      console.log(`📊 Data integrity check complete`/*, dataIntegrity*/);

      return {
        votes,
        users: voters, // keep backward compatibility, users field contains voter data
        voters,
        commenters,
        comments,
        tweet_content: tweetData.content,
        tweet_id: tweetId,
        data_summary: {
          total_votes: votes.length,
          total_comments: comments.length,
          total_voters: voters.length,
          total_commenters: commenters.length,
          analyzed_comments: comments.filter(c => c.is_analysis_complete).length,
          data_integrity: dataIntegrity
        }
      };

    } catch (error) {
      console.error(`❌ Failed to fetch fusion data for tweet ${tweetId}:`, error);
      throw new Error(`Failed to get data for tweet ${tweetId}: ${error.message}`);
    }
  }

  /**
   * Check data integrity across votes/comments/users
   * @param {Object} data - aggregated data object
   * @returns {Object} integrity result
   */
  checkDataIntegrity(data) {
    const { votes, comments, voters, commenters, tweetData } = data;

    // Verify voters referenced in vote data exist
    const voterUserExists = votes.filter(vote =>
      voters.some(voter => voter.username === vote.user_name)
    ).length;

    // Verify commenters referenced in comment data exist
    const commenterUserExists = comments.filter(comment =>
      commenters.some(commenter => commenter.username === comment.username)
    ).length;

    // Count comments with complete analysis
    const analyzedComments = comments.filter(comment =>
      comment.is_analysis_complete && comment.analysis_score
    ).length;

    // Assess profile completeness
    const votersWithCredibility = voters.filter(voter =>
      voter.credibility_profile && voter.credibility_profile.score
    ).length;

    const votersWithIdentity = voters.filter(voter =>
      voter.identity && voter.identity.score
    ).length;

    const commentersWithCredibility = commenters.filter(commenter =>
      commenter.credibility_profile && commenter.credibility_profile.score
    ).length;

    const commentersWithIdentity = commenters.filter(commenter =>
      commenter.identity && commenter.identity.score
    ).length;

    return {
      total_votes: votes.length,
      votes_with_users: voterUserExists,
      vote_coverage: votes.length > 0 ? (voterUserExists / votes.length) : 0,

      total_comments: comments.length,
      comments_with_users: commenterUserExists,
      comment_coverage: comments.length > 0 ? (commenterUserExists / comments.length) : 0,

      analyzed_comments: analyzedComments,
      analysis_coverage: comments.length > 0 ? (analyzedComments / comments.length) : 0,

      total_voters: voters.length,
      voters_with_credibility: votersWithCredibility,
      voters_with_identity: votersWithIdentity,

      total_commenters: commenters.length,
      commenters_with_credibility: commentersWithCredibility,
      commenters_with_identity: commentersWithIdentity,

      voter_credibility_coverage: voters.length > 0 ? (votersWithCredibility / voters.length) : 0,
      voter_identity_coverage: voters.length > 0 ? (votersWithIdentity / voters.length) : 0,
      commenter_credibility_coverage: commenters.length > 0 ? (commentersWithCredibility / commenters.length) : 0,
      commenter_identity_coverage: commenters.length > 0 ? (commentersWithIdentity / commenters.length) : 0,

      overall_quality: this.calculateOverallQuality({
        vote_coverage: votes.length > 0 ? (voterUserExists / votes.length) : 0,
        comment_coverage: comments.length > 0 ? (commenterUserExists / comments.length) : 0,
        analysis_coverage: comments.length > 0 ? (analyzedComments / comments.length) : 0,
        voter_credibility_coverage: voters.length > 0 ? (votersWithCredibility / voters.length) : 0,
        voter_identity_coverage: voters.length > 0 ? (votersWithIdentity / voters.length) : 0,
        commenter_credibility_coverage: commenters.length > 0 ? (commentersWithCredibility / commenters.length) : 0,
        commenter_identity_coverage: commenters.length > 0 ? (commentersWithIdentity / commenters.length) : 0
      })
    };
  }

  /**
   * Calculate overall data quality score
   * @param {Object} coverages - coverage ratios
   * @returns {number} quality score (0-1)
   */
  calculateOverallQuality(coverages) {
    const weights = {
      vote_coverage: 0.2,
      comment_coverage: 0.2,
      analysis_coverage: 0.2,
      voter_credibility_coverage: 0.1,
      voter_identity_coverage: 0.1,
      commenter_credibility_coverage: 0.1,
      commenter_identity_coverage: 0.1
    };

    let weightedSum = 0;
    let totalWeight = 0;

    for (const [key, weight] of Object.entries(weights)) {
      if (coverages[key] !== undefined) {
        weightedSum += coverages[key] * weight;
        totalWeight += weight;
      }
    }

    return totalWeight > 0 ? weightedSum / totalWeight : 0;
  }

  /**
   * Retrieve fusion datasets for multiple tweets (batch processing)
   * @param {Array<string>} tweetIds - tweet identifiers
   * @returns {Promise<Array>} array of tweet datasets
   */
  async getBatchDataForTweets(tweetIds) {
    const results = [];
    const errors = [];

    for (const tweetId of tweetIds) {
      try {
        const data = await this.getAllDataForTweet(tweetId);
        results.push({
          tweet_id: tweetId,
          success: true,
          data
        });
      } catch (error) {
        errors.push({
          tweet_id: tweetId,
          success: false,
          error: error.message
        });
      }
    }

    return {
      successful: results,
      failed: errors,
      summary: {
        total: tweetIds.length,
        successful: results.length,
        failed: errors.length,
        success_rate: tweetIds.length > 0 ? (results.length / tweetIds.length) : 0
      }
    };
  }
}

module.exports = { FusionDataService };
