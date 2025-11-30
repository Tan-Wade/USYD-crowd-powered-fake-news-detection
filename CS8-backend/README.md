# Twitter News Verification System

A Firebase-based system for verifying news content on Twitter, allowing users to vote on the authenticity of tweets and providing demographic analysis of voters.

## Features

- Tweet content retrieval and storage
- User voting system (fake, non-fake, neutral)
- Demographic analysis of voters using OpenAI
- Real-time vote counting and statistics
- User profile management

## Setup

1. Clone the repository
```bash
git clone [your-repository-url]
cd [repository-name]
```

2. Install dependencies
```bash
cd functions
npm install
```

3. Set up Firebase configuration
```bash
firebase login
firebase init
```

4. Configure environment variables
```bash
firebase functions:config:set openai.api_key="your-openai-api-key"
firebase functions:config:set twitter.api_key="your-twitter-api-key"
```

5. Deploy to Firebase
```bash
firebase deploy
```

## Environment Variables

The following environment variables need to be set(bearer token):

- `openai.api_key`: Your OpenAI API key
- `twitter.api_key`: Your Twitter API key

## API Endpoints

- `getTweetContent`: Retrieves tweet content and voting information
- `voteTweet`: Handles user votes on tweets
- `cleanDatabase`: Cleans the database
- `exportAllData`: Export the database

## Security

- CORS is configured to only allow requests from authorized domains
- API keys are stored securely in Firebase Functions config
- User authentication is handled through Firebase
