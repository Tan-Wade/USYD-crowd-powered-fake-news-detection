const cors = require('cors');


// Initialize CORS middleware with more detailed configuration
const corsMiddleware = cors({
  origin: function(origin, callback) {
    const allowedOrigins = ['https://x.com'];
    if (!origin || allowedOrigins.indexOf(origin) !== -1) {
      callback(null, true);
    } else {
      callback(new Error('CORS policy violation'));
    }
  },
  methods: ['GET', 'POST', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
  credentials: true,
  maxAge: 3600
});
// Helper function to handle CORS headers
function setCorsHeaders(res) {
  res.set('Access-Control-Allow-Origin', 'https://x.com');
  res.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.set('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.set('Access-Control-Allow-Credentials', 'true');
  res.set('Access-Control-Max-Age', '3600');
}

module.exports = { corsMiddleware, setCorsHeaders };