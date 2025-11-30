// functions/voting_comment_fusion_model.js - Voting and Comment Weighted Fusion Mathematical Model - Scheme 1

/**
 * Voting and Comment Weighted Fusion Mathematical Model - Scheme 1
 * This model divides voting and comments into two channels, calculates scores separately, and merges them through adaptive fusion coefficients
 */

/**
 * Map vote values from database encoding to model encoding
 * Database: {0=neutral, 1=fake, 2=non_fake} -> Model: {-1=fake, 0=neutral, 1=non_fake}
 * @param {number} dbVote - vote value in database (0,1,2)
 * @returns {number} vote value for model (-1,0,1)
 */
function mapVoteFromDatabase(dbVote) {
  switch (dbVote) {
    case 0: return 0;   // neutral -> neutral
    case 1: return -1;  // fake -> -1
    case 2: return 1;   // non_fake -> 1
    default:
      throw new Error(`Invalid database vote value: ${dbVote}. Expected 0, 1, or 2.`);
  }
}

/**
 * Map model vote value back to database encoding
 * Model: {-1=fake, 0=neutral, 1=non_fake} -> Database: {0=neutral, 1=fake, 2=non_fake}
 * @param {number} modelVote - vote value in model (-1,0,1)
 * @returns {number} vote value for database (0,1,2)
 */
function mapVoteToDatabase(modelVote) {
  switch (modelVote) {
    case 0: return 0;   // neutral -> neutral
    case -1: return 1;  // fake -> 1
    case 1: return 2;   // non_fake -> 2
    default:
      throw new Error(`Invalid model vote value: ${modelVote}. Expected -1, 0, or 1.`);
  }
}

/**
 * Calculate user weight coefficients
 * Combines user profile (relevance r and trustworthiness τ) with comments/votes to calculate weights
 * @param {Object} params - Input parameters
 * @param {string} params.role - User role: "voter" | "commenter"
 * @param {number} params.r - Relevance ∈ [0,1]
 * @param {number} params.tau - Trustworthiness ∈ [0,1]
 * @param {number} [params.vote] - Vote value ∈ {-1,0,1} (voter only, after mapping from database)
 * @param {number} [params.stanceProba] - Stance score ∈ [-1,1] (commenter only)
 * @param {Object} params.hyper - Hyperparameters {beta_v: [β₀, β₁, β₂], beta_c: [β₀, β₁, β₂]}
 * @returns {Object} Output result
 */
function coefficientCal(params) {
  const { role, r, tau, vote, stanceProba, hyper } = params;
  
  // Parameter validation
  if (!role || !['voter', 'commenter'].includes(role)) {
    throw new Error('Invalid role: must be "voter" or "commenter"');
  }
  
  if (typeof r !== 'number' || r < 0 || r > 1) {
    throw new Error('Relevance r must be a number between 0 and 1');
  }
  
  if (typeof tau !== 'number' || tau < 0 || tau > 1) {
    throw new Error('Trustworthiness tau must be a number between 0 and 1');
  }
  
  if (!hyper || !hyper.beta_v || !hyper.beta_c) {
    throw new Error('Hyperparameters beta_v and beta_c are required');
  }
  
  let weight, signal;
  
  if (role === 'voter') {
    // Validate vote value
    if (typeof vote !== 'number' || ![-1, 0, 1].includes(vote)) {
      throw new Error('Vote must be -1, 0, or 1 for voters');
    }
    
    // Calculate voter weight: w^(v)_i = σ(β₀^(v) + β₁^(v)*r + β₂^(v)*τ)
    const [beta0, beta1, beta2] = hyper.beta_v;
    const linearCombination = beta0 + beta1 * r + beta2 * tau;
    weight = sigmoid(linearCombination);
    
    // Vote signal: preserve original vote value
    signal = vote;
    
    } else if (role === 'commenter') {
      // Validate stance score
      if (typeof stanceProba !== 'number') {
        throw new Error('stanceProba must be a number for commenters');
      }
      
      if (stanceProba < -1 || stanceProba > 1) {
        throw new Error('stanceProba must be between -1 and 1');
      }
      
      // Calculate commenter weight: w^(c)_j = σ(β₀^(c) + β₁^(c)*r + β₂^(c)*τ)
      const [beta0, beta1, beta2] = hyper.beta_c;
      const linearCombination = beta0 + beta1 * r + beta2 * tau;
      weight = sigmoid(linearCombination);
      
      // Comment stance score: directly use input stanceProba ∈ [-1,1]
      signal = stanceProba;
  }
  
  return {
    weight: Number(weight.toFixed(6)), // Keep 6 decimal places precision
    signal: Number(signal.toFixed(6)),
    diagnostics: {
      r: Number(r.toFixed(6)),
      tau: Number(tau.toFixed(6)),
      role: role
    }
  };
}

/**
 * Weight calculation and fusion
 * Adjusts the weights of overall voting and overall comments on the final result, performs inter-channel fusion
 * @param {Object} params - Input parameters
 * @param {Array} params.V_items - Voter data [{w, x}, ...] where x∈{-1,0,1}
 * @param {Array} params.C_items - Commenter data [{w, s}, ...] where s∈[-1,1]
 * @param {Object} params.fusion - Fusion parameters
 * @param {number} params.fusion.rho - Channel calibration coefficient ρ > 0
 * @param {string} params.fusion.neutralPolicy - Neutral handling strategy: "dilute"|"abstain"|"downweight"
 * @param {number} [params.fusion.eta] - Downweight coefficient η∈[0,1] (downweight strategy only)
 * @returns {Object} Output result
 */
function weightCal(params) {
  const { V_items, C_items, fusion } = params;
  
  // Parameter validation
  if (!Array.isArray(V_items) || !Array.isArray(C_items)) {
    throw new Error('V_items and C_items must be arrays');
  }
  
  if (!fusion || typeof fusion.rho !== 'number' || fusion.rho <= 0) {
    throw new Error('fusion.rho must be a positive number');
  }
  
  if (!['dilute', 'abstain', 'downweight'].includes(fusion.neutralPolicy)) {
    throw new Error('neutralPolicy must be "dilute", "abstain", or "downweight"');
  }
  
  if (fusion.neutralPolicy === 'downweight' && 
      (typeof fusion.eta !== 'number' || fusion.eta < 0 || fusion.eta > 1)) {
    throw new Error('eta must be between 0 and 1 for downweight policy');
  }
  
  const epsilon = 1e-8; // Small constant to prevent division by zero
  
  // Calculate voting channel score
  let S_vote = 0;
  let W_V = 0; // Total voting channel weight
  let effVotes = 0; // Number of effective votes
  let effNeutrals = 0; // Number of effective neutral votes
  
  if (V_items.length > 0) {
    let numerator = 0;
    let denominator = 0;
    
    V_items.forEach(item => {
      const { w, x } = item;
      
      if (typeof w !== 'number' || w < 0) {
        throw new Error('Weight w must be a non-negative number');
      }
      
      if (typeof x !== 'number' || ![-1, 0, 1].includes(x)) {
        throw new Error('Vote x must be -1, 0, or 1');
      }
      
      W_V += w;
      
      // Handle according to Neutral strategy
      if (x === 0) {
        effNeutrals++;
        switch (fusion.neutralPolicy) {
          case 'dilute':
            // Neutral included in denominator but not in numerator
            denominator += w;
            break;
          case 'abstain':
            // Neutral neither in numerator nor denominator
            break;
          case 'downweight':
            // Neutral in denominator but multiplied by coefficient η
            denominator += w * (fusion.eta || 0.5);
            break;
        }
      } else {
        // Non-Neutral votes
        effVotes++;
        numerator += w * x;
        denominator += w;
      }
    });
    
    S_vote = denominator > epsilon ? numerator / denominator : 0;
  }
  
  // Calculate comment channel score
  let S_comm = 0;
  let W_C = 0; // Total comment channel weight
  
  if (C_items.length > 0) {
    let numerator = 0;
    let denominator = 0;
    
    C_items.forEach(item => {
      const { w, s } = item;
      
      if (typeof w !== 'number' || w < 0) {
        throw new Error('Weight w must be a non-negative number');
      }
      
      if (typeof s !== 'number' || s < -1 || s > 1) {
        throw new Error('Stance s must be between -1 and 1');
      }
      
      W_C += w;
      numerator += w * s;
      denominator += w;
    });
    
    S_comm = denominator > epsilon ? numerator / denominator : 0;
  }
  
  // Calculate adaptive fusion coefficient
  // λ = W_V / (W_V + ρ * W_C)
  const lambda = (W_V + W_C) > epsilon ? 
    W_V / (W_V + fusion.rho * W_C) : 0;
  
  // Calculate final score
  // S = λ * S_vote + (1-λ) * S_comm
  const finalScore = lambda * S_vote + (1 - lambda) * S_comm;
  
  return {
    S_vote: Number(S_vote.toFixed(6)),
    S_comm: Number(S_comm.toFixed(6)),
    lambda: Number(lambda.toFixed(6)),
    finalScore: Number(finalScore.toFixed(6)),
    diagnostics: {
      W_V: Number(W_V.toFixed(6)),
      W_C: Number(W_C.toFixed(6)),
      effVotes: effVotes,
      effNeutrals: effNeutrals,
      totalVoters: V_items.length,
      totalCommenters: C_items.length,
      neutralPolicy: fusion.neutralPolicy,
      rho: fusion.rho,
      eta: fusion.eta || null
    }
  };
}

/**
 * Sigmoid activation function
 * σ(x) = 1 / (1 + e^(-x))
 * @param {number} x - Input value
 * @returns {number} sigmoid output value ∈ (0,1)
 */
function sigmoid(x) {
  // Prevent numerical overflow
  if (x > 50) return 1;
  if (x < -50) return 0;
  
  return 1 / (1 + Math.exp(-x));
}

/**
 * Default hyperparameter configuration
 * Set based on empirical values, can be adjusted according to actual data
 */
const DEFAULT_HYPERPARAMS = {
  beta_v: [0, 2, 1.5], // Voters: [intercept, relevance coefficient, trustworthiness coefficient]
  beta_c: [0, 1.8, 1.2], // Commenters: [intercept, relevance coefficient, trustworthiness coefficient]
  fusion: {
    rho: 1.0, // Channel calibration coefficient, ρ>1 favors voting more
    neutralPolicy: 'dilute', // Default dilution strategy
    eta: 0.5 // Downweight coefficient (used only for downweight strategy)
  }
};

/**
 * Batch processing function
 * Performs coefficientCal calculation for multiple users simultaneously
 * @param {Array} users - User data array
 * @param {string} userType - User type: "voters" | "commenters"
 * @param {Object} hyperparams - Hyperparameters
 * @returns {Array} Processing result array
 */
function batchCoefficientCal(users, userType, hyperparams = DEFAULT_HYPERPARAMS) {
  if (!Array.isArray(users)) {
    throw new Error('Users must be an array');
  }
  
  if (!['voters', 'commenters'].includes(userType)) {
    throw new Error('userType must be "voters" or "commenters"');
  }
  
  const role = userType === 'voters' ? 'voter' : 'commenter';
  
  return users.map(user => {
    try {
      return coefficientCal({
        role: role,
        r: user.r,
        tau: user.tau,
        vote: user.vote,
        stanceProba: user.stanceProba,
        hyper: hyperparams
      });
    } catch (error) {
      console.error(`Error processing user ${user.id || 'unknown'}:`, error.message);
      return {
        weight: 0,
        signal: 0,
        diagnostics: { error: error.message }
      };
    }
  });
}

/**
 * Retrieve and transform voting data from database
 * @param {Array} votesData - vote records retrieved from the votes collection
 * @param {Array} usersData - user records retrieved from the users collection
 * @param {string} tweetContent - tweet content used for relevance computation
 * @param {Object} hyperparams - hyperparameter configuration
 * @returns {Array} transformed voter dataset
 */
async function processVotingData(votesData, usersData, tweetContent, hyperparams) {
  const voters = [];
  
  for (const vote of votesData) {
    const user = usersData.find(u => u.username === vote.user_name);
    if (!user) {
      console.warn(`User not found for vote: ${vote.user_name}`);
      continue;
    }
    
    try {
      // Map vote value
      const mappedVote = mapVoteFromDatabase(vote.vote);
      
      // Retrieve user profile metrics
      // Relevance score sourced from vote.identity.score (computed by onVoteCreatedComputeIdentity trigger)
      const r = vote.identity?.score || 0.5;
      // Trust score sourced from user.credibility_profile.score (computed by onUserCreatedComputeCredibility trigger)
      const tau = user.credibility_profile?.score || 0.5;
      
      // Compute weight and signal
      const result = coefficientCal({
        role: 'voter',
        r: r,
        tau: tau,
        vote: mappedVote,
        hyper: hyperparams
      });
      
      voters.push({
        user_name: vote.user_name,
        vote: mappedVote,
        weight: result.weight,
        signal: result.signal,
        relevance: r,
        trustworthiness: tau,
        original_vote: vote.vote, // keep original vote for debugging
        username: vote.user_name,
        identity_label: user.identity_label || vote.identity?.label || 'unknown',
        credibility_score: user.credibility_profile?.score || 0.5, // trustworthiness in fusion
        identity_score: vote.identity?.score || 0.5, // relevance in fusion
        vote_db: vote.vote
      });
    } catch (error) {
      console.error(`Error processing vote for user ${vote.user_name}:`, error.message);
      continue;
    }
  }
  
  return voters;
}

/**
 * Retrieve and transform comment data from database
 * @param {Array} commentsData - comment records retrieved from the comments collection
 * @param {Array} commentersData - commenter records retrieved from the commenters collection
 * @param {string} tweetContent - tweet content used for relevance computation
 * @param {Object} hyperparams - hyperparameter configuration
 * @returns {Array} transformed commenter dataset
 */
async function processCommentData(commentsData, commentersData, tweetContent, hyperparams) {
  const commenters = [];
  
  for (const comment of commentsData) {
    // Only process comments with completed analysis
    if (!comment.is_analysis_complete || !comment.analysis_score?.score) {
      continue;
    }
    
    const commenter = commentersData.find(c => c.username === comment.username);
    if (!commenter) {
      console.warn(`Commenter not found for comment: ${comment.username}`);
      continue;
    }
    
    try {
      // Extract stance score (already in [-1,1])
      const stanceScore = comment.analysis_score.score;
      
      // Retrieve commenter profile metrics
      // Relevance score from comment.commenter_identity.score (computed by onCommentAnalysisCompleteComputeIdentity trigger)
      const r = comment.commenter_identity?.score || 0.5;
      // Trust score from commenter.credibility_profile.score (computed by onCommenterCreatedAnalyzeProfile trigger)
      const tau = commenter.credibility_profile?.score || 0.5;
      
      // Compute weight and signal
      const result = coefficientCal({
        role: 'commenter',
        r: r,
        tau: tau,
        stanceProba: stanceScore,
        hyper: hyperparams
      });
      
      commenters.push({
        comment_id: comment.comment_id,
        username: comment.username,
        stance_score: stanceScore,
        weight: result.weight,
        signal: result.signal,
        relevance: r,
        trustworthiness: tau,
        identity_label: commenter.identity_label || 'unknown'
      });
    } catch (error) {
      console.error(`Error processing comment ${comment.comment_id}:`, error.message);
      continue;
    }
  }
  
  return commenters;
}

/**
 * Adapt database payload into fusion-ready format
 * @param {Object} dbData - raw database data
 * @param {Array} dbData.votes - vote dataset
 * @param {Array} dbData.users - user dataset
 * @param {Array} dbData.comments - comment dataset
 * @param {string} dbData.tweet_content - tweet content
 * @param {Object} [config] - optional configuration overrides
 * @returns {Promise<Object>} adapted dataset
 */
async function adaptDatabaseData(dbData, config = {}) {
  const { votes = [], users = [], commenters: commentersData = [], comments = [], tweet_content = '' } = dbData;
  
  // Merge config with defaults
  const hyperparams = {
    beta_v: config.beta_v || DEFAULT_HYPERPARAMS.beta_v,
    beta_c: config.beta_c || DEFAULT_HYPERPARAMS.beta_c,
    fusion: {
      ...DEFAULT_HYPERPARAMS.fusion,
      ...config.fusion
    }
  };
  
  try {
    // Process votes
    const voters = await processVotingData(votes, users, tweet_content, hyperparams);
    
    // Process comments
    const commenters = await processCommentData(comments, commentersData, tweet_content, hyperparams);
    
    return {
      voters: voters,
      commenters: commenters,
      config: hyperparams,
      tweet_content: tweet_content
    };
  } catch (error) {
    throw new Error(`Data adaptation failed: ${error.message}`);
  }
}

/**
 * Complete voting comment fusion analysis
 * One-stop function, input raw data, output final analysis result
 * @param {Object} data - Input data
 * @param {Array} data.voters - Voter raw data
 * @param {Array} data.commenters - Commenter raw data
 * @param {Object} [data.config] - Configuration parameters
 * @returns {Object} Complete analysis result
 */
function analyzeVotingCommentFusion(data) {
  const { voters = [], commenters = [], config = {} } = data;
  
  // Merge configuration with default parameters
  const hyperparams = {
    beta_v: config.beta_v || DEFAULT_HYPERPARAMS.beta_v,
    beta_c: config.beta_c || DEFAULT_HYPERPARAMS.beta_c,
    fusion: {
      ...DEFAULT_HYPERPARAMS.fusion,
      ...config.fusion
    }
  };
  
  try {
    // Step 1: Calculate voter weights and signals
    const voterResults = batchCoefficientCal(voters, 'voters', hyperparams);
    const V_items = voterResults.map(result => ({
      w: result.weight,
      x: result.signal
    }));
    
    // Step 2: Calculate commenter weights and signals
    const commenterResults = batchCoefficientCal(commenters, 'commenters', hyperparams);
    const C_items = commenterResults.map(result => ({
      w: result.weight,
      s: result.signal
    }));
    
    // Step 3: Perform weight fusion calculation
    const fusionResult = weightCal({
      V_items: V_items,
      C_items: C_items,
      fusion: hyperparams.fusion
    });
    
    return {
      success: true,
      result: fusionResult,
      config: hyperparams,
      timestamp: new Date().toISOString()
    };
    
  } catch (error) {
    return {
      success: false,
      error: error.message,
      timestamp: new Date().toISOString()
    };
  }
}

/**
 * Full fusion pipeline starting from database snapshot
 * @param {Object} dbData - raw database data
 * @param {Array} dbData.votes - vote dataset
 * @param {Array} dbData.users - user dataset
 * @param {Array} dbData.comments - comment dataset
 * @param {string} dbData.tweet_content - tweet content
 * @param {Object} [config] - optional configuration overrides
 * @returns {Promise<Object>} full analysis result
 */
async function analyzeFromDatabase(dbData, config = {}) {
  try {
    // Step 1: adapt database data
    const adaptedData = await adaptDatabaseData(dbData, config);
    
    // Step 2: reshape into fusion input format
    const fusionData = {
      voters: adaptedData.voters.map(voter => ({
        r: voter.relevance,
        tau: voter.trustworthiness,
        vote: voter.vote
      })),
      commenters: adaptedData.commenters.map(commenter => ({
        r: commenter.relevance,
        tau: commenter.trustworthiness,
        stanceProba: commenter.stance_score
      })),
      config: adaptedData.config
    };
    
    // Step 3: run fusion analysis
    const fusionResult = analyzeVotingCommentFusion(fusionData);
    
    if (!fusionResult.success) {
      throw new Error(fusionResult.error);
    }
    
    // Step 4: return comprehensive output
    return {
      success: true,
      result: fusionResult.result,
      config: adaptedData.config,
      tweet_content: adaptedData.tweet_content,
      timestamp: new Date().toISOString(),
      data_summary: {
        total_voters: adaptedData.voters.length,
        total_commenters: adaptedData.commenters.length,
        processed_votes: adaptedData.voters.filter(v => v.weight > 0).length,
        processed_comments: adaptedData.commenters.filter(c => c.weight > 0).length
      }
    };
    
  } catch (error) {
    return {
      success: false,
      error: error.message,
      timestamp: new Date().toISOString()
    };
  }
}

// Export functions
module.exports = {
  coefficientCal,
  weightCal,
  sigmoid,
  batchCoefficientCal,
  analyzeVotingCommentFusion,
  analyzeFromDatabase,
  adaptDatabaseData,
  processVotingData,
  processCommentData,
  mapVoteFromDatabase,
  mapVoteToDatabase,
  DEFAULT_HYPERPARAMS
};
