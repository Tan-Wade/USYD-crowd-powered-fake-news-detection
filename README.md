<<<<<<< HEAD

# CS8-2025-S2

- Folder named "CS31-1-backend" is the backend code of the project.
- Folder named "Tweet Credibility Voting Tool" is the frontend code, as well as the web extension itself.

## How Frontend and Backend work together:
1.User clicks vote in the Chrome extension (frontend).

2.Extension calls the Firebase Function endpoint (backend), such as voteTweet and getTweetContent.

3.Backend logs the vote in Firestore and optionally calls OpenAI/Twitter APIs.

4.Response is sent back to extension: UI updates.


## How to test the function of this extension:
1.Open Twitter, pick any text-only tweet.

2.You should see Fake / True / Neutral buttons below.

3.Click to vote: The vote is logged in Firestore and the UI updates live.

4.Expanding the panel will show keywords & demographics from OpenAI analysis.


