/**
 * interactionScore.js
 * 
 * Intelligent interaction behavior scoring module:
 * - Calculate behavior intensity based on scroll depth and hover duration
 * - Capture “reasonable reading paths” via interaction sequence
 * - Adjust neutrality votes
 * - Return behavior score within [-0.2, 0.4]
 */

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

/* -------------------------------
 * Helper: extract scroll depth (px)
 * -------------------------------- */
function extractScrollDepth(detail = "") {
  const match = detail.match(/ScrollY:\s*(\d+(\.\d+)?)/i);
  return match ? parseFloat(match[1]) : 0;
}

/* -------------------------------
 * Helper: calculate hover duration (s)
 * detail may include timestamps or hover start/end events
 * Assume 1.5s per hover if no timestamps
 * -------------------------------- */
function calcHoverDuration(hoverActions = []) {
  if (hoverActions.length < 2) return hoverActions.length * 1.5;
  // If there are timestamps, use the difference between the first and last timestamp
  const timestamps = hoverActions.map(a => a.timestamp).sort((a, b) => a - b);
  const durationMs = timestamps[timestamps.length - 1] - timestamps[0];
  return durationMs > 0 ? durationMs / 1000 : hoverActions.length * 1.5;
}

/* -------------------------------
 * Level 1: behavior intensity scoring
 * - Scroll depth (maxScroll / 800)
 * - Hover time (+0.02 per second)
 * - No scroll but click → penalty
 * -------------------------------- */
function intensityScore(actions = []) {
  const scrollActions = actions.filter(a => a.type === "scroll");
  const hoverActions = actions.filter(a => a.type === "button_hover");
  const clickActions = actions.filter(a => a.type.includes("click"));

  const maxScroll = Math.max(...scrollActions.map(a => extractScrollDepth(a.detail)), 0);
  const totalHoverTime = calcHoverDuration(hoverActions);

  let score = 0.05; // Baseline presence score

  // Scroll intensity
  score += Math.min(0.2, maxScroll / 800);

  // Hover intensity
  score += Math.min(0.15, totalHoverTime * 0.02);

  // Penalty if clicking without scrolling
  if (scrollActions.length === 0 && clickActions.length > 0) score -= 0.15;

  return clamp(score, -0.2, 0.3);
}

/* -------------------------------
 * Level 2: behavior sequence patterns
 * Capture normal reading path: page_view → scroll → hover → vote_submit
 * Abnormal path: vote_submit → page_view
 * -------------------------------- */
const GOOD_SEQUENCE = ["page_view", "scroll", "hover", "vote_submit"];
const BAD_SEQUENCE = ["vote_submit", "page_view"];

function sequenceScore(actions = []) {
  const seq = actions.map(a => a.type);
  const seqStr = seq.join(">");

  if (GOOD_SEQUENCE.every(x => seqStr.includes(x))) return +0.15;
  if (BAD_SEQUENCE.every(x => seqStr.includes(x))) return -0.15;
  return 0;
}

/* -------------------------------
 * Level 3: neutral adjustment logic
 * -------------------------------- */
function hasReadBehavior(actions = []) {
  return actions.some(a => a.type === "scroll" || a.type === "button_hover");
}

function neutralAdjustment(score, actions, voteLabel) {
  if (voteLabel !== "neutral") return score;

  if (score > 0.1 && hasReadBehavior(actions)) {
    score *= 0.8; // slight decrease
  } else {
    score -= 0.1; // significant decrease without behavior
  }

  return score;
}

/* -------------------------------
 * 🧩 Comprehensive interface
 * -------------------------------- */
function computeInteractionScore(actions = [], voteLabel = "") {
  let score = intensityScore(actions);
  score += sequenceScore(actions);
  score = neutralAdjustment(score, actions, voteLabel);
  return clamp(score, -0.2, 0.4);
}

module.exports = {
  computeInteractionScore,
  intensityScore,
  sequenceScore,
  neutralAdjustment
};
