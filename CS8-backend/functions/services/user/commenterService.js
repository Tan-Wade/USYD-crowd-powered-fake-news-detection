

class CommenterService {

    constructor(dbService) {
        this.db = dbService;
    }
    /**
* Store a commenter
* @param {Object} userData - raw commenter data
* @param {Object} options - storage options
* @returns {Promise<Object>} operation result
*/
    async storeCommenter(userData, options = {}) {
        try {
            console.log('📝 Starting commenter storage:', userData.username || userData.username);

            // 1. Validate data
            const validationResult = this._validateUserData(userData);
            if (!validationResult.isValid) {
                throw new Error(`Commenter data validation failed: ${validationResult.errors.join(', ')}`);
            }

            // 2. Check if commenter exists
            const userId = userData.username || userData.username;
            const existingUser = await this.db.getDocument('commenters', userId);

            if (existingUser && !options.allowUpdate) {
                console.log('👤 Commenter already exists:', userId);
                return {
                    success: true,
                    user_name: userId,
                    message: 'Commenter already exists',
                    action: 'skipped'
                };
            }

            // 3. Transform data
            const processedData = this._transformUserData(userData, options);

            // 4. Create or update record
            let result;
            if (existingUser && options.allowUpdate) {
                // Update existing user
                const updateData = {
                    ...processedData,
                    updated_at: this.db.timestamp()
                };

                await this.db.updateDocument('commenters', userId, updateData);
                console.log('🔄 Commenter updated:', userId);

                result = {
                    success: true,
                    user_id: userId,
                    message: 'Commenter updated',
                    action: 'updated'
                };
            } else {
                // Create new user
                processedData.created_at = this.db.timestamp();
                processedData.updated_at = this.db.timestamp();

                const newUserId = await this.db.createDocument('commenters', processedData,userId);
                console.log('✅ Commenter created:', newUserId);

                result = {
                    success: true,
                    user_id: newUserId,
                    message: 'Commenter saved',
                    action: 'created'
                };
            }

            // 5. Optional: update commenter stats
            if (options.updateStats) {
                await this._updateCommenterStats(userId);
            }

            return result;

        } catch (error) {
            console.error('CommentService.storeCommenter failed:', error);
            throw error;
        }
    }

    /**
     * Store commenters in batch
     * @param {Array} usersData - commenter data array
     * @param {Object} options - batch processing options
     * @returns {Promise<Object>} batch operation result
     */
    async storeCommenters(usersData, options = {}) {
        try {
            console.log(`📋 Starting batch storage for ${usersData.length} commenters`);

            const results = [];
            const errors = [];

            // Concurrency control
            const batchSize = options.batchSize || 10;
            const allowConcurrent = options.concurrent !== false;

            if (allowConcurrent) {
                // Concurrent processing
                for (let i = 0; i < usersData.length; i += batchSize) {
                    const batch = usersData.slice(i, i + batchSize);
                    const batchPromises = batch.map(async (userData) => {
                        try {
                            const result = await this.storeCommenter(userData, options);
                            return result;
                        } catch (error) {
                            const userId = userData.user_id || userData.id;
                            console.error(`Failed to process commenter ${userId}:`, error.message);
                            return {
                                success: false,
                                user_id: userId,
                                error: error.message
                            };
                        }
                    });

                    const batchResults = await Promise.all(batchPromises);
                    results.push(...batchResults);
                }
            } else {
                // Sequential processing
                for (const userData of usersData) {
                    try {
                        const result = await this.storeCommenter(userData, options);
                        results.push(result);
                    } catch (error) {
                        const userId = userData.user_id || userData.id;
                        console.error(`Failed to process commenter ${userId}:`, error.message);
                        errors.push({
                            user_id: userId,
                            error: error.message
                        });
                    }
                }
            }

            // Summarize results
            const successful = results.filter(r => r.success).length;
            const failed = results.filter(r => !r.success).length + errors.length;

            console.log(`📊 Batch storage complete: success ${successful}, failed ${failed}`);

            return {
                success: true,
                total: usersData.length,
                successful,
                failed,
                results,
                errors: errors.length > 0 ? errors : undefined
            };

        } catch (error) {
            console.error('CommentService.storeCommenters failed:', error);
            throw error;
        }
    }

    /**
     * Retrieve commenter information
     * @param {string} userId - user identifier
     * @param {Object} options - query options
     * @returns {Promise<Object>} commenter data
     */
    async getCommenter(userId, options = {}) {
        try {
            const user = await this.db.getDocument('commenters', userId);

            if (!user) {
                throw new Error(`Commenter ${userId} does not exist`);
            }

            // Optionally include stats
            if (options.includeStats) {
                user.comment_stats = await this._getUserCommentStats(userId);
            }

            // Optionally include recent comments
            if (options.includeRecentComments) {
                user.recent_comments = await this._getUserRecentComments(userId, options.recentLimit || 5);
            }

            return user;

        } catch (error) {
            console.error('CommentService.getCommenter failed:', error);
            throw error;
        }
    }

    /**
     * Update commenter information
     * @param {string} userId - user identifier
     * @param {Object} updateData - fields to update
     * @returns {Promise<Object>} update result
     */
    async updateCommenter(userId, updateData) {
        try {
            // Validate update payload
            const allowedFields = [
                'basic_info', 'account_metrics', 'comment_behavior',
                'credibility_score', 'stance_analysis', 'interaction_patterns',
                'social_network', 'content_themes', 'bot_detection',
                'updated_at'
            ];

            const cleanedData = {};
            Object.keys(updateData).forEach(key => {
                if (allowedFields.includes(key)) {
                    cleanedData[key] = updateData[key];
                }
            });

            cleanedData.updated_at = this.db.timestamp();

            await this.db.updateDocument('commenters', userId, cleanedData);

            return {
                success: true,
                user_id: userId,
                updated_fields: Object.keys(cleanedData)
            };

        } catch (error) {
            console.error('CommentService.updateCommenter failed:', error);
            throw error;
        }
    }

    // === Private helper methods ===

    /**
     * Validate commenter data
     * @private
     */
    _validateUserData(userData) {
        const errors = [];

        // Required fields
        if (!userData.user_id && !userData.id) {
            errors.push('missing user ID');
        }

        if (!userData.username && !userData.screen_name) {
            errors.push('missing username');
        }

        // Type checks
        if (userData.followers_count && typeof userData.followers_count !== 'number') {
            errors.push('followers_count must be a number');
        }

        if (userData.following_count && typeof userData.following_count !== 'number') {
            errors.push('following_count must be a number');
        }

        return {
            isValid: errors.length === 0,
            errors
        };
    }

    /**
     * Transform commenter data format
     * @private
     */
    _transformUserData(userData, options = {}) {
        // const userId = userData.user_id || userData.id;

        // Base fields
        const processedData = {
            user_id: userData.id,

            username: userData.username || userData.screen_name,
            display_name: userData.display_name || userData.name,
            description: userData.description || userData.bio || '',
            location: userData.location || '',
            // profile_image_url: userData.profile_image_url || userData.profile_image_url_https,
            verified: Boolean(userData.verified),
            account_created_at: userData.account_created_at || userData.created_at,
            protected: Boolean(userData.protected),


            // Account metrics

            followers_count: userData.public_metrics?.followers_count || 0,
            following_count: userData.public_metrics?.following_count || 0,
            tweet_count: userData.public_metrics?.tweet_count || userData.public_metrics?.statuses_count || 0,
            listed_count: userData.public_metrics?.listed_count || 0,
            like_count: userData.public_metrics?.like_count || userData.public_metrics?.favourites_count || 0,

            // Derived metrics
            follower_following_ratio: this._calculateRatio(
                userData.public_metrics?.followers_count || 0,
                userData.public_metrics?.following_count || 1
            ),
            account_age_days: this._calculateAccountAge(userData.account_created_at || userData.created_at),


            // Initialize comment behavior analysis
            // comment_behavior: {
            //     commenting_patterns: {
            //         total_comments: 0,
            //         comments_last_30d: 0,
            //         daily_comment_avg: 0,
            //         peak_commenting_hours: [],
            //         comment_length_avg: 0,
            //         reply_ratio: 0
            //     },
            //     stance_patterns: {
            //         predominant_stance: null,
            //         stance_consistency: 0,
            //         controversial_topics: []
            //     },
            //     credibility_patterns: {
            //         avg_credibility_judgment: null,
            //         fake_news_sensitivity: 0,
            //         source_citation_rate: 0
            //     }
            // },
            is_bot: false,

            // bot_detection: {
            // botScore: result.botScore,
            // flags: result.flags || [],
            // features: result.features || {},
            // threshold: result.threshold,
            // checked_at: admin.firestore.FieldValue.serverTimestamp()
            // },
            // Status information
            status: 'active',
            data_source: options.dataSource || 'x_api',
            last_updated: this.db.timestamp()
        };

        return processedData;
    }

    /**
     * Calculate ratio
     * @private
     */
    _calculateRatio(numerator, denominator) {
        if (denominator === 0) return 0;
        return Math.round((numerator / denominator) * 100) / 100;
    }

    /**
     * Calculate account age
     * @private
     */
    _calculateAccountAge(createdAt) {
        if (!createdAt) return 0;

        const created = new Date(createdAt);
        const now = new Date();
        const diffTime = Math.abs(now - created);
        return Math.ceil(diffTime / (1000 * 60 * 60 * 24));
    }

    /**
     * Update commenter statistics
     * @private
     */
    async _updateCommenterStats(userId) {
        try {
            // Get user's comments
            const comments = await this.db.queryDocuments('comments', {
                conditions: [
                    { field: 'author_id', operator: '==', value: userId },
                    { field: 'status', operator: '==', value: 'active' }
                ]
            });

            // Calculate stats
            const stats = this._calculateCommentStats(comments);

            // Update user record
            await this.db.updateDocument('commenters', userId, {
                comment_behavior: stats,
                'account_metrics.comment_count': comments.length,
                stats_updated_at: this.db.timestamp()
            });

            console.log(`📊 Commenter stats updated for ${userId}`);

        } catch (error) {
            console.warn(`Failed to update commenter stats for ${userId}:`, error.message);
        }
    }

    /**
     * Calculate comment stats
     * @private
     */
    _calculateCommentStats(comments) {
        if (comments.length === 0) {
            return {
                commenting_patterns: {
                    total_comments: 0,
                    comments_last_30d: 0,
                    daily_comment_avg: 0,
                    peak_commenting_hours: [],
                    comment_length_avg: 0,
                    reply_ratio: 0
                }
            };
        }

        const now = new Date();
        const thirtyDaysAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);

        // Recent 30 days comments
        const recentComments = comments.filter(comment => {
            const commentDate = comment.created_at?.toDate ? comment.created_at.toDate() : new Date(comment.created_at);
            return commentDate >= thirtyDaysAgo;
        });

        // Calculate average length
        const totalLength = comments.reduce((sum, comment) => {
            return sum + (comment.content?.length || 0);
        }, 0);

        // Calculate reply ratio
        const replies = comments.filter(comment => comment.in_reply_to_user_id || comment.parent_reply_id);

        return {
            commenting_patterns: {
                total_comments: comments.length,
                comments_last_30d: recentComments.length,
                daily_comment_avg: Math.round((recentComments.length / 30) * 100) / 100,
                comment_length_avg: Math.round((totalLength / comments.length) * 100) / 100,
                reply_ratio: Math.round((replies.length / comments.length) * 100) / 100
            }
        };
    }

    /**
 * Get user comment stats
 * @private
 */
    async _getUserCommentStats(userId) {
        try {
            const comments = await this.db.queryDocuments('comments', {
                conditions: [
                    { field: 'author_id', operator: '==', value: userId },
                    { field: 'status', operator: '==', value: 'active' }
                ]
            });

            // Calculate stats
            const stats = this._calculateCommentStats(comments);

            // Add more stats
            const analyzedComments = comments.filter(c => c.is_analysis_complete);
            const stanceDistribution = this._calculateStanceDistribution(analyzedComments);

            return {
                ...stats.commenting_patterns,
                total_analyzed: analyzedComments.length,
                stance_distribution: stanceDistribution,
                avg_credibility: this._calculateAvgCredibility(analyzedComments)
            };

        } catch (error) {
            console.error(`Failed to get comment stats for user ${userId}:`, error);
            return {
                total_comments: 0,
                comments_last_30d: 0,
                daily_comment_avg: 0
            };
        }
    }

    /**
     * Retrieve user's recent comments
     * @private
     */
    async _getUserRecentComments(userId, limit = 5) {
        try {
            const recentComments = await this.db.queryDocuments('comments', {
                conditions: [
                    { field: 'author_id', operator: '==', value: userId },
                    { field: 'status', operator: '==', value: 'active' }
                ],
                orderBy: { field: 'created_at', direction: 'desc' },
                limit
            });

            // Transform to simplified structure
            return recentComments.map(comment => ({
                comment_id: comment.comment_id,
                content: comment.content,
                created_at: comment.created_at,
                conversation_id: comment.conversation_id,
                analysis_result: comment.analysis_result
            }));

        } catch (error) {
            console.error(`Failed to get recent comments for user ${userId}:`, error);
            return [];
        }
    }
}

exports.CommenterService = CommenterService;