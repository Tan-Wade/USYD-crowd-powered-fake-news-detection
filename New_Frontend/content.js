/**
 * Tweet Credibility UI - New Design
 * Chrome Extension Content Script
 * 
 * This script provides a modern UI for tweet credibility voting
 * with 4 main buttons: Fake, True, Neutral, and Credibility
 */

// Global state management
let currentTweetId = null;
let userVotes = new Map();
let isAnalyzing = false;
const MIN_FINAL_RESULT_LOADING_MS = 8000; // keep credibility loading visible before showing results (increased to 8s)

// Action logger: collects user actions for backend (newline-delimited)
const ActionLogger = (() => {
  let events = [];
  const now = () => new Date().toISOString();
  return {
    reset() { events = []; },
    log(type, detail = '') { events.push(`${type}|${detail}|${now()}`); },
    toString() { return events.join('\n'); }
  };
})();

// One-time global scroll listener to log scroll depth
if (!window.__credibilityScrollListenerAdded) {
  window.__credibilityScrollListenerAdded = true;
  let lastLogY = 0;
  let lock = false;
  window.addEventListener('scroll', () => {
    if (lock) return;
    lock = true;
    const y = Math.max(window.scrollY || 0, document.documentElement.scrollTop || 0);
    if (Math.abs(y - lastLogY) >= 200) { // throttle by 200px
      lastLogY = y;
      ActionLogger.log('scroll', `ScrollY: ${y}`);
    }
    setTimeout(() => { lock = false; }, 500);
  }, { passive: true });
}

// Vote state management
const VOTE_STATES = {
  NONE: 'none',           // user has not voted，can vote or view result
  VOTED: 'voted',         // user has voted，can view result
  VIEWED_RESULT: 'viewed_result',  // user has viewed result, not allowed to vote
  VIEWED_WITHOUT_VOTE: 'viewed_without_vote'  // has not voted but viewed result, not allowed to vote
};

// Store user vote states for each tweet
let tweetVoteStates = new Map();

// Cache for processed tweets to avoid re-rendering
let processedTweets = new Set();

function getPageTweetId() {
  const m = location.pathname.match(/\/status\/(\d+)/);
  return m ? m[1] : null;
}


// Configuration
const CONFIG = {
  API_ENDPOINTS: {
    getTweetContent: 'https://gettweetcontent-yrgh4m2pzq-ts.a.run.app',
    voteTweet: 'https://votetweet-yrgh4m2pzq-ts.a.run.app',
    // analyzeTweetCredibility is deprecated; getTweetAnalysisResult is triggered automatically
    getTweetAnalysisResult: 'https://gettweetanalysisresult-yrgh4m2pzq-ts.a.run.app',
    
  },
  DEBOUNCE_DELAY: 100,
  MAX_RETRIES: 3,
  COMMENTS_LIMIT: 30  // comment fetch limit
};

/**
 * Initialize the extension
 */
async function initializeExtension() {
  console.log('🎯 Tweet Credibility UI - New Design initialized');
  
  // Check if we're on Twitter/X
  if (!isTwitterPage()) {
    console.log('Not on Twitter/X page, skipping initialization');
    return;
  }
  
  // Suppress third-party accessibility warnings (Twitter/X site issues)
  const originalWarn = console.warn;
  console.warn = function(...args) {
    const message = args.join(' ');
    if (message.includes('aria-hidden') && message.includes('assistive technology')) {
      // Ignore Twitter/X aria-hidden warnings
      return;
    }
    originalWarn.apply(console, args);
  };
  
  // Load saved vote states
  await loadVoteStatesFromStorage();
  console.log('Loaded vote states from storage:', tweetVoteStates.size, 'tweets');
  
  // Wait for Twitter to load
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', setupTweetObserver);
  } else {
    setupTweetObserver();
  }
}

/**
 * Check if current page is Twitter/X
 */
function isTwitterPage() {
  const hostname = window.location.hostname;
  return hostname.includes('twitter.com') || hostname.includes('x.com');
}

/**
 * Setup observer for tweet changes
 */
function setupTweetObserver() {
  // Create MutationObserver to watch DOM
  let observer = null;

  function startObserver() {
    // Ensure previous observer is cleared
    if (observer) {
      observer.disconnect();
    }
    
    // Create new observer
    observer = new MutationObserver((mutations) => {
      // Check for tweet ID change
      checkTweetIdChange();
      
      // Check if mutations include article insertion
      const hasArticleChanges = mutations.some(mutation => {
        return mutation.type === 'childList' && 
               Array.from(mutation.addedNodes).some(node => 
                 node.nodeName === 'ARTICLE' || 
                 (node.querySelector && node.querySelector('article'))
               );
      });
      
      // Only check if article is changed and plugin UI not shown
      if (hasArticleChanges && !document.querySelector('.credibility-voting-container')) {
        debouncedCheckInterface();
      }
    });

    // Start observing DOM changes
    observer.observe(document.body, {
      childList: true,
      subtree: true
    });
  }
  
  startObserver();
}

// Legacy function - now handled by checkAndInsertInterface
function addVotingInterface() {
  // This function is now replaced by checkAndInsertInterface
  // which provides better URL checking and state management
  checkAndInsertInterface();
}

/**
 * Create voting interface for a tweet
 */
function createVotingInterface(tweet) {
  const tweetId = extractTweetId(tweet);
  if (!tweetId) {
    console.log('❌ cannot create voting UI：tweet ID not found');
    return;
  }
  
  console.log('🎯 Creating voting UI:', tweetId);
  
  // Create main container
  const container = document.createElement('div');
  container.className = 'credibility-voting-container';
  container.setAttribute('data-tweet-id', tweetId);

  // Reset and log page view for this tweet
  ActionLogger.reset();
  ActionLogger.log('page_view', `tweet:${tweetId}`);
  
  // Create description text
  const descriptionText = document.createElement('div');
  descriptionText.className = 'credibility-description';
  descriptionText.textContent = 'You can help assess this tweet\'s credibility! Please vote below on whether it seems true, fake, or neutral.';
  container.appendChild(descriptionText);
  
  // Add a separate note line for voting behavior (inside the same box)
  const noteBreak = document.createElement('br');
  descriptionText.appendChild(noteBreak);
  const noteText = document.createElement('div');
  noteText.className = 'credibility-note';
  noteText.textContent = 'To prevent bias, once you open "Credibility of This Tweet", you won\'t be able to vote on this tweet.';
  descriptionText.appendChild(noteText);
  
  if (false) {
    const voteOnceHint = document.createElement('div');
  voteOnceHint.className = 'vote-once-warning';
  voteOnceHint.innerHTML = '<span class="vote-once-icon">⭐️</span>You can vote only once. Please choose carefully.';
  container.appendChild(voteOnceHint);
  }
  
  // Create buttons row container
  const buttonsRow = document.createElement('div');
  buttonsRow.className = 'voting-buttons-row';
  
  // Get current vote state for this tweet
  const voteState = getVoteState(tweetId);
  
  // Create voting buttons based on current state
  const fakeBtn = createVoteButton('Fake', 'fake', () => handleVote(tweetId, 1, container), voteState);
  const trueBtn = createVoteButton('True', 'true', () => handleVote(tweetId, 2, container), voteState);
  const neutralBtn = createVoteButton('Neutral', 'neutral', () => handleVote(tweetId, 0, container), voteState);
  const finalResultBtn = createVoteButton('Credibility of This Tweet', 'final-result', () => handleFinalResultDirect(tweetId, container), voteState);
  
  // Add buttons to buttons row
  buttonsRow.appendChild(fakeBtn);
  buttonsRow.appendChild(trueBtn);
  buttonsRow.appendChild(neutralBtn);
  
  // Add buttons row to main container
  container.appendChild(buttonsRow);
  // Add a dedicated row for the Credibility button below the three votes
  const finalRow = document.createElement('div');
  finalRow.className = 'final-result-row';
  finalRow.appendChild(finalResultBtn);
  container.appendChild(finalRow);
  // Match the note color to the Final Result button background color
  try {
    const noteEl = container.querySelector('.credibility-note');
    const btn = container.querySelector('.credibility-btn.final-result');
    if (noteEl && btn) {
      const styles = window.getComputedStyle(btn);
      const bg = styles.backgroundColor;
      const isTransparent = !bg || bg === 'rgba(0, 0, 0, 0)' || bg === 'transparent';
      let chosen = bg;
      if (isTransparent) {
        const border = styles.borderTopColor;
        const borderOk = border && border !== 'rgba(0, 0, 0, 0)' && border !== 'transparent';
        chosen = borderOk ? border : '#f59e0b';
      }
      noteEl.style.color = chosen;
    }
  } catch (_) { /* ignore */ }
  
  // Update button states based on vote state
  updateButtonStates(container, voteState);
  
  // Insert after the tweet content
  const tweetContent = tweet.querySelector('[data-testid="tweetText"]');
  if (tweetContent) {
    const actionBar = tweet.querySelector('[role="group"]');
    if (actionBar) {
      actionBar.parentNode.insertBefore(container, actionBar.nextSibling);
    } else {
      tweet.appendChild(container);
    }
  }
  
  // Load existing vote data
  loadVoteData(tweetId, container);


const s = getVoteState(tweetId);
if (s.state === VOTE_STATES.VIEWED_RESULT || s.state === VOTE_STATES.VIEWED_WITHOUT_VOTE) {
  // Try cached first (instant), else fetch current result from API
  loadResultCache(tweetId).then(async (cached) => {
    if (cached) {
      await showResultInExpandedArea(cached, container);
    } else {
      try {
        const r = await getTweetAnalysisResultFromAPI(tweetId);
        await showResultInExpandedArea(r, container);
        saveResultCache(tweetId, r);
      } catch (e) {
        // optional: show a compact “open result” hint instead of error
      }
    }
  });
}

}




/**
 * Create a vote button
 */
function createVoteButton(text, className, onClick, voteState = VOTE_STATES.NONE) {
  const button = document.createElement('button');
  button.className = `credibility-btn ${className}`;
  button.textContent = text;
  
  // Use addEventListener instead of onclick to avoid CSP violations
  button.addEventListener('click', (e) => {
    console.log('🔘 Button is clicked:', { text, className, tweetId: e.target.closest('[data-tweet-id]')?.getAttribute('data-tweet-id') });
    onClick(e);
  });
  
  // Vote count badges removed as requested

  // Log hover for interaction scoring
  button.addEventListener('mouseenter', () => {
    ActionLogger.log('button_hover', text);
  });

  return button;
}

/**
 * Handle vote submission
 */
async function handleVote(tweetId, voteValue, container) {
  console.log('🎯 Votes are being processed:', { tweetId, voteValue });
  const ok = await showVoteConfirmModal();
  if (!ok) return;
  
  if (isAnalyzing) {
    console.log('⚠️ During analysis, skip voting');
    return;
  }
  
  // Check if user can vote (not already voted or viewed result)
  const currentState = getVoteState(tweetId);
  console.log('📊 Current vote state:', currentState);
  
  if (currentState.state !== VOTE_STATES.NONE) {
    if (currentState.state === VOTE_STATES.VOTED) {
      console.log('❌ User has voted');
      showVoteFeedback(container.querySelector('.credibility-btn'), 'You have already voted!', true);
    } else if (currentState.state === VOTE_STATES.VIEWED_RESULT || currentState.state === VOTE_STATES.VIEWED_WITHOUT_VOTE) {
      console.log('❌ User has viewed result');
      showVoteFeedback(container.querySelector('.credibility-btn'), 'You have already viewed results and cannot vote again!', true);
    }
    return;
  }
  
  try {
    // Select the correct button explicitly: order is [Fake, True, Neutral]
    const voteButtons = container.querySelectorAll('.voting-buttons-row .credibility-btn:not(.final-result)');
    const idxByVote = { 1: 0, 2: 1, 0: 2 };
    const button = voteButtons[idxByVote[voteValue]];
    if (!button) return;
    
    // Set loading state
    button.classList.add('loading');
    button.disabled = true;
    
    // Get current username (placeholder)
    const username = await getCurrentUsername();
    
    // Prepare vote data
    const voteData = {
      tweet_id: tweetId,
      user_name: username,
      user_vote: voteValue,
      has_expanded: !!(container.parentNode && container.parentNode.querySelector('.result-expanded-area')),
      user_action: (() => {
        const label = ({ 1: 'fake', 2: 'non_fake', 0: 'neutral' })[voteValue] || 'neutral';
        ActionLogger.log('vote_submit', label);
        return ActionLogger.toString();
      })()
    };
    
    // Call real voteTweet API
    console.log('🔄 Sending vote request to:', CONFIG.API_ENDPOINTS.voteTweet);
    console.log('📤 Vote payload:', voteData);
    
    const response = await fetch(CONFIG.API_ENDPOINTS.voteTweet, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(voteData)
    });

    console.log('📥 API response status:', response.status, response.statusText);

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${response.statusText}`);
    }

    const result = await response.json();
    console.log('📥 API response body:', result);
    
    if (!result.success) {
      throw new Error(result.error || 'Vote failed');
    }

    console.log('Vote Successfully:', result);
    
    // 添加投票成功视觉反馈
    button.classList.add('vote-success');
    
    // Update vote state to VOTED
    setVoteState(tweetId, VOTE_STATES.VOTED, voteValue);
    
    // Update UI states
    updateButtonStates(container, getVoteState(tweetId));
    
    // Vote count updates removed as requested
    
    // Show success feedback
      showVoteFeedback(button, 'Vote successful! You can now view the Credibility', false);
    
    // remove temporary success style after 2 seconds
    setTimeout(() => {
      button.classList.remove('vote-success');
    }, 2000);
    
  } catch (error) {
    console.error('Vote submission failed:', error);
      showVoteFeedback(container.querySelector('.credibility-btn'), 'Vote failed, please try again', true);
  } finally {
    // Remove loading state
    const buttons = container.querySelectorAll('.credibility-btn');
    buttons.forEach(btn => {
      btn.classList.remove('loading');
    });
  }
}

/**
 * Handle Credibility analysis
 */

// TODO: fetch final result directly from database
/* Legacy: superseded by handleFinalResultDirect
async function handleFinalResult(tweetId, container) {
  if (isAnalyzing) return;
  
  // Allow re-opening results even after viewed; only block repeat voting elsewhere
  const currentState = getVoteState(tweetId);
  
  try {
    isAnalyzing = true;
    const button = container.querySelector('.credibility-btn.final-result');
    
    // Set loading state with spinner
    button.classList.add('loading');
    button.disabled = true;
    button.innerHTML = '<span class="btn-loading-spinner" aria-hidden="true"></span><span class="btn-loading-text">Loading...</span>';
    
    console.log('🔄 Start fetching Credibility...');
    
    // Step 1: fetch comment data (optional, fusion model does not rely on comment count)
    console.log('💬 Get comments...');
    let commentsData = null;
    
    try {
      commentsData = await getTweetCommentsFromAPI(tweetId);
      console.log(`✅ Successfully fetch ${commentsData.comments.length} comments`);
    } catch (error) {
      console.warn('⚠️ Failed to fetch comments, but fusion model can operate on votes only:', error.message);
      // continue with analysis, fusion model supports vote-only mode
    }
    
    // Step 2: try to obtain cached analysis result
    console.log('🔍 Attempting to fetch existing analysis result...');
    let finalResult;
    try {
      finalResult = await getTweetAnalysisResultFromAPI(tweetId);
      console.log('✅ Found existing analysis result');
    } catch (error) {
      if (error.message.includes('analysis result not found')) {
        console.log('📊 No existing analysis result, initiating polling process...');
        
        // if user has not voted or has voted but no analysis result, trigger analysis process
        if (currentState.state === VOTE_STATES.NONE || currentState.state === VOTE_STATES.VOTED) {
          const username = await getCurrentUsername();
          const tweetContent = getTweetContent(tweetId);
          
          // Do not trigger analysis manually; simply poll getTweetAnalysisResult
          console.log('📊 Analysis result not found, starting polling...');
          const pollStart = Date.now();
          const pollTimeoutMs = 20000; // wait up to 20 seconds
          const pollIntervalMs = 3000;
          while (Date.now() - pollStart < pollTimeoutMs) {
            try {
              finalResult = await getTweetAnalysisResultFromAPI(tweetId);
              console.log('✅ Fetched analysis result successfully');
              break;
            } catch (retryError) {
              if (retryError.message.includes('analysis result not found')) {
                console.log('⏳ Fusion model still running, waiting to retry...');
                await new Promise(resolve => setTimeout(resolve, pollIntervalMs));
              } else {
                throw retryError;
              }
            }
          }
        } else {
          // this should not happen now, because we have handled VOTED state
          throw new Error('Unexpected state: User has viewed results but analysis is missing.');
        }
      } else {
        throw error;
      }
    }
    
     // Idempotent: only transition from NONE→VOTED/VIEWED or VOTED→VIEWED.
     // If already viewed, don’t change state.
     if (currentState.state === VOTE_STATES.NONE) {
      // user skipped voting and is viewing now
          setVoteState(tweetId, VOTE_STATES.VIEWED_WITHOUT_VOTE, null);
      } else if (currentState.state === VOTE_STATES.VOTED) {
          setVoteState(tweetId, VOTE_STATES.VIEWED_RESULT, currentState.userVote);
      }
     
     // Update UI states
     updateButtonStates(container, getVoteState(tweetId));
     
     // Show result in expanded area below Credibility button
     showResultInExpandedArea(finalResult, container);

     saveResultCache(tweetId, finalResult);
    
  } catch (error) {
    console.error('Credibility analysis failed:', error);
    // Show error in expanded area instead of modal
    showErrorInExpandedArea(error.message, container);
  } finally {
    isAnalyzing = false;
    const button = container.querySelector('.credibility-btn.final-result');
    if (button) {
      button.classList.remove('loading');
      button.textContent = 'Credibility of This Tweet'; // Restore button text
    }
  }
}
*/

/**
 * Show result in expanded area below Credibility button
 */
// Direct analysis fetch using getTweetAnalysisResult only (no comments)
async function handleFinalResultDirect(tweetId, container) {
  if (isAnalyzing) return;

  const loadStart = Date.now();
  const currentState = getVoteState(tweetId);
  try {
    isAnalyzing = true;
    const button = container.querySelector('.credibility-btn.final-result');

    if (button) {
      button.classList.add('loading');
      button.disabled = true;
      button.innerHTML = '<span class="btn-loading-spinner" aria-hidden="true"></span><span class="btn-loading-text">Loading...</span>';
    }

    const prefetchedVoteCountsPromise = tweetId
      ? fetchVoteCountsFromFirestore(tweetId).catch(() => null)
      : null;
    const prefetchedCommentCountsPromise = tweetId
      ? fetchCommentStanceFromFirestore(tweetId).catch(() => null)
      : null;

    let finalResult;
    try {
      finalResult = await getTweetAnalysisResultFromAPI(tweetId);
    } catch (error) {
      const msg = (error && error.message) || '';
      if (msg.includes('not ready') || msg.includes('pending') || msg.includes('404')) {
        const pollStart = Date.now();
        const pollTimeoutMs = 20000;
        const pollIntervalMs = 3000;
        while (!finalResult && (Date.now() - pollStart) < pollTimeoutMs) {
          await new Promise(r => setTimeout(r, pollIntervalMs));
          try {
            finalResult = await getTweetAnalysisResultFromAPI(tweetId);
          } catch (retryErr) {
            const m = (retryErr && retryErr.message) || '';
            if (!(m.includes('not ready') || m.includes('pending') || m.includes('404'))) {
              throw retryErr;
            }
          }
        }
      } else {
        throw error;
      }
    }

    if (!finalResult) {
      throw new Error('Analysis not ready yet. Please try again.');
    }

    // Try to enrich with controversy fields directly from Firestore if missing
    if (!finalResult.controversy_summary) {
      try {
        const extra = await fetchControversyFromFirestore(tweetId);
        if (extra && (extra.controversy_summary || extra.controversy_level || extra.controversy_risk)) {
          Object.assign(finalResult, extra);
        }
      } catch (_) { /* ignore */ }
    }

    if (currentState.state === VOTE_STATES.NONE) {
      setVoteState(tweetId, VOTE_STATES.VIEWED_WITHOUT_VOTE, null);
    } else if (currentState.state === VOTE_STATES.VOTED) {
      setVoteState(tweetId, VOTE_STATES.VIEWED_RESULT, currentState.userVote);
    }

    updateButtonStates(container, getVoteState(tweetId));
    const remaining = MIN_FINAL_RESULT_LOADING_MS - (Date.now() - loadStart);
    if (remaining > 0) {
      await new Promise(resolve => setTimeout(resolve, remaining));
    }
    await showResultInExpandedArea(finalResult, container, {
      prefetchedVoteCountsPromise,
      prefetchedCommentCountsPromise,
    });
    saveResultCache(tweetId, finalResult);

  } catch (error) {
    console.error('Credibility analysis failed:', error);
    showErrorInExpandedArea((error && error.message) || String(error), container);
  } finally {
    isAnalyzing = false;
    const button = container.querySelector('.credibility-btn.final-result');
    if (button) {
      button.classList.remove('loading');
      button.disabled = false;
      button.textContent = 'Credibility of This Tweet';
    }
  }
}

async function showResultInExpandedArea(finalResult, container, options = {}) {
  const {
    prefetchedVoteCountsPromise = null,
    prefetchedCommentCountsPromise = null,
  } = options;
  // Remove the existing result area that belongs to THIS tweet (panel is a sibling)
  const tweetId = container.getAttribute('data-tweet-id');
  const existingResultArea =
    container.parentNode?.querySelector(`.result-expanded-area[data-tweet-id="${tweetId}"]`)
    || (container.nextSibling && container.nextSibling.classList?.contains('result-expanded-area') ? container.nextSibling : null);
  if (existingResultArea) existingResultArea.remove();
  
  // Create expanded result area
  const resultArea = document.createElement('div');
  resultArea.className = 'result-expanded-area';
  if (tweetId) resultArea.setAttribute('data-tweet-id', tweetId);
  
  // Extract data from API response
  const finalScore = finalResult.final_result || finalResult.final_result_num || 'N/A';
  // Prefer backend tweet_analysis.summary, fallback to legacy interpretation.description
  
  // Create score section (left side)
  const scoreSection = document.createElement('div');
  scoreSection.className = 'score-section';
  
  const scoreDisplay = document.createElement('div');
  scoreDisplay.className = 'score-display';
  scoreDisplay.innerHTML = `
    <div class="score-number">${finalScore}</div>
    <div class="score-label">Credibility</div>
  `;
  
  scoreSection.appendChild(scoreDisplay);
  
  const scoreNote = document.createElement('div');
  scoreNote.className = 'score-note';
  scoreNote.textContent = 'This credibility score is calculated from both votes and comment-based analysis.';
  scoreSection.appendChild(scoreNote);
  
  // Create summary section (right side)
  const summarySection = document.createElement('div');
  summarySection.className = 'summary-section';
  
  const summaryContent = document.createElement('div');
  summaryContent.className = 'summary-content';
  const statusHeading = document.createElement('div');
  statusHeading.className = 'summary-status';
  summaryContent.appendChild(statusHeading);
  
const baseSummary = finalResult.summary || finalResult.interpretation?.description || 'No summary available.';
let controversy = finalResult.controversy_summary || 'No controversy summary available.';
// Remove a specific sentence from the controversy text if present
try {
  const phraseToRemove = 'Viewpoints are diverse but not strongly opposed, discussions are scattered, there are many factions but lack intense confrontation. The overall result is relatively reliable.';
  if (typeof controversy === 'string') {
    controversy = controversy.replace(phraseToRemove, '').trim();
  }
} catch (_) { /* ignore */ }
  // Remove controversy paragraph from UI entirely
  controversy = '';
  
  const voteChartData = prepareVoteChartData(finalResult);
  const commentChartData = prepareCommentChartData(finalResult);
  const needsVoteFallback = !voteChartData.source || voteChartData.stats.total === 0;
  const needsCommentFallback = !commentChartData.source || commentChartData.stats.total === 0;
  let voteChartStatsToRender = voteChartData.stats;
  let commentChartStatsToRender = commentChartData.stats;
  let usedPrefetchedVoteCounts = false;
  let usedPrefetchedCommentCounts = false;
  if (needsVoteFallback && prefetchedVoteCountsPromise) {
    try {
      const prefetchedVoteCounts = await prefetchedVoteCountsPromise;
      if (prefetchedVoteCounts) {
        const fallback = convertVoteCountsToStats(prefetchedVoteCounts);
        voteChartStatsToRender = fallback.stats;
        voteChartData.stats = fallback.stats;
        voteChartData.normalized = fallback.normalized;
        usedPrefetchedVoteCounts = true;
        try {
          console.log('[Credibility UI] vote counts populated from prefetched fallback', { tweetId, counts: prefetchedVoteCounts });
        } catch (_) {}
      }
    } catch (_) { /* ignore */ }
  }
  if (needsCommentFallback && prefetchedCommentCountsPromise) {
    try {
      const prefetchedCommentCounts = await prefetchedCommentCountsPromise;
      if (prefetchedCommentCounts) {
        const fallback = convertCommentCountsToStats(prefetchedCommentCounts);
        commentChartStatsToRender = fallback.stats;
        commentChartData.stats = fallback.stats;
        commentChartData.normalized = fallback.normalized;
        usedPrefetchedCommentCounts = true;
        try {
          console.log('[Credibility UI] comment stance populated from prefetched fallback', { tweetId, counts: prefetchedCommentCounts });
        } catch (_) {}
      }
    } catch (_) { /* ignore */ }
  }
  try {
    console.log(`[Credibility UI] API payload vote_counts: ${voteChartData.source ? 'yes' : 'no'}, comment_stance_distribution: ${commentChartData.source ? 'yes' : 'no'}`, {
      tweetId,
      vote_counts: voteChartData.source,
      comment_stance_distribution: commentChartData.source
    });
  } catch (_) { /* ignore */ }
  try {
    console.log('[Credibility UI] vote counts from result', {
      tweetId,
      voteCountsSource: voteChartData.source
    });
  } catch (_) { /* ignore */ }
  try {
    console.log('[Credibility UI] comment stance from result', {
      tweetId,
      commentDistSource: commentChartData.source
    });
  } catch (_) { /* ignore */ }
  
  // --- determine numeric score and visual bucket ---
  const n = normalizeScoreToNumber(finalScore);
  let bucket = 'neutral';
  if (typeof n === 'number' && !Number.isNaN(n)) {
    if (n < 40) bucket = 'fake';
    else if (n > 70) bucket = 'true';
  }

  // --- fetch color from corresponding button or fallback ---
  const color = getButtonBackgroundColor(container, bucket) || fallbackColorForBucket(bucket);

  // --- apply color to score number ---
  let statusMessage = 'Not sure whether this tweet is true';
  switch (bucket) {
    case 'fake':
      statusMessage = 'Warning: this tweet is possibly fake';
      break;
    case 'true':
      statusMessage = 'This tweet is possibly true';
      break;
    case 'neutral':
    default:
      statusMessage = 'Not sure whether this tweet is true';
      break;
  }

  try {
    const scoreNum = scoreDisplay.querySelector('.score-number');
    const scoreLbl = scoreDisplay.querySelector('.score-label');
    const purple = '#7C3AED';
    if (scoreNum) {
      scoreNum.style.color = purple;
      scoreNum.style.webkitTextFillColor = purple;
      scoreNum.style.background = 'none';
      scoreNum.style.backgroundImage = 'none';
      scoreNum.style.textShadow = 'none';
      scoreNum.style.filter = 'none';
    }
    if (scoreLbl) {
      scoreLbl.style.color = purple;
    }
  } catch (_) { /* ignore */ }

  statusHeading.className = `summary-status status-banner ${bucket}`;
  statusHeading.textContent = statusMessage;
  if (color) statusHeading.style.color = color;

  if (color) {
    summarySection.style.borderLeft = `3px solid ${color}`;
    summarySection.style.paddingLeft = '24px';
  }

  const explanationPanel = document.createElement('div');
  explanationPanel.className = 'explanation-panel';
  let explanationHtml = `<p>${baseSummary}</p>`;
  if (controversy && controversy !== 'No controversy summary available.') {
    explanationHtml += `<p style="margin-top: 8px;">${controversy}</p>`;
  }
  explanationPanel.innerHTML = explanationHtml;
  summaryContent.appendChild(explanationPanel);

  const chartsWrapper = document.createElement('div');
  chartsWrapper.className = 'channel-charts';
  const voteChartOptions = {
    emptyMessage: 'No votes recorded yet',
  };
  const commentChartOptions = {
    emptyMessage: 'No analyzed comments',
  };
  const voteChartEl = buildChannelChartElement('Vote Results', voteChartStatsToRender, voteChartOptions);
  const commentChartEl = buildChannelChartElement('Comment Analysis', commentChartStatsToRender, commentChartOptions);
  chartsWrapper.appendChild(voteChartEl);
  chartsWrapper.appendChild(commentChartEl);
  summaryContent.appendChild(chartsWrapper);

  const readinessTasks = [];

  if (tweetId) {
    if (needsVoteFallback && !usedPrefetchedVoteCounts) {
      const voteFallbackTask = fetchVoteCountsFromFirestore(tweetId)
        .then((fallbackCounts) => {
          if (fallbackCounts) {
            const fallback = convertVoteCountsToStats(fallbackCounts);
            updateChannelChartElement(voteChartEl, fallback.stats, voteChartOptions);
            try {
              console.log('[Credibility UI] vote counts fallback from Firestore', { tweetId, counts: fallbackCounts });
            } catch (_) {}
          }
        })
        .catch((err) => {
          try { console.warn('vote counts fallback error:', err?.message || err); } catch (_) {}
        });
      readinessTasks.push(voteFallbackTask);
    }
    if (needsCommentFallback && !usedPrefetchedCommentCounts) {
      const commentFallbackTask = fetchCommentStanceFromFirestore(tweetId)
        .then((fallbackCounts) => {
          if (fallbackCounts) {
            const fallback = convertCommentCountsToStats(fallbackCounts);
            updateChannelChartElement(commentChartEl, fallback.stats, commentChartOptions);
            try {
              console.log('[Credibility UI] comment stance fallback from Firestore', { tweetId, counts: fallbackCounts });
            } catch (_) {}
          }
        })
        .catch((err) => {
          try { console.warn('comment stance fallback error:', err?.message || err); } catch (_) {}
        });
      readinessTasks.push(commentFallbackTask);
    }
    if (prefetchedCommentCountsPromise && !needsCommentFallback) {
      const commentPrefetchRefreshTask = prefetchedCommentCountsPromise
        .then((freshCounts) => {
          if (!freshCounts) return;
          const fresh = convertCommentCountsToStats(freshCounts);
          const current = commentChartData?.normalized;
          const changed = !current
            || fresh.normalized.supports_truth !== current.supports_truth
            || fresh.normalized.supports_fake !== current.supports_fake
            || fresh.normalized.unclear !== current.unclear
            || fresh.normalized.total !== current.total;
          if (changed) {
            updateChannelChartElement(commentChartEl, fresh.stats, commentChartOptions);
            try {
              console.log('[Credibility UI] comment stance refreshed from prefetched data', { tweetId, counts: freshCounts });
            } catch (_) {}
          }
        })
        .catch((err) => {
          try { console.warn('comment stance prefetched refresh error:', err?.message || err); } catch (_) {}
        });
      readinessTasks.push(commentPrefetchRefreshTask);
    } else if (!prefetchedCommentCountsPromise) {
      // Fallback path when no prefetched promise was provided; retain legacy refresh behavior
      const commentRefreshTask = fetchCommentStanceFromFirestore(tweetId)
        .then((freshCounts) => {
          if (!freshCounts) return;
          const fresh = convertCommentCountsToStats(freshCounts);
          const current = commentChartData?.normalized;
          const changed = !current
            || fresh.normalized.supports_truth !== current.supports_truth
            || fresh.normalized.supports_fake !== current.supports_fake
            || fresh.normalized.unclear !== current.unclear
            || fresh.normalized.total !== current.total;
          if (changed) {
            updateChannelChartElement(commentChartEl, fresh.stats, commentChartOptions);
            try {
              console.log('[Credibility UI] comment stance refreshed from Firestore', { tweetId, counts: freshCounts });
            } catch (_) {}
          }
        })
        .catch((err) => {
          try { console.warn('comment stance refresh error:', err?.message || err); } catch (_) {}
        });
      readinessTasks.push(commentRefreshTask);
    }
  }

  // If still no vote counts, fall back to local user vote to avoid empty chart
  try {
    if ((voteChartStatsToRender?.total ?? 0) === 0) {
      const vs = getVoteState(tweetId);
      if (
        vs &&
        (vs.state === VOTE_STATES.VOTED || vs.state === VOTE_STATES.VIEWED_RESULT) &&
        vs.userVote !== undefined && vs.userVote !== null
      ) {
        const normalizedLocal = {
          supports_truth: vs.userVote === 2 ? 1 : 0,
          supports_fake: vs.userVote === 1 ? 1 : 0,
          unclear: vs.userVote === 0 ? 1 : 0
        };
        voteChartStatsToRender = buildChartStatsFromNormalized(normalizedLocal);
        voteChartData.stats = voteChartStatsToRender;
        voteChartData.normalized = normalizedLocal;
      }
    }
  } catch (_) { /* ignore */ }
  
  summarySection.appendChild(summaryContent);
  
  // Add sections to result area
  resultArea.appendChild(scoreSection);
  resultArea.appendChild(summarySection);
  
  // Insert after the voting container
  container.parentNode.insertBefore(resultArea, container.nextSibling);

  if (readinessTasks.length > 0) {
    try {
      await Promise.allSettled(readinessTasks);
    } catch (_) {
      // ignore; readiness still considered complete for UI purposes
    }
  }
  return resultArea;
}

// Attempt to read controversy_* directly from Firestore when the API omits them
const FIRESTORE_PROJECT_ID = 'cs8project-8a3b4';
async function fetchControversyFromFirestore(tweetId) {
  const url = `https://firestore.googleapis.com/v1/projects/${FIRESTORE_PROJECT_ID}/databases/(default)/documents/tweet_analysis/${tweetId}`;
  try {
    const resp = await fetch(url, { method: 'GET' });
    if (!resp.ok) throw new Error(`Firestore HTTP ${resp.status}`);
    const doc = await resp.json();
    const f = doc.fields || {};
    const val = (x) => {
      if (!x || typeof x !== 'object') return undefined;
      if (x.stringValue !== undefined) return x.stringValue;
      if (x.integerValue !== undefined) return Number(x.integerValue);
      if (x.doubleValue !== undefined) return Number(x.doubleValue);
      if (x.booleanValue !== undefined) return !!x.booleanValue;
      return undefined;
    };
    const extra = {
      controversy_summary: val(f.controversy_summary) || '',
      controversy_risk: val(f.controversy_risk),
      controversy_level: val(f.controversy_level),
      controversy_entropy_score: val(f.controversy_entropy_score),
      controversy_polarization_score: val(f.controversy_polarization_score)
    };
    return extra;
  } catch (e) {
    try { console.warn('firestore fallback failed:', e?.message || e); } catch {}
    return null;
  }
}

function extractFirestoreNumber(field) {
  if (!field || typeof field !== 'object') return 0;
  if (field.integerValue !== undefined) return Number(field.integerValue);
  if (field.doubleValue !== undefined) return Number(field.doubleValue);
  if (field.stringValue !== undefined) {
    const n = Number(field.stringValue);
    return Number.isFinite(n) ? n : 0;
  }
  return 0;
}

async function fetchVoteCountsFromFirestore(tweetId) {
  if (!tweetId) return null;
  const url = `https://firestore.googleapis.com/v1/projects/${FIRESTORE_PROJECT_ID}/databases/(default)/documents/tweets/${tweetId}`;
  try {
    const resp = await fetch(url, { method: 'GET' });
    if (!resp.ok) {
      if (resp.status !== 404) console.warn('vote_counts firestore fetch failed:', resp.status);
      return null;
    }
    const doc = await resp.json();
    const fields = doc?.fields?.vote_counts?.mapValue?.fields;
    if (!fields) return null;
    return {
      fake: extractFirestoreNumber(fields.fake),
      non_fake: extractFirestoreNumber(fields.non_fake),
      neutral: extractFirestoreNumber(fields.neutral),
      total: extractFirestoreNumber(fields.total)
    };
  } catch (error) {
    try { console.warn('vote_counts firestore fetch error:', error?.message || error); } catch (_) {}
    return null;
  }
}

async function fetchCommentStanceFromFirestore(tweetId) {
  if (!tweetId) return null;
  const url = `https://firestore.googleapis.com/v1/projects/${FIRESTORE_PROJECT_ID}/databases/(default)/documents/conversations/${tweetId}`;
  try {
    const resp = await fetch(url, { method: 'GET' });
    if (!resp.ok) {
      if (resp.status !== 404) console.warn('comment stance firestore fetch failed:', resp.status);
      return null;
    }
    const doc = await resp.json();
    const fields = doc?.fields?.stance_distribution?.mapValue?.fields;
    if (!fields) return null;
    return {
      supports_truth: extractFirestoreNumber(fields.supports_truth),
      supports_fake: extractFirestoreNumber(fields.supports_fake),
      unclear: extractFirestoreNumber(fields.unclear),
      total: extractFirestoreNumber(fields.total)
    };
  } catch (error) {
    try { console.warn('comment stance firestore fetch error:', error?.message || error); } catch (_) {}
    return null;
  }
}

/**
 * Show error in expanded area
 */
function showErrorInExpandedArea(errorMessage, container) {
  // Remove the existing result area for THIS tweet (panel is a sibling)
  const tweetId = container.getAttribute('data-tweet-id');
  const existingResultArea =
    container.parentNode?.querySelector(`.result-expanded-area[data-tweet-id="${tweetId}"]`)
    || (container.nextSibling && container.nextSibling.classList?.contains('result-expanded-area') ? container.nextSibling : null);
  if (existingResultArea) existingResultArea.remove();
  
  // Create error area
  const errorArea = document.createElement('div');
  errorArea.className = 'result-expanded-area error';
  if (tweetId) errorArea.setAttribute('data-tweet-id', tweetId);
  
  
  errorArea.innerHTML = `
    <div class="error-content">
      <div class="error-icon">⚠️</div>
      <div class="error-message">Failed to get analysis result: ${errorMessage}</div>
    </div>
  `;
  
  // Insert after the voting container
  container.parentNode.insertBefore(errorArea, container.nextSibling);
}

/**
 * Update vote buttons after successful vote
 */
function updateVoteButtons(container, selectedVote) {
  const buttons = container.querySelectorAll('.voting-buttons-row .credibility-btn:not(.final-result)');
  const idxByVote = { 1: 0, 2: 1, 0: 2 };
  const selectedIdx = (selectedVote in idxByVote) ? idxByVote[selectedVote] : -1;
  buttons.forEach((button, index) => {
    if (index === selectedIdx) {
      button.classList.add('selected');
    } else {
      button.classList.remove('selected');
    }
  });
}

// Vote counts functionality removed as requested

// Vote count badges functionality removed as requested

/**
 * Show vote feedback
 */
function showVoteFeedback(button, message, isError = false) {
  const feedback = document.createElement('div');
  feedback.style.cssText = `
    position: fixed;
    top: 0;
    left: 50%;
    transform: translate(-50%, 0);
    background: ${isError ? '#ff4757' : '#2ed573'};
    color: white;
    padding: 16px 24px;
    border-radius: 0 0 12px 12px;
    font-weight: 700;
    z-index: 10000;
    box-shadow: 0 6px 18px rgba(0, 0, 0, 0.25);
    animation: slideDown 0.3s ease-out;
    text-align: center;
    min-width: 280px;
  `;
  feedback.textContent = message;
  
  document.body.appendChild(feedback);
  
  setTimeout(() => {
    feedback.style.animation = 'slideUp 0.3s ease-in';
    setTimeout(() => feedback.remove(), 300);
  }, 7500);
}

let activeVoteConfirm = null;
function showVoteConfirmModal() {
  if (activeVoteConfirm && typeof activeVoteConfirm.cleanup === 'function') {
    activeVoteConfirm.cleanup(false);
  }
  return new Promise((resolve) => {
    const modal = document.createElement('div');
    modal.className = 'vote-confirm-modal';
    modal.innerHTML = `
      <div class="vote-confirm-content">
        <div class="vote-confirm-message">
          This vote cannot be changed after submission. Please confirm your choice.
        </div>
        <div class="vote-confirm-actions">
          <button class="vote-confirm-btn vote-confirm-cancel" type="button">Cancel</button>
          <button class="vote-confirm-btn vote-confirm-ok" type="button">Submit vote</button>
        </div>
      </div>
    `;
    document.body.appendChild(modal);
    
    const cancelBtn = modal.querySelector('.vote-confirm-cancel');
    const okBtn = modal.querySelector('.vote-confirm-ok');
    let resolved = false;
    
    const cleanup = (value) => {
      if (resolved) return;
      resolved = true;
      document.removeEventListener('keydown', handleKey);
      if (modal.isConnected) {
        modal.remove();
      }
      activeVoteConfirm = null;
      resolve(value);
    };
    
    const handleKey = (event) => {
      if (event.key === 'Escape') {
        cleanup(false);
      } else if (event.key === 'Enter') {
        cleanup(true);
      }
    };
    
    document.addEventListener('keydown', handleKey);
    cancelBtn.addEventListener('click', () => cleanup(false));
    okBtn.addEventListener('click', () => cleanup(true));
    modal.addEventListener('click', (event) => {
      if (event.target === modal) {
        cleanup(false);
      }
    });
    
    requestAnimationFrame(() => okBtn.focus());
    activeVoteConfirm = { modal, cleanup };
  });
}

/**
 * Show loading modal
 */
function showLoadingModal() {
  const modal = document.createElement('div');
  modal.className = 'result-modal';
  modal.innerHTML = `
    <div class="result-modal-content">
      <div class="loading-container">
        <div class="loading-spinner"></div>
        <div class="loading-text">Analyzing Tweet Credibility</div>
        <div class="loading-subtext">Running fusion model analysis...</div>
      </div>
    </div>
  `;
  
  document.body.appendChild(modal);
  return modal;
}

/**
 * Show comprehensive result modal with analysis and comments
 */
function showComprehensiveResultModal(analysisResult, commentsData) {
  const modal = document.createElement('div');
  modal.className = 'result-modal';
  
  // Handle real API response format
  const finalScore = analysisResult.final_result || analysisResult.final_result_num || 'N/A';
  const voteScore = analysisResult.analysis_result?.vote_score;
  const commentScore = analysisResult.analysis_result?.comment_score;
  const fusionLambda = analysisResult.analysis_result?.fusion_lambda;
  const dataQuality = analysisResult.data_summary?.overall_quality || 0;
  
  // Generate interpretation based on final score
  const finalScoreNum = typeof finalScore === 'number' ? finalScore : 
                       (typeof finalScore === 'string' && finalScore.includes('%')) ? 
                       parseInt(finalScore.replace('%', '')) : null;
  
  let interpretation = 'Analysis completed';
  let confidenceLevel = 'medium';
  
  if (finalScoreNum !== null) {
    if (finalScoreNum >= 70) {
      interpretation = 'This tweet appears to be TRUE with high confidence';
      confidenceLevel = 'high';
    } else if (finalScoreNum <= 30) {
      interpretation = 'This tweet appears to be FAKE with high confidence';
      confidenceLevel = 'high';
    } else {
      interpretation = 'This tweet appears to be NEUTRAL with moderate confidence';
      confidenceLevel = 'medium';
    }
  }
  
  // Build comments section
  let commentsSection = '';
  if (commentsData && commentsData.comments && commentsData.comments.length > 0) {
    const comments = commentsData.comments.slice(0, 3); // Show top 3 comments
    commentsSection = `
      <div class="comments-section">
        <h3>📝 Related Comments (${commentsData.comments.length})</h3>
        <div class="comments-list">
          ${comments.map(comment => `
            <div class="comment-item">
              <div class="comment-author">@${comment.author?.username || 'unknown'}</div>
              <div class="comment-content">${comment.content?.substring(0, 120)}${comment.content?.length > 120 ? '...' : ''}</div>
              <div class="comment-meta">
                <span class="comment-time">${new Date(comment.created_at).toLocaleString()}</span>
                ${comment.analysis ? `<span class="analysis-badge">Analyzed</span>` : ''}
              </div>
            </div>
          `).join('')}
          ${commentsData.comments.length > 3 ? `<div class="more-comments">${commentsData.comments.length - 3} more comment(s)...</div>` : ''}
        </div>
      </div>
    `;
  } else {
    commentsSection = `
      <div class="comments-section">
        <h3>📝 相关评论</h3>
        <div class="no-comments">No comment data available</div>
      </div>
    `;
  }
  
  modal.innerHTML = `
    <div class="result-modal-content comprehensive">
      <div class="result-modal-header">
        <h2 class="result-modal-title">Fusion Model Analysis</h2>
        <button class="close-button" id="close-modal-btn">×</button>
      </div>
      
      <div class="result-score-display">
        <div class="final-score">${finalScore}</div>
        <div class="interpretation">${interpretation}</div>
        <div class="confidence-level ${confidenceLevel}">${confidenceLevel.toUpperCase()}</div>
      </div>
      
      <div class="channel-breakdown">
        <div class="channel-item">
          <div class="channel-label">Vote Channel</div>
          <div class="channel-score">${formatChannelScore(voteScore)}</div>
        </div>
        <div class="channel-item">
          <div class="channel-label">Comment Channel</div>
          <div class="channel-score">${formatChannelScore(commentScore)}</div>
        </div>
      </div>
      
      ${commentsSection}
      
      <div style="text-align: center; margin-top: 20px;">
        <div style="font-size: 14px; color: #888;">
          Fusion Weight: ${formatPercentage(fusionLambda)} • 
          Data Quality: ${formatPercentage(dataQuality)}
        </div>
      </div>
    </div>
  `;
  
  // Add click outside to close
  modal.onclick = (e) => {
    if (e.target === modal) {
      modal.remove();
    }
  };
  
  document.body.appendChild(modal);
}

/**
 * Show result modal (legacy function for backward compatibility)
 */
function showResultModal(result) {
  const modal = document.createElement('div');
  modal.className = 'result-modal';
  
  // Handle real API response format
  const finalScore = result.final_result || result.final_result_num || 'N/A';
  const voteScore = result.analysis_result?.vote_score;
  const commentScore = result.analysis_result?.comment_score;
  const fusionLambda = result.analysis_result?.fusion_lambda;
  const dataQuality = result.data_summary?.overall_quality || 0;
  
  // Generate interpretation based on final score
  const finalScoreNum = typeof finalScore === 'number' ? finalScore : 
                       (typeof finalScore === 'string' && finalScore.includes('%')) ? 
                       parseInt(finalScore.replace('%', '')) : null;
  
  let interpretation = 'Analysis completed';
  let confidenceLevel = 'medium';
  
  if (finalScoreNum !== null) {
    if (finalScoreNum >= 70) {
      interpretation = 'This tweet appears to be TRUE with high confidence';
      confidenceLevel = 'high';
    } else if (finalScoreNum <= 30) {
      interpretation = 'This tweet appears to be FAKE with high confidence';
      confidenceLevel = 'high';
    } else {
      interpretation = 'This tweet appears to be NEUTRAL with moderate confidence';
      confidenceLevel = 'medium';
    }
  }
  
  modal.innerHTML = `
    <div class="result-modal-content">
      <div class="result-modal-header">
        <h2 class="result-modal-title">Fusion Model Analysis</h2>
        <button class="close-button" id="close-modal-btn">×</button>
      </div>
      
      <div class="result-score-display">
        <div class="final-score">${finalScore}</div>
        <div class="interpretation">${interpretation}</div>
        <div class="confidence-level ${confidenceLevel}">${confidenceLevel.toUpperCase()}</div>
      </div>
      
      <div class="channel-breakdown">
        <div class="channel-item">
          <div class="channel-label">Vote Channel</div>
          <div class="channel-score">${formatChannelScore(voteScore)}</div>
        </div>
        <div class="channel-item">
          <div class="channel-label">Comment Channel</div>
          <div class="channel-score">${formatChannelScore(commentScore)}</div>
        </div>
      </div>
      
      <div style="text-align: center; margin-top: 20px;">
        <div style="font-size: 14px; color: #888;">
          Fusion Weight: ${formatPercentage(fusionLambda)} • 
          Data Quality: ${formatPercentage(dataQuality)}
        </div>
      </div>
    </div>
  `;
  
  // Add click outside to close
  modal.onclick = (e) => {
    if (e.target === modal) {
      modal.remove();
    }
  };
  
  document.body.appendChild(modal);
}

/**
 * Show error modal
 */
function showErrorModal(message) {
  const modal = document.createElement('div');
  modal.className = 'result-modal';
  modal.innerHTML = `
    <div class="result-modal-content">
      <div class="result-modal-header">
        <h2 class="result-modal-title">Error</h2>
        <button class="close-button" id="close-modal-btn">×</button>
      </div>
      
      <div class="error-container">
        <div class="error-icon">⚠️</div>
        <div class="error-text">Analysis Failed</div>
        <div class="error-subtext">${message}</div>
      </div>
    </div>
  `;
  
  modal.onclick = (e) => {
    if (e.target === modal) {
      modal.remove();
    }
  };
  
  document.body.appendChild(modal);
}

/**
 * Load existing vote data
 */
async function loadVoteData(tweetId, container) {
  try {
    const username = await getCurrentUsername();
    const response = await fetch(CONFIG.API_ENDPOINTS.getTweetContent, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        tweet_id: tweetId,
        user_name: username,
        tweet_content: getTweetContent(tweetId)
      })
    });
    
    if (response.ok) {
      const data = await response.json();
      
      // Vote count badges removed as requested
      
      // Highlight user's vote if exists (including Neutral = 0)
      if (data.user_vote !== undefined && data.user_vote !== null) {
        updateVoteButtons(container, Number(data.user_vote));
      }
    }
  } catch (error) {
    console.error('Failed to load vote data:', error);
  }
}

// Vote state management functions

/**
 * Get vote state for a tweet
 */
function getVoteState(tweetId) {
  const state = tweetVoteStates.get(tweetId);
  if (state) {
    return state;
  }
  // Return default state object if no state exists
  return {
    state: VOTE_STATES.NONE,
    userVote: null,
    timestamp: new Date().toISOString()
  };
}

/**
 * Set vote state for a tweet
 */
function setVoteState(tweetId, state, userVote = null) {
  tweetVoteStates.set(tweetId, {
    state: state,
    userVote: userVote,
    timestamp: new Date().toISOString()
  });
  
  // Save to local storage
  saveVoteStatesToStorage();
}

/**
 * Update button states based on vote state
 */
function updateButtonStates(container, voteState) {
  const voteButtons = container.querySelectorAll('.credibility-btn:not(.final-result)');
  const finalResultBtn = container.querySelector('.credibility-btn.final-result');
  
  switch (voteState.state) {
    case VOTE_STATES.NONE:
      // 初始状态：投票按钮和Credibility按钮都可用
      voteButtons.forEach(btn => {
        btn.disabled = false;
        btn.style.opacity = '1';
        btn.classList.remove('selected');
      });
      finalResultBtn.disabled = false;
      finalResultBtn.style.opacity = '1';
      finalResultBtn.title = 'Credibility analysis of this tweet';
      break;
      
    case VOTE_STATES.VOTED:
      // 已投票状态：禁用所有投票按钮，启用Credibility按钮
      voteButtons.forEach(btn => {
        btn.disabled = true;
        btn.style.opacity = '0.5';
        btn.classList.remove('selected');
      });
      // 高亮用户已选择的投票
      {
        const idxByVote = { 1: 0, 2: 1, 0: 2 };
        if (voteState.userVote !== undefined && voteState.userVote !== null) {
          const selectedBtn = voteButtons[idxByVote[voteState.userVote]];
          if (selectedBtn) {
            selectedBtn.classList.add('selected');
            selectedBtn.style.opacity = '1';
          }
        }
      }
      finalResultBtn.disabled = false;
      finalResultBtn.style.opacity = '1';
      finalResultBtn.title = 'Credibility analysis of this tweet';
      break;
      
    case VOTE_STATES.VIEWED_RESULT:
      // viewed result state: all buttons disabled, show final state
      voteButtons.forEach(btn => {
        btn.disabled = true;
        btn.style.opacity = '0.3';
        btn.classList.remove('selected');
      });
      {
        const idxByVote = { 1: 0, 2: 1, 0: 2 };
        if (voteState.userVote !== undefined && voteState.userVote !== null) {
          const selectedBtn = voteButtons[idxByVote[voteState.userVote]];
          if (selectedBtn) {
            selectedBtn.classList.add('selected');
            selectedBtn.style.opacity = '0.7';
          }
        }
      }
      finalResultBtn.disabled = false;               // allow reopening result
      finalResultBtn.style.opacity = '1';
      finalResultBtn.title = 'Re-open the analysis result';
      break;
      
    case VOTE_STATES.VIEWED_WITHOUT_VOTE:
      // viewed result state without vote: vote buttons disabled, Credibility button enabled
      voteButtons.forEach(btn => {
        btn.disabled = true;
        btn.style.opacity = '0.3';
        btn.classList.remove('selected');
      });
      finalResultBtn.disabled = false;               // allow reopening result
      finalResultBtn.style.opacity = '1';
      finalResultBtn.title = 'Re-open the analysis result';
      break;
  }

  // Keep note color exactly in sync with the Final Result button background color
  try {
    const noteEl = container.querySelector('.credibility-note');
    const btn = finalResultBtn;
    if (noteEl && btn) {
      const styles = window.getComputedStyle(btn);
      const bg = styles.backgroundColor;
      const isTransparent = !bg || bg === 'rgba(0, 0, 0, 0)' || bg === 'transparent';
      let chosen = bg;
      if (isTransparent) {
        const border = styles.borderTopColor;
        const borderOk = border && border !== 'rgba(0, 0, 0, 0)' && border !== 'transparent';
        chosen = borderOk ? border : '#f59e0b';
      }
      noteEl.style.color = chosen;
    }
  } catch (_) { /* ignore */ }
}





// near other storage helpers
async function saveResultCache(tweetId, result) {
  try { chrome?.storage?.local?.set?.({ [`result_${tweetId}`]: result }); } catch {}
  try { localStorage.setItem(`result_${tweetId}`, JSON.stringify(result)); } catch {}
}
async function loadResultCache(tweetId) {
  return new Promise((resolve) => {
    try {
      chrome?.storage?.local?.get?.([`result_${tweetId}`], (r) => resolve(r?.[`result_${tweetId}`]));
    } catch { /* fall through */ }
    try {
      const raw = localStorage.getItem(`result_${tweetId}`);
      resolve(raw ? JSON.parse(raw) : null);
    } catch { resolve(null); }
  });
}




/**
 * Save vote states to local storage
 */
function saveVoteStatesToStorage() {
  const statesObj = {};
  tweetVoteStates.forEach((state, tweetId) => {
    statesObj[tweetId] = state;
  });

  // In the Twitter SPA, the content script may be torn down during navigation, causing chrome.storage to throw “Extension context invalidated”.
  // Add resilience: prefer chrome.storage; fall back to localStorage if it fails so vote completion doesn't error.
  try {
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local && typeof chrome.storage.local.set === 'function') {
      chrome.storage.local.set({ tweetVoteStates: statesObj }, () => {
        // same resilience for callback, avoid error in callback affecting main flow
        try {
          console.log('Vote states saved to storage');
        } catch (_) {}
      });
      return;
    }
  } catch (err) {
    // continue by trying localStorage
    try { console.warn('chrome.storage unavailable, fallback to localStorage:', err?.message || err); } catch (_) {}
  }

  try {
    localStorage.setItem('tweetVoteStates', JSON.stringify(statesObj));
  } catch (err) {
    try { console.warn('localStorage save failed:', err?.message || err); } catch (_) {}
  }
}

/**
 * Load vote states from local storage
 */
async function loadVoteStatesFromStorage() {
  // Attempt chrome.storage first; fall back to localStorage on failure
  return new Promise((resolve) => {
    let resolved = false;
    try {
      if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local && typeof chrome.storage.local.get === 'function') {
        chrome.storage.local.get(['tweetVoteStates'], (result) => {
          try {
            if (result && result.tweetVoteStates) {
              Object.entries(result.tweetVoteStates).forEach(([tweetId, state]) => {
                tweetVoteStates.set(tweetId, state);
              });
            }
          } catch (_) {}
          resolved = true; resolve();
        });
        return;
      }
    } catch (err) {
      try { console.warn('chrome.storage get failed, fallback to localStorage:', err?.message || err); } catch (_) {}
    }

    // fallback
    try {
      const raw = localStorage.getItem('tweetVoteStates');
      if (raw) {
        const obj = JSON.parse(raw);
        Object.entries(obj).forEach(([tweetId, state]) => {
          tweetVoteStates.set(tweetId, state);
        });
      }
    } catch (err) {
      try { console.warn('localStorage load failed:', err?.message || err); } catch (_) {}
    }
    if (!resolved) resolve();
  });
}

// Utility functions

/**
 * Simulate API call with delay
 */
function simulateApiCall(delay = 1000) {
  return new Promise(resolve => setTimeout(resolve, delay));
}

// Vote count simulation functionality removed as requested

function normalizeScoreToNumber(score) {
  if (score === null || score === undefined) return null;
  if (typeof score === 'number' && !Number.isNaN(score)) {
    return Math.max(0, Math.min(100, score));
  }
  if (typeof score === 'string') {
    const match = score.match(/-?\d+(\.\d+)?/);
    if (match) {
      const value = parseFloat(match[0]);
      if (!Number.isNaN(value)) {
        return Math.max(0, Math.min(100, value));
      }
    }
  }
  return null;
}

function getButtonBackgroundColor(container, bucket) {
  try {
    const selectorMap = {
      fake: '.credibility-btn.fake',
      true: '.credibility-btn.true',
      neutral: '.credibility-btn.neutral'
    };
    const selector = selectorMap[bucket] || selectorMap.neutral;
    const btn = container?.querySelector(selector);
    if (!btn) return null;

    const styles = window.getComputedStyle(btn);
    // Prefer the first color in background-image (for gradients)
    const bgImage = styles.backgroundImage;
    if (bgImage && bgImage !== 'none') {
      const colorMatch = bgImage.match(/rgba?\([^)]*\)/);
      if (colorMatch) return colorMatch[0];
    }

    if (styles.backgroundColor && styles.backgroundColor !== 'rgba(0, 0, 0, 0)') {
      return styles.backgroundColor;
    }

    if (styles.borderTopColor) return styles.borderTopColor;
  } catch (_) {
    // ignore and fall back
  }
  return null;
}

const PIE_COLORS = {
  supports_truth: '#4CAF50',
  supports_fake: '#F44336',
  unclear: '#9E9E9E'
};

function fallbackColorForBucket(bucket) {
  switch (bucket) {
    case 'fake':
      return PIE_COLORS.supports_fake;
    case 'true':
      return PIE_COLORS.supports_truth;
    case 'neutral':
    default:
      return PIE_COLORS.unclear;
  }
}

function safeNumber(input) {
  if (input === null || input === undefined) return 0;
  const num = Number(input);
  return Number.isFinite(num) ? num : 0;
}

function computeDistributionStats(entries) {
  const sanitized = entries.map((entry) => ({
    ...entry,
    count: Math.max(0, safeNumber(entry.count))
  }));
  const total = sanitized.reduce((sum, entry) => sum + entry.count, 0);
  let angleCursor = 0;
  const enriched = sanitized.map((entry, index) => {
    const ratio = total > 0 ? entry.count / total : 0;
    const startAngle = angleCursor;
    angleCursor += ratio * 360;
    const endAngle = index === sanitized.length - 1 ? 360 : angleCursor;
    const percent = total > 0 ? Math.round(ratio * 100) : 0;
    return { ...entry, ratio, percent, startAngle, endAngle };
  });
  const gradient = total > 0 && enriched.length > 0
    ? `conic-gradient(${enriched.map(entry => `${entry.color} ${entry.startAngle}deg ${entry.endAngle}deg`).join(', ')})`
    : 'conic-gradient(#e5e7eb 0deg 360deg)';
  const dominant = total > 0 && enriched.length > 0
    ? enriched.reduce((max, entry) => (entry.ratio > max.ratio ? entry : max), enriched[0])
    : null;
  return { entries: enriched, total, gradient, dominant };
}

function normalizeVoteCounts(raw) {
  if (!raw) {
    return { supports_truth: 0, supports_fake: 0, unclear: 0, total: 0 };
  }
  const supportsFake = safeNumber(raw.fake ?? raw.supports_fake);
  const supportsTruth = safeNumber(
    raw.non_fake ??
    raw.supports_truth ??
    raw.true
  );
  let unclear = safeNumber(
    raw.neutral ??
    raw.unclear ??
    raw.unsure ??
    raw.not_sure
  );
  const totalField = safeNumber(raw.total);
  if (totalField > 0 && supportsTruth + supportsFake + unclear < totalField) {
    unclear = Math.max(unclear, totalField - supportsTruth - supportsFake);
  }
  return {
    supports_truth: supportsTruth,
    supports_fake: supportsFake,
    unclear,
    total: supportsTruth + supportsFake + unclear
  };
}

function normalizeCommentStance(raw) {
  if (!raw) {
    return { supports_truth: 0, supports_fake: 0, unclear: 0, total: 0 };
  }
  const supportsTruth = safeNumber(
    raw.supports_truth ??
    raw.supportsTrue ??
    raw.true
  );
  const supportsFake = safeNumber(
    raw.supports_fake ??
    raw.supportsFake ??
    raw.fake
  );
  let unclear = safeNumber(
    raw.unclear ??
    raw.neutral ??
    raw.undetermined ??
    raw.unsure
  );
  const totalField = safeNumber(raw.total);
  if (totalField > 0 && supportsTruth + supportsFake + unclear < totalField) {
    unclear = Math.max(unclear, totalField - supportsTruth - supportsFake);
  }
  return {
    supports_truth: supportsTruth,
    supports_fake: supportsFake,
    unclear,
    total: supportsTruth + supportsFake + unclear
  };
}

function buildChartStatsFromNormalized(counts) {
  return computeDistributionStats([
    { key: 'supports_truth', label: 'Supports Truth', color: PIE_COLORS.supports_truth, count: counts.supports_truth },
    { key: 'supports_fake', label: 'Supports Fake', color: PIE_COLORS.supports_fake, count: counts.supports_fake },
    { key: 'unclear', label: 'Unclear', color: PIE_COLORS.unclear, count: counts.unclear }
  ]);
}

function prepareVoteChartData(finalResult) {
  const source = finalResult?.vote_counts
    || finalResult?.analysis_result?.vote_counts
    || finalResult?.result?.vote_counts
    || null;
  const normalized = normalizeVoteCounts(source);
  return {
    source,
    stats: buildChartStatsFromNormalized(normalized),
    normalized
  };
}

function prepareCommentChartData(finalResult) {
  const source = finalResult?.comment_stance_distribution
    || finalResult?.analysis_result?.comment_stance_distribution
    || finalResult?.result?.comment_stance_distribution
    || null;
  const normalized = normalizeCommentStance(source);
  return {
    source,
    stats: buildChartStatsFromNormalized(normalized),
    normalized
  };
}

function buildChannelChartElement(title, chartStats, options = {}) {
  const chart = document.createElement('div');
  chart.className = 'channel-chart';

  const barChart = document.createElement('div');
  barChart.className = 'bar-chart';
  chart.appendChild(barChart);

  // const label = document.createElement('div');
  // label.className = 'chart-label';
  // label.textContent = title;
  // chart.appendChild(label);

  const legend = document.createElement('div');
  legend.className = 'chart-legend';
  chart.appendChild(legend);

  const label = document.createElement('div');
  label.className = 'chart-label';
  label.textContent = title;
  chart.appendChild(label);

  updateChannelChartElement(chart, chartStats, options);
  return chart;
}

function updateChannelChartElement(chart, chartStats, options = {}) {
  const barChart = chart.querySelector('.bar-chart');
  const legend = chart.querySelector('.chart-legend');
  if (!barChart || !legend) return;

  // Clear existing bars
  barChart.innerHTML = '';

  if (Array.isArray(chartStats?.entries) && chartStats.entries.length > 0 && chartStats.total > 0) {
    // Create bar chart with multiple bars
    const maxCount = Math.max(...chartStats.entries.map(entry => entry.count));
    
    chartStats.entries.forEach(entry => {
      const barWrapper = document.createElement('div');
      barWrapper.className = 'bar-wrapper';

      const bar = document.createElement('div');
      bar.className = 'bar';
      bar.style.backgroundColor = entry.color;
      const heightPercent = maxCount > 0 ? (entry.count / maxCount) * 100 : 0;
      bar.style.height = `${heightPercent}%`;
      bar.title = `${entry.label}: ${entry.count} (${entry.percent}%)`;

      const barLabel = document.createElement('div');
      barLabel.className = 'bar-label';
      barLabel.textContent = `${entry.percent}%`;

      const categoryLabel = document.createElement('div');
      categoryLabel.className = 'bar-category';
      // Shorten labels for better display
      let shortLabel = entry.label;
      if (shortLabel === 'Supports Truth') shortLabel = 'Truth';
      else if (shortLabel === 'Supports Fake') shortLabel = 'Fake';
      else if (shortLabel === 'Unclear') shortLabel = 'Unclear';
      categoryLabel.textContent = shortLabel;

      barWrapper.appendChild(bar);
      barWrapper.appendChild(barLabel);
      barWrapper.appendChild(categoryLabel);
      barChart.appendChild(barWrapper);
    });
  } else {
    const emptyMessage = document.createElement('div');
    emptyMessage.className = 'bar-chart-empty';
    emptyMessage.textContent = options.emptyMessage || 'No data available';
    barChart.appendChild(emptyMessage);
  }

  legend.innerHTML = '';
  // Legend removed - only show total if needed
  if (options.totalLabel) {
    const footnote = document.createElement('div');
    footnote.className = 'legend-footnote';
    const totalValue = chartStats?.total ?? 0;
    footnote.textContent = `${options.totalLabel}: ${totalValue}`;
    legend.appendChild(footnote);
    legend.style.display = 'block';
  } else {
    legend.style.display = 'none';
  }

  chart.appendChild(legend);
}

function convertVoteCountsToStats(rawCounts) {
  const normalized = normalizeVoteCounts(rawCounts);
  return {
    normalized,
    stats: buildChartStatsFromNormalized(normalized)
  };
}

function convertCommentCountsToStats(rawCounts) {
  const normalized = normalizeCommentStance(rawCounts);
  return {
    normalized,
    stats: buildChartStatsFromNormalized(normalized)
  };
}

/**
 * Generate mock analysis result
 */
function generateMockAnalysisResult() {
  const results = [
    {
      final_result: '0.73',
      interpretation: {
        description: 'This tweet has medium credibility and needs further verification.',
        confidence: 'High',
        level: 'medium'
      },
      analysis_result: {
        vote_score: 0.65,
        comment_score: 0.81,
        fusion_lambda: 0.72
      },
      data_summary: {
        overall_quality: 0.85
      }
    },
    {
      final_result: '0.45',
      interpretation: {
        description: 'This tweet has relatively low credibility; treat it with caution.',
        confidence: 'Medium',
        level: 'low'
      },
      analysis_result: {
        vote_score: 0.35,
        comment_score: 0.55,
        fusion_lambda: 0.68
      },
      data_summary: {
        overall_quality: 0.72
      }
    },
    {
      final_result: '0.89',
      interpretation: {
        description: 'This tweet shows high credibility and appears to be reliable.',
        confidence: 'High',
        level: 'high'
      },
      analysis_result: {
        vote_score: 0.85,
        comment_score: 0.93,
        fusion_lambda: 0.78
      },
      data_summary: {
        overall_quality: 0.91
      }
    }
  ];
  
  return results[Math.floor(Math.random() * results.length)];
}

/**
 * Extract tweet ID from tweet element
 */
function extractTweetId(tweet) {
  const links = tweet.querySelectorAll('a[href*="/status/"]');
  console.log('🔍 Searching for tweet ID, number of links found:', links.length);
  
  for (const link of links) {
    const match = link.href.match(/\/status\/(\d+)/);
    if (match) {
      console.log('✅ Found tweet ID:', match[1]);
      return match[1];
    }
  }
  
  console.log('❌ Tweet ID not found');
  return null;
}

/**
 * Get current username
 */
async function getCurrentUsername() {
  // Try to get from profile link
  const profileLink = document.querySelector('a[data-testid="AppTabBar_Profile_Link"]');
  if (profileLink) {
    const href = profileLink.getAttribute('href');
    return href.substring(1);
  }
  
  // Fallback: return demo user
  return 'demo_user';
}

/**
 * Get tweet content
 */
function getTweetContent(tweetId) {
  const tweet = document.querySelector(`[data-tweet-id="${tweetId}"]`)?.closest('article');
  if (tweet) {
    const tweetText = tweet.querySelector('[data-testid="tweetText"]');
    return tweetText ? tweetText.textContent : '';
  }
  return '';
}

/**
 * Get confidence class for styling
 */
function getConfidenceClass(level) {
  switch (level) {
    case 'very_high':
    case 'high':
      return 'high';
    case 'medium':
      return 'medium';
    case 'low':
    case 'very_low':
      return 'low';
    default:
      return 'medium';
  }
}

/**
 * Format channel score
 */
function formatChannelScore(score) {
  if (typeof score !== 'number') return 'N/A';
  return `${Math.round((score + 1) * 50)}%`;
}

/**
 * Format percentage
 */
function formatPercentage(value) {
  if (typeof value !== 'number') return 'N/A';
  return `${Math.round(value * 100)}%`;
}

/**
 * Debounce function
 */
function debounce(func, wait) {
  let timeout;
  return function executedFunction(...args) {
    const later = () => {
      clearTimeout(timeout);
      func(...args);
    };
    clearTimeout(timeout);
    timeout = setTimeout(later, wait);
  };
}

// Add CSS animations
const style = document.createElement('style');
style.textContent = `
  @keyframes slideInRight {
    from { transform: translateX(100%); opacity: 0; }
    to { transform: translateX(0); opacity: 1; }
  }
  
  @keyframes slideOutRight {
    from { transform: translateX(0); opacity: 1; }
    to { transform: translateX(100%); opacity: 0; }
  }
`;
// Additional layout and sizing for the Credibility button row
style.textContent += `
  .credibility-voting-container .voting-buttons-row {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
  }
  .credibility-voting-container .final-result-row {
    margin-top: 10px;
  }
  .credibility-voting-container .credibility-btn.final-result {
    width: 100%;
    padding: 12px 16px;
    font-size: 16px;
    font-weight: 600;
  }
`;
// Subtext styling for the note line
style.textContent += `
  .credibility-voting-container .credibility-note {
    margin-top: 4px;
    color: #6b7280;
    font-size: 13px;
  }
  /* Always-purple score number and label */
  .credibility-voting-container .score-section .score-number,
  .credibility-voting-container .score-section .score-label {
    color: #7C3AED !important;
  }
`;
document.head.appendChild(style);

// ========================================
// new: API call functionality
// ========================================

// Removed: submitCommentFromFrontend/batchSyncComments helpers (no backend endpoint)

/**
 * Fetch tweet analysis result
 * @param {string} tweetId - tweet identifier
 * @returns {Promise<Object>} analysis payload
 */
async function getTweetAnalysisResultFromAPI(tweetId) {
  try {
    console.log(`🔄 get tweet ${tweetId} analysis result`);
    
    const response = await fetch(CONFIG.API_ENDPOINTS.getTweetAnalysisResult, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        tweet_id: tweetId
      })
    });

    if (!response.ok) {
      if (response.status === 404) {
        throw new Error('no analysis result found (404)');
      }
      throw new Error(`HTTP ${response.status}: ${response.statusText}`);
    }

    const result = await response.json();
    
    if (!result.success) {
      throw new Error(result.error || 'fail to get analysis result');
    }

    console.log(`✅ successfully fetch analysis result:`, result);
    return result;
    
  } catch (error) {
    console.error('❌ calling API failed:', error);
    throw error;
  }
}

/**
 * Trigger backend to fetch comments from Twitter (deprecated)
 * Note: backend no longer exposes a direct fetch API; this function preserves interface compatibility
 * @param {string} tweetId - tweet identifier
 * @param {Object} options - optional parameters
 * @returns {Promise<Object>} fetch result summary
 */
async function fetchCommentsFromTwitter(tweetId, options = {}) {
  // Deprecated: comments fetching disabled in new UI
  return {
    success: true,
    message: 'deprecated: comments fetching disabled',
    comments_found: 0,
    comments_stored: 0,
    users_stored: 0
  };
  const { 
    maxComments = CONFIG.COMMENTS_LIMIT,
    storeUsers = true
  } = options;
  
  try {
    console.log('🔄 Note: backend has no direct fetch API; fusion model supports vote-only mode');

    // Manual fetch endpoint removed; return guidance instead (fusion can operate without comment data)
    const result = {
      success: true,
      message: 'Backend no longer exposes a direct Twitter fetch API; fusion model works with votes only.',
      comments_found: 0,
      comments_stored: 0,
      users_stored: 0
    };

    console.log('ℹ️ Fusion model supports vote-only mode; comment fetch is optional.');
    
    return result;
    
  } catch (error) {
    console.error('❌ Failed to fetch comments from Twitter:', error);
    throw error;
  }
}

/**
 * Fetch tweet comments (legacy getComments API)
 * @param {string} tweetId - tweet identifier (conversation_id)
 * @param {Object} options - optional parameters
 * @returns {Promise<Object>} comment payload
 */
async function getTweetCommentsFromAPI(tweetId, options = {}) {
  // Deprecated: getComments API is no longer used
  return {
    tweet_id: tweetId,
    comments: [],
    total_count: 0,
    stats: { total_comments: 0, analyzed_comments: 0, pending_comments: 0 }
  };
  const { 
    limit = CONFIG.COMMENTS_LIMIT,
    offset = 0,
    includeAnalysis = true,
    includeAuthors = true
  } = options;
  
  try {
    console.log(`🔄 Fetching comments for tweet ${tweetId} via API...`);
    
    // build query parameters
    const queryParams = new URLSearchParams({
      conversation_id: tweetId,
      limit: limit.toString(),
      offset: offset.toString(),
      include_analysis: includeAnalysis.toString(),
      include_authors: includeAuthors.toString(),
      order_by: 'created_at',
      order: 'desc'
    });
    
    const response = await fetch(`${CONFIG.API_ENDPOINTS.getComments}?${queryParams}`, {
      method: 'GET',
      headers: {
        'Content-Type': 'application/json',
      }
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${response.statusText}`);
    }

    const result = await response.json();
    
    if (!result.success) {
      throw new Error(result.error || 'Failed to fetch comments');
    }

    console.log(`✅ Retrieved ${result.comments?.length || 0} comments`);
    
    // adapt return format
    return {
      tweet_id: tweetId,
      comments: result.comments || [],
      total_count: result.total_count || 0,
      stats: {
        total_comments: result.total_count || 0,
        analyzed_comments: result.comments?.filter(c => c.analysis).length || 0,
        pending_comments: result.comments?.filter(c => !c.analysis).length || 0
      }
    };
    
  } catch (error) {
    console.error('❌ getComments API call failed:', error);
    throw error;
  }
}


// Reload interface only when tweet ID changes
function checkTweetIdChange() {
  const currentUrl = window.location.href;
  const urlPattern = /^https?:\/\/(twitter|x)\.com\/[^\/]+\/status\/\d+/;

  if (urlPattern.test(currentUrl)) {
    const tweetId = getPageTweetId();
    if (!document.body.dataset.currentTweetId || document.body.dataset.currentTweetId !== tweetId) {
      // Remove any previous UIs (if navigating between tweets)
      document.querySelectorAll('.credibility-voting-container,.result-expanded-area').forEach(n => n.remove());

      debouncedCheckInterface();
      document.body.dataset.currentTweetId = tweetId;
    }
  }
}


// Debounce function is already defined above, no need to redefine

// Debounced checkAndInsertInterface
const debouncedCheckInterface = debounce(checkAndInsertInterface, 300);

// Check and insert interface function
async function checkAndInsertInterface() {
  if (document.querySelector('.credibility-voting-container')) return;

  const urlPattern = /^https?:\/\/(twitter|x)\.com\/[^\/]+\/status\/\d+/;
  if (!urlPattern.test(window.location.href)) return;

  const pageId = getPageTweetId();
  if (!pageId) return;

  const tweets = document.querySelectorAll('article[data-testid="tweet"]');
  for (const tweet of tweets) {
    const id = extractTweetId(tweet);
    if (id !== pageId) continue;                // ⟵ critical line: ignore replies/comments
    if (tweet.querySelector('.credibility-voting-container')) continue;

    createVotingInterface(tweet);
    break; // we found the permalink article; stop scanning
  }
}


// Watch for URL change
let lastUrl = location.href;
new MutationObserver(() => {
  const url = location.href;
  if (url !== lastUrl) {
    lastUrl = url;
    // On URL change, check if interface needs to reload
    checkTweetIdChange();
  }
}).observe(document, {subtree: true, childList: true});

// Initial check
checkAndInsertInterface();

// Initialize the extension
initializeExtension();
