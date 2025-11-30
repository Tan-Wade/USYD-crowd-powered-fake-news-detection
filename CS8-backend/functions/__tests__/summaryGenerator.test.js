// __tests__/summaryGenerator.test.js - Summary Generator tests

const { SummaryGenerator } = require('../services/aggregation/summaryGenerator');

describe('SummaryGenerator', () => {
  let mockDb;
  let summaryGenerator;

  beforeEach(() => {
    // Mock Firestore
    mockDb = {
      collection: jest.fn().mockReturnThis(),
      doc: jest.fn().mockReturnThis(),
      get: jest.fn()
    };

    summaryGenerator = new SummaryGenerator(mockDb);
  });

  describe('calculateNeutralPercentage', () => {
    test('should correctly calculate neutral percentage', () => {
      const voteCounts = { fake: 10, non_fake: 30, neutral: 10 };
      const percentage = summaryGenerator.calculateNeutralPercentage(voteCounts);
      expect(percentage).toBe(20); // 10/50 * 100 = 20%
    });

    test('should handle case with no votes', () => {
      const voteCounts = { fake: 0, non_fake: 0, neutral: 0 };
      const percentage = summaryGenerator.calculateNeutralPercentage(voteCounts);
      expect(percentage).toBe(0);
    });

    test('should handle 100% neutral case', () => {
      const voteCounts = { fake: 0, non_fake: 0, neutral: 20 };
      const percentage = summaryGenerator.calculateNeutralPercentage(voteCounts);
      expect(percentage).toBe(100);
    });
  });

  describe('filterHighCredibleParticipants', () => {
    test('should filter participants with high relevance and credibility', () => {
      const participants = [
        { relevance_score: 0.8, credibility_score: 0.7, identity_label: 'doctor' },
        { relevance_score: 0.5, credibility_score: 0.7, identity_label: 'engineer' },
        { relevance_score: 0.8, credibility_score: 0.5, identity_label: 'teacher' },
        { relevance_score: 0.9, credibility_score: 0.8, identity_label: 'professor' }
      ];

      const filtered = summaryGenerator.filterHighCredibleParticipants(participants, 0.7, 0.6);
      expect(filtered).toHaveLength(2);
      expect(filtered[0].identity_label).toBe('doctor');
      expect(filtered[1].identity_label).toBe('professor');
    });

    test('should handle case with no matching participants', () => {
      const participants = [
        { relevance_score: 0.3, credibility_score: 0.4, identity_label: 'user1' },
        { relevance_score: 0.2, credibility_score: 0.3, identity_label: 'user2' }
      ];

      const filtered = summaryGenerator.filterHighCredibleParticipants(participants);
      expect(filtered).toHaveLength(0);
    });
  });

  describe('collectParticipants', () => {
    test('should collect voter and commenter information', async () => {
      const dbData = {
        votes: [
          {
            user_name: 'voter1',
            vote: 1,
            identity: { score: 0.8, label: 'doctor' }
          }
        ],
        voters: [
          {
            username: 'voter1',
            identity_label: 'doctor',
            credibility_profile: { score: 0.7 }
          }
        ],
        comments: [
          {
            author_id: 'commenter1',
            is_analysis_complete: true,
            commenter_identity: { score: 0.9, label: 'professor' },
            analysis_score: { score: 0.5 }
          }
        ],
        commenters: [
          {
            username: 'commenter1',
            identity_label: 'professor',
            credibility_profile: { score: 0.8 }
          }
        ]
      };

      const participants = await summaryGenerator.collectParticipants('tweet123', dbData);
      
      expect(participants).toHaveLength(2);
      expect(participants[0].type).toBe('voter');
      expect(participants[0].identity_label).toBe('doctor');
      expect(participants[1].type).toBe('commenter');
      expect(participants[1].identity_label).toBe('professor');
    });
  });

  describe('generateFallbackSummary', () => {
    test('should return fallback summary', () => {
      const summary = summaryGenerator.generateFallbackSummary();
      expect(summary).toBe("Analysis data generated. Please refer to the full report for details.");
    });
  });
});

