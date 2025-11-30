// functions/voteActionTrigger.js
const { onDocumentCreated } = require("firebase-functions/v2/firestore");
const { FieldValue } = require('firebase-admin/firestore');
const { computeActionScore } = require("../services/action_score/actionScore");

exports.onVoteCreate = onDocumentCreated("votes/{voteId}", async (event) => {
    try {
      const data = event.data.data();
      if (!data) return null;

      const { user_action } = data;
      if (!user_action) return null; // No action data, skip processing

      // Calculate score
      const actionScore = computeActionScore(user_action);

      // Only write once when created
      await event.data.ref.update({
        action_score: actionScore,
        created_at: FieldValue.serverTimestamp(),
      });

      console.log(
        `New vote ${event.params.voteId} set action_score=${actionScore}`
      );
      return null;
    } catch (err) {
      console.error("action_score calculation failed:", err);
      return null;
    }
  });
