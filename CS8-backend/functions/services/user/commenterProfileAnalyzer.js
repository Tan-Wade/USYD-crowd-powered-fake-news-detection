// services/commenterProfileAnalyzer.js
// Service for analyzing commenter profiles and generating identity/credibility scores

class CommenterProfileAnalyzer {
    constructor(firestore, llmFunctions) {
        this.db = firestore;
        this.getSingleUserLabelFromLLM = llmFunctions.getSingleUserLabelFromLLM;
        this.quantifyCredibility = llmFunctions.quantifyCredibility;
        this.FieldValue = require('firebase-admin/firestore').FieldValue;
    }

    /**
     * Analyze and update a single commenter profile
     * @param {string} username - Commenter username
     * @returns {Promise<Object>} Analysis result
     */
    async analyzeCommenterProfile(username) {
        try {
            console.log(`[Analyzer] Analyzing commenter profile: ${username}`);

            // Get commenter document
            const commenterRef = this.db.collection('commenters').doc(username);
            const commenterDoc = await commenterRef.get();

            if (!commenterDoc.exists) {
                throw new Error(`Commenter ${username} not found in database`);
            }

            const commenterData = commenterDoc.data();

            // Check if already analyzed
            if (commenterData.identity_label && commenterData.credibility_profile) {
                console.log(`[Analyzer] Commenter ${username} already analyzed, skipping...`);
                return {
                    success: true,
                    username: username,
                    skipped: true,
                    message: 'Already analyzed'
                };
            }

            const updates = {};

            // Step 1: Generate identity label if not exists
            if (!commenterData.identity_label) {
                console.log(`[Analyzer] Generating identity label for ${username}...`);

                const labelResult = await this.getSingleUserLabelFromLLM(commenterData);
                updates.identity_label = labelResult.identity_label;

                console.log(`[Analyzer] Identity label: ${updates.identity_label}`);
            }

            // Step 2: Generate credibility score if not exists
            if (!commenterData.credibility_profile) {
                console.log(`[Analyzer] Calculating credibility score for ${username}...`);

                const credibilityScore = await this.quantifyCredibility(commenterData);
                updates.credibility_profile = {
                    score: credibilityScore,
                    updated_at: this.FieldValue.serverTimestamp(),
                    version: 1
                };

                console.log(`[Analyzer] Credibility score: ${credibilityScore}`);
            }

            // Step 3: Update commenter document
            if (Object.keys(updates).length > 0) {
                updates.profile_analyzed_at = this.FieldValue.serverTimestamp();
                await commenterRef.update(updates);

                console.log(`[Analyzer] Updated commenter ${username} with analysis results`);
            }

            return {
                success: true,
                username: username,
                identity_label: updates.identity_label || commenterData.identity_label,
                credibility_score: updates.credibility_profile?.score || commenterData.credibility_profile?.score,
                message: 'Profile analyzed successfully'
            };

        } catch (error) {
            console.error(`[Analyzer] Error analyzing commenter ${username}:`, error);
            throw error;
        }
    }

    /**
     * Batch analyze multiple commenter profiles
     * @param {Array<string>} usernames - Array of commenter usernames
     * @param {Object} options - Analysis options
     * @returns {Promise<Object>} Batch analysis result
     */
    async batchAnalyzeCommenters(usernames, options = {}) {
        const {
            skipAnalyzed = true,
            delayBetweenAnalysis = 500
        } = options;

        const results = [];
        const errors = [];

        console.log(`[Analyzer] Starting batch analysis for ${usernames.length} commenters`);

        for (let i = 0; i < usernames.length; i++) {
            const username = usernames[i];

            try {
                console.log(`[Analyzer] Processing ${i + 1}/${usernames.length}: ${username}`);

                const result = await this.analyzeCommenterProfile(username);
                results.push(result);

                // Add delay between LLM calls to avoid rate limits
                if (i < usernames.length - 1 && delayBetweenAnalysis > 0) {
                    await new Promise(resolve => setTimeout(resolve, delayBetweenAnalysis));
                }

            } catch (error) {
                console.error(`[Analyzer] Error processing ${username}:`, error.message);
                errors.push({
                    username: username,
                    error: error.message
                });
            }
        }

        return {
            success: true,
            total: usernames.length,
            analyzed: results.filter(r => !r.skipped).length,
            skipped: results.filter(r => r.skipped).length,
            failed: errors.length,
            results: results,
            errors: errors,
            summary: {
                analyzed_count: results.filter(r => !r.skipped).length,
                skipped_count: results.filter(r => r.skipped).length,
                error_count: errors.length
            }
        };
    }

    /**
     * Analyze all commenters in a conversation
     * @param {string} tweetId - Tweet/conversation ID
     * @returns {Promise<Object>} Analysis result
     */
    async analyzeCommentersInConversation(tweetId) {
        try {
            console.log(`[Analyzer] Analyzing commenters for tweet: ${tweetId}`);

            // Get all comments for this tweet
            const commentsSnapshot = await this.db.collection('comments')
                .where('conversation_id', '==', tweetId)
                .get();

            if (commentsSnapshot.empty) {
                console.log(`[Analyzer] No comments found for tweet ${tweetId}`);
                return {
                    success: true,
                    tweet_id: tweetId,
                    commenters_found: 0,
                    message: 'No comments found'
                };
            }

            // Extract unique commenter usernames
            const commenterUsernames = new Set();
            commentsSnapshot.forEach(doc => {
                const comment = doc.data();
                if (comment.author?.username) {
                    commenterUsernames.add(comment.author.username);
                }
            });

            const usernamesArray = Array.from(commenterUsernames);
            console.log(`[Analyzer] Found ${usernamesArray.length} unique commenters`);

            // Batch analyze all commenters
            const batchResult = await this.batchAnalyzeCommenters(usernamesArray);

            return {
                success: true,
                tweet_id: tweetId,
                commenters_found: usernamesArray.length,
                commenters_analyzed: batchResult.analyzed,
                commenters_skipped: batchResult.skipped,
                errors: batchResult.errors,
                message: `Analyzed ${batchResult.analyzed} commenters for tweet ${tweetId}`
            };

        } catch (error) {
            console.error(`[Analyzer] Error analyzing commenters for tweet ${tweetId}:`, error);
            throw error;
        }
    }

    /**
     * Get analysis status for a commenter
     * @param {string} username - Commenter username
     * @returns {Promise<Object>} Analysis status
     */
    async getAnalysisStatus(username) {
        try {
            const commenterDoc = await this.db.collection('commenters').doc(username).get();

            if (!commenterDoc.exists) {
                return {
                    exists: false,
                    analyzed: false
                };
            }

            const data = commenterDoc.data();

            return {
                exists: true,
                analyzed: !!(data.identity_label && data.credibility_profile),
                has_identity_label: !!data.identity_label,
                has_credibility_profile: !!data.credibility_profile,
                identity_label: data.identity_label || null,
                credibility_score: data.credibility_profile?.score || null,
                profile_analyzed_at: data.profile_analyzed_at || null
            };

        } catch (error) {
            console.error(`[Analyzer] Error getting status for ${username}:`, error);
            throw error;
        }
    }
}

module.exports = { CommenterProfileAnalyzer };

