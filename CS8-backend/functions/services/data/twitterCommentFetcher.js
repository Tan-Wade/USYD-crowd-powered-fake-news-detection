// services/twitterCommentFetcher.js
// Service for fetching tweets and comments from Twitter API and storing them in database

const axios = require('axios');
const { DatabaseService } = require('../core/databaseService');
const { CommentService } = require('../core/commentService');
const { CommenterService } = require("../user/commenterService");
const OpenAI = require('openai');
const admin = require('firebase-admin');

// Retrieve OpenAI API key from environment variables or constructor arguments
// This file no longer uses functions.config() directly; it relies on caller-provided configuration
let openaiInstance = null;

function getOpenAIInstance() {
    if (!openaiInstance) {
        const rawKey = process.env.OPENAI_API_KEY || (admin.app().options.projectId ? require('firebase-functions').config()?.openai?.api_key : '');
        // Clean API Key of invalid characters (newlines, spaces, etc.)
        const cleanKey = (rawKey || '').trim().replace(/\r\n/g, '').replace(/\n/g, '');
        openaiInstance = new OpenAI({
            apiKey: cleanKey
        });
        try {
            const { callOpenAI } = require('../../utils/openaiLimiter');
            const _origCreate = openaiInstance.chat.completions.create.bind(openaiInstance.chat.completions);
            const mapModel = (m) => {
                if (!m) return m;
                if (String(m).toLowerCase() === 'gpt-4o' && process.env.OPENAI_KEEP_4O !== 'true') {
                    return 'gpt-4o-mini';
                }
                return m;
            };
            openaiInstance.chat.completions.create = (opts) => {
                const patched = { ...opts, model: mapModel(opts?.model) };
                return callOpenAI(() => _origCreate(patched));
            };
            console.log('[twitterCommentFetcher] OpenAI wrapped by limiter');
        } catch (e) {
            console.warn('[twitterCommentFetcher] limiter not applied:', e?.message || e);
        }
    }
    return openaiInstance;
}

class TwitterCommentFetcher {
    constructor(firestore, twitterApiKey, commentServiceInstance = null, commenterServiceInstance = null) {
        this.db = firestore;
        // Clean API Key of invalid characters (newlines, spaces, etc.)
        const cleanApiKey = (twitterApiKey || '').trim().replace(/\r\n/g, '').replace(/\n/g, '');
        this.twitterApiKey = cleanApiKey;
        this.TWITTER_API_URL = 'https://api.twitter.com/2';
        this.headers = {
            'Authorization': `Bearer ${cleanApiKey}`,
            'Content-Type': 'application/json'
        };
        this.FieldValue = require('firebase-admin/firestore').FieldValue;

        // Use provided commentService or create new one
        if (commentServiceInstance) {
            this.commentService = commentServiceInstance;
        } else {
            const dbService = new DatabaseService(firestore);
            this.commentService = new CommentService(dbService);
        }
        // Use provided commenterService or create new one
        if (commenterServiceInstance) {
            this.commenterService = commenterServiceInstance;
        } else {
            const dbService = new DatabaseService(firestore);
            this.commenterService = new CommenterService(dbService);
        }
    }

    /**
     * Fetch tweet details by tweet ID
     * @param {string} tweetId - The tweet ID to fetch
     * @returns {Promise<Object>} Tweet data or null if not found
     */
    async fetchTweetById(tweetId, options = {}) {
        try {
            console.log(`Fetching tweet: ${tweetId}`);

            const response = await axios.get(`${this.TWITTER_API_URL}/tweets/${tweetId}`, {
                params: {
                    'tweet.fields': 'id,text,created_at,author_id,public_metrics',
                    'expansions': 'author_id'
                },
                headers: this.headers
            });

            if (response.data && response.data.data) {
                const tweet = response.data.data;
                const author = response.data.includes?.users?.[0];
                console.log('Author info:', author);

                const skipKeywords = !!options.skipKeywords;
                const keywords = await this.getKeywordsFromLLM(tweet.text, { skip: skipKeywords });

                return {
                    tweet_id: tweet.id,
                    content: tweet.text,
                    vote_counts: { fake: 0, non_fake: 0, neutral: 0 },
                    created_at: tweet.created_at,
                    author_id: tweet.author_id,
                    public_metrics: tweet.public_metrics,
                    keywords: keywords || { key_stakeholders: [], key_activity: [], location_info: [], topic: "None" },
                    voter_demographics: {
                        fake: { group_distribution: [], top_relevant_labels: [], summary: "Low number of users, please wait for more people to vote." },
                        non_fake: { group_distribution: [], top_relevant_labels: [], summary: "Low number of users, please wait for more people to vote." },
                        neutral: { group_distribution: [], top_relevant_labels: [], summary: "Low number of users, please wait for more people to vote." }
                    }
                };
            }
            return null;
        } catch (error) {
            console.error(`Error fetching tweet ${tweetId}:`, error.response?.data || error.message);
            throw error;
        }
    }

    async getKeywordsFromLLM(tweetContent, { skip = false } = {}) {
        if (skip) {
            return { key_stakeholders: ["None"], key_activity: ["None"], location_info: ["None"], topic: "None" };
        }
        try {
            const openai = getOpenAIInstance();
            const completion = await openai.chat.completions.create({
                messages: [
                    {
                        role: "system",
                        content: `You are an expert in analyzing social media news content. Your task is to extract the core contextual information from a tweet or short news post by identifying its essential participants, main event(s), relevant location(s), and the general topic field. 
1. **Key Stakeholders (key_stakeholders)**: Extract all explicitly mentioned or implied individuals, groups, organizations, governments, or institutions that are involved in, affected by, or responsible for the situation. Include both direct mentions (e.g., CDC) and logically implied groups (e.g., parents, healthcare providers if relevant). If none, return "None".
2. **Key Activity (key_activity)**: Identify the main issue, situation, or event described. Focus on the **core theme or consequence** rather than listing every verb. Combine related phrases to form a complete, informative activity. Prioritize **major public health, political, environmental, or social issues** over peripheral details. Avoid extracting generic phrases like "a new report". Examples of good activities: "Children under 5 missing out on nutrition due to sugary drinks", "CDC highlights poor diet habits in young children".
3. **Location Information (location_info)**: Extract any explicit or logically inferable geographic locations relevant to the tweet. This includes countries, cities, or well-known regions. If a known organization (e.g., CDC) is mentioned, infer its location (e.g., United States). Avoid vague words like "here" or "locally". If nothing is mentioned or can be clearly inferred, return "None".
4. **Topic Field (topic)**: Extract the main subject domain or academic/practice field this tweet belongs to.
   - Output a concise noun phrase (1-3 words) describing the topic area
   - Focus on the field of expertise relevant to the content
   - Examples: "Child nutrition", "Climate science", "Healthcare policy", "Economic policy", "Public health"
   - If the topic spans multiple fields, choose the most prominent one
   - If uncertain, return "None"
   - Important: This topic will be inserted into the template: "Expert(s) in [topic] reviewed the tweet". Therefore, ensure the value is concise, natural, and grammatically correct when placed after "in".
Please return your result in the following JSON format:
{
  "key_stakeholders": ["entity1", "entity2"],
  "key_activity": ["activity1", "activity2"],
  "location_info": ["location1", "location2"],
  "topic": "Topic name"
}

If no data is found for any field, return "None" for that field.`
                    },
                    {
                        role: "user",
                        content: `Analyze this tweet and extract key stakeholders, activities, location information, and topic field: "${tweetContent}"`
                    }
                ],
                model: "gpt-4o-mini",
                temperature: 0.7,
                response_format: { type: "json_object" }
            });

            const keywords = JSON.parse(completion.choices[0].message.content);

            // Return keywords as a single object (not split by vote type)
            return keywords;
        } catch (error) {
            console.error('Error getting keywords from LLM:', error);
            return {
                key_stakeholders: ["None"],
                key_activity: ["None"],
                location_info: ["None"],
                topic: "None"
            };
        }
    }


    /**
     * Fetch comments (replies) for a specific tweet
     * @param {string} tweetId - The parent tweet ID
     * @param {number} maxResults - Maximum number of comments to fetch (default: 100)
     * @returns {Promise<Array>} Array of comment data
     */
    async fetchCommentsByTweetId(tweetId, maxResults = 100) {
        try {
            console.log(`Fetching comments for tweet: ${tweetId}, max results: ${maxResults}`);

            const response = await axios.get(`${this.TWITTER_API_URL}/tweets/search/recent`, {
                params: {
                    'query': `conversation_id:${tweetId}`,
                    'max_results': Math.min(maxResults, 100),
                    'tweet.fields': 'id,text,created_at,author_id,public_metrics,in_reply_to_user_id,referenced_tweets',
                    'user.fields': 'id,username,name,description,location,verified,public_metrics,created_at,profile_image_url',
                    'expansions': 'author_id,in_reply_to_user_id'
                },
                headers: this.headers
            });

            if (response.data && response.data.data) {
                const comments = response.data.data;
                const users = response.data.includes?.users || [];

                // Create a user lookup map
                const userMap = {};
                users.forEach(user => {
                    userMap[user.id] = user;
                });

                return comments.map(comment => ({
                    comment_id: comment.id,
                    conversation_id: tweetId,
                    content: comment.text,
                    created_at: comment.created_at,
                    author_id: comment.author_id,
                    username: userMap[comment.author_id].username,
                    public_metrics: comment.public_metrics,
                    in_reply_to_user_id: comment.in_reply_to_user_id,
                    referenced_tweets: comment.referenced_tweets,
                    // lang: comment.lang,
                    author: userMap[comment.author_id] ? {
                        id: userMap[comment.author_id].id,
                        username: userMap[comment.author_id].username,
                        name: userMap[comment.author_id].name,
                        description: userMap[comment.author_id].description,
                        location: userMap[comment.author_id].location,
                        verified: userMap[comment.author_id].verified,
                        public_metrics: userMap[comment.author_id].public_metrics,
                        created_at: userMap[comment.author_id].created_at
                    } : null,
                    fetched_at: this.FieldValue.serverTimestamp()
                }));
            }

            return [];
        } catch (error) {
            console.error(`Error fetching comments for tweet ${tweetId}:`, error.response?.data || error.message);
            throw error;
        }
    }

    /**
     * Remove undefined values from an object recursively
     * @private
     */
    _removeUndefinedValues(obj) {
        if (obj === null || typeof obj !== 'object') {
            return obj;
        }

        if (Array.isArray(obj)) {
            return obj.map(item => this._removeUndefinedValues(item));
        }

        const cleaned = {};
        for (const [key, value] of Object.entries(obj)) {
            if (value !== undefined) {
                cleaned[key] = this._removeUndefinedValues(value);
            }
        }
        return cleaned;
    }

    /**
     * Store tweet data in Firestore
     * @param {Object} tweetData - Tweet data to store
     * @returns {Promise<string>} Document ID
     */
    async storeTweet(tweetData) {
        try {
            const tweetRef = this.db.collection('tweets').doc(tweetData.tweet_id);

            // Remove undefined values to avoid Firestore errors
            const cleanData = this._removeUndefinedValues(tweetData);

            // Check if tweet already exists
            const existingTweet = await tweetRef.get();
            if (existingTweet.exists) {
                console.log(`Tweet ${tweetData.tweet_id} already exists, updating...`);
                // Do NOT overwrite vote_counts or voter_demographics when updating
                const updateData = { ...cleanData };
                delete updateData.vote_counts;
                delete updateData.voter_demographics;
                await tweetRef.update(updateData);
            } else {
                console.log(`Storing new tweet: ${tweetData.tweet_id}`);
                await tweetRef.set(cleanData);
            }

            return tweetData.tweet_id;
        } catch (error) {
            console.error(`Error storing tweet ${tweetData.tweet_id}:`, error);
            throw error;
        }
    }


    /**
     * Fetch and store complete tweet with all comments
     * @param {string} tweetId - The tweet ID to fetch
     * @param {Object} options - Options for fetching
     * @returns {Promise<Object>} Result summary
     */
    async fetchAndStoreTweetWithComments(tweetId, tweet_content, options = {}) {
        const {
            maxComments = 100,
            storeUsers = true,
            forceRefresh = false,  // newly added: force refresh option
            autoAnalyzeComments = false
        } = options;

        try {
            console.log(`Starting complete fetch for tweet: ${tweetId}`);

            const tweetRef = this.db.collection('tweets').doc(tweetId);
            const existingTweet = await tweetRef.get();

            // If tweet exists and not forced refresh, only update tweet basic info, skip comments
            if (existingTweet.exists && !forceRefresh) {
                console.log(`Tweet ${tweetId} already exists, updating tweet only...`);

                // Only update tweet data
                const tweetData = await this.fetchTweetById(tweetId, { skipKeywords: true });
                if (tweetData) {
                    // ensure we don't recompute keywords when updating
                    if (tweetData.keywords && tweetData.keywords.topic === 'None') {
                        delete tweetData.keywords;
                    }
                    await this.storeTweet(tweetData);
                }

                // Get existing comment statistics
                const commentsSnapshot = await this.db.collection('comments')
                    .where('conversation_id', '==', tweetId)
                    .get();

                return {
                    success: true,
                    tweet_id: tweetId,
                    tweet_updated: true,
                    skipped_comments: true,
                    existing_comments: commentsSnapshot.size,
                    message: `Tweet updated, skipped ${commentsSnapshot.size} existing comments`
                };
            }

            // New tweet or force refresh: full process
            const tweetData = await this.fetchTweetById(tweetId, { skipKeywords: false });
            if (!tweetData) {
                throw new Error(`Tweet ${tweetId} not found`);
            }

            await this.storeTweet(tweetData);

            // Fetch comments
            const comments = await this.fetchCommentsByTweetId(tweetId, maxComments);
            console.log(`Found ${comments.length} comments for tweet ${tweetId}`);

            // Store comments and their authors
            const storedComments = [];
            const storedUsers = new Set();
            // Tweet author ID (for filtering author self-replies)
            const tweetAuthorId = tweetData?.author_id || existingTweet.data()?.author_id || null;

            for (const comment of comments) {
                // Filter out comments from the tweet author to avoid bias
                const commentAuthorId = comment.author_id || comment.author?.id || null;
                if (tweetAuthorId && commentAuthorId === tweetAuthorId) {
                    console.log(`Skipping author self-reply comment ${comment.comment_id}`);
                    continue;
                }
                // Check if comment already exists
                const commentRef = this.db.collection('comments').doc(comment.comment_id);
                const existingComment = await commentRef.get();

                if (!existingComment.exists || forceRefresh) {
                    await this.commentService.storeComment(comment, {
                        autoAnalyze: !!autoAnalyzeComments,
                        createTweetIfMissing: false
                    });
                    storedComments.push(comment.comment_id);
                }

                // Store comment author
                if (storeUsers && comment.author && !storedUsers.has(comment.author.username)) {
                    // console.log('Commenter info:', comment.author);
                    await this.commenterService.storeCommenter(comment.author, {
                        autoAnalyze: true,
                        createTweetIfMissing: false
                    });
                    storedUsers.add(comment.author.username);
                }
            }

            return {
                success: true,
                tweet_id: tweetId,
                tweet_stored: true,
                is_new: !existingTweet.exists,
                comments_found: comments.length,
                comments_stored: storedComments.length,
                comments_skipped: comments.length - storedComments.length,
                users_stored: storedUsers.size,
                message: `Successfully processed tweet with ${storedComments.length} new comments`
            };

        } catch (error) {
            console.error(`Error in fetchAndStoreTweetWithComments for ${tweetId}:`, error);
            throw error;
        }
    }

    /**
     * Batch fetch and store multiple tweets
     * @param {Array<string>} tweetIds - Array of tweet IDs
     * @param {Object} options - Options for fetching
     * @returns {Promise<Object>} Batch result summary
     */
    async batchFetchAndStoreTweets(tweetIds, options = {}) {
        const {
            maxCommentsPerTweet = 50,
            storeUsers = true,
            skipExisting = true,
            delayBetweenRequests = 1000 // 1 second delay to respect rate limits
        } = options;

        const results = [];
        const errors = [];

        console.log(`Starting batch fetch for ${tweetIds.length} tweets`);

        for (let i = 0; i < tweetIds.length; i++) {
            const tweetId = tweetIds[i];

            try {
                console.log(`Processing tweet ${i + 1}/${tweetIds.length}: ${tweetId}`);

                const result = await this.fetchAndStoreTweetWithComments(tweetId, {
                    maxComments: maxCommentsPerTweet,
                    storeUsers,
                    skipExisting
                });

                results.push(result);

                // Add delay between requests to respect rate limits
                if (i < tweetIds.length - 1 && delayBetweenRequests > 0) {
                    await new Promise(resolve => setTimeout(resolve, delayBetweenRequests));
                }

            } catch (error) {
                console.error(`Error processing tweet ${tweetId}:`, error.message);
                errors.push({
                    tweet_id: tweetId,
                    error: error.message
                });
            }
        }

        return {
            success: true,
            total_tweets: tweetIds.length,
            successful: results.length,
            failed: errors.length,
            results,
            errors,
            summary: {
                tweets_stored: results.filter(r => r.tweet_stored).length,
                total_comments_stored: results.reduce((sum, r) => sum + (r.comments_stored || 0), 0),
                total_users_stored: results.reduce((sum, r) => sum + (r.users_stored || 0), 0)
            }
        };
    }
}

module.exports = { TwitterCommentFetcher };
