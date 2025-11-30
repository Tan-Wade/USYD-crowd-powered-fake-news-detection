const { DatabaseService } = require('./databaseService');
const { validateComment, validateTweet } = require('../../utils/validators');
const { transformXAPIToFirestore, transformFirestoreToAPI } = require('../../utils/transformers');

class CommentService {
  constructor(dbService, analysisService = null) {
    this.db = dbService;
    this.analysisService = analysisService;
  }


  /**
   * Store a comment
   * @param {Object} commentData - raw comment data
   * @param {Object} options - operation options
   * @returns {Promise<Object>} operation result
   */
  async storeComment(commentData, options = {}) {
    try {
      // 1. Validate input data
      const validationResult = validateComment(commentData);
      if (!validationResult.isValid) {
        throw new Error(`Data validation failed: ${validationResult.errors.join(', ')}`);
      }
      console.log('storeComment options tweet_id:', commentData.tweet_id);
      // 2. Transform data for storage
      const processedData = transformXAPIToFirestore(commentData, 'comment');

      // 3. Ensure referenced tweet exists
      const tweetExists = await this.db.documentExists('tweets', processedData.conversation_id);
      if (!tweetExists && !options.createTweetIfMissing) {
        throw new Error(`Associated tweet ${processedData.conversation_id} does not exist`);
      }

      // 4. Persist comment
      // TODO: adjust to use X API style ID if needed
      const commentId = await this.db.createDocument('comments', processedData, commentData.comment_id);

      // 5. Trigger automatic analysis when requested
      if (options.autoAnalyze) {
        await this._triggerCommentAnalysis(commentId, processedData.conversation_id);
      }

      // 6. Update tweet statistics
      await this._updateTweetStats(processedData.conversation_id, 'comment_added');

      return {
        success: true,
        comment_id: commentId,
        message: 'Comment saved successfully'
      };

    } catch (error) {
      console.error('CommentService.storeComment failed:', error);
      throw error;
    }
  }

  /**
   * Retrieve a comment
   * @param {string} commentId - comment identifier
   * @param {Object} options - query options
   * @returns {Promise<Object>} comment data
   */
  async getComment(commentId, options = {}) {
    try {
      const comment = await this.db.getDocument('comments', commentId);

      if (!comment) {
        throw new Error(`Comment ${commentId} does not exist`);
      }

      // Convert to API format
      const result = transformFirestoreToAPI(comment, 'comment');

      // Optionally include related data
      if (options.includeAuthor) {
        result.author = await this.db.getDocument('x_users', comment.author_id);
      }

      if (options.includeReplies) {
        result.replies = await this.getCommentReplies(commentId);
      }

      return result;

    } catch (error) {
      console.error('CommentService.getComment failed:', error);
      throw error;
    }
  }

  /**
   * Retrieve all comments for a tweet conversation
   * @param {string} conversationId - conversation ID
   * @param {Object} options - query options
   * @returns {Promise<Object>} comment list and pagination data
   */
  async getComments(conversationId, options = {}) {
    try {
      const {
        limit = 20,
        offset = 0,
        orderBy = 'created_at',
        order = 'desc',
        filterBy = {},
        includeAnalysis = true,
        includeAuthors = false
      } = options;

      console.log('🔍 CommentService.getComments params:', options);

      // Validate required parameters
      if (!conversationId) {
        throw new Error('conversation_id is required');
      }
      // Build query constraints
      const queryConditions = [
        { field: 'conversation_id', operator: '==', value: conversationId },
        { field: 'status', operator: '==', value: 'active' }
      ];

      // Apply optional filters
      if (filterBy.stance) {
        queryConditions.push({
          field: 'analysis_result.stance',
          operator: '==',
          value: filterBy.stance
        });
      }

      if (filterBy.sentiment) {
        queryConditions.push({
          field: 'analysis_result.sentiment',
          operator: '==',
          value: filterBy.sentiment
        });
      }

      const queryOptions = {
        conditions: queryConditions,
        orderBy: { field: orderBy, direction: order },
        limit: parseInt(limit),
        offset: parseInt(offset)
      };

      // Execute query
      const comments = await this.db.queryDocuments('comments', queryOptions);

      // Transform results
      const transformedComments = comments.map(comment =>
        transformFirestoreToAPI(comment, 'comment')
      );
      console.log(`📝 Transformed comment count: ${transformedComments.length}`);

      // Optionally load author information
      if (includeAuthors && transformedComments.length > 0) {
        try {
          const authorIds = [...new Set(transformedComments.map(c => c.author_id))];
          console.log('👥 Loading author info for:', authorIds);

          // Attempt to retrieve author profiles from x_users collection
          const authors = await this.db.getDocumentsBatch('x_users', authorIds);
          const authorMap = new Map(authors.map(author => [author.user_id || author.id, author]));

          transformedComments.forEach(comment => {
            const authorInfo = authorMap.get(comment.author_id);
            if (authorInfo) {
              comment.author = authorInfo;
            }
          });

          console.log(`👥 Loaded ${authors.length} author profiles`);
        } catch (authorError) {
          console.warn('⚠️ Failed to load author information, continuing:', authorError.message);
          // but not affecting the main functionality, continue execution
        }
      }

      // Fetch total count
      const totalCount = await this.db.countDocuments('comments', queryConditions);
      console.log(`📊 Total comment count: ${totalCount}`);

      return {
        comments: transformedComments,
        pagination: {
          total: totalCount,
          limit,
          offset,
          has_more: totalCount > offset + limit
        },
        conversation_id: conversationId
      };

    } catch (error) {
      console.error('CommentService.getComments failed:', error);
      throw error;
    }
  }

  /**
   * Update a comment
   * @param {string} commentId - comment identifier
   * @param {Object} updateData - fields to update
   * @returns {Promise<Object>} update result
   */
  async updateComment(commentId, updateData) {
    try {
      // Validate update fields
      const allowedFields = [
        'content', 'status', 'visibility', 'analysis_result',
        'public_metrics', 'updated_at'
      ];

      const cleanedData = {};
      Object.keys(updateData).forEach(key => {
        if (allowedFields.includes(key)) {
          cleanedData[key] = updateData[key];
        }
      });

      cleanedData.updated_at = this.db.timestamp();

      await this.db.updateDocument('comments', commentId, cleanedData);

      return {
        success: true,
        comment_id: commentId,
        updated_fields: Object.keys(cleanedData)
      };

    } catch (error) {
      console.error('CommentService.updateComment failed:', error);
      throw error;
    }
  }

  /**
   * Soft delete a comment
   * @param {string} commentId - comment identifier
   * @returns {Promise<Object>} deletion result
   */
  async deleteComment(commentId) {
    try {
      await this.db.updateDocument('comments', commentId, {
        status: 'deleted',
        deleted_at: this.db.timestamp()
      });

      return {
        success: true,
        comment_id: commentId,
        message: 'Comment deleted'
      };

    } catch (error) {
      console.error('CommentService.deleteComment failed:', error);
      throw error;
    }
  }

  // === Analysis-related operations ===

  /**
   * Analyze a single comment
   * @param {string} commentId - comment identifier
   * @param {Object} options - analysis options
   * @returns {Promise<Object>} analysis result
   */
  async analyzeComment(commentId, options = {}) {
    try {
      if (!this.analysisService) {
        throw new Error('Analysis service not initialized');
      }

      // Fetch comment and parent tweet
      const comment = await this.db.getDocument('comments', commentId);
      const tweet = await this.db.getDocument('tweets', comment.conversation_id);

      if (!comment || !tweet) {
        throw new Error('Comment or tweet data is incomplete');
      }
      const analysisResult = await this.analysisService.analyzeStance({
        tweet: tweet.content || tweet.text,
        comment: comment.content || comment.text
      });
      // this is just adding for scored
      const scored = this.analysisService.scoreFromStance
        ? this.analysisService.scoreFromStance(analysisResult)
        : null;
      await this.db.updateDocument('comments', commentId, {
        analysis_result: {
          stance: analysisResult.stance,
          evidence_tone: analysisResult.evidence_tone,
          confidence: analysisResult.confidence,
          flags: analysisResult.flags || []

        },
        analysis_score: scored,
        analysis_meta: {
          analyzed_at: this.db.timestamp(),
          analyzed_by: options.analyzer || 'system'
        },
        is_analysis_complete: true
      });

      // Update conversation aggregates
      await this._updateConversationAggregates(comment.conversation_id);

      return {
        success: true,
        comment_id: commentId,
        analysis_result: analysisResult
      };

    } catch (error) {
      console.error('CommentService.analyzeComment failed:', error);
      throw error;
    }
  }

  /**
   * Batch analyze comments in a conversation
   * @param {string} conversationId - conversation ID
   * @param {Object} options - batch analysis options
   * @returns {Promise<Object>} batch processing result
   */
  async batchAnalyzeComments(conversationId, options = {}) {
    try {
      const { batchSize = 10, skipExisting = true } = options;

      // Query comments pending analysis
      const queryConditions = [
        { field: 'conversation_id', operator: '==', value: conversationId }
      ];

      if (skipExisting) {
        queryConditions.push({
          field: 'is_analysis_complete',
          operator: '==',
          value: false
        });
      }

      const comments = await this.db.queryDocuments('comments', {
        conditions: queryConditions,
        limit: batchSize
      });

      if (comments.length === 0) {
        return {
          success: true,
          message: 'No comments require analysis',
          analyzed: 0
        };
      }

      // Execute batch analysis
      const results = {
        analyzed: 0,
        failed: 0,
        errors: []
      };

      for (const comment of comments) {
        try {
          await this.analyzeComment(comment.comment_id);
          results.analyzed++;
        } catch (error) {
          results.failed++;
          results.errors.push({
            comment_id: comment.comment_id,
            error: error.message
          });
        }
      }

      return {
        success: true,
        conversation_id: conversationId,
        results
      };

    } catch (error) {
      console.error('CommentService.batchAnalyzeComments failed:', error);
      throw error;
    }
  }

  // === Tweet-related operations ===

  /**
   * Store a tweet
   * @param {Object} tweetData - tweet payload
   * @returns {Promise<Object>} storage result
   */
  async storeTweet(tweetData) {
    try {
      const validationResult = validateTweet(tweetData);
      if (!validationResult.isValid) {
        throw new Error(`Tweet data validation failed: ${validationResult.errors.join(', ')}`);
      }

      const processedData = transformXAPIToFirestore(tweetData, 'tweet');
      const tweetId = await this.db.createDocument('tweets', processedData);

      return {
        success: true,
        tweet_id: tweetId,
        message: 'Tweet saved successfully'
      };

    } catch (error) {
      console.error('CommentService.storeTweet failed:', error);
      throw error;
    }
  }

  /**
   * Retrieve a tweet with its comments
   * @param {string} tweetId - tweet identifier
   * @param {Object} options - query options
   * @returns {Promise<Object>} complete tweet payload
   */
  async getTweetWithComments(tweetId, options = {}) {
    try {
      const tweet = await this.db.getDocument('tweets', tweetId);
      if (!tweet) {
        throw new Error(`Tweet ${tweetId} does not exist`);
      }

      const commentsResult = await this.getComments(tweetId, options);

      return {
        tweet: transformFirestoreToAPI(tweet, 'tweet'),
        comments: commentsResult.comments,
        pagination: commentsResult.pagination,
        conversation_stats: await this._getConversationStats(tweetId)
      };

    } catch (error) {
      console.error('CommentService.getTweetWithComments failed:', error);
      throw error;
    }
  }

  // === Statistics and aggregation operations ===

  /**
   * Retrieve conversation statistics
   * @param {string} conversationId - conversation ID
   * @returns {Promise<Object>} statistics
   */
  async getConversationStats(conversationId) {
    try {
      return await this._getConversationStats(conversationId);
    } catch (error) {
      console.error('CommentService.getConversationStats failed:', error);
      throw error;
    }
  }

  /**
   * Update conversation aggregation data
   * @param {string} conversationId - conversation ID
   * @returns {Promise<Object>} aggregation summary
   */
  async updateConversationAggregates(conversationId) {
    try {
      return await this._updateConversationAggregates(conversationId);
    } catch (error) {
      console.error('CommentService.updateConversationAggregates failed:', error);
      throw error;
    }
  }

  // === Search and query operations ===

  /**
   * Search comments
   * @param {Object} searchParams - query parameters
   * @returns {Promise<Array>} matching comments
   */
  async searchComments(searchParams) {
    try {
      const {
        conversation_id,
        author_id,
        stance,
        sentiment,
        credibility,
        date_range,
        limit = 20,
        offset = 0
      } = searchParams;

      const queryConditions = [
        { field: 'status', operator: '==', value: 'active' }
      ];

      // Build dynamic query constraints
      if (conversation_id) {
        queryConditions.push({ field: 'conversation_id', operator: '==', value: conversation_id });
      }
      if (author_id) {
        queryConditions.push({ field: 'author_id', operator: '==', value: author_id });
      }
      if (stance) {
        queryConditions.push({ field: 'analysis_result.stance', operator: '==', value: stance });
      }
      if (sentiment) {
        queryConditions.push({ field: 'analysis_result.sentiment', operator: '==', value: sentiment });
      }
      if (credibility) {
        queryConditions.push({ field: 'analysis_result.credibility', operator: '==', value: credibility });
      }

      const results = await this.db.queryDocuments('comments', {
        conditions: queryConditions,
        orderBy: { field: 'created_at', direction: 'desc' },
        limit,
        offset
      });

      return results.map(comment => transformFirestoreToAPI(comment, 'comment'));

    } catch (error) {
      console.error('CommentService.searchComments failed:', error);
      throw error;
    }
  }

  // === Private helper methods ===

  async _triggerCommentAnalysis(commentId, conversationId) {
    // Trigger analysis asynchronously to avoid blocking
    setTimeout(async () => {
      try {
        console.log(`Asynchronously analyzing comment ${commentId}`);
        await this.analyzeComment(commentId);
      } catch (error) {
        console.error(`Asynchronous analysis failed for comment ${commentId}:`, error);
      }
    }, 100);
  }

  async _updateTweetStats(conversationId, action) {
    try {
      const updates = {
        'comment_stats.last_comment_at': this.db.timestamp()
      };

      switch (action) {
        case 'comment_added':
          updates['comment_stats.total_comments'] = this.db.increment(1);
          break;
        case 'comment_analyzed':
          updates['comment_stats.analyzed_comments'] = this.db.increment(1);
          updates['comment_stats.last_analysis_at'] = this.db.timestamp();
          break;
        case 'comment_deleted':
          updates['comment_stats.total_comments'] = this.db.increment(-1);
          break;
      }

      await this.db.updateDocument('tweets', conversationId, updates);
    } catch (error) {
      console.error('Failed to update tweet statistics:', error);
    }
  }

  async _getConversationStats(conversationId) {
    const conversationDoc = await this.db.getDocument('conversations', conversationId);
    return conversationDoc || null;
  }

  async _updateConversationAggregates(conversationId) {
    try {
      // Fetch all analyzed comments
      const analyzedComments = await this.db.queryDocuments('comments', {
        conditions: [
          { field: 'conversation_id', operator: '==', value: conversationId },
          { field: 'is_analysis_complete', operator: '==', value: true }
        ]
      });

      if (analyzedComments.length === 0) {
        console.log(`⏭️ No analyzed comments found, skipping aggregation update for ${conversationId}`);
        return null;
      }

      const aggregates = this._calculateAggregates(analyzedComments);
      const conversationExists = await this.db.documentExists('conversations', conversationId);

      const updateData = {
        aggregated_analysis: aggregates,
        last_updated: this.db.timestamp(),
        thread_metrics: {
          analyzed_replies: analyzedComments.length,
          last_analysis_update: this.db.timestamp()
        }
      };

      if (conversationExists) {
        await this.db.updateDocument('conversations', conversationId, updateData);
        console.log(`✅ Updated conversations aggregation data: ${conversationId}`);
      } else {
        await this.db.createDocument('conversations', {
          conversation_id: conversationId,
          created_at: this.db.timestamp(),
          ...updateData
        }, conversationId);
        console.log(`✅ Created conversations document with aggregation data: ${conversationId}`);
      }

      return aggregates;
    } catch (error) {
      console.error(`Failed to update conversations aggregation data (${conversationId}):`, error.message);
      return null;
    }
  }


  _calculateAggregates(comments) {
    const aggregates = {
      stance_distribution: { supports_truth: 0, supports_fake: 0, unclear: 0, total: 0 },
      // Weighted scoring (derived from analysis_score)
      scoring: {
        avg_score: 0,     // [-1,1] average comment score
        sum_score: 0,     // cumulative score for trend calculations
        avg_weight: 0,    // average weight w
        count_scored: 0   // number of comments with a score
      },
      // Quality metrics (based on confidence + evidence_tone)
      quality_metrics: {
        avg_confidence: 0,
        avg_evidence_weight: 0  // mean of evidence_tone mapped to numeric values
      }
    };

    let totalConfidence = 0;
    let totalEvidenceWeight = 0;
    let qcCount = 0;

    const toneWeight = { strong: 1.0, medium: 0.7, weak: 0.4 };

    comments.forEach(c => {
      const ar = c.analysis_result || {};
      const as = c.analysis_score || {}; // { y, w, score }

      // --- Stance distribution ---
      if (ar.stance === 'supports_truth' || ar.stance === 'supports_fake' || ar.stance === 'unclear') {
        aggregates.stance_distribution[ar.stance]++;

        aggregates.stance_distribution.total++;
      }

      // --- Score aggregation ---
      if (typeof as.score === 'number') {
        aggregates.scoring.sum_score += as.score;
        aggregates.scoring.count_scored++;
      }

      if (typeof as.w === 'number') {
        aggregates.scoring.avg_weight += as.w; // accumulate before averaging

      }
      // --- Quality metrics ---
      if (typeof ar.confidence === 'number') {
        totalConfidence += ar.confidence;
        qcCount++;
      }
      if (ar.evidence_tone && toneWeight[ar.evidence_tone] != null) {
        totalEvidenceWeight += toneWeight[ar.evidence_tone];
      }
    });
    // Average score/weight
    if (aggregates.scoring.count_scored > 0) {
      aggregates.scoring.avg_score = aggregates.scoring.sum_score / aggregates.scoring.count_scored;
      aggregates.scoring.avg_weight = aggregates.scoring.avg_weight / aggregates.scoring.count_scored;
    }

    // Quality metrics average
    if (qcCount > 0) {
      aggregates.quality_metrics.avg_confidence = totalConfidence / qcCount;
      aggregates.quality_metrics.avg_evidence_weight = totalEvidenceWeight / qcCount;
    }

    // Controversy score
    aggregates.controversy_metrics = this._calculateControversyScore(aggregates);
    return aggregates;
  }


  /**
* Controversy score derived solely from stance distribution (no sentiment/credibility dependency)
* - Entropy: diversity
* - Polarization: opposition between truth and fake camps
*/
  _calculateControversyScore(aggregates) {
    const d = aggregates.stance_distribution;
    const total = d.total;


    if (total < 3) {
      return { overall_score: 0, level: 'insufficient_data', entropy_score: 0, polarization_score: 0 };
    }


    const α = 0.5;
    const denom = total + 3 * α;
    const probs = [
      (d.supports_truth + α) / denom,
      (d.supports_fake + α) / denom,
      (d.unclear + α) / denom
    ];
    const entropy = -probs.reduce((s, p) => s + p * Math.log2(p), 0);
    const entropyScore = (entropy / Math.log2(3)) * 100; // 0~100

    // Polarization considers balance between truth vs fake weighted by coverage
    const bipolar = d.supports_truth + d.supports_fake;
    let polarizationScore = 0;
    if (bipolar > 0) {
      const coverageRaw = bipolar / total;
      // Linear scaling for low-voting comments
      const participation = Math.min(1, coverageRaw / 0.4);
      // Dampen the effect of neutral responses
      const lambda = 0.3; // tunable between 0.2~0.4
      const denom = bipolar + lambda * d.unclear;
      const coverage = denom > 0 ? (bipolar / denom) : 0; // [0,1]
      // The closer to 1:1, the higher the balance
      const trueRatio = d.supports_truth / bipolar;
      const balance = 1 - 2 * Math.abs(trueRatio - 0.5); // closer to 0.5 means higher balance

      // Sample dampening factor to avoid high scores on small samples
      const damp = Math.sqrt(bipolar) / (Math.sqrt(bipolar) + 2); // [0,1)

      polarizationScore = balance * coverage * participation * damp * 100;
    }

    // Controversy quadrant: classify using entropy and polarization thresholds
    // Thresholds can be tuned; 60 denotes high, <60 denotes low
    const ENTROPY_HIGH_THRESHOLD = 60;
    const POLARIZATION_HIGH_THRESHOLD = 60;

    const isEntropyHigh = entropyScore >= ENTROPY_HIGH_THRESHOLD;
    const isPolarizationHigh = polarizationScore >= POLARIZATION_HIGH_THRESHOLD;

    let level;
    if (!isEntropyHigh && !isPolarizationHigh) {
      level = 'low_entropy_low_polarization'; // low entropy, low polarization
    } else if (isEntropyHigh && !isPolarizationHigh) {
      level = 'high_entropy_low_polarization'; // high entropy, low polarization
    } else if (!isEntropyHigh && isPolarizationHigh) {
      level = 'low_entropy_high_polarization'; // low entropy, high polarization
    } else {
      level = 'high_entropy_high_polarization'; // high entropy, high polarization
    }


    return {
      //overall_score: Math.round(overall),
      entropy_score: Math.round(entropyScore),
      polarization_score: Math.round(polarizationScore),
      level
    };
  }

}

exports.CommentService = CommentService;