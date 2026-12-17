/*
 * 答案 → 中文文本 / 导出字段映射（支持 v1.0 / v1.1 多版本）
 * 状态严格区分：
 *   not_applicable → "不适用"（该题因逻辑分支未展示）
 *   unanswered     → "未填写"（应答题但为空）
 *   answered       → 具体选项（如主动选择“从未使用过AI”会原样显示）
 *   旧版本无此题    → "不适用（旧版本无此题）"
 * 每份答卷按 record.version 选择对应版本的题库解析，旧数据不会错映射到新版字段。
 */
'use strict';
const SCHEMA = require('./schema.js');
const LOGIC = require('./logic.js');

const STATUS_NA = '不适用';
const STATUS_EMPTY = '未填写';
const STATUS_OLD = '不适用（旧版本无此题）';

// 导出列短名（跨版本稳定，按 qid 对应）
const SHORT = {
  q1: '年龄', q2: '身份', q3: '设备熟练度', q4: '每日屏幕时间',
  q5: 'AI认知程度', q6: '听说过的AI工具', q7: '使用过的AI工具', q8: 'AI使用频率',
  q9: '使用设备', q10: '使用用途', q11: 'AI使用能力', q12: '使用方式',
  q13: 'AI服务模式了解程度', q14: '付费情况', q15: '每月AI个人支出', q16: '未付费原因',
  q17: '愿意付费的能力', q18: '遇到的问题', q19: '最希望解决的问题',
  q20: '中学生需求', q21: '大学生需求', q22: '职场人士需求', q23: '个体/自由职业需求', q24: '老年人需求',
  q25: '问题重要性', q26: '现有解决方式', q27: '过去一年花费', q28: '可接受价格',
  q29: '偏好服务方式', q30: '免费活动意愿', q31: '线上交流意愿', q32: '期望获得的内容',
  q33: 'AI付费模式认知', q34: '开放反馈'
};

function optText(q, k) {
  const o = q.options && q.options.find(x => x.k === k);
  return o ? o.t : k;
}

function matrixText(q, obj) {
  return q.rows.map(r => `${r[1]}：${(q.cols.find(c => c[0] === obj[r[0]]) || [])[1] || STATUS_EMPTY}`).join('；');
}

function questionStatus(record, q) {
  if ((record.notApplicable || []).includes(q.id)) return 'not_applicable';
  const v = record.answers && record.answers[q.id];
  if (v === undefined || v === null) return 'unanswered';
  if (q.type === 'matrix') {
    if (q.rows.every(r => v[r[0]])) return 'answered';
    return 'unanswered';
  }
  if (q.type === 'text') return (typeof v === 'string' && v.length > 0) ? 'answered' : 'unanswered';
  return (Array.isArray(v) && v.length) ? 'answered' : 'unanswered';
}

/** 旧版本没有的题目 */
function missingInVersion(record, qid) {
  const qs = SCHEMA.questionsFor(record.version);
  return !qs.some(q => q.id === qid);
}

function answerText(record, q) {
  const st = questionStatus(record, q);
  if (st === 'not_applicable') return { kind: 'na', text: STATUS_NA };
  if (st === 'unanswered') return { kind: 'empty', text: STATUS_EMPTY };
  const v = record.answers[q.id];
  if (q.type === 'single') return { kind: 'answered', text: optText(q, v[0]) };
  if (q.type === 'multi') return { kind: 'answered', text: v.map(k => optText(q, k)).join('；') };
  if (q.type === 'matrix') return { kind: 'answered', text: matrixText(q, v) };
  if (q.type === 'text') return { kind: 'answered', text: String(v) };
  return { kind: 'answered', text: String(v) };
}

/** 导出列：基础字段 + 当前版本全部题目（列头用稳定 qid+短名，跨版本一致） */
/** 数据类型：正式数据 / 测试数据 / 无效数据（测试标记与无效状态优先于正式） */
const DATA_TYPE_LABELS = { formal: '正式数据', test: '测试数据', invalid: '无效数据' };
const TIME_FLAG_LABELS = { normal: '暂无明显异常', short: '时间偏短', long: '时间偏长', incomplete: '计时数据不完整', review: '综合质量待复核' };
const QUALITY_FLAG_LABELS = { ok: '暂无明显异常', answerReview: '答案逻辑待复核' };
/** 综合质量提示：时间/内容/人工任一待复核即提示；只提示不改变统计口径 */
function overallQualityOf(record) {
  if (record.manualReview === true || record.timeQualityFlag === 'review') return '综合质量待复核';
  if (record.qualityFlag === 'answerReview') return '答案逻辑待复核';
  if (record.timeQualityFlag === 'short') return '时间偏短';
  if (record.timeQualityFlag === 'long') return '时间偏长';
  if ((record.timeQualityFlag || 'incomplete') === 'incomplete' && record.version === 'v1.2') return '计时数据不完整';
  return '暂无明显异常';
}
/** 开始时间展示（北京时间）；缺失返回空串，不伪造 */
function timingText(record) {
  const ms = record.surveyStartedAt ? Date.parse(record.surveyStartedAt) : NaN;
  if (!Number.isFinite(ms)) return { started: '' };
  const d = new Date(ms + 8 * 3600 * 1000);
  const p = n => String(n).padStart(2, '0');
  return { started: d.getUTCFullYear() + '-' + p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate()) + ' ' + p(d.getUTCHours()) + ':' + p(d.getUTCMinutes()) + ':' + p(d.getUTCSeconds()) };
}
function dataTypeOf(record) {
  if (record.valid !== true) return 'invalid';
  if (record.test) return 'test';
  return 'formal';
}
function includeInStats(record) {
  return dataTypeOf(record) === 'formal';
}

function columnDefs() {
  const cols = [
    { key: 'id', header: '答卷编号' },
    { key: 'version', header: '问卷版本' },
    { key: 'submittedAt', header: '提交时间（北京时间）' },
    { key: 'valid', header: '是否有效' },
    { key: 'age', header: '受访者年龄' },
    { key: 'identity', header: '身份' },
    { key: 'minor', header: '是否未成年人' },
    { key: 'guardianConsent', header: '监护人知情同意' },
    { key: 'dataType', header: '数据类型' },
    { key: 'includeInStats', header: '是否纳入正式统计' },
    { key: 'testNote', header: '备注' },
    { key: 'surveyStartedAt', header: '开始答题时间（北京时间）' },
    { key: 'elapsedSeconds', header: '总填写时长（秒）' },
    { key: 'activeSeconds', header: '有效活跃时长（秒）' },
    { key: 'timeQualityFlag', header: '时间质量标记' },
    { key: 'timeQualityNote', header: '时间异常说明' },
    { key: 'answeredCount', header: '作答题数' },
    { key: 'applicableCount', header: '适用题数' },
    { key: 'completeness', header: '答案完整度(%)' },
    { key: 'qualityFlag', header: '内容质量标记' },
    { key: 'overallQuality', header: '综合质量提示' }
  ];
  SCHEMA.questions.forEach(q => {
    cols.push({ key: q.id, header: `${q.id.toUpperCase()} ${SHORT[q.id] || ''}`.trim(), qid: q.id });
  });
  cols.push({ key: 'statusFlags', header: '作答状态说明' });
  return cols;
}

function remark(record) {
  const qs = SCHEMA.questionsFor(record.version);
  const na = (record.notApplicable || []).map(id => { const q = LOGIC.QMAP[id]; return q ? 'Q' + q.id.replace('q', '') : id; });
  const empty = qs.filter(q => questionStatus(record, q) === 'unanswered').map(q => 'Q' + q.id.replace('q', ''));
  const parts = [];
  if (na.length) parts.push('不适用:' + na.join(','));
  if (empty.length) parts.push('未填写:' + empty.join(','));
  if (record.invalidReasons && record.invalidReasons.length) parts.push('无效原因:' + record.invalidReasons.join('|'));
  return parts.join('；');
}

/** 将一条记录转为导出行的对象（按该答卷的问卷版本解析） */
function exportRow(record) {
  const qs = SCHEMA.questionsFor(record.version);
  const q1 = qs.find(q => q.id === 'q1'), q2 = qs.find(q => q.id === 'q2');
  const row = {
    id: record.id,
    version: record.version,
    submittedAt: record.date + ' ' + record.timeCN,
    valid: record.valid ? '有效' : '无效',
    age: record.answers.q1 ? optText(q1, record.answers.q1[0]) : STATUS_EMPTY,
    identity: record.answers.q2 ? optText(q2, record.answers.q2[0]) : STATUS_EMPTY,
    minor: record.minor ? '是' : '否',
    guardianConsent: record.minor ? (record.guardianConsent ? '已同意' : '未同意') : '不适用',
    dataType: DATA_TYPE_LABELS[dataTypeOf(record)],
    includeInStats: includeInStats(record) ? '是' : '否',
    testNote: record.testNote || '',
    surveyStartedAt: timingText(record).started,
    elapsedSeconds: record.elapsedSeconds == null ? '' : record.elapsedSeconds,
    activeSeconds: record.activeSeconds == null ? '' : record.activeSeconds,
    timeQualityFlag: TIME_FLAG_LABELS[record.timeQualityFlag] || (record.timeQualityFlag ? record.timeQualityFlag : '计时不完整'),
    timeQualityNote: record.timeQualityNote || '',
    answeredCount: record.answeredCount == null ? '' : record.answeredCount,
    applicableCount: record.applicableCount == null ? '' : record.applicableCount,
    completeness: record.completeness == null ? '' : record.completeness,
    qualityFlag: QUALITY_FLAG_LABELS[record.qualityFlag] || '',
    overallQuality: overallQualityOf(record),
    statusFlags: remark(record)
  };
  SCHEMA.questions.forEach(q => {
    const inVersion = qs.some(x => x.id === q.id);
    if (!inVersion) {
      row[q.id] = STATUS_OLD;
      row[q.id + '__status'] = 'legacy_missing';
      return;
    }
    // 使用该答卷所属版本的题目定义翻译选项（例如 v1.0 第14题的 H “多种付费方式都有”）
    const qDef = qs.find(x => x.id === q.id);
    const a = answerText(record, qDef);
    const status = questionStatus(record, qDef);
    row[q.id] = a.text;
    if (status === 'not_applicable') row[q.id + '__status'] = '不适用';
  });
  return row;
}

module.exports = { STATUS_NA, STATUS_EMPTY, STATUS_OLD, SHORT, optText, questionStatus, answerText, columnDefs, exportRow, remark, missingInVersion, dataTypeOf, DATA_TYPE_LABELS, includeInStats, TIME_FLAG_LABELS, QUALITY_FLAG_LABELS, overallQualityOf, timingText };
