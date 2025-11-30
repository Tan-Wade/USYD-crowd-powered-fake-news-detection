/**
 * Import function triggers from their respective submodules:
 *
 * const {onCall} = require("firebase-functions/v2/https");
 * const {onDocumentWritten} = require("firebase-functions/v2/firestore");
 *
 * See a full list of supported triggers at https://firebase.google.com/docs/functions
 */

const { onRequest } = require('firebase-functions/v2/https');
const { onDocumentCreated, onDocumentUpdated } = require('firebase-functions/v2/firestore');
const { onSchedule } = require('firebase-functions/v2/scheduler');
const { setGlobalOptions } = require('firebase-functions/v2');
const { defineSecret } = require('firebase-functions/params');
const admin = require('firebase-admin');
const OpenAI = require('openai');
const axios = require('axios');
const { Parser } = require('json2csv');
const archiver = require('archiver');
const stream = require('stream');
const { FieldValue, Timestamp } = require('firebase-admin/firestore');
const { CommentService } = require('./services/core/commentService');
const { DatabaseService } = require('./services/core/databaseService');

// set global options
const OPENAI_API_KEY = defineSecret('OPENAI_API_KEY');
const TWITTER_API_KEY = defineSecret('TWITTER_API_KEY');

setGlobalOptions({
  region: 'australia-southeast1',
  // Restore higher parallelism for fast writes; LLM moved to background
  maxInstances: 10,
  secrets: [OPENAI_API_KEY, TWITTER_API_KEY]
});

// Initialize Firebase Admin
admin.initializeApp();
const { corsMiddleware, setCorsHeaders } = require('./utils/corss');

// Initialize OpenAI - use environment variables (secrets inject into process.env)
const getOpenAIApiKey = () => {
  const key = process.env.OPENAI_API_KEY || '';
  return key.trim().replace(/\r\n/g, '').replace(/\n/g, ''); // Clean newline characters and spaces
};
const openai = new OpenAI({
  apiKey: getOpenAIApiKey()
});
// Patch OpenAI client with per-instance limiter + retry
try {
  const { callOpenAI } = require('./utils/openaiLimiter');
  const _origCreate = openai.chat.completions.create.bind(openai.chat.completions);
  const mapModel = (m) => {
    if (!m) return m;
    if (String(m).toLowerCase() === 'gpt-4o' && process.env.OPENAI_KEEP_4O !== 'true') {
      return 'gpt-4o-mini';
    }
    return m;
  };
  openai.chat.completions.create = (opts) => {
    const patched = { ...opts, model: mapModel(opts?.model) };
    return callOpenAI(() => _origCreate(patched));
  };
  console.log('OpenAI chat.completions wrapped by limiter');
} catch (e) {
  console.warn('openaiLimiter not applied:', e?.message || e);
}

//this is the for identity_score function
const { buildQuantifyIdentity } = require('./services/ai/identity_score');
const quantifyIdentity = buildQuantifyIdentity(openai);
// Micro-cache for identity(label, topic) to avoid repeat LLM calls per instance
const _identityCache = new Map(); // key: `${label}@@${topic}` -> { score, expiresAt }
function cachedQuantifyIdentity(label, topic) {
  const key = `${String(label||'').toLowerCase()}@@${String(topic||'').toLowerCase()}`;
  const now = Date.now();
  const hit = _identityCache.get(key);
  if (hit && hit.expiresAt > now) {
    return Promise.resolve(hit.score);
  }
  return quantifyIdentity(label, topic).then(score => {
    _identityCache.set(key, { score, expiresAt: now + 10 * 60 * 1000 }); // 10 minutes TTL
    return score;
  });
}

// this is for stance analysis
const { buildAnalyzeStance, scoreFromStance } = require('./services/ai/comment_stance');
const analyzeStance = buildAnalyzeStance(openai);
exports.analyzeStance = analyzeStance;

// this is for credibility score
const { buildQuantifyCredibility } = require('./services/ai/credibility_score');
const quantifyCredibility = buildQuantifyCredibility(openai);

const { TwitterCommentFetcher } = require('./services/data/twitterCommentFetcher');
const { CommenterService } = require('./services/user/commenterService');

const { detectBotFromProfile } = require('./filter/robotDetect')
const { cache } = require('./cache');


//this is the emulator for just using local firestore
if (process.env.FUNCTIONS_EMULATOR === 'true') {
  process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8080';
  console.log('Using Firestore emulator at', process.env.FIRESTORE_EMULATOR_HOST);
}

// Initialize Firestore
const db = admin.firestore();
exports.db = db;

// Note: submitCommentFromFrontend import/export moved to bottom for centralized management

// Twitter API configuration - use environment variables
const TWITTER_API_URL = 'https://api.twitter.com/2';
const getTwitterApiKey = () => {
  const key = process.env.TWITTER_API_KEY || '';
  return key.trim().replace(/\r\n/g, '').replace(/\n/g, ''); // Clean newline characters and spaces
};
const headers = {
  'Authorization': `Bearer ${getTwitterApiKey()}`,
  'Content-Type': 'application/json'
};

// Import VoteSummaryGenerator class and cloud functions
const { VoteSummaryGenerator } = require('./services/aggregation/voteSummaryGenerator');

// Note: generateVoteSummary and generateBatchVoteSummaries exports are defined in HTTP section at bottom

// Keep an instance for internal usage if needed
const voteSummaryGenerator = new VoteSummaryGenerator(db);

//this is for softvoteagregator
const { SoftVoteAggregator } = require('./services/aggregation/softVoteAggregator');
const softVoteAggregator = new SoftVoteAggregator(db);

// keep index.js clean: import externalized APIs/triggers
const fusionAPI = require('./api/fusionAPI');
const fusionTriggers = require('./triggers/fusionTriggers');
const scoreAPI = require('./api/scoreAPI');

// this is for fusion model
const { FusionDataService } = require('./services/data/fusionDataService');
const { analyzeFromDatabase } = require('./voting_comment_fusion_model');
const fusionDataService = new FusionDataService(db);


// credibility[ADD] Internal helper: compute & upsert user's credibility into Firestore ===
async function updateUserCredibility(userId) {
  const userRef = db.collection('users').doc(userId);
  const snap = await userRef.get();
  if (!snap.exists) {
    throw new Error(`User ${userId} not found in Firestore`);
  }

  const profile = snap.data(); // pass Firestore user document directly to credibility algorithm
  const score = await quantifyCredibility(profile); // uses credibility_score.js factory instance

  await userRef.set({
    credibility_profile: {
      score,
      updated_at: FieldValue.serverTimestamp(),
      version: 1
    }
  }, { merge: true });

  return score;
}

// Helper function to get voter demographics from LLM
async function getVoterDemographicsFromLLM(users, tweetContent) {
  try {
    if (!users || users.length === 0) {
      return {
        group_distribution: [],
        top_relevant_labels: [],
        summary: "Low number of users, please wait for more people to vote."
      };
    }

    // Avoid unnecessary LLM calls for small samples
    if (users.length < 5) {
      const labelCounts = {};
      users.forEach(user => {
        const label = user.identity_label || 'unknown';
        labelCounts[label] = (labelCounts[label] || 0) + 1;
      });
      const group_distribution = Object.entries(labelCounts).map(([label, count]) => ({ label, count }));
      return {
        group_distribution,
        top_relevant_labels: [],
        summary: "Low number of users, please wait for more people to vote."
      };
    }

    if (!tweetContent) {
      console.error('Tweet content is missing');
      return {
        group_distribution: [],
        top_relevant_labels: [],
        summary: "Error: Tweet content is missing."
      };
    }

    // Step 1: Count users by their identity_label
    const labelCounts = {};
    let totalUsers = 0;

    users.forEach(user => {
      const label = user.identity_label || 'unknown';
      labelCounts[label] = (labelCounts[label] || 0) + 1;
      totalUsers++;
    });

    // Step 2: Format as group_distribution
    const group_distribution = Object.entries(labelCounts).map(([label, count]) => ({
      label,
      count
    }));

    // Step 3: Use OpenAI to sort and summarize based on tweet relevance
    const completion = await openai.chat.completions.create({
      messages: [
        {
          role: "system",
          content: `You are a system that analyzes identity group relevance to a tweet based on topic expertise and semantic alignment.

Your task is to:

1. Receive a tweet's content and a list of identity labels with their respective vote counts.
2. **Step 1 – Relevance Filtering**: 
   - Identify which labels are **clearly related to the tweet content**.
   - Only labels **relevant to the topic** should be included in the output list.
   - If a label is not related to the subject (e.g., a fashion blogger voting on a health policy tweet), exclude it from \`top_relevant_labels\`.

3. **Step 2 – Relevance-Based Sorting**:
   - Among the relevant labels, rank them by how **professionally aligned** they are to the tweet's subject.
   - Use profession-specific relevance, such as:
     - "nutrition professor" is more relevant than "ordinary citizen" for an obesity-related tweet.
   - Consider specificity, domain expertise, and field alignment when ordering.

4. Return two fields:
   - \`top_relevant_labels\`: A list of **up to 5 labels**, filtered and ranked by relevance
   - \`summary\`: A quantitative overview:
     - Mention how many voters belong to the top groups
     - Describe all remaining voters as part of "less relevant groups"

---

### 🧠 Filtering & Sorting Rules

- Only include labels that are **semantically related** to the tweet's content.
- Among relevant labels, prioritize:
  - Expert roles (e.g., "obesity researcher", "health policy expert")
  - Field-specific professionals (e.g., "public health professor" > "medical student")
  - Avoid prioritizing general public roles **unless their vote count is extremely high and contextually meaningful**
- Sorting = descending relevance to the tweet **topic** — not just frequency

### Output Format (strict JSON):
{
  "top_relevant_labels": ["A", "B", "C", "D", "E"],
  "summary": "Out of 16 voters, 3 were A, 2 were B, 1 was C, 1 was D, and 1 was E. 8 others from less relevant groups also participated."
}

### Summary Rules
- Mention the top relevant groups only, in order
- Group all other voters as "less relevant groups"
- Keep summary concise, quantitative, and consistent with top label ordering

### Format & Constraints
- Output must be strictly valid JSON
- Do not include any explanatory text
- Do not mention filtered-out labels
- Never output more than 5 labels`
        },
        {
          role: "user",
          content: `### Tweet Content:
"${tweetContent}"

### Group Distribution:
${JSON.stringify(group_distribution)}`
        }
      ],
      model: "gpt-4o-mini",
      temperature: 0.7,
      response_format: { type: "json_object" }
    });

    const response = JSON.parse(completion.choices[0].message.content);

    // Step 4: Validate and return complete response
    if (!response.top_relevant_labels || !response.summary) {
      throw new Error('Invalid response format from LLM');
    }

    return {
      group_distribution,
      top_relevant_labels: response.top_relevant_labels || [],
      summary: response.summary
    };
  } catch (error) {
    console.error('Error getting voter demographics from LLM:', error);
    return {
      group_distribution: [],
      top_relevant_labels: [],
      summary: "Error analyzing voter demographics."
    };
  }
}

async function getKeywordsFromLLM(tweetContent) {
  try {
    const completion = await openai.chat.completions.create({
      messages: [
        {
          role: "system",
          content: `You are an expert in analyzing social media news content. Your task is to extract the core contextual information from a tweet or news post by identifying its essential participants, main event(s), relevant location(s), and the general topic field. 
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

// Helper function to get single user identity label from LLM
async function getSingleUserLabelFromLLM(userData) {
  try {
    if (!userData) {
      return { identity_label: "unknown" };
    }

    const completion = await openai.chat.completions.create({
      messages: [
        {
          role: "system",
          content: `You are a professional identity classification system for social media users.

Your task is to analyze a user's profile and generate **exactly one** identity label that best reflects their public or professional identity. The label should be as specific and informative as possible.

---

### Label Guidelines:

1. Use **specific field-based titles** when possible:
   - Instead of "professor" → use "nutrition professor", "public health professor", "media studies professor"
   - Instead of "researcher" → use "climate researcher", "child development researcher", "health policy researcher"

2. If the user has a title or occupation, extract **their domain or field** based on keywords in their bio.

3. You may also use labels based on:
   - Political identity (e.g., "climate activist", "gun rights advocate")
   - Social role (e.g., "parent", "caregiver", "student")
   - Online identity (e.g., "crypto influencer", "health blogger", "gamer")

4. If the profile provides **no clear profession or identity**, you may use general-public labels like:
   - "ordinary citizen"
   - "non-professional user"
   - "retired person"

But only use these **if there is truly no other informative detail**.

5. Avoid vague or generic words like:
   - "person", "human", "user", "individual", "someone", "citizen"

### Output Format (Strict JSON):
{
  "identity_label": "public health professor"
}

If the profile has insufficient data, return a public label:
{
  "identity_label": "ordinary citizen"
}

Strict Rules:
- Output only one identity label.
- Label must be specific and contextual where possible.
- Output must be valid JSON and contain no extra text or explanation.`
        },
        {
          role: "user",
          content: `Analyze this user profile and assign exactly one identity label:

${JSON.stringify({
            username: userData.username || 'unknown',
            name: userData.name || 'unknown',
            description: userData.description || 'no description',
            location: userData.location || 'unknown',
            verified: userData.verified || false,
            followers_count: userData.public_metrics?.followers_count || 0
          })}`
        }
      ],
      model: "gpt-4o-mini",
      temperature: 0.7,
      response_format: { type: "json_object" }
    });

    const response = JSON.parse(completion.choices[0].message.content);

    // Validate response and provide fallback
    if (!response.identity_label || typeof response.identity_label !== 'string') {
      return { identity_label: "unknown" };
    }

    return { identity_label: response.identity_label };
  } catch (error) {
    console.error('Error getting user identity label from LLM:', error);
    return { identity_label: "unknown" };
  }
}

// Helper function to get Twitter user info
async function getTwitterUserInfo(username) {
  try {
    const response = await axios.get(`${TWITTER_API_URL}/users/by/username/${username}`, {
      params: {
        'user.fields': 'id,location,description,username,created_at,protected,public_metrics,verified,profile_image_url'
      },
      headers: {
        'Authorization': `Bearer ${getTwitterApiKey()}`
      }
    });
    return response.data.data;
  } catch (error) {
    console.error('Error getting Twitter user info:', error);
    return null;
  }
}

exports.getTweetContent = onRequest({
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
      const { tweet_id, user_name, tweet_content } = req.body;

      // 🔥 generate cache key
      const cacheKey = cache.generateKey('tweet_analysis', tweet_id);

      // 🔥 use cached getOrSet method
      const tweetRes = await cache.getOrSet(
        cacheKey,
        async () => {
          // logic to execute when cache misses (original full code)
          console.log(`[getTweetContent] Cache miss, fetching tweet: ${tweet_id}`);

      const options = {
        maxComments: 10,
        storeUsers: true,
        // Re-enable comment auto analysis (run stance pipeline)
        autoAnalyzeComments: true,
      };

          const comment = new CommentService(
            new DatabaseService(db),
            { analyzeStance, scoreFromStance }
          );
          const commenter = new CommenterService(new DatabaseService(db));
          const fetcher = new TwitterCommentFetcher(
            db,
            getTwitterApiKey(),
            comment,
            commenter
          );

          // execute original fetch logic
          return await fetcher.fetchAndStoreTweetWithComments(
            tweet_id,
            tweet_content,
            options
          );
        },
        7200  // 🔥 cache 2 hours (7200 seconds)
      );

      setCorsHeaders(res);
      res.json(tweetRes);

    } catch (error) {
      console.error('Error in getTweetContent:', error);
      setCorsHeaders(res);
      res.status(500).json({ success: false, error: 'Internal server error' });
    }
  });
});

// Voting API
exports.voteTweet = onRequest({
  cors: true,
  timeoutSeconds: 540,
  memory: '1GiB'
}, async (req, res) => {
  // Handle preflight requests
  if (req.method === 'OPTIONS') {
    setCorsHeaders(res);
    res.status(204).send('');
    return;
  }

  return corsMiddleware(req, res, async () => {
    try {
      const { user_name, tweet_id, user_vote, has_expanded, user_action } = req.body;

      if (!user_name || !tweet_id || user_vote === undefined) {
        setCorsHeaders(res);
        return res.status(400).json({ error: 'Missing required parameters' });
      }
      // console.log(`Processing vote: user=${user_name}, tweet=${tweet_id}, vote=${user_vote}, expanded=${has_expanded}, action=${user_action}`);
      // Check if user exists in database
      const userRef = db.collection('users').doc(user_name);
      const userDoc = await userRef.get();

      if (!userDoc.exists) {
        // Get user info from Twitter API (no LLM here; background trigger will enrich identity/credibility)
        const userInfo = await getTwitterUserInfo(user_name);
        if (userInfo) {
          await userRef.set({
            ...userInfo,
            identity_label: 'unknown',
            last_updated: FieldValue.serverTimestamp()
          }, { merge: true });
        }
      }

      // Normalize vote to support legacy clients where neutral was 0
      // Current convention: 1=fake, 2=non_fake, 3=neutral, 0=revoked/none
      // If client sends 0 but it's a normal vote (legacy neutral), treat as neutral (3)
      let normalizedVote = Number(user_vote);
      try {
        const ua = typeof user_action === 'string' ? String(user_action).toLowerCase() : '';
        const isRevoke = ua.includes('vote_revoke');
        if (normalizedVote === 0 && !isRevoke) {
          normalizedVote = 3;
        }
      } catch (_) {}

      // Update vote counts in tweet document
      const tweetRef = db.collection('tweets').doc(tweet_id);
      const voteField = normalizedVote === 1 ? 'fake' : normalizedVote === 2 ? 'non_fake' : 'neutral';

      // check if tweet exists, if not create it
      const tweetDoc = await tweetRef.get();
      if (!tweetDoc.exists) {
        // if tweet does not exist, create new tweet record
        console.log(`Creating new tweet record for ${tweet_id}`);
        const tweetData = {
          tweet_id,
          content: req.body.tweet_content || '',
          vote_counts: {
            fake: 0,
            non_fake: 0,
            neutral: 0
          },
          keywords: { key_stakeholders: ["None"], key_activity: ["None"], location_info: ["None"], topic: "None" },
          voter_demographics: {},
          created_at: FieldValue.serverTimestamp()
        };

        await tweetRef.set(tweetData);
        // enqueue background keyword extraction
        try {
          await db.collection('keywords_tasks').doc(String(tweet_id)).create({
            tweet_id,
            created_at: FieldValue.serverTimestamp()
          });
        } catch (_) {}
      }

      await db.runTransaction(async (transaction) => {
        const tweetDoc = await transaction.get(tweetRef);
        const tweetData = tweetDoc.data();
        const voteCounts = tweetData.vote_counts;

        // If this is a vote change, decrement the old vote count
        const oldVoteRef = db.collection('votes')
          .where('tweet_id', '==', tweet_id)
          .where('user_name', '==', user_name)
          .limit(1);
        const oldVoteSnapshot = await oldVoteRef.get();

        if (!oldVoteSnapshot.empty) {
          const oldVote = oldVoteSnapshot.docs[0].data().vote;
          if (oldVote !== 0) {
            const oldVoteField = oldVote === 1 ? 'fake' : oldVote === 2 ? 'non_fake' : 'neutral';
            voteCounts[oldVoteField] = Math.max(0, voteCounts[oldVoteField] - 1);
          }
        }

        // Increment the new vote count (skip if explicit revoke)
        if (normalizedVote !== 0) {
          voteCounts[voteField] = (voteCounts[voteField] || 0) + 1;
        }

        transaction.update(tweetRef, { vote_counts: voteCounts });
      });

      // Record user vote
      const voteRef = db.collection('votes').doc(`${tweet_id}_${user_name}`);
      const voteDoc = await voteRef.get();

      // If vote document exists, get the current has_expanded value
      let currentHasExpanded = false;
      if (voteDoc.exists) {
        currentHasExpanded = voteDoc.data().has_expanded || false;
      }

      // has_expanded will be true if it was true before or if the new value is true
      const finalHasExpanded = currentHasExpanded || (has_expanded || false);

      await voteRef.set({
        tweet_id,
        user_name,
        vote: normalizedVote,
        has_expanded: finalHasExpanded,
        user_action: user_action || null,
        timestamp: FieldValue.serverTimestamp()
      });

      // Update voter demographics after transaction
      const updatedTweetDoc = await tweetRef.get();
      const updatedData = updatedTweetDoc.data();
      const updatedDemographics = { ...updatedData.voter_demographics };

      for (const [category, count] of Object.entries(updatedData.vote_counts)) {
        if (count === 0) {
          updatedDemographics[category] = {
            group_distribution: [],
            top_relevant_labels: [],
            summary: "Low number of users, please wait for more people to vote."
          };
        } else {
          // Fast path: write placeholder now; compute real demographics in background task
          updatedDemographics[category] = {
            group_distribution: [],
            top_relevant_labels: [],
            summary: "Updating demographics..."
          };
        }
      }

      setCorsHeaders(res);
      await tweetRef.update({ voter_demographics: updatedDemographics });

      // Enqueue a background task (idempotent per tweet) to compute demographics
      try {
        const taskRef = db.collection('demographics_tasks').doc(String(tweet_id));
        await taskRef.create({
          tweet_id,
          created_at: FieldValue.serverTimestamp()
        });
      } catch (e) {
        // If already exists, ignore
        if (String(e?.message || '').includes('Already exists')) {
          console.log(`[voteTweet] demographics task already exists for ${tweet_id}`);
        } else {
          console.warn('[voteTweet] enqueue demographics task failed:', e?.message || e);
        }
      }

      const cacheKey = cache.generateKey('tweet_analysis', tweet_id);
      cache.delete(cacheKey).catch(err => {
        // cache clear failure不影响投票结果
        console.error(`[voteTweet] Failed to clear cache (non-blocking): ${err.message}`);
      });
      setCorsHeaders(res);
      res.json({
        success: true
      });
    } catch (error) {
      console.error('Error in voting:', error);
      setCorsHeaders(res);
      res.status(500).json({ error: 'Internal server error' });
    }
  });
});


// === [ADD] HTTP test endpoint: compute credibility by reading Firestore user ===
exports.computeCredibilityFromDB = onRequest({
  cors: true
}, async (req, res) => {
  if (req.method === 'OPTIONS') {
    setCorsHeaders(res);
    return res.status(204).send('');
  }
  try {
    const userId = req.query.userId || req.body?.userId;
    if (!userId) {
      setCorsHeaders(res);
      return res.status(400).json({ error: 'Missing userId' });
    }
    const score = await updateUserCredibility(String(userId));
    setCorsHeaders(res);
    return res.json({ ok: true, userId, credibility_score: score });
  } catch (e) {
    console.error('computeCredibilityFromDB failed:', e);
    setCorsHeaders(res);
    return res.status(500).json({ ok: false, error: String(e) });
  }
});


// === [ADD] Firestore trigger: on user created, compute credibility once ===
exports.onUserCreatedComputeCredibility = onDocumentCreated('users/{userId}', async (event) => {
  const snap = event.data;
  const ctx = { params: event.params };
  try {
    const userId = ctx.params.userId;
    await updateUserCredibility(userId);
    return null;
  } catch (e) {
    console.error('onUserCreatedComputeCredibility failed:', e);
    return null;
  }
});

// New: On user created, compute identity_label in background
exports.onUserCreatedComputeIdentityLabel = onDocumentCreated('users/{userId}', async (event) => {
  try {
    const userId = event.params.userId;
    const userRef = event.data.ref;
    const data = event.data.data() || {};

    // If already has non-unknown label, skip
    if (data.identity_label && data.identity_label !== 'unknown') {
      return null;
    }

    // Small jitter to avoid burst
    await new Promise(r => setTimeout(r, 500 + Math.floor(Math.random() * 800)));

    const label = await (async () => {
      try {
        const res = await getSingleUserLabelFromLLM(data);
        return res?.identity_label || 'unknown';
      } catch (e) {
        console.warn(`[onUserCreatedComputeIdentityLabel] labeling failed for ${userId}:`, e?.message || e);
        return 'unknown';
      }
    })();

    await userRef.set({
      identity_label: label,
      identity_labeled_at: FieldValue.serverTimestamp()
    }, { merge: true });

    return null;
  } catch (e) {
    console.error('onUserCreatedComputeIdentityLabel failed:', e);
    return null;
  }
});

// Background worker: compute voter demographics when a task is created
exports.onDemographicsTaskCreated = onDocumentCreated('demographics_tasks/{tweetId}', async (event) => {
  try {
    const tweetId = event.params.tweetId;
    console.log(`[Demographics] Processing task for tweet ${tweetId}`);

    const tweetRef = db.collection('tweets').doc(tweetId);
    const tSnap = await tweetRef.get();
    if (!tSnap.exists) {
      console.warn(`[Demographics] Tweet ${tweetId} not found`);
      await event.data.ref.delete().catch(()=>{});
      return null;
    }

    const tData = tSnap.data();
    const content = tData.content || '';
    const voteCounts = tData.vote_counts || {};
    const updatedDemographics = { ...tData.voter_demographics };

    for (const [category, count] of Object.entries(voteCounts)) {
      if (!count || count === 0) {
        updatedDemographics[category] = {
          group_distribution: [],
          top_relevant_labels: [],
          summary: "Low number of users, please wait for more people to vote."
        };
        continue;
      }

      let votersSnapshot;
      if (category === 'fake') {
        votersSnapshot = await db.collection('votes')
          .where('tweet_id', '==', tweetId)
          .where('vote', '==', 1)
          .get();
      } else if (category === 'non_fake') {
        votersSnapshot = await db.collection('votes')
          .where('tweet_id', '==', tweetId)
          .where('vote', '==', 2)
          .get();
      } else if (category === 'neutral') {
        // Include legacy neutral votes stored as 0
        votersSnapshot = await db.collection('votes')
          .where('tweet_id', '==', tweetId)
          .where('vote', 'in', [0, 3])
          .get();
      } else {
        continue;
      }

      const voters = [];
      for (const doc of votersSnapshot.docs) {
        const v = doc.data();
        const uSnap = await db.collection('users').doc(v.user_name).get();
        if (uSnap.exists) voters.push(uSnap.data());
      }

      if (voters.length > 0) {
        try {
          const newDemographics = await getVoterDemographicsFromLLM(voters, content);
          updatedDemographics[category] = newDemographics || {
            group_distribution: [],
            top_relevant_labels: [],
            summary: "Low number of users, please wait for more people to vote."
          };
        } catch (e) {
          console.warn(`[Demographics] LLM error for ${tweetId}/${category}:`, e?.message || e);
          updatedDemographics[category] = {
            group_distribution: [],
            top_relevant_labels: [],
            summary: "Error analyzing demographics."
          };
        }
      } else {
        updatedDemographics[category] = {
          group_distribution: [],
          top_relevant_labels: [],
          summary: "Low number of users, please wait for more people to vote."
        };
      }
    }

    await tweetRef.update({ voter_demographics: updatedDemographics });
    await event.data.ref.delete().catch(()=>{});
    console.log(`[Demographics] Completed for tweet ${tweetId}`);
    return null;
  } catch (e) {
    console.error('[Demographics] Task failed:', e);
    // keep the task for retry later
    return null;
  }
});

// Background worker: compute keywords for a tweet (to avoid blocking vote path)
exports.onKeywordsTaskCreated = onDocumentCreated('keywords_tasks/{tweetId}', async (event) => {
  try {
    const tweetId = event.params.tweetId;
    const ref = db.collection('tweets').doc(tweetId);
    const snap = await ref.get();
    if (!snap.exists) {
      await event.data.ref.delete().catch(()=>{});
      return null;
    }
    const data = snap.data();
    const content = data?.content || '';
    if (!content) {
      await event.data.ref.delete().catch(()=>{});
      return null;
    }

    try {
      const kw = await getKeywordsFromLLM(content);
      await ref.update({ keywords: kw });
    } catch (e) {
      console.warn('[Keywords] LLM error:', e?.message || e);
    }
    await event.data.ref.delete().catch(()=>{});
    return null;
  } catch (e) {
    console.error('[Keywords] Task failed:', e);
    return null;
  }
});

// Diagnostics: openai / limiter health checks
exports.openaiDiagnostics = onRequest({ cors: true }, async (req, res) => {
  try {
    const { test = 'status', n = '5', raw = 'false' } = req.query || {};
    const { getLimiterStatus, callOpenAI } = require('./utils/openaiLimiter');
    if (test === 'status') {
      setCorsHeaders(res);
      return res.json({ status: 'ok', limiter: getLimiterStatus() });
    }

    if (test === 'burst') {
      const tasks = [];
      const stamps = [];
      const count = Math.max(1, Math.min(20, Number(n)));
      for (let i = 0; i < count; i++) {
        tasks.push(callOpenAI(() => new Promise(r => setTimeout(() => { stamps.push(Date.now()); r('ok'); }, 200))));
      }
      await Promise.allSettled(tasks);
      setCorsHeaders(res);
      return res.json({ status: 'ok', count, stamps, limiter: getLimiterStatus() });
    }

    if (test === 'ping') {
      let client = openai;
      if (raw === 'true') {
        // Bypass wrapper to test real API connectivity/quota independent of limiter
        const OpenAI = require('openai');
        client = new OpenAI({ apiKey: getOpenAIApiKey() });
      }
      try {
        const r = await client.chat.completions.create({
          model: 'gpt-4o-mini',
          messages: [{ role: 'user', content: 'ping' }],
          temperature: 0,
          max_tokens: 1
        });
        setCorsHeaders(res);
        return res.json({ status: 'ok', kind: raw === 'true' ? 'raw' : 'wrapped', id: r?.id || null, limiter: getLimiterStatus() });
      } catch (e) {
        const status = e?.status || e?.response?.status || null;
        const code = e?.code || e?.error?.code || null;
        const type = e?.type || e?.error?.type || null;
        const headers = e?.response?.headers || e?.headers || null;
        setCorsHeaders(res);
        return res.status(200).json({ status: 'error', http_status: status, code, type, headers, limiter: getLimiterStatus() });
      }
    }

    setCorsHeaders(res);
    return res.status(400).json({ error: 'invalid test param' });
  } catch (e) {
    setCorsHeaders(res);
    return res.status(500).json({ error: String(e) });
  }
});

// New: Batch analyze all comments for a tweet (restore stance results for existing data)
exports.analyzeCommentsForTweet = onRequest({ cors: true, timeoutSeconds: 540, memory: '1GiB' }, async (req, res) => {
  if (req.method === 'OPTIONS') {
    setCorsHeaders(res);
    return res.status(204).send('');
  }
  return corsMiddleware(req, res, async () => {
    try {
      const { tweet_id, batchSize = 20, skipExisting = true } = req.body || {};
      if (!tweet_id) {
        setCorsHeaders(res);
        return res.status(400).json({ error: 'Missing tweet_id' });
      }

      const comment = new CommentService(
        new DatabaseService(db),
        { analyzeStance, scoreFromStance }
      );

      const result = await comment.batchAnalyzeComments(String(tweet_id), {
        batchSize: Number(batchSize) || 20,
        skipExisting: !!skipExisting
      });

      setCorsHeaders(res);
      return res.json({ success: true, tweet_id, ...result });
    } catch (e) {
      console.error('analyzeCommentsForTweet failed:', e);
      setCorsHeaders(res);
      return res.status(500).json({ error: 'Internal server error', details: e?.message || String(e) });
    }
  });
});

// === [ADD] Firestore trigger: on vote created, compute identityScore ===
exports.onVoteCreatedComputeIdentity = onDocumentCreated('votes/{voteId}', async (event) => {
  const snap = event.data;
  const ctx = { params: event.params };
  try {
    const vote = snap.data() || {};
    const { tweet_id, user_name } = vote;
    if (!tweet_id || !user_name) return null;

    // 1) Retrieve user identity_label
    const userDoc = await db.collection('users').doc(user_name).get();
    const identityLabel = userDoc.exists && userDoc.data().identity_label
      ? userDoc.data().identity_label
      : 'unknown';

    // 2) Derive tweet topic (prefer keywords.topic, fallback key_activity[0])
    let topic = 'general';
    const tweetDoc = await db.collection('tweets').doc(tweet_id).get();
    if (tweetDoc.exists) {
      const t = tweetDoc.data();
      const kw = t?.keywords || {};
      const topicFromKw = (typeof kw?.topic === 'string' && kw.topic !== 'None') ? kw.topic : undefined;
      const activity0 = Array.isArray(kw?.key_activity) && kw.key_activity[0] ? kw.key_activity[0] : undefined;
      topic = topicFromKw || activity0 || (typeof t?.content === 'string' ? t.content.slice(0, 120) : 'general');
    }

    // 3) Call existing quantifyIdentity(label, topic)
    if (!identityLabel || identityLabel === 'unknown') {
      console.log('[onVoteCreatedComputeIdentity] identity_label unknown, skip quantification');
      return null;
    }
    const score = await cachedQuantifyIdentity(identityLabel, topic);

    // 4) 回写到当前 vote 文档
    await event.data.ref.set({
      identity: {
        label: identityLabel,
        topic,
        score,
        computed_at: FieldValue.serverTimestamp()
      }
    }, { merge: true });

    return null;
  } catch (e) {
    console.error('onVoteCreatedComputeIdentity failed:', e);
    return null;
  }
});


// === [ADD] Firestore trigger: on comment analysis complete, compute identity ===
exports.onCommentAnalysisCompleteComputeIdentity = onDocumentUpdated('comments/{commentId}', async (event) => {
  const change = { before: event.data.before, after: event.data.after };
  const ctx = { params: event.params };
  try {
    const before = change.before.data();
    const after = change.after.data();

    // 只在评论分析完成时触发
    if (!before.is_analysis_complete && after.is_analysis_complete) {
      const { conversation_id, author_id } = after;
      if (!conversation_id || !author_id) return null;

      // 1) Retrieve commenter identity_label
      const commenterDoc = await db.collection('commenters').doc(author_id).get();
      const identityLabel = commenterDoc.exists && commenterDoc.data().identity_label
        ? commenterDoc.data().identity_label
        : 'unknown';

      // 2) Determine tweet topic (prefer keywords.topic, fallback key_activity[0], else content snippet)
      let topic = 'general';
      const tweetDoc = await db.collection('tweets').doc(conversation_id).get();
      if (tweetDoc.exists) {
        const t = tweetDoc.data();
        const kw = t?.keywords || {};
        const topicFromKw = (typeof kw?.topic === 'string' && kw.topic !== 'None') ? kw.topic : undefined;
        const activity0 = Array.isArray(kw?.key_activity) && kw.key_activity[0] ? kw.key_activity[0] : undefined;
        topic = topicFromKw || activity0 || (typeof t?.content === 'string' ? t.content.slice(0, 120) : 'general');
      }

      // 3) Compute relevance score
      if (!identityLabel || identityLabel === 'unknown') {
        console.log('[onCommentAnalysisCompleteComputeIdentity] identity_label unknown, skip quantification');
        return null;
      }
      const score = await cachedQuantifyIdentity(identityLabel, topic);

      // 4) Write results back to comment document
      await event.data.after.ref.set({
        commenter_identity: {
          label: identityLabel,
          topic,
          score,
          computed_at: FieldValue.serverTimestamp()
        }
      }, { merge: true });

      console.log(`Computed relevance score ${score} for commenter ${author_id} on comment ${ctx.params.commentId}`);
    }

    return null;
  } catch (e) {
    console.error('onCommentAnalysisCompleteComputeIdentity failed:', e);
    return null;
  }
});

// === [ADD] Firestore trigger: on commenter created, detect bot ===
exports.botAccountDetection = onDocumentCreated('commenters/{username}', async (event) => {
  const snap = event.data;
  const ctx = { params: event.params };
  try {
    const username = ctx.params.username;
    await detectBotFromProfile(username);
    return null;
  } catch (e) {
    console.error('detectBotFromProfile failed:', e);
    return null;
  }
});

// === [ADD] Firestore trigger: on commenter created, analyze profile ===
const { CommenterProfileAnalyzer } = require('./services/user/commenterProfileAnalyzer');

exports.onCommenterCreatedAnalyzeProfile = onDocumentCreated('commenters/{username}', async (event) => {
  const snap = event.data;
  const ctx = { params: event.params };
  try {
    const username = ctx.params.username;
    console.log(`[Trigger] Analyzing new commenter: ${username}`);

    const analyzer = new CommenterProfileAnalyzer(db, {
      getSingleUserLabelFromLLM,
      quantifyCredibility
    });

    // Small random delay (0.8s ~ 2.0s) to de-synchronize bursts
    const randDelay = 800 + Math.floor(Math.random() * 1200);
    await new Promise(r => setTimeout(r, randDelay));

    await analyzer.analyzeCommenterProfile(username);
    console.log(`[Trigger] Profile analysis completed for ${username}`);

    return null;
  } catch (e) {
    console.error('onCommenterCreatedAnalyzeProfile failed:', e);
    return null;
  }
});

// Single tweet: compute soft votes and persist to tweets/{tweet_id}.vote_counts.soft_votes
exports.updateSoftVotes = onRequest({
  cors: true
}, async (req, res) => {
  if (req.method === 'OPTIONS') {
    setCorsHeaders(res);
    return res.status(204).send('');
  }

  return corsMiddleware(req, res, async () => {
    try {
      const { tweet_id } = req.body || {};
      if (!tweet_id) {
        setCorsHeaders(res);
        return res.status(400).json({ error: 'Missing tweet_id' });
      }

      const result = await softVoteAggregator.updateSoftVotesForTweet(tweet_id);
      setCorsHeaders(res);
      res.json({ success: true, tweet_id, soft_votes: result });
    } catch (e) {
      console.error('updateSoftVotes failed:', e);
      setCorsHeaders(res);
      res.status(500).json({ error: 'Internal server error', details: e.message });
    }
  });
});

//  batch
exports.updateAllSoftVotes = onRequest({
  cors: true
}, async (req, res) => {
  if (req.method === 'OPTIONS') {
    setCorsHeaders(res);
    return res.status(204).send('');
  }

  return corsMiddleware(req, res, async () => {
    try {
      const { limit = 200, offset = 0 } = req.body || {};
      const data = await softVoteAggregator.updateAllTweetsSoftVotes({
        limit: Number(limit),
        offset: Number(offset)
      });

      setCorsHeaders(res);
      res.json({ success: true, ...data });
    } catch (e) {
      console.error('updateAllSoftVotes failed:', e);
      setCorsHeaders(res);
      res.status(500).json({ error: 'Internal server error', details: e.message });
    }
  });
});


// Clean Database API
exports.cleanDatabase = onRequest({
  cors: true
}, async (req, res) => {
  // Handle preflight requests
  if (req.method === 'OPTIONS') {
    setCorsHeaders(res);
    res.status(204).send('');
    return;
  }

  return corsMiddleware(req, res, async () => {
    try {
      // Delete all documents in tweets collection
      const tweetsSnapshot = await db.collection('tweets').get();
      const tweetDeletes = tweetsSnapshot.docs.map(doc => doc.ref.delete());
      await Promise.all(tweetDeletes);

      // Delete all documents in votes collection
      const votesSnapshot = await db.collection('votes').get();
      const voteDeletes = votesSnapshot.docs.map(doc => doc.ref.delete());
      await Promise.all(voteDeletes);

      // Delete all documents in users collection
      const usersSnapshot = await db.collection('users').get();
      const userDeletes = usersSnapshot.docs.map(doc => doc.ref.delete());
      await Promise.all(userDeletes);

      setCorsHeaders(res);
      res.json({ success: true, message: 'Database cleaned successfully' });
    } catch (error) {
      console.error('Error cleaning database:', error);
      setCorsHeaders(res);
      res.status(500).json({ error: 'Internal server error' });
    }
  });
});


// moved: identity/credibility/fusion/comment batch APIs & triggers are exported at bottom from modules

// Export Database API(Export all data)
exports.exportAllData = onRequest({
  cors: true,
  timeoutSeconds: 540,
  memory: '1GiB'
}, async (req, res) => {
  if (req.method === 'OPTIONS') {
    setCorsHeaders(res);
    res.status(204).send('');
    return;
  }

  try {
    const collectionsToExport = ["tweets", "users", "votes"];
    res.setHeader("Content-Type", "application/zip");
    res.setHeader("Content-Disposition", "attachment; filename=firestore_export.zip");

    const archive = archiver("zip", { zlib: { level: 9 } });
    archive.pipe(res);

    for (const collectionName of collectionsToExport) {
      const snapshot = await db.collection(collectionName).get();
      const data = snapshot.docs.map(doc => ({
        id: doc.id,
        ...doc.data()
      }));

      if (data.length > 0) {
        const parser = new Parser();
        const csv = parser.parse(data);

        const bufferStream = new stream.PassThrough();
        bufferStream.end(Buffer.from(csv));
        archive.append(bufferStream, { name: `${collectionName}.csv` });
      }
    }

    await archive.finalize();
  } catch (error) {
    console.error("Error exporting data:", error);
    setCorsHeaders(res);
    res.status(500).json({ error: 'Failed to export data' });
  }
});


// ========================================
// Commenter Services Exports
// ========================================

const databaseService = new DatabaseService(db);
const commenterService = new CommenterService(databaseService);


exports.getCommenter = onRequest({
  cors: true
}, async (req, res) => {
  if (req.method === 'OPTIONS') {
    setCorsHeaders(res);
    return res.status(204).send('');
  }
  return corsMiddleware(req, res, async () => {
    try {
      const { username } = req.body;
      if (!username) {
        setCorsHeaders(res);
        return res.status(400).json({ error: 'Missing username' });
      }
      const commenter = await getTwitterUserInfo(username);
      console.log('Fetched commenter info:', commenter);

      const result = await commenterService.storeCommenter(commenter);
      return res.json({ result });
    } catch (error) {
      console.error('Error getting commenter info:', error);
      setCorsHeaders(res);
      return res.status(500).json({ error: 'Internal server error' });
    }
  });
})

exports.onVoteCreate = require("./triggers/voteActionTrigger").onVoteCreate;

// Generate vote summary for a single tweet
exports.generateVoteSummary = onRequest({
  cors: true
}, async (req, res) => {
  if (req.method === 'OPTIONS') {
    setCorsHeaders(res);
    return res.status(204).send('');
  }

  return corsMiddleware(req, res, async () => {
    try {
      const { tweet_id } = req.body || {};
      if (!tweet_id) {
        setCorsHeaders(res);
        return res.status(400).json({ error: 'Missing tweet_id' });
      }

      const voteSummaryGenerator = new VoteSummaryGenerator(db);
      const summary = await voteSummaryGenerator.generateVoteSummary(tweet_id);
      setCorsHeaders(res);
      res.json({ success: true, ...summary });
    } catch (error) {
      console.error('generateVoteSummary failed:', error);
      setCorsHeaders(res);
      res.status(500).json({ error: 'Internal server error', details: error.message });
    }
  });
});

// Generate vote summaries for multiple tweets
exports.generateBatchVoteSummaries = onRequest({
  cors: true
}, async (req, res) => {
  if (req.method === 'OPTIONS') {
    setCorsHeaders(res);
    return res.status(204).send('');
  }

  return corsMiddleware(req, res, async () => {
    try {
      const { tweet_ids } = req.body || {};
      if (!tweet_ids || !Array.isArray(tweet_ids)) {
        setCorsHeaders(res);
        return res.status(400).json({ error: 'Missing or invalid tweet_ids array' });
      }

      const voteSummaryGenerator = new VoteSummaryGenerator(db);
      const summaries = await voteSummaryGenerator.generateBatchSummaries(tweet_ids);
      setCorsHeaders(res);
      res.json({ success: true, summaries, count: summaries.length });
    } catch (error) {
      console.error('generateBatchVoteSummaries failed:', error);
      setCorsHeaders(res);
      res.status(500).json({ error: 'Internal server error', details: error.message });
    }
  });
});

// map moved endpoints/triggers to keep exports stable
exports.analyzeTweetCredibility = fusionAPI.analyzeTweetCredibility;
exports.getTweetAnalysisResult = fusionAPI.getTweetAnalysisResult;

exports.onVoteCreatedComputeFusion = fusionTriggers.onVoteCreatedComputeFusion;
exports.onCommentAnalysisCompleteComputeFusion = fusionTriggers.onCommentAnalysisCompleteComputeFusion;

exports.getIdentityScore = scoreAPI.getIdentityScore;
exports.getCredibilityScore = scoreAPI.getCredibilityScore;


exports.cleanExpiredCache = onSchedule({
  schedule: 'every 6 hours',
  timeZone: 'Australia/Sydney'
}, async (event) => {
    console.log('[Scheduler] Starting expired cache cleanup...');
    const deleted = await cache.cleanExpired();
    console.log(`[Scheduler] Cleanup complete: deleted ${deleted} expired entries`);
    return null;
  });

// manual clear all cache API (for debugging and management)
exports.clearAllCache = onRequest({
  cors: true
}, async (req, res) => {
    if (req.method === 'OPTIONS') {
      setCorsHeaders(res);
      res.status(204).send('');
      return;
    }

    return corsMiddleware(req, res, async () => {
      try {
        // TODO: add admin authentication check
        // currently anyone can call, should add authentication in production environment

        console.log('[Admin] Received request to clear all cache');

        // get all cache documents
        const snapshot = await admin.firestore()
          .collection('tweetCache')
          .limit(500)  // at most 500 entries per run
          .get();

        if (snapshot.empty) {
          setCorsHeaders(res);
          return res.json({
            success: true,
            message: 'No cache entries found',
            deleted: 0
          });
        }

        // batch delete
        const batch = admin.firestore().batch();
        snapshot.docs.forEach(doc => batch.delete(doc.ref));
        await batch.commit();

        setCorsHeaders(res);
        res.json({
          success: true,
          message: `Cleared ${snapshot.size} cache entries`,
          deleted: snapshot.size
        });

      } catch (error) {
        console.error('[Admin] Failed to clear cache:', error);
        setCorsHeaders(res);
        res.status(500).json({
          error: 'Clear failed',
          message: error.message
        });
      }
    });
  });

// get cache statistics API (for monitoring)
exports.getCacheStats = onRequest({
  cors: true
}, async (req, res) => {
    if (req.method === 'OPTIONS') {
      setCorsHeaders(res);
      res.status(204).send('');
      return;
    }

    return corsMiddleware(req, res, async () => {
      try {
        const stats = await cache.getStats();
        setCorsHeaders(res);
        res.json({
          success: true,
          stats
        });
      } catch (error) {
        console.error('[Monitoring] Failed to get cache stats:', error);
        setCorsHeaders(res);
        res.status(500).json({
          error: 'Failed to get stats',
          message: error.message
        });
      }
    });
  });
