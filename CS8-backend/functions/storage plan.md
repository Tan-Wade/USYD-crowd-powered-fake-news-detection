## Tweet Structure

```json
{
  "tweet_id": "123456789",
  "content": "推文内容",
  
  // 现有投票数据
  "vote_counts": {
    "fake": 10,
    "non_fake": 25,
    "neutral": 5
  },

  "keywords": { /* ... */ },
  "voter_demographics": { /* ... */ },
  "created_at": Timestamp,

  // 评论统计
  "comment_stats": {
    "total_comments": 45,
    "analyzed_comments": 38,
    "pending_analysis": 7,
    "last_comment_at": Timestamp,
    "last_analysis_at": Timestamp
  },

  // 引用推文信息（可能需要调用X API）
  "referenced_tweets": [
    {
      "type": "retweeted", // retweeted, quoted, replied_to
      "id": "1279944223114900000"
    }
  ],

  // 评论分析
  "comment_analysis": {
    "comments_count": 38,
    "credibility": {
      "true": 15,
      "fake": 18,
      "neutral": 5,
      "total": 38,
      "dominant_credibility": "fake"
    },
    "stance": {
      "supports_truth": 12,
      "supports_fake": 20,
      "unclear": 6,
      "total": 38,
      "dominant_stance": "supports_fake"
    },
    "controversy": {
      "overall_score": 75,
      "level": "high"
    }
  }
}

```

## Comment Structure

```json
{
  "comment_id": "comment_001",
  
  // 关联字段
  "conversation_id": "1280155225706433000",（推文id）
  "in_reply_to_user_id": "3001960000", // 被回复的用户ID
  "referenced_tweets": [
    {
      "type": "replied_to",
      "id": "1280155225706433000" // 直接父推文ID
    }
  ],

  // === 层级关系字段 ===
  "reply_level": 1, // 回复层级：1=直接回复，2=回复的回复
  "parent_reply_id": null, // 直接父回复ID（如果是多级回复）
  "root_tweet_id": "1280155225706433000", // 根推文ID

  // 评论基本信息
  "content": "This is a comment",
  "author_id": "user_123",
  "created_at": Timestamp,
  
  // 语义分析结果
  "analysis_result": {
    // 立场分析（对原推文真假性的判断）
    "stance": "supports_fake", // supports_truth, supports_fake, unclear
    "stance_confidence": 0.85,
  
    // 可信度评估
    "credibility": "fake", // true, fake, neutral  
    "credibility_confidence": 0.82,
  
    // 证据强度
    "evidence_tone": "medium", // strong, medium, weak
    "evidence_quality": 1, // 0-2
  
    // 内容特征标记
    "flags": ["sarcasm", "rhetorical"],
    // "toxicity": 0.1, // 0-1毒性评分
    "argument_strength": 0.6,
  
    // 分析元数据
    "analyzed_at": "2025-08-30T11:30:00Z",
    "analyzed_by": "gpt-4o",
    "analysis_version": "1.0",
    "processing_time": 1.2
  },
  
  // 互动数据
  "public_metrics": {
    "retweet_count": 5,
    "reply_count": 2,
    "like_count": 48,
    "quote_count": 1,
    "bookmark_count": 12,
    "impression_count": 2400
  },
  
  // 状态
  "status": "active",
  "visibility": "public"
}
```

## Commenter Structure

```json
{
  "user_id": "1234567890",
  
  // === X API基础信息 ===
  "basic_info": {
    "username": "example_user",
    "display_name": "示例用户",
    "description": "用户简介内容...",
    "location": "北京, 中国",
    "profile_image_url": "https://pbs.twimg.com/profile_images/...",
    "verified": false,
    "verified_type": "blue", // blue, business, government, null
    "account_created_at": "2018-03-15T10:30:00.000Z",
    "protected": false // 是否保护账户
  },
  
  // === 账户指标 ===
  "account_metrics": {
    "followers_count": 15600,
    "following_count": 890,
    "tweet_count": 3450,
    "listed_count": 145,
    "like_count": 12800,
  
    // 衍生指标
    "follower_following_ratio": 17.53, // followers/following
    "engagement_rate": 0.082, // (likes+retweets)/followers
    "account_age_days": 2834,
    "daily_tweet_average": 1.22
  },
  
  // === 🆕 评论行为分析 ===
  "comment_behavior": {
    // 评论频率
    "commenting_patterns": {
      "total_comments": 156,
      "comments_last_30d": 45,
      "daily_comment_avg": 1.5,
      "peak_commenting_hours": ["14:00-15:00", "20:00-21:00"],
      // "weekly_pattern": [12, 18, 22, 20, 25, 15, 8], // 周一到周日
      "comment_length_avg": 85.6, // 平均字符数
      "reply_ratio": 0.35 // 回复他人评论的比例
    },
  
    // 立场倾向性（基于历史评论分析）
    "stance_tendencies": {
      "supports_truth_ratio": 0.65,
      "supports_fake_ratio": 0.20,
      "unclear_ratio": 0.15,
      "stance_consistency_score": 0.78, // 立场一致性（0-1）
      "flip_flop_incidents": 3, // 立场大幅转变次数
      "dominant_stance": "supports_truth"
    },
  
    // 可信度判断模式
    "credibility_patterns": {
      "credibility_distribution": {
        "true": 0.70,
        "fake": 0.18,
        "neutral": 0.12
      },
      "confidence_avg": 0.82, // 平均置信度
      "evidence_usage_ratio": 0.45, // 提供证据的评论比例
      "fact_check_behavior": 0.25 // 进行事实核查的比例
    }
  },
  
  // === 🆕 专业度和可信度评估 ===
  "credibility_assessment": {  
    // 身份标签（多标签系统）
    "identity_labels": [
      {
        "label": "医生",
        "confidence": 0.89,
        "evidence_sources": ["profile_description", "comment_content", "vocabulary_analysis"],
        "topic_relevance": {
          "healthcare": 0.95,
          "public_health": 0.88
        }
      },
      {
        "label": "科研工作者", 
        "confidence": 0.72,
        "evidence_sources": ["comment_style", "citation_behavior"],
        "topic_relevance": {
          "science": 0.80,
          "research": 0.85
        }
      }
    ],
  
    // 综合可信度评分
    "overall_credibility": {
      "credibility_score": 0.82, // 0-1综合可信度
      "reliability_factors": {
        "account_age_score": 0.85, // 账户年龄评分
        "engagement_quality": 0.78, // 互动质量
        "misinformation_history": 0.08, // 传播错误信息历史（越低越好）
        "verification_status": 0.0, // 官方认证状态
        "consistency_score": 0.76, // 行为一致性
        "expert_recognition": 0.65 // 专家身份识别度
      },
      "risk_indicators": {
        "bot_probability": 0.05, // 机器人概率
        "spam_likelihood": 0.12, // 垃圾信息可能性
        "bias_score": 0.34, // 偏见程度
        "manipulation_risk": 0.08 // 操纵风险
      }
    }
  },
  
  
  // === 🆕 内容分析 ===
  "content_analysis": {
    // 语言特征
    "linguistic_profile": {
      "vocabulary_complexity": 0.75, // 词汇复杂度
      "technical_term_usage": 0.68, // 专业术语使用
      "grammar_quality": 0.85, // 语法质量
      "writing_style": "formal", // formal, casual, academic
      "primary_language": "zh-CN",
      "multilingual_capability": ["zh-CN", "en"]
    },
  
    // 内容主题分布
    "topic_engagement": {
      "healthcare": {
        "comment_count": 89,
        "avg_engagement": 45.6,
        "expertise_demonstrated": 0.88
      },
      "politics": {
        "comment_count": 23,
        "avg_engagement": 12.3,
        "expertise_demonstrated": 0.34
      },
      "technology": {
        "comment_count": 67,
        "avg_engagement": 28.9,
        "expertise_demonstrated": 0.56
      }
    },
  },
  
  // === 时序行为分析（待定） ===
  "temporal_patterns": {
    "activity_timeline": [
      {
        "date": "2025-08-01",
        "comments_count": 5,
        "dominant_sentiment": "positive",
        "topics": ["healthcare", "technology"]
      }
    ],
  
    "behavioral_changes": {
      "stance_shifts": [
        {
          "topic": "vaccine_safety",
          "previous_stance": "supports_truth",
          "current_stance": "supports_truth", 
          "shift_date": "2025-07-15",
          "confidence_change": 0.05
        }
      ],
      "activity_spikes": [
        {
          "date_range": "2025-08-20 to 2025-08-22",
          "comment_increase": 300, // 百分比增长
          "trigger_event": "controversial_news_event"
        }
      ]
    }
  },
  
  // === 系统元数据 ===
  "metadata": {
    "profile_created_at": "2025-08-30T10:00:00Z",
    "last_updated": "2025-08-30T15:30:00Z",
    "last_comment_analyzed": "2025-08-30T14:45:00Z",
    "data_completeness": 0.89, // 数据完整度
    "analysis_version": "2.1",
    "update_frequency": "daily", // daily, weekly, monthly
    "next_scheduled_update": "2025-08-31T10:00:00Z"
  }
}
```
