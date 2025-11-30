// __tests__/twitterCommentFetcher.test.js
// Test file for testing field retrieval and functionality of TwitterCommentFetcher

const { TwitterCommentFetcher } = require('../services/data/twitterCommentFetcher');
const admin = require('firebase-admin');

// Mock Firebase Admin for testing
jest.mock('firebase-admin', () => ({
    firestore: jest.fn(() => ({
        collection: jest.fn(() => ({
            doc: jest.fn(() => ({
                get: jest.fn(),
                set: jest.fn(),
                update: jest.fn()
            }))
        }))
    })),
    FieldValue: {
        serverTimestamp: jest.fn(() => 'mock-timestamp')
    }
}));

// Mock axios for API calls
jest.mock('axios');

describe('TwitterCommentFetcher', () => {
    let twitterFetcher;
    let mockDb;
    let mockAxios;

    beforeEach(() => {
        // Setup mock database
        mockDb = {
            collection: jest.fn(() => ({
                doc: jest.fn(() => ({
                    get: jest.fn(() => Promise.resolve({ exists: false })),
                    set: jest.fn(() => Promise.resolve()),
                    update: jest.fn(() => Promise.resolve())
                }))
            }))
        };

        // Setup mock axios
        mockAxios = require('axios');

        // Initialize fetcher
        twitterFetcher = new TwitterCommentFetcher(mockDb, 'mock-api-key');
    });

    afterEach(() => {
        jest.clearAllMocks();
    });

    describe('fetchTweetById', () => {
        it('should fetch tweet data with correct fields', async () => {
            // Mock API response
            const mockTweetResponse = {
                data: {
                    data: {
                        id: '1234567890',
                        text: 'This is a test tweet',
                        created_at: '2024-01-15T10:30:00.000Z',
                        author_id: 'user123',
                        public_metrics: {
                            retweet_count: 5,
                            like_count: 10,
                            reply_count: 3,
                            quote_count: 1
                        },
                        context_annotations: [
                            {
                                domain: { name: 'Politics' },
                                entity: { name: 'Election' }
                            }
                        ],
                        entities: {
                            hashtags: [{ tag: 'test' }],
                            mentions: [{ username: 'user2' }]
                        },
                        lang: 'en'
                    },
                    includes: {
                        users: [{
                            id: 'user123',
                            username: 'testuser',
                            name: 'Test User',
                            description: 'Test user description',
                            location: 'Test Location',
                            verified: false,
                            public_metrics: {
                                followers_count: 100,
                                following_count: 50,
                                tweet_count: 200
                            },
                            created_at: '2023-01-01T00:00:00.000Z'
                        }]
                    }
                }
            };

            mockAxios.get.mockResolvedValue(mockTweetResponse);

            const result = await twitterFetcher.fetchTweetById('1234567890');

            // Verify API call
            expect(mockAxios.get).toHaveBeenCalledWith(
                'https://api.twitter.com/2/tweets/1234567890',
                expect.objectContaining({
                    params: expect.objectContaining({
                        'tweet.fields': expect.stringContaining('id,text,created_at,author_id'),
                        'user.fields': expect.stringContaining('id,username,name'),
                        'expansions': 'author_id'
                    }),
                    headers: expect.objectContaining({
                        'Authorization': 'Bearer mock-api-key'
                    })
                })
            );

            // Verify returned data structure
            expect(result).toMatchObject({
                tweet_id: '1234567890',
                text: 'This is a test tweet',
                created_at: '2024-01-15T10:30:00.000Z',
                author_id: 'user123',
                public_metrics: {
                    retweet_count: 5,
                    like_count: 10,
                    reply_count: 3,
                    quote_count: 1
                },
                context_annotations: [
                    {
                        domain: { name: 'Politics' },
                        entity: { name: 'Election' }
                    }
                ],
                entities: {
                    hashtags: [{ tag: 'test' }],
                    mentions: [{ username: 'user2' }]
                },
                lang: 'en',
                author: {
                    id: 'user123',
                    username: 'testuser',
                    name: 'Test User',
                    description: 'Test user description',
                    location: 'Test Location',
                    verified: false,
                    public_metrics: {
                        followers_count: 100,
                        following_count: 50,
                        tweet_count: 200
                    },
                    created_at: '2023-01-01T00:00:00.000Z'
                }
            });
            expect(result).toHaveProperty('fetched_at');
        });

        it('should handle API errors gracefully', async () => {
            const mockError = new Error('Tweet not found');
            mockError.response = {
                data: { detail: 'Tweet not found' }
            };
            mockAxios.get.mockRejectedValue(mockError);

            await expect(twitterFetcher.fetchTweetById('invalid-id'))
                .rejects.toThrow('Tweet not found');
        });
    });

    describe('fetchCommentsByTweetId', () => {
        it('should fetch comments with correct fields', async () => {
            const mockCommentsResponse = {
                data: {
                    data: [
                        {
                            id: 'comment1',
                            text: 'This is a comment',
                            created_at: '2024-01-15T11:00:00.000Z',
                            author_id: 'user456',
                            public_metrics: {
                                retweet_count: 0,
                                like_count: 2,
                                reply_count: 0,
                                quote_count: 0
                            },
                            in_reply_to_user_id: 'user123',
                            lang: 'en'
                        },
                        {
                            id: 'comment2',
                            text: 'Another comment',
                            created_at: '2024-01-15T11:30:00.000Z',
                            author_id: 'user789',
                            public_metrics: {
                                retweet_count: 1,
                                like_count: 5,
                                reply_count: 1,
                                quote_count: 0
                            },
                            lang: 'en'
                        }
                    ],
                    includes: {
                        users: [
                            {
                                id: 'user456',
                                username: 'commenter1',
                                name: 'Commenter One',
                                description: 'First commenter',
                                verified: false,
                                public_metrics: {
                                    followers_count: 50,
                                    following_count: 100,
                                    tweet_count: 500
                                }
                            },
                            {
                                id: 'user789',
                                username: 'commenter2',
                                name: 'Commenter Two',
                                description: 'Second commenter',
                                verified: true,
                                public_metrics: {
                                    followers_count: 1000,
                                    following_count: 200,
                                    tweet_count: 1000
                                }
                            }
                        ]
                    }
                }
            };

            mockAxios.get.mockResolvedValue(mockCommentsResponse);

            const result = await twitterFetcher.fetchCommentsByTweetId('1234567890', 50);

            // Verify API call
            expect(mockAxios.get).toHaveBeenCalledWith(
                'https://api.twitter.com/2/tweets/search/recent',
                expect.objectContaining({
                    params: expect.objectContaining({
                        query: 'conversation_id:1234567890',
                        max_results: 50,
                        'tweet.fields': expect.stringContaining('id,text,created_at,author_id'),
                        'user.fields': expect.stringContaining('id,username,name'),
                        'expansions': 'author_id,in_reply_to_user_id'
                    })
                })
            );

            // Verify returned data structure
            expect(result).toHaveLength(2);
            expect(result[0]).toMatchObject({
                comment_id: 'comment1',
                conversation_id: '1234567890',
                text: 'This is a comment',
                created_at: '2024-01-15T11:00:00.000Z',
                author_id: 'user456',
                public_metrics: {
                    retweet_count: 0,
                    like_count: 2,
                    reply_count: 0,
                    quote_count: 0
                },
                in_reply_to_user_id: 'user123',
                lang: 'en',
                author: {
                    id: 'user456',
                    username: 'commenter1',
                    name: 'Commenter One',
                    description: 'First commenter',
                    verified: false,
                    public_metrics: {
                        followers_count: 50,
                        following_count: 100,
                        tweet_count: 500
                    }
                }
            });
            expect(result[0]).toHaveProperty('fetched_at');
        });

        it('should handle empty comment results', async () => {
            const mockEmptyResponse = {
                data: {
                    data: []
                }
            };

            mockAxios.get.mockResolvedValue(mockEmptyResponse);

            const result = await twitterFetcher.fetchCommentsByTweetId('1234567890');
            expect(result).toEqual([]);
        });
    });

    describe('storeTweet', () => {
        it('should store new tweet data', async () => {
            const mockTweetData = {
                tweet_id: '1234567890',
                text: 'Test tweet',
                author_id: 'user123'
            };

            const mockDocRef = {
                get: jest.fn(() => Promise.resolve({ exists: false })),
                set: jest.fn(() => Promise.resolve())
            };

            mockDb.collection.mockReturnValue({
                doc: jest.fn(() => mockDocRef)
            });

            const result = await twitterFetcher.storeTweet(mockTweetData);

            expect(mockDb.collection).toHaveBeenCalledWith('tweets');
            expect(mockDocRef.set).toHaveBeenCalledWith(mockTweetData);
            expect(result).toBe('1234567890');
        });

        it('should update existing tweet data', async () => {
            const mockTweetData = {
                tweet_id: '1234567890',
                text: 'Updated tweet',
                author_id: 'user123'
            };

            const mockDocRef = {
                get: jest.fn(() => Promise.resolve({ exists: true })),
                update: jest.fn(() => Promise.resolve())
            };

            mockDb.collection.mockReturnValue({
                doc: jest.fn(() => mockDocRef)
            });

            const result = await twitterFetcher.storeTweet(mockTweetData);

            expect(mockDocRef.update).toHaveBeenCalledWith(mockTweetData);
            expect(result).toBe('1234567890');
        });
    });

    describe('storeComment', () => {
        it('should store new comment data', async () => {
            const mockCommentData = {
                comment_id: 'comment1',
                conversation_id: '1234567890',
                text: 'Test comment',
                author_id: 'user456'
            };

            const mockDocRef = {
                get: jest.fn(() => Promise.resolve({ exists: false })),
                set: jest.fn(() => Promise.resolve())
            };

            mockDb.collection.mockReturnValue({
                doc: jest.fn(() => mockDocRef)
            });

            const result = await twitterFetcher.storeComment(mockCommentData);

            expect(mockDb.collection).toHaveBeenCalledWith('comments');
            expect(mockDocRef.set).toHaveBeenCalledWith(mockCommentData);
            expect(result).toBe('comment1');
        });
    });

    describe('storeUser', () => {
        it('should store new user data', async () => {
            const mockUserData = {
                id: 'user123',
                username: 'testuser',
                name: 'Test User',
                description: 'Test description',
                verified: false,
                public_metrics: {
                    followers_count: 100,
                    following_count: 50,
                    tweet_count: 200
                }
            };

            const mockDocRef = {
                get: jest.fn(() => Promise.resolve({ exists: false })),
                set: jest.fn(() => Promise.resolve())
            };

            mockDb.collection.mockReturnValue({
                doc: jest.fn(() => mockDocRef)
            });

            const result = await twitterFetcher.storeUser(mockUserData);

            expect(mockDb.collection).toHaveBeenCalledWith('users');
            expect(mockDocRef.set).toHaveBeenCalledWith(
                expect.objectContaining({
                    ...mockUserData
                })
            );
            expect(result).toBe('testuser');
        });

        it('should skip storing user without username', async () => {
            const mockUserData = {
                id: 'user123',
                name: 'Test User'
                // Missing username
            };

            const result = await twitterFetcher.storeUser(mockUserData);

            expect(result).toBeNull();
            expect(mockDb.collection).not.toHaveBeenCalled();
        });
    });

    describe('fetchAndStoreTweetWithComments', () => {
        beforeEach(() => {
            // Mock the individual methods
            jest.spyOn(twitterFetcher, 'fetchTweetById').mockResolvedValue({
                tweet_id: '1234567890',
                text: 'Test tweet',
                author: { username: 'testuser' }
            });

            jest.spyOn(twitterFetcher, 'fetchCommentsByTweetId').mockResolvedValue([
                {
                    comment_id: 'comment1',
                    text: 'Test comment',
                    author: { username: 'commenter1' }
                }
            ]);

            jest.spyOn(twitterFetcher, 'storeTweet').mockResolvedValue('1234567890');
            jest.spyOn(twitterFetcher, 'storeComment').mockResolvedValue('comment1');
            jest.spyOn(twitterFetcher, 'storeUser').mockResolvedValue('testuser');
        });

        it('should fetch and store tweet with comments', async () => {
            const result = await twitterFetcher.fetchAndStoreTweetWithComments('1234567890');

            expect(result).toEqual({
                success: true,
                tweet_id: '1234567890',
                tweet_stored: true,
                comments_found: 1,
                comments_stored: 1,
                users_stored: 1,
                message: 'Successfully fetched and stored tweet with 1 comments'
            });

            expect(twitterFetcher.fetchTweetById).toHaveBeenCalledWith('1234567890');
            expect(twitterFetcher.fetchCommentsByTweetId).toHaveBeenCalledWith('1234567890', 100);
            expect(twitterFetcher.storeTweet).toHaveBeenCalled();
            expect(twitterFetcher.storeComment).toHaveBeenCalled();
            expect(twitterFetcher.storeUser).toHaveBeenCalled();
        });

        it('should skip existing tweets when requested', async () => {
            const mockDocRef = {
                get: jest.fn(() => Promise.resolve({ exists: true }))
            };

            mockDb.collection.mockReturnValue({
                doc: jest.fn(() => mockDocRef)
            });

            const result = await twitterFetcher.fetchAndStoreTweetWithComments('1234567890', {
                skipExisting: true
            });

            expect(result).toEqual({
                success: true,
                tweet_id: '1234567890',
                skipped: true,
                message: 'Tweet already exists'
            });

            expect(twitterFetcher.fetchTweetById).not.toHaveBeenCalled();
        });
    });

    describe('batchFetchAndStoreTweets', () => {
        beforeEach(() => {
            jest.spyOn(twitterFetcher, 'fetchAndStoreTweetWithComments').mockImplementation((tweetId) => {
                return Promise.resolve({
                    success: true,
                    tweet_id: tweetId,
                    tweet_stored: true,
                    comments_found: 2,
                    comments_stored: 2,
                    users_stored: 1
                });
            });
        });

        it('should process multiple tweets', async () => {
            const tweetIds = ['1234567890', '1234567891', '1234567892'];

            const result = await twitterFetcher.batchFetchAndStoreTweets(tweetIds);

            expect(result).toEqual({
                success: true,
                total_tweets: 3,
                successful: 3,
                failed: 0,
                results: expect.arrayContaining([
                    expect.objectContaining({ tweet_id: '1234567890' }),
                    expect.objectContaining({ tweet_id: '1234567891' }),
                    expect.objectContaining({ tweet_id: '1234567892' })
                ]),
                errors: [],
                summary: {
                    tweets_stored: 3,
                    total_comments_stored: 6,
                    total_users_stored: 3
                }
            });

            expect(twitterFetcher.fetchAndStoreTweetWithComments).toHaveBeenCalledTimes(3);
        });

        it('should handle errors in batch processing', async () => {
            jest.spyOn(twitterFetcher, 'fetchAndStoreTweetWithComments')
                .mockImplementation((tweetId) => {
                    if (tweetId === '1234567891') {
                        return Promise.reject(new Error('API Error'));
                    }
                    return Promise.resolve({
                        success: true,
                        tweet_id: tweetId,
                        tweet_stored: true,
                        comments_found: 1,
                        comments_stored: 1,
                        users_stored: 1
                    });
                });

            const tweetIds = ['1234567890', '1234567891', '1234567892'];

            const result = await twitterFetcher.batchFetchAndStoreTweets(tweetIds);

            expect(result.success).toBe(true);
            expect(result.total_tweets).toBe(3);
            expect(result.successful).toBe(2);
            expect(result.failed).toBe(1);
            expect(result.errors).toHaveLength(1);
            expect(result.errors[0]).toEqual({
                tweet_id: '1234567891',
                error: 'API Error'
            });
        });
    });

    describe('Field Validation Tests', () => {
        it('should handle all required tweet fields', async () => {
            const mockTweetResponse = {
                data: {
                    data: {
                        id: '1234567890',
                        text: 'Test tweet with all fields',
                        created_at: '2024-01-15T10:30:00.000Z',
                        author_id: 'user123',
                        public_metrics: {
                            retweet_count: 0,
                            like_count: 0,
                            reply_count: 0,
                            quote_count: 0
                        },
                        context_annotations: [],
                        entities: {},
                        lang: 'en'
                    },
                    includes: {
                        users: [{
                            id: 'user123',
                            username: 'testuser',
                            name: 'Test User',
                            description: '',
                            location: '',
                            verified: false,
                            public_metrics: {
                                followers_count: 0,
                                following_count: 0,
                                tweet_count: 0
                            },
                            created_at: '2023-01-01T00:00:00.000Z'
                        }]
                    }
                }
            };

            mockAxios.get.mockResolvedValue(mockTweetResponse);

            const result = await twitterFetcher.fetchTweetById('1234567890');

            // Verify all expected fields are present
            expect(result).toHaveProperty('tweet_id');
            expect(result).toHaveProperty('text');
            expect(result).toHaveProperty('created_at');
            expect(result).toHaveProperty('author_id');
            expect(result).toHaveProperty('public_metrics');
            expect(result).toHaveProperty('context_annotations');
            expect(result).toHaveProperty('entities');
            expect(result).toHaveProperty('lang');
            expect(result).toHaveProperty('author');
            expect(result).toHaveProperty('fetched_at');

            // Verify author fields
            expect(result.author).toHaveProperty('id');
            expect(result.author).toHaveProperty('username');
            expect(result.author).toHaveProperty('name');
            expect(result.author).toHaveProperty('description');
            expect(result.author).toHaveProperty('location');
            expect(result.author).toHaveProperty('verified');
            expect(result.author).toHaveProperty('public_metrics');
            expect(result.author).toHaveProperty('created_at');
        });

        it('should handle all required comment fields', async () => {
            const mockCommentsResponse = {
                data: {
                    data: [{
                        id: 'comment1',
                        text: 'Test comment',
                        created_at: '2024-01-15T11:00:00.000Z',
                        author_id: 'user456',
                        public_metrics: {
                            retweet_count: 0,
                            like_count: 0,
                            reply_count: 0,
                            quote_count: 0
                        },
                        in_reply_to_user_id: 'user123',
                        referenced_tweets: [],
                        lang: 'en'
                    }],
                    includes: {
                        users: [{
                            id: 'user456',
                            username: 'commenter1',
                            name: 'Commenter One',
                            description: 'Test commenter',
                            location: 'Test Location',
                            verified: false,
                            public_metrics: {
                                followers_count: 0,
                                following_count: 0,
                                tweet_count: 0
                            },
                            created_at: '2023-01-01T00:00:00.000Z'
                        }]
                    }
                }
            };

            mockAxios.get.mockResolvedValue(mockCommentsResponse);

            const result = await twitterFetcher.fetchCommentsByTweetId('1234567890');

            expect(result).toHaveLength(1);
            const comment = result[0];

            // Verify all expected comment fields are present
            expect(comment).toHaveProperty('comment_id');
            expect(comment).toHaveProperty('conversation_id');
            expect(comment).toHaveProperty('text');
            expect(comment).toHaveProperty('created_at');
            expect(comment).toHaveProperty('author_id');
            expect(comment).toHaveProperty('public_metrics');
            expect(comment).toHaveProperty('in_reply_to_user_id');
            expect(comment).toHaveProperty('referenced_tweets');
            expect(comment).toHaveProperty('lang');
            expect(comment).toHaveProperty('author');
            expect(comment).toHaveProperty('fetched_at');

            // Verify author fields in comment
            expect(comment.author).toHaveProperty('id');
            expect(comment.author).toHaveProperty('username');
            expect(comment.author).toHaveProperty('name');
            expect(comment.author).toHaveProperty('description');
            expect(comment.author).toHaveProperty('location');
            expect(comment.author).toHaveProperty('verified');
            expect(comment.author).toHaveProperty('public_metrics');
            expect(comment.author).toHaveProperty('created_at');
        });
    });
});
