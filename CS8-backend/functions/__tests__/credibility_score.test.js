const { buildQuantifyCredibility } = require('../services/ai/credibility_score');

describe('credibility_score.buildQuantifyCredibility', () => {
  function makeOpenAIMock(returnText) {
    return {
      chat: {
        completions: {
          create: jest.fn().mockResolvedValue({
            choices: [
              { message: { content: returnText } }
            ]
          })
        }
      }
    };
  }

  const sampleProfile = {
    identity_label: 'nutrition professor',
    verified: true,
    protected: false,
    created_at: '2015-03-20T12:00:00Z',
    public_metrics: {
      followers_count: 2000,
      following_count: 300,
      tweet_count: 1500,
      like_count: 5000,
      media_count: 120,
      listed_count: 10
    },
    description: 'Professor of Nutrition at XYZ University',
    location: 'Sydney, Australia'
  };

  test('returns parsed number with two decimals', async () => {
    const openai = makeOpenAIMock('0.664');
    const quantifyCredibility = buildQuantifyCredibility(openai);

    const score = await quantifyCredibility(sampleProfile);

    expect(score).toBe(0.66);
    expect(openai.chat.completions.create).toHaveBeenCalledTimes(1);
    const callArg = openai.chat.completions.create.mock.calls[0][0];
    expect(callArg).toMatchObject({ model: 'gpt-4o-mini', temperature: 0 });
    expect(Array.isArray(callArg.messages)).toBe(true);
    // Ensure profile JSON roughly appears in prompt
    expect(callArg.messages[0].content).toEqual(expect.stringContaining('Profile JSON:'));
  });

  test('throws when profile is missing or not an object', async () => {
    const openai = makeOpenAIMock('0.50');
    const quantifyCredibility = buildQuantifyCredibility(openai);

    await expect(quantifyCredibility()).rejects.toThrow('profile is required');
    await expect(quantifyCredibility('not-an-object')).rejects.toThrow('profile is required');
  });

  test('throws when model returns invalid or out-of-range value', async () => {
    const openaiInvalid = makeOpenAIMock('NaN');
    const quantify1 = buildQuantifyCredibility(openaiInvalid);
    await expect(quantify1(sampleProfile)).rejects.toThrow(/invalid credibility score/i);

    const openaiOutOfRange = makeOpenAIMock('-0.1');
    const quantify2 = buildQuantifyCredibility(openaiOutOfRange);
    await expect(quantify2(sampleProfile)).rejects.toThrow(/invalid credibility score/i);
  });
});

