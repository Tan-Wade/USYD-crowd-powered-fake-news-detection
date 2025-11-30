const { buildQuantifyIdentity } = require('../services/ai/identity_score');

describe('identity_score.buildQuantifyIdentity', () => {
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

  test('returns parsed number with two decimals', async () => {
    const openai = makeOpenAIMock('0.8734');
    const quantifyIdentity = buildQuantifyIdentity(openai);

    const score = await quantifyIdentity('nutrition professor', 'childhood obesity');

    expect(score).toBe(0.87);
    expect(openai.chat.completions.create).toHaveBeenCalledTimes(1);
    const callArg = openai.chat.completions.create.mock.calls[0][0];
    expect(callArg).toMatchObject({ model: 'gpt-4o-mini', temperature: 0 });
    expect(Array.isArray(callArg.messages)).toBe(true);
  });

  test('throws when label is missing or not a string', async () => {
    const openai = makeOpenAIMock('0.50');
    const quantifyIdentity = buildQuantifyIdentity(openai);

    await expect(quantifyIdentity()).rejects.toThrow('label is required');
    await expect(quantifyIdentity(123)).rejects.toThrow('label is required');
  });

  test('throws when model returns invalid number or out of range', async () => {
    const openaiInvalid = makeOpenAIMock('not-a-number');
    const quantify1 = buildQuantifyIdentity(openaiInvalid);
    await expect(quantify1('doctor', 'health')).rejects.toThrow(/invalid score/i);

    const openaiOutOfRange = makeOpenAIMock('1.5');
    const quantify2 = buildQuantifyIdentity(openaiOutOfRange);
    await expect(quantify2('engineer', 'ai')).rejects.toThrow(/invalid score/i);
  });
});

