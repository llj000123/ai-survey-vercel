/*
 * 答卷内容质量辅助判断（v1.2）
 * ------------------------------------------------------------
 * - 只读分析已提交的答案内容，给出可解释的信号，不做自动判无效、不自动删除。
 * - 与计时标记（lib/timing.js）互相独立：时间质量看时长，内容质量看作答内容。
 * - 综合结论由后台展示：两者任一为“待复核”即提示“综合质量待复核”，由管理员人工决定。
 */
'use strict';
const SCHEMA = require('./schema.js');
const LOGIC = require('./logic.js');

/** 内容质量标记 */
const QUALITY_FLAGS = { ok: '暂无明显异常', answerReview: '答案逻辑待复核' };

/** 单选题直线作答阈值：≥6 道单选且 ≥80% 选同一选项键 */
const STRAIGHT_MIN_COUNT = 6;
const STRAIGHT_RATIO = 0.8;

/** 计算一份答卷的内容质量信号（answers 为校验后的 cleaned） */
function analyze(answers) {
  answers = answers || {};
  const applicable = SCHEMA.questions.filter(q => LOGIC.isApplicable(q.id, answers));
  const applicableCount = applicable.length;
  const answeredIds = applicable.filter(q => LOGIC.isAnswered(q, answers[q.id])).map(q => q.id);
  const answeredCount = answeredIds.length;
  const completeness = applicableCount ? Math.round(answeredCount / applicableCount * 100) : 0;
  const signals = [];
  // 取单选题第一个选项键（LOGIC.first 接收数组，这里用本地助手取 answers[qid][0]）
  const fk = qid => (Array.isArray(answers[qid]) && answers[qid].length) ? answers[qid][0] : null;

  // ---- 逻辑矛盾 ----
  const contradictions = [];

  // 1) 声称从未使用过AI（q7 L），但使用频率/使用能力与之矛盾
  const q7 = Array.isArray(answers.q7) ? answers.q7 : [];
  const q8 = fk('q8');
  if (q7.includes('L') && q8 && q8 !== 'G') {
    contradictions.push('第7题选择“从未使用过AI工具”，但第8题使用频率不是“从未使用过”');
  }

  // 2) 从未使用（q7 L / q10 N / q9 G）与“使用过的工具/用途/设备”同时出现
  if (q7.includes('L') && (q7.some(k => k !== 'L') )) {
    contradictions.push('第7题同时选择“从未使用过AI工具”与具体工具（正常情况下互斥项会清空其它选择）');
  }

  // 3) 付费 vs 月支出
  const q14 = Array.isArray(answers.q14) ? answers.q14 : [];
  const q15 = fk('q15');
  const paid = q14.some(k => ['B', 'C', 'D', 'E', 'F', 'H'].includes(k));
  const neverPaid = q14.includes('A');
  if (paid && q15 === 'A') {
    contradictions.push('第15题选择了付费方式，但每月个人支出为“0元”');
  }
  if (neverPaid && !paid && q15 && !['A', 'H'].includes(q15)) {
    contradictions.push('第14题选择“从未付费”，但每月个人支出不为 0 元');
  }

  // 4) 从未付费（q14 A）却未回答第16题原因（应答而未答）
  if (neverPaid && !paid && !Array.isArray(answers.q16)) {
    contradictions.push('第14题为“从未付费”，但未填写第17题（未付费原因）');
  }

  // 5) 非常了解AI 却一个工具都没听说过
  const q5 = fk('q5');
  const q6 = Array.isArray(answers.q6) ? answers.q6 : [];
  if (['A', 'B'].includes(q5) && q6.includes('L')) {
    contradictions.push('第5题自称“非常了解/比较了解”AI，但第6题“一个都没听说过”任何工具');
  }

  // ---- 机械式作答 ----
  const mechanical = [];

  // 1) 单选直线作答
  const singles = applicable.filter(q => q.type === 'single' && Array.isArray(answers[q.id]));
  if (singles.length >= STRAIGHT_MIN_COUNT) {
    const keyCount = {};
    singles.forEach(q => { const k = answers[q.id][0]; keyCount[k] = (keyCount[k] || 0) + 1; });
    const top = Object.keys(keyCount).sort((a, b) => keyCount[b] - keyCount[a])[0];
    const ratio = keyCount[top] / singles.length;
    if (ratio >= STRAIGHT_RATIO) {
      mechanical.push(`单选题有 ${Math.round(ratio * 100)}%（${keyCount[top]}/${singles.length} 题）都选择了选项 ${top}，呈直线作答`);
    }
  }

  // 2) 矩阵题整行同选
  const matrices = applicable.filter(q => q.type === 'matrix' && answers[q.id]);
  matrices.forEach(q => {
    const vals = q.rows.map(r => answers[q.id][r[0]]);
    if (vals.length >= 4 && vals.every(v => v === vals[0])) {
      mechanical.push(`第${q.no}题矩阵所有行都选择了同一选项，呈机械式作答`);
    }
  });

  // 3) 多选题全部顶格（每个多选都选满上限）
  const multis = applicable.filter(q => q.type === 'multi' && Array.isArray(answers[q.id]) && answers[q.id].length > 0);
  const maxedCount = multis.filter(q => {
    const opts = q.options.filter(o => !o.exclusive).length;
    const cap = Math.min(q.maxSelect || opts, opts);
    return answers[q.id].length >= cap;
  }).length;
  if (multis.length >= 5 && maxedCount / multis.length >= 0.8) {
    mechanical.push(`${maxedCount}/${multis.length} 道多选题都选满上限，呈顶格作答`);
  }

  const flag = contradictions.length ? 'answerReview' : 'ok';
  if (contradictions.length) signals.push(...contradictions);
  if (mechanical.length) signals.push(...mechanical);

  return {
    answeredCount,
    applicableCount,
    completeness,
    contradictions,
    mechanical,
    flag,
    label: QUALITY_FLAGS[flag]
  };
}

module.exports = { QUALITY_FLAGS, STRAIGHT_MIN_COUNT, STRAIGHT_RATIO, analyze };
