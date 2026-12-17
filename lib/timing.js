/*
 * 隐藏式填写计时与质量标记（服务端评估）
 * ------------------------------------------------------------
 * 设计原则：
 * - 受访者不可见：问卷页面不显示任何计时器/倒计时/时长提示（UI 在 survey.js 中不渲染）。
 * - 服务端可信：总填写时长 elapsedSeconds 一律由服务端提交时刻 - surveyStartedAt 计算，
 *   前端上报值仅作参考保存（timingRaw），不作为统计依据。
 * - 分支感知：预期时长按该答卷实际适用题数（分支跳转后）计算，不用统一阈值。
 * - 只标记不处罚：时间异常不自动判无效、不影响正式统计口径，原始数据完整保留。
 * - 不采集内容：只记录开始时间/提交时间/活跃秒数，不记录键盘内容或具体行为序列。
 */
'use strict';
const SCHEMA = require('./schema.js');
const LOGIC = require('./logic.js');

/** 质量标记（key 用于存储与筛选，label 用于展示与导出） */
const FLAGS = {
  normal: '暂无明显异常',
  short: '时间偏短',
  long: '时间偏长',
  incomplete: '计时数据不完整',
  review: '综合质量待复核'
};
const FLAG_KEYS = Object.keys(FLAGS);

/** 默认阈值配置（管理员可在后台调整，见 server.js /api/admin/timing-config） */
const DEFAULT_CONFIG = {
  enabled: true,          // 关闭后仍记录原始计时，但不再判 short/long/review（缺失仍记 incomplete）
  baseSeconds: 45,        // 基础阅读与操作时间
  perQuestionSeconds: 3,  // 每道适用题的预期作答时间
  shortFactor: 0.4,       // 总时长 < 预期 × shortFactor 判“时间偏短”
  longMinutes: 120,       // 总时长超过该分钟数判“时间偏长”
  minActiveRatio: 0.15,   // 活跃时长/总时长 低于该比例判“待复核”
  maxElapsedHours: 24,    // 超过视为跨天填写或设备时钟异常 → 待复核
  idleSeconds: 60         // v1.2：客户端闲置判定秒数（连续无交互超过该值暂停活跃累计；前端经 /api/schema 读取）
};

const LIMITS = {
  baseSeconds: [5, 3600],
  perQuestionSeconds: [0, 600],
  shortFactor: [0.01, 1],
  longMinutes: [1, 60 * 24 * 7],
  minActiveRatio: [0, 1],
  maxElapsedHours: [1, 24 * 30],
  idleSeconds: [10, 600]
};

/** 合并并约束配置（非法值回退默认） */
function clampConfig(raw) {
  const cfg = Object.assign({}, DEFAULT_CONFIG);
  if (raw && typeof raw === 'object') {
    if (typeof raw.enabled === 'boolean') cfg.enabled = raw.enabled;
    for (const k of Object.keys(LIMITS)) {
      const v = Number(raw[k]);
      if (Number.isFinite(v)) {
        const [min, max] = LIMITS[k];
        cfg[k] = Math.min(max, Math.max(min, v));
      }
    }
  }
  return cfg;
}

/** 该答卷实际适用的题目数（按分支跳转后的真实作答路径） */
function applicableCount(answers) {
  return SCHEMA.questions.filter(q => LOGIC.isApplicable(q.id, answers || {})).length;
}

/** 分支感知的预期最短合理时长（秒） */
function expectedSeconds(answers, cfg) {
  return cfg.baseSeconds + applicableCount(answers) * cfg.perQuestionSeconds;
}

/**
 * 从提交 payload 中提取前端上报的计时原始数据（仅保存备查，不作统计依据）
 * 前端上报字段：timing.surveyStartedAt（ISO 字符串）、timing.clientElapsedSeconds、timing.activeSeconds
 */
function extractRaw(body) {
  const t = body && body.timing && typeof body.timing === 'object' ? body.timing : null;
  return {
    surveyStartedAt: t && typeof t.surveyStartedAt === 'string' ? t.surveyStartedAt : null,
    clientElapsedSeconds: t && Number.isFinite(Number(t.clientElapsedSeconds)) ? Number(t.clientElapsedSeconds) : null,
    activeSeconds: t && Number.isFinite(Number(t.activeSeconds)) ? Number(t.activeSeconds) : null
  };
}

/**
 * 评估一份答卷的计时字段与质量标记
 * @param raw    extractRaw 的输出
 * @param answers 校验通过后的答案（用于分支感知阈值）
 * @param nowMs  服务端提交时刻（毫秒）
 * @param cfg    clampConfig 后的阈值配置
 * @returns {surveyStartedAt, elapsedSeconds, activeSeconds, flag, note, raw}
 */
function evaluate(raw, answers, nowMs, cfg, session) {
  cfg = cfg || DEFAULT_CONFIG;
  const notes = [];
  // v1.2：开始时间由后端生成（会话制）并优先采用；客户端上报值仅作回退与备查
  const sessionStartIso = session && typeof session === 'object' && session.startedAt ? session.startedAt : null;
  const sessionMs = sessionStartIso ? Date.parse(sessionStartIso) : NaN;
  const sessionValid = Number.isFinite(sessionMs);
  const startedMs = sessionValid ? sessionMs : (raw.surveyStartedAt ? Date.parse(raw.surveyStartedAt) : NaN);
  const startedValid = Number.isFinite(startedMs);

  let elapsedSeconds = null;
  let activeSeconds = null;
  let flag;

  if (!startedValid) {
    flag = 'incomplete';
    notes.push('缺少开始时间或开始时间无效，无法计算填写时长');
  } else {
    const elapsedMs = nowMs - startedMs;
    if (elapsedMs < -5 * 60 * 1000) {
      // 开始时间明显晚于服务器时间：设备时钟异常，不伪造时长
      flag = 'incomplete';
      notes.push('开始时间晚于服务器时间（设备时钟可能不准），时长不可信');
    } else if (elapsedMs > cfg.maxElapsedHours * 3600 * 1000) {
      flag = 'review';
      notes.push(`总时长超过 ${cfg.maxElapsedHours} 小时，可能为跨天填写或设备时钟异常，请人工复核`);
      elapsedSeconds = Math.floor(elapsedMs / 1000);
    } else {
      elapsedSeconds = Math.floor(Math.max(0, elapsedMs) / 1000);
    }
  }

  if (raw.activeSeconds == null) {
    if (startedValid) notes.push('缺少有效活跃时长数据');
  } else if (elapsedSeconds != null) {
    // 合理限制：活跃时长不能为负，也不能超过总时长
    const a = Math.floor(raw.activeSeconds);
    if (a < 0) { activeSeconds = 0; notes.push('活跃时长为负，已按 0 记录'); }
    else if (a > elapsedSeconds) { activeSeconds = elapsedSeconds; notes.push('活跃时长超过总时长，已按总时长封顶'); }
    else activeSeconds = a;
  }

  const expected = expectedSeconds(answers, cfg);
  if (flag === undefined) {
    if (!cfg.enabled) {
      flag = 'normal';
    } else if (elapsedSeconds < expected * cfg.shortFactor) {
      flag = 'short';
      notes.push(`填写时长低于预期下限（预期约 ${Math.round(expected)} 秒 × ${cfg.shortFactor}，实际 ${elapsedSeconds} 秒）`);
    } else if (elapsedSeconds > cfg.longMinutes * 60) {
      flag = 'long';
      notes.push(`填写时长明显超过预期（超过 ${cfg.longMinutes} 分钟）`);
    } else if (activeSeconds != null && elapsedSeconds >= 60 && (activeSeconds / elapsedSeconds) < cfg.minActiveRatio) {
      flag = 'review';
      notes.push(`活跃时长占比过低（${activeSeconds}/${elapsedSeconds} 秒 < ${cfg.minActiveRatio}），请结合其他指标人工复核`);
    } else {
      flag = 'normal';
    }
  }
  // 无计时数据（如旧版本答卷 / 前端脚本未运行）：计时不完整
  if (!startedValid && raw.surveyStartedAt == null && raw.activeSeconds == null && raw.clientElapsedSeconds == null) {
    notes.length = 0;
    notes.push('无计时数据（旧版本答卷或前端未上报）');
    flag = 'incomplete';
  }

  return {
    surveyStartedAt: startedValid ? new Date(startedMs).toISOString() : (raw.surveyStartedAt || null),
    elapsedSeconds,
    activeSeconds,
    flag,
    note: notes.join('；') || null,
    raw,
    timingSource: sessionValid ? 'server-session' : (startedValid ? 'client-reported' : 'none')
  };
}

/** 将提交请求转换为记录上的计时字段（handleSubmit 使用） */
function buildRecordFields(body, answers, nowMs, cfg, session) {
  const raw = extractRaw(body);
  const ev = evaluate(raw, answers, nowMs, cfg, session);
  return {
    surveyStartedAt: ev.surveyStartedAt,
    elapsedSeconds: ev.elapsedSeconds,
    activeSeconds: ev.activeSeconds,
    timeQualityFlag: ev.flag,
    timeQualityNote: ev.note,
    timingRaw: Object.assign({}, ev.raw, { source: ev.timingSource, serverSessionId: session && session.sid ? session.sid : null })
  };
}

module.exports = { FLAGS, FLAG_KEYS, DEFAULT_CONFIG, clampConfig, applicableCount, expectedSeconds, extractRaw, evaluate, buildRecordFields };
