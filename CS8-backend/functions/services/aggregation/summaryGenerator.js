// services/summaryGenerator.js - Generate tweet analysis summaries

const { FieldValue } = require('firebase-admin/firestore');

/**
 * Summary generation service
 * Responsible for generating rule-based natural language summaries for tweet analysis (no LLM dependency)
 */
class SummaryGenerator {
  constructor(db) {
    this.db = db;
  }

  /**
   * Generate tweet analysis summary
   * @param {string} tweetId - tweet ID
   * @param {Object} analysisData - fusion analysis data
   * @param {Object} dbData - raw database data
   * @returns {Promise<string>} generated summary
   */
  async generateSummary(tweetId, analysisData, dbData) {
    try {
      console.log(`📝 Generating summary for tweet ${tweetId}...`);

      // 1. 获取投票统计数据
      const tweetDoc = await this.db.collection('tweets').doc(tweetId).get();
      const voteCounts = tweetDoc.exists ? tweetDoc.data().vote_counts : { fake: 0, non_fake: 0, neutral: 0 };
      
      // 1.5. Retrieve tweet topic
      let tweetTopic = 'this field'; // default value
      if (tweetDoc.exists) {
        const tweetData = tweetDoc.data();
        const keywords = tweetData.keywords;
        if (keywords && keywords.topic && keywords.topic !== 'None') {
          tweetTopic = keywords.topic;
        }
      }

      // 2. Calculate neutral percentage
      const neutralPercentage = this.calculateNeutralPercentage(voteCounts);

      // 3. 收集参与者信息（投票者 + 评论者）
      const participants = await this.collectParticipants(tweetId, dbData);

      // 4. 生成自然语言摘要（基于规则）
      const summary = this.generateNaturalLanguageSummary({
        neutralPercentage,
        participants,
        voteCounts,
        tweetTopic
      });

      console.log(`✅ Summary generated: ${summary}`);
      return summary;

    } catch (error) {
      console.error(`❌ Failed to generate summary:`, error);
      return this.generateFallbackSummary();
    }
  }

  /**
   * Calculate neutral vote percentage
   * @param {Object} voteCounts - vote statistics {fake, non_fake, neutral}
   * @returns {number} neutral percentage (0-100)
   */
  calculateNeutralPercentage(voteCounts) {
    const total = (voteCounts.fake || 0) + (voteCounts.non_fake || 0) + (voteCounts.neutral || 0);
    if (total === 0) return 0;
    return Math.round(((voteCounts.neutral || 0) / total) * 100);
  }

  /**
   * Collect participant information (voters and commenters)
   * @param {string} tweetId - tweet ID
   * @param {Object} dbData - database data
   * @returns {Promise<Array>} list of participants
   */
  async collectParticipants(tweetId, dbData) {
    const participants = [];

    try {
      console.log(`📊 [Summary] Collecting participants...`);

      if (dbData.votes && dbData.voters) {
        console.log(`📊 [Summary] Processing voters...`);
        for (const vote of dbData.votes) {
          const voter = dbData.voters.find(v => v.username === vote.user_name);
          if (voter) {
            participants.push({
              type: 'voter',
              username: voter.username,
              identity_label: voter.identity_label || 'unknown',
              relevance_score: vote.identity?.score || 0.5,
              credibility_score: voter.credibility_profile?.score || 0.5,
              vote_type: vote.vote // 0=neutral, 1=fake, 2=non_fake
            });
          } else {
            console.warn(`⚠️ [Summary] Voter not found: ${vote.user_name}`);
          }
        }
      }

      // 收集评论者信息
      if (dbData.comments && dbData.commenters) {
        console.log(`📊 [Summary] Processing commenters...`);
        for (const comment of dbData.comments) {
          // 只收集已完成分析的评论
          if (!comment.is_analysis_complete || !comment.analysis_score?.score) {
            console.log(`⏭️ [Summary] Skipping comment without completed analysis: ${comment.comment_id}`);
            continue;
          }

          const commenter = dbData.commenters.find(c =>
            c.username === comment.author_id ||
            c.username === comment.username
          );

          if (commenter) {
            participants.push({
              type: 'commenter',
              username: commenter.username,
              identity_label: commenter.identity_label || 'unknown',
              relevance_score: comment.commenter_identity?.score || 0.5,
              credibility_score: commenter.credibility_profile?.score || 0.5,
              stance_score: comment.analysis_score.score
            });
          } else {
            console.warn(`⚠️ [Summary] Commenter not found: ${comment.author_id}`);
          }
        }
      }

      console.log(`✅ Collected ${participants.length} participant records`);
      return participants;

    } catch (error) {
      console.error('Failed to collect participant information:', error);
      return [];
    }
  }

  /**
   * Filter participants with high relevance and credibility
   * @param {Array} participants - participant list
   * @param {number} relevanceThreshold - relevance threshold
   * @param {number} credibilityThreshold - credibility threshold
   * @returns {Array} filtered participants
   */
  filterHighCredibleParticipants(participants, relevanceThreshold = 0.01, credibilityThreshold = 0.01) {
    return participants.filter(p =>
      p.relevance_score >= relevanceThreshold &&
      p.credibility_score >= credibilityThreshold
    );
  }

  /**
   * Generate natural language summary (rule-based, no LLM)
   * @param {Object} data - summary data
   * @returns {string} natural language summary
   */
  generateNaturalLanguageSummary(data) {
    const { neutralPercentage, participants, voteCounts, tweetTopic } = data;

    try {
      const totalVotes = (voteCounts.fake || 0) + (voteCounts.non_fake || 0) + (voteCounts.neutral || 0);
      const hasVoters = totalVotes > 0;

      // Count qualified experts: must pass relevance/credibility thresholds and have non-unknown identities
      const qualifiedCount = this.countQualifiedExperts(participants, 0.01, 0.01);

      // Decision branch: no voters
      if (!hasVoters) {
        if (qualifiedCount === 0) {
          return 'No votes yet — be the first to VOTE, we value your say!';
        }
        const labelStr = this.formatQualifiedExpertLabels(participants, 3);
        return `Expert${qualifiedCount === 1 ? '' : 's'} in ${tweetTopic} reviewed the tweet${labelStr ? ', including ' + labelStr : ''}.`;
      }

      // With voters: branch by neutral percentage
      if (neutralPercentage < 30) {
        if (qualifiedCount === 0) {
          return 'Most voters were confident in judging whether this tweet is real or fake.';
        }
        const labelStr = this.formatQualifiedExpertLabels(participants, 3);
        return `Expert${qualifiedCount === 1 ? '' : 's'} in ${tweetTopic} reviewed the tweet${labelStr ? ', including ' + labelStr : ''}. And most voters were confident in judging whether this tweet is real or fake.`;
      } else { // neutral >= 30%
        const neutralText = this.generateNeutralStatement(neutralPercentage).trim();
        if (qualifiedCount === 0) {
          return neutralText;
        }
        const labelStr = this.formatQualifiedExpertLabels(participants, 3);
        return `Expert${qualifiedCount === 1 ? '' : 's'} in ${tweetTopic} reviewed the tweet${labelStr ? ', including ' + labelStr : ''}. ${neutralText}`;
      }

    } catch (error) {
      console.error('Failed to generate summary:', error);
      return this.generateFallbackSummary();
    }
  }

  /**
   * Generate neutral voting situation description
   * @param {number} percentage - neutral percentage
   * @returns {string} Description text
   */
  generateNeutralStatement(percentage) {
    if (percentage >= 50) {
      return `More than half of the voters were unsure about the tweet's authenticity. `;
    } else {
      return `Around ${percentage}% of voters found it hard to tell whether this tweet is true or not. `;
    }
  }


  /**
   * Count qualified experts (meeting thresholds and not unknown/ordinary)
   * @param {Array} participants
   * @param {number} relevanceThreshold
   * @param {number} credibilityThreshold
   * @returns {number}
   */
  countQualifiedExperts(participants, relevanceThreshold = 0.01, credibilityThreshold = 0.01) {
    const filtered = this.filterHighCredibleParticipants(participants, relevanceThreshold, credibilityThreshold);
    return filtered.filter(p => p.identity_label !== 'unknown' && p.identity_label !== 'ordinary citizen').length;
  }

  /**
   * Format qualified expert label string with stance distribution
   * Only count qualified experts (after threshold filtering and excluding unknown/ordinary citizen),
   * sorted by count descending then max relevance descending, show up to topN entries.
   *
   * Stance rules:
   * - Voters: vote_type (0=neutral→not_sure, 1=fake→oppose, 2=non_fake→support)
   * - Commenters: stance_score (-1 to 1 range, support≥0.2, oppose<-0.2, not_sure between -0.2 and 0.2)
   *
   * @param {Array} participants - participant list including voters and commenters
   * @param {number} topN - maximum number of expert categories to display
   * @returns {string} expert label string, e.g. "doctors (2 support, 1 oppose), scientists (1 not sure)"
   */
  formatQualifiedExpertLabels(participants, topN = 3) {
    const filtered = this.filterHighCredibleParticipants(participants, 0.01, 0.01)
      .filter(p => p.identity_label !== 'unknown' && p.identity_label !== 'ordinary citizen');
    if (filtered.length === 0) return '';

    // Aggregate into label -> { count, maxRelevance, stanceCounts }
    const labelMap = {};
    for (const p of filtered) {
      const label = p.identity_label;
      if (!labelMap[label]) {
        labelMap[label] = { 
          count: 0, 
          maxRelevance: p.relevance_score || 0,
          stanceCounts: { support: 0, oppose: 0, not_sure: 0 }
        };
      }
      labelMap[label].count += 1;
      labelMap[label].maxRelevance = Math.max(labelMap[label].maxRelevance, p.relevance_score || 0);
      
      // 根据参与者类型统计态度
      if (p.type === 'voter') {
        // Voters: use vote_type (1=fake, 2=non_fake, 0=neutral)
        if (p.vote_type === 2) {
          labelMap[label].stanceCounts.support += 1;
        } else if (p.vote_type === 1) {
          labelMap[label].stanceCounts.oppose += 1;
        } else if (p.vote_type === 0) {
          labelMap[label].stanceCounts.not_sure += 1;
        }
      } else if (p.type === 'commenter') {
        // Commenters: use stance_score (-1 to 1), thresholds support>=0.2, oppose<-0.2, not_sure between -0.2 and 0.2
        if (p.stance_score >= 0.2) {
          labelMap[label].stanceCounts.support += 1;
        } else if (p.stance_score < -0.2) {
          labelMap[label].stanceCounts.oppose += 1;
        } else {
          labelMap[label].stanceCounts.not_sure += 1;
        }
      }
    }

    const sorted = Object.entries(labelMap)
      .sort((a, b) => {
        const countDiff = b[1].count - a[1].count;
        if (countDiff !== 0) return countDiff;
        return b[1].maxRelevance - a[1].maxRelevance;
      })
      .slice(0, topN);

    return sorted.map(([label, info]) => {
      // Use singular label when only one expert, otherwise pluralize
      const labelForm = info.count === 1 ? label : `${label}s`;
      
      // Build stance distribution string
      const stances = [];
      if (info.stanceCounts.support > 0) {
        stances.push(`${info.stanceCounts.support} support`);
      }
      if (info.stanceCounts.oppose > 0) {
        stances.push(`${info.stanceCounts.oppose} oppose`);
      }
      if (info.stanceCounts.not_sure > 0) {
        stances.push(`${info.stanceCounts.not_sure} not sure`);
      }
      
      if (stances.length > 0) {
        return `${labelForm} (${stances.join(', ')})`;
      } else {
        // If no stance data, show identity only
        return labelForm;
      }
    }).join(', ');
  }

  /**
   * Generate fallback summary (when generation fails)
   * @returns {string} Fallback summary
   */
  generateFallbackSummary() {
    return "Analysis data generated. Please refer to the full report for details.";
  }

  /**
   * Generate descriptive summary based on controversy quadrant (entropy/polarization)
   * Accepts either aggregates (with controversy_metrics) or controversy_metrics directly
   * @param {Object} input - aggregates or controversy_metrics
   * @returns {Object} { level, entropy_score, polarization_score, risk, controversy_summary }
   */
  generateControversySummary(input) {
    try {
      const metrics = input?.controversy_metrics ? input.controversy_metrics : input;
      if (!metrics || !metrics.level) {
        return {
          level: 'unknown',
          entropy_score: metrics?.entropy_score ?? null,
          polarization_score: metrics?.polarization_score ?? null,
          risk: 'unknown',
          controversy_summary: 'unknown'
        };
      }

      const { level, entropy_score, polarization_score } = metrics;

      let summary = '';
      let risk = 'medium';
      switch (level) {
        case 'high_entropy_high_polarization':
          summary = 'Statement may involve sensitive or opposing issues in current politics or society, with multiple factions voicing their opinions simultaneously, and the positions are clearly divided. The overall result is unstable, and caution is needed when dealing with it.';
          risk = 'high';
          break;
        case 'low_entropy_high_polarization':
          summary = 'Viewpoints are concentrated but strongly opposed at both ends, with few middle ground positions. The overall credibility of the results is relatively low, and there may be risks brought about by bias.';
          risk = 'high';
          break;
        case 'high_entropy_low_polarization':
          summary = 'Viewpoints are diverse but not strongly opposed, discussions are scattered, there are many factions but lack intense confrontation. The overall result is relatively reliable.';
          risk = 'medium';
          break;
        case 'low_entropy_low_polarization':
          summary = 'Viewpoints are concentrated and there is consensus. The conclusion is relatively stable and the overall result is highly reliable.';
          risk = 'low';
          break;
        default:
          summary = 'Loading...';
          risk = 'Loading...';
      }

      return {
        level,
        entropy_score,
        polarization_score,
        risk,
        controversy_summary: summary
      };
    } catch (e) {
      console.warn('[Summary] generateControversySummary error:', e?.message || e);
      return {
        level: 'unknown',
        entropy_score: null,
        polarization_score: null,
        risk: 'unknown',
        controversy_summary: 'error.'
      };
    }
  }
}

module.exports = { SummaryGenerator };

