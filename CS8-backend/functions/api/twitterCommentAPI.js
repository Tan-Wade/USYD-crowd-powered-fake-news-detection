// api/twitterCommentAPI.js
// API endpoints for Twitter comment fetching functionality

const { onRequest } = require('firebase-functions/v2/https');
const admin = require('firebase-admin');
const { TwitterCommentFetcher } = require('../services/data/twitterCommentFetcher');
const { corsMiddleware, setCorsHeaders } = require('../utils/corss');

// Initialize Twitter Comment Fetcher using environment variables
const getTwitterApiKey = () => {
  const key = process.env.TWITTER_API_KEY || '';
  return key.trim().replace(/\r\n/g, '').replace(/\n/g, ''); // Clean newline characters and spaces
};

const twitterFetcher = new TwitterCommentFetcher(
    admin.firestore(),
    getTwitterApiKey()
);

/**
 * Fetch and store a single tweet with its comments
 */
exports.fetchTweetWithComments = onRequest({
  cors: true,
  timeoutSeconds: 540,
  memory: '1GiB'
}, async (req, res) => {
    if (req.method === 'OPTIONS') {
        setCorsHeaders(res);
        res.status(204).send('');
        return;
    }

    return corsMiddleware(req, res, async () => {
        try {
            const { tweet_id, max_comments = 100, store_users = true, skip_existing = false } = req.body;

            if (!tweet_id) {
                setCorsHeaders(res);
                return res.status(400).json({ error: 'tweet_id is required' });
            }

            console.log(`Fetching tweet with comments: ${tweet_id}`);

            const result = await twitterFetcher.fetchAndStoreTweetWithComments(tweet_id, {
                maxComments: max_comments,
                storeUsers: store_users,
                skipExisting: skip_existing
            });

            setCorsHeaders(res);
            res.json({
                success: true,
                ...result,
                timestamp: new Date().toISOString()
            });

        } catch (error) {
            console.error('Error fetching tweet with comments:', error);
            setCorsHeaders(res);
            res.status(500).json({
                error: 'Failed to fetch tweet with comments',
                details: error.message
            });
        }
    });
});

/**
 * Batch fetch and store multiple tweets
 */
exports.batchFetchTweets = onRequest({
    cors: true,
    timeoutSeconds: 540,
    memory: '1GiB'
}, async (req, res) => {
    if (req.method === 'OPTIONS') {
        setCorsHeaders(res);
        res.status(204).send('');
        return;
    }

    return corsMiddleware(req, res, async () => {
        try {
            const {
                tweet_ids,
                max_comments_per_tweet = 50,
                store_users = true,
                skip_existing = true,
                delay_between_requests = 1000
            } = req.body;

            if (!tweet_ids || !Array.isArray(tweet_ids) || tweet_ids.length === 0) {
                setCorsHeaders(res);
                return res.status(400).json({ error: 'tweet_ids array is required' });
            }

            if (tweet_ids.length > 100) {
                setCorsHeaders(res);
                return res.status(400).json({ error: 'Maximum 100 tweets per batch request' });
            }

            console.log(`Batch fetching ${tweet_ids.length} tweets`);

            const result = await twitterFetcher.batchFetchAndStoreTweets(tweet_ids, {
                maxCommentsPerTweet: max_comments_per_tweet,
                storeUsers: store_users,
                skipExisting: skip_existing,
                delayBetweenRequests: delay_between_requests
            });

            setCorsHeaders(res);
            res.json({
                success: true,
                ...result,
                timestamp: new Date().toISOString()
            });

        } catch (error) {
            console.error('Error in batch fetch tweets:', error);
            setCorsHeaders(res);
            res.status(500).json({
                error: 'Failed to batch fetch tweets',
                details: error.message
            });
        }
    });
});

/**
 * Fetch only tweet data without comments
 */
exports.fetchTweetOnly = onRequest({
  cors: true
}, async (req, res) => {
    if (req.method === 'OPTIONS') {
        setCorsHeaders(res);
        res.status(204).send('');
        return;
    }

    return corsMiddleware(req, res, async () => {
        try {
            const { tweet_id, store_user = true } = req.body;

            if (!tweet_id) {
                setCorsHeaders(res);
                return res.status(400).json({ error: 'tweet_id is required' });
            }

            console.log(`Fetching tweet only: ${tweet_id}`);

            // Fetch tweet data
            const tweetData = await twitterFetcher.fetchTweetById(tweet_id);
            if (!tweetData) {
                setCorsHeaders(res);
                return res.status(404).json({ error: 'Tweet not found' });
            }

            // Store tweet
            await twitterFetcher.storeTweet(tweetData);

            // Store user if requested
            if (store_user && tweetData.author) {
                await twitterFetcher.storeUser(tweetData.author);
            }

            setCorsHeaders(res);
            res.json({
                success: true,
                tweet_id: tweet_id,
                tweet_stored: true,
                user_stored: store_user && tweetData.author ? true : false,
                tweet_data: {
                    text: tweetData.text,
                    author: tweetData.author,
                    public_metrics: tweetData.public_metrics,
                    created_at: tweetData.created_at
                },
                timestamp: new Date().toISOString()
            });

        } catch (error) {
            console.error('Error fetching tweet only:', error);
            setCorsHeaders(res);
            res.status(500).json({
                error: 'Failed to fetch tweet',
                details: error.message
            });
        }
    });
});

/**
 * Fetch only comments for an existing tweet
 */
exports.fetchCommentsOnly = onRequest({
  cors: true,
  timeoutSeconds: 540,
  memory: '1GiB'
}, async (req, res) => {
    if (req.method === 'OPTIONS') {
        setCorsHeaders(res);
        res.status(204).send('');
        return;
    }

    return corsMiddleware(req, res, async () => {
        try {
            const { tweet_id, max_comments = 100, store_users = true } = req.body;

            if (!tweet_id) {
                setCorsHeaders(res);
                return res.status(400).json({ error: 'tweet_id is required' });
            }

            console.log(`Fetching comments only for tweet: ${tweet_id}`);

            // Fetch comments
            const comments = await twitterFetcher.fetchCommentsByTweetId(tweet_id, max_comments);
            console.log(`Found ${comments.length} comments`);

            // Store comments and their authors
            const storedComments = [];
            const storedUsers = new Set();

            for (const comment of comments) {
                // Store comment
                await twitterFetcher.storeComment(comment);
                storedComments.push(comment.comment_id);

                // Store comment author if requested and not already stored
                if (store_users && comment.author && !storedUsers.has(comment.author.username)) {
                    await twitterFetcher.storeUser(comment.author);
                    storedUsers.add(comment.author.username);
                }
            }

            setCorsHeaders(res);
            res.json({
                success: true,
                tweet_id: tweet_id,
                comments_found: comments.length,
                comments_stored: storedComments.length,
                users_stored: storedUsers.size,
                timestamp: new Date().toISOString()
            });

        } catch (error) {
            console.error('Error fetching comments only:', error);
            setCorsHeaders(res);
            res.status(500).json({
                error: 'Failed to fetch comments',
                details: error.message
            });
        }
    });
});

// Functions are already exported using exports.functionName above
// No need for module.exports here
