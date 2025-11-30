const { computeTimeScore } = require("./timeWeight");
const { computeInteractionScore } = require("./interactionScore");

function parseUserAction(actionLog) {
  if (!actionLog || typeof actionLog !== "string") return [];
  return actionLog.split("\n").map(line => {
    const parts = line.trim().split("|").map(s => s.trim());
    return {
      type: parts[0] || "unknown",
      detail: parts[1] || "",
      timestamp: Date.parse(parts[2]) || null,
    };
  });
}

function computeActionScore(actionLog) {
  const actions = parseUserAction(actionLog);
  if (actions.length === 0) return 0.3;

  let score = 0.4; // Conservative initial value

  // Time-based weighting
  const pageView = actions.find(a => a.type === "page_view");
  const voteSubmit = actions.find(a => a.type === "vote_submit");
  if (pageView && voteSubmit && pageView.timestamp && voteSubmit.timestamp) {
    const stayTime = (voteSubmit.timestamp - pageView.timestamp) / 1000;
    score += computeTimeScore(
      stayTime,
      actions.some(a => ["scroll", "button_hover"].includes(a.type))
    );
  }

  // Interaction bonus
  score += computeInteractionScore(actions, voteSubmit?.detail || "");

  return Math.max(0, Math.min(1, score));
}

module.exports = { parseUserAction, computeActionScore };
