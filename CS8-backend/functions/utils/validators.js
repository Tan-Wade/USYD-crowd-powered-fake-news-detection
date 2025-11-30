// ========================================
// utils/validators.js - Data validation utilities
// ========================================

function validateComment(commentData) {
  const errors = [];
  
  if (!commentData.content && !commentData.text) {
    errors.push('comment content cannot be empty');
  }
  
  if (!commentData.conversation_id) {
    errors.push('conversation_id is required');
  }
  
  if (!commentData.author_id) {
    errors.push('author_id is required');
  }
  
  if (commentData.reply_level && (commentData.reply_level < 1 || commentData.reply_level > 10)) {
    errors.push('reply_level must be between 1 and 10');
  }
  
  return {
    isValid: errors.length === 0,
    errors
  };
}

function validateTweet(tweetData) {
  const errors = [];
  
  if (!tweetData.content && !tweetData.text) {
    errors.push('tweet content cannot be empty');
  }
  
  if (!tweetData.tweet_id && !tweetData.id) {
    errors.push('tweet_id is required');
  }
  
  return {
    isValid: errors.length === 0,
    errors
  };
}

exports.validateComment = validateComment;
exports.validateTweet = validateTweet;