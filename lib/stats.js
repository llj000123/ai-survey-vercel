/*
 * 统计聚合（全部来自真实答卷，无任何模拟数据）— v1.1
 * ------------------------------------------------------------
 * 统计口径：
 * - 分布类图表基于「有效答卷」(valid=true && !test)，同时返回 filtered 总数与有效数
 * - 单选百分比 = 人数 / 该题作答人数；多选百分比 = 选择人数 / 该题作答人数（合计可 >100%）
 * - 未作答、不适用不计入分母，但单独给出 na / missing 数量
 * - v1.0 旧答卷按 qid 参与统计：第15题（q14，v1.0 中为第14题）旧单选值可被多选统计直接读取；v1.1 新增第12题（q33）仅统计 v1.1 答卷
 * - 提供交叉分析原始表（供前端按需渲染 stacked/grouped/pie），每张表都带样本量 n 与 base
 */
'use strict';
const SCHEMA = require('./schema.js');
const LOGIC = require('./logic.js');

const THRESHOLD = 30; // 样本量低于此值时前端提示“样本较少，仅供参考”
const AGE_KEYS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];

/** 数据类型：formal=正式数据 / test=测试数据 / invalid=无效数据 */
function dataTypeOf(record) {
  if (record.valid !== true) return 'invalid';
  if (record.test) return 'test';
  return 'formal';
}

function pct(n, d) { return d > 0 ? Math.round((n / d) * 1000) / 10 : 0; }

function optLabel(q, k) {
  if (q.type === 'matrix') {
    const r = q.rows.find(x => x[0] === k);
    return r ? r[1] : k;
  }
  const o = (q.options || []).find(x => x.k === k);
  return o ? o.t : k;
}

function first(record, qid) {
  const v = record.answers && record.answers[qid];
  return Array.isArray(v) ? v[0] : null;
}

/** AI 使用状态：used / never / uncertain / unknown */
function aiUsage(record) {
  const v = record.answers && record.answers.q7;
  if (!Array.isArray(v) || !v.length) return 'unknown';
  if (v.includes('L')) return 'never';
  if (v.includes('M') && !v.some(k => k >= 'A' && k <= 'K')) return 'uncertain';
  return v.some(k => k >= 'A' && k <= 'K') ? 'used' : 'unknown';
}

/**
 * 付费状态（兼容 v1.0 单选与 v1.1 多选第15题 q14，实际付费经历）
 * never=从未付费；paid=个人付费（月/年会员、积分、API、第三方）；org=仅学校/公司承担；uncertain=不确定
 */
function paidStatus(record) {
  const v = record.answers && record.answers.q14;
  if (!Array.isArray(v) || !v.length) return 'unknown';
  if (v.includes('A')) return 'never';
  if (v.some(k => ['B', 'C', 'D', 'E', 'F', 'H'].includes(k))) return 'paid';
  if (v.includes('I')) return 'uncertain';
  if (v.includes('G')) return 'org';
  return 'unknown';
}

/** 付费意愿（基于第18题 q17）：willing=愿意为某能力付费 / notWilling=暂时不愿意 / unsure=不了解无法判断 / unknown=未作答 */
function willingStatus(record) {
  const v = record.answers && record.answers.q17;
  if (!Array.isArray(v) || !v.length) return 'unknown';
  if (v.includes('K')) return 'notWilling';
  if (v.includes('L')) return 'unsure';
  return v.some(k => k >= 'A' && k <= 'J') ? 'willing' : 'unknown';
}

/** 免费/付费方式归类（第13题 q12：使用方式） */
function payModeCategory(record) {
  const v = record.answers && record.answers.q12;
  if (!Array.isArray(v) || !v.length) return null;
  if (v.includes('L')) return 'never';
  if (v.includes('K')) return 'unknown';
  const free = v.some(k => ['A', 'B', 'C', 'D'].includes(k));
  const paid = v.some(k => ['E', 'F', 'G', 'H', 'I'].includes(k));
  const org = v.includes('J');
  if (paid) return 'paid';
  if (free) return 'free';
  if (org) return 'org';
  return 'unknown';
}

/* ---------------- 筛选 ---------------- */
function parseFilters(query) {
  const raw = (k) => {
    const v = query[k];
    return (typeof v === 'string' && v.trim()) ? v.trim() : null;
  };
  const s = (k) => {
    const v = raw(k);
    return v && v !== 'all' ? v : null;
  };
  const validityRaw = raw('validity');
  const dataTypeRaw = raw('dataType');
  // 默认口径：正式数据（自动排除测试数据与无效数据）。兼容旧参数 validity=valid|all|invalid
  let dataType;
  if (dataTypeRaw && ['formal', 'test', 'invalid', 'invalidOrTest', 'all'].includes(dataTypeRaw)) dataType = dataTypeRaw;
  else if (validityRaw === 'invalid') dataType = 'invalidOrTest';
  else if (validityRaw === 'all') dataType = 'all';
  else dataType = 'formal';
  return {
    age: s('age'), identity: s('identity'), tool: s('tool'),
    freq: s('freq'), usage: s('usage'), paid: s('paid'), need: s('need'),
    from: s('from'), to: s('to'), version: s('version'),
    timeQuality: s('timeQuality'), // 时间质量标记筛选：normal/short/long/incomplete/review
    validity: validityRaw || 'valid',
    dataType: dataType
  };
}

function matches(record, f) {
  if (f.version && record.version !== f.version) return false;
  if (f.from && record.date < f.from) return false;
  if (f.to && record.date > f.to) return false;
  // 数据类型筛选（formal 正式数据为默认口径；test 测试数据可单独筛选/导出；invalid 无效数据）
  const dt = f.dataType || 'formal';
  if (dt !== 'all') {
    const t = dataTypeOf(record);
    if (dt === 'formal' && t !== 'formal') return false;
    if (dt === 'test' && t !== 'test') return false;
    if (dt === 'invalid' && t !== 'invalid') return false;
    if (dt === 'invalidOrTest' && t === 'formal') return false;
  }
  if (f.timeQuality) {
    // 时间质量筛选：记录缺失计时字段（旧答卷）视为 incomplete
    const flag = record.timeQualityFlag || 'incomplete';
    if (flag !== f.timeQuality) return false;
  }
  if (f.age && first(record, 'q1') !== f.age) return false;
  if (f.identity && first(record, 'q2') !== f.identity) return false;
  if (f.freq && first(record, 'q8') !== f.freq) return false;
  if (f.paid) {
    const v = record.answers.q14;
    if (!Array.isArray(v) || !v.includes(f.paid)) return false;
  }
  if (f.tool) {
    const v = record.answers.q7;
    if (!Array.isArray(v) || !v.includes(f.tool)) return false;
  }
  if (f.usage) {
    const v = record.answers.q12;
    if (!Array.isArray(v) || !v.includes(f.usage)) return false;
  }
  if (f.need) {
    const v = record.answers.q19;
    if (!Array.isArray(v) || !v.includes(f.need)) return false;
  }
  return true;
}

function filterRecords(records, filters) {
  return records.filter(r => matches(r, filters));
}

/* ---------------- 单题分布 ---------------- */
function singleDist(records, q) {
  const base = records.filter(r => Array.isArray(r.answers[q.id]) && r.answers[q.id].length === 1);
  const counts = {};
  q.options.forEach(o => { counts[o.k] = 0; });
  base.forEach(r => { const k = r.answers[q.id][0]; if (counts[k] !== undefined) counts[k]++; });
  const na = records.filter(r => (r.notApplicable || []).includes(q.id)).length;
  return {
    qid: q.id, no: q.no, text: q.text, type: 'single', version: SCHEMA.version,
    base: base.length, na, missing: records.length - base.length - na,
    options: q.options.map(o => ({ k: o.k, label: o.t, n: counts[o.k], pct: pct(counts[o.k], base.length) }))
  };
}

function multiDist(records, q) {
  const base = records.filter(r => Array.isArray(r.answers[q.id]) && r.answers[q.id].length >= 1);
  const counts = {};
  q.options.forEach(o => { counts[o.k] = 0; });
  base.forEach(r => r.answers[q.id].forEach(k => { if (counts[k] !== undefined) counts[k]++; }));
  const na = records.filter(r => (r.notApplicable || []).includes(q.id)).length;
  return {
    qid: q.id, no: q.no, text: q.text, type: 'multi', maxSelect: q.maxSelect || null, version: SCHEMA.version,
    base: base.length, na, missing: records.length - base.length - na,
    options: q.options.map(o => ({ k: o.k, label: o.t, n: counts[o.k], pct: pct(counts[o.k], base.length), exclusive: !!o.exclusive }))
  };
}

function matrixDist(records, q) {
  const base = records.filter(r => r.answers[q.id] && typeof r.answers[q.id] === 'object');
  const na = records.filter(r => (r.notApplicable || []).includes(q.id)).length;
  return {
    qid: q.id, no: q.no, text: q.text, type: 'matrix',
    base: base.length, na, missing: records.length - base.length - na,
    cols: q.cols.map(c => ({ k: c[0], label: c[1] })),
    rows: q.rows.map(r => {
      const counts = {};
      q.cols.forEach(c => { counts[c[0]] = 0; });
      let sum = 0;
      base.forEach(rec => {
        const c = rec.answers[q.id][r[0]];
        if (counts[c] !== undefined) { counts[c]++; sum += Number(c); }
      });
      return {
        k: r[0], label: r[1],
        cols: q.cols.map(c => ({ k: c[0], label: c[1], n: counts[c[0]], pct: pct(counts[c[0]], base.length) })),
        mean: base.length ? Math.round((sum / base.length) * 100) / 100 : 0
      };
    })
  };
}

/* ---------------- 交叉统计 ---------------- */
function usedGroup(records, groupQid, groupKeys) {
  return groupKeys.map(k => {
    const g = records.filter(r => first(r, groupQid) === k);
    const q = LOGIC.QMAP[groupQid];
    const used = g.filter(r => aiUsage(r) === 'used').length;
    const never = g.filter(r => aiUsage(r) === 'never').length;
    const paid = g.filter(r => paidStatus(r) === 'paid' || paidStatus(r) === 'org').length;
    const scoreMap = { A: 5, B: 4, C: 3, D: 2, E: 1 };
    const known = g.filter(r => scoreMap[first(r, 'q5')]);
    const knowAvg = known.length ? Math.round((known.reduce((s, r) => s + scoreMap[first(r, 'q5')], 0) / known.length) * 100) / 100 : 0;
    return {
      key: k, label: optLabel(q, k), n: g.length, used, never,
      usedPct: pct(used, g.length), neverPct: pct(never, g.length),
      paid, paidPct: pct(paid, g.length), knowAvg
    };
  });
}

/** 群体 × 第20题需求(q19：最希望AI帮助自己解决的问题) 分布 */
function groupNeeds(records, groupQid) {
  const q = LOGIC.QMAP[groupQid];
  const keys = q.options.map(o => o.k);
  const needQ = LOGIC.QMAP.q19;
  const groups = keys.map(k => {
    const g = records.filter(r => first(r, groupQid) === k);
    return {
      key: k, label: optLabel(q, k), n: g.length,
      counts: needQ.options.map(o => g.filter(r => Array.isArray(r.answers.q19) && r.answers.q19.includes(o.k)).length)
    };
  });
  return {
    groupQid, groupLabel: groupQid === 'q1' ? '年龄群体' : '身份群体',
    needOptions: needQ.options.map(o => ({ k: o.k, label: o.t })),
    groups
  };
}

/**
 * 通用交叉表：rowQ（须为单选题）× colQ（单选或多选）
 * 单选列：cells.n = 选择该选项人数，base = 行内该题有效作答人数
 * 多选列：cells.n = 选择该选项人数（可多选），pct = n / 行内该题作答人数（合计可 >100%）
 */
function crossTab(records, rowQid, colQid) {
  const rq = LOGIC.QMAP[rowQid], cq = LOGIC.QMAP[colQid];
  if (!rq || !cq || rq.type !== 'single') return null;
  if (cq.type !== 'single' && cq.type !== 'multi') return null;
  const isMulti = cq.type === 'multi';
  const rows = rq.options.map(ro => {
    const g = records.filter(r => first(r, rowQid) === ro.k);
    const answered = g.filter(r => Array.isArray(r.answers[colQid]) && r.answers[colQid].length >= 1 &&
      (isMulti || r.answers[colQid].length === 1));
    const base = answered.length;
    return {
      k: ro.k, label: ro.t, n: g.length, base,
      cells: cq.options.map(co => {
        const n = answered.filter(r => r.answers[colQid].includes(co.k)).length;
        return { k: co.k, label: co.t, n, pct: pct(n, base) };
      })
    };
  });
  return {
    rowQid, colQid, rowType: 'single', colType: cq.type,
    rowTitle: `第${rq.no}题 ${rq.text}`,
    colTitle: `第${cq.no}题 ${cq.text}`,
    cols: cq.options.map(co => ({ k: co.k, label: co.t, exclusive: !!co.exclusive })),
    rows
  };
}

/* -------- 派生变量交叉表（付费状态 / 付费意愿 / 工具×付费方式） -------- */
function derivedCross(records, rowQid, derivedFn, cats) {
  const rq = LOGIC.QMAP[rowQid];
  return {
    rowQid, rowTitle: `第${rq.no}题 ${rq.text}`,
    colKeys: cats.map(c => ({ k: c[0], label: c[1] })),
    rows: rq.options.map(ro => {
      const g = records.filter(r => first(r, rowQid) === ro.k);
      const base = g.filter(r => derivedFn(r) !== 'unknown').length;
      const counts = {};
      cats.forEach(c => { counts[c[0]] = 0; });
      g.forEach(r => { const c = derivedFn(r); if (counts[c] !== undefined) counts[c]++; });
      return {
        k: ro.k, label: ro.t, n: g.length, base,
        cells: cats.map(c => ({ k: c[0], label: c[1], n: counts[c[0]], pct: pct(counts[c[0]], base) }))
      };
    })
  };
}

const PAID_CATS = [['never', '从未付费'], ['paid', '个人付费（任一方式）'], ['org', '仅学校/公司承担'], ['uncertain', '不确定']];
const WILL_CATS = [['willing', '愿意付费'], ['notWilling', '暂时不愿意付费'], ['unsure', '不了解，无法判断']];

/** 不同身份/年龄 × 愿意付费的服务类型（第18题 q17 A-J，多选） */
function payAbilityByGroup(records, groupQid) {
  const gq = LOGIC.QMAP[groupQid];
  const q17 = LOGIC.QMAP.q17;
  const opts17 = q17.options.filter(o => !o.exclusive);
  return {
    groupQid, groupLabel: groupQid === 'q1' ? '年龄群体' : '身份群体',
    needOptions: opts17.map(o => ({ k: o.k, label: o.t })),
    groups: gq.options.map(ko => {
      const g = records.filter(r => first(r, groupQid) === ko.k);
      const answered = g.filter(r => Array.isArray(r.answers.q17) && r.answers.q17.some(k => k >= 'A' && k <= 'J'));
      return {
        key: ko.k, label: ko.t, n: g.length, base: answered.length,
        counts: opts17.map(o => answered.filter(r => r.answers.q17.includes(o.k)).length)
      };
    })
  };
}

/** 不同 AI 工具 × 免费/付费使用方式分布（基于第7题 q7 使用过 & 第13题 q12 使用方式归类） */
function toolPayMode(records) {
  const tools = LOGIC.QMAP.q7.options.filter(o => ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J'].includes(o.k));
  const cats = [['free', '仅免费方式'], ['paid', '含付费方式'], ['org', '学校/公司提供'], ['unknown', '不清楚']];
  return {
    tools: tools.map(o => ({ k: o.k, label: o.t })),
    cats: cats.map(c => ({ k: c[0], label: c[1] })),
    rows: tools.map(t => {
      const used = records.filter(r => Array.isArray(r.answers.q7) && r.answers.q7.includes(t.k));
      const withMode = used.filter(r => { const c = payModeCategory(r); return c && c !== 'never'; });
      const counts = {};
      cats.forEach(c => { counts[c[0]] = 0; });
      withMode.forEach(r => { const c = payModeCategory(r); if (counts[c] !== undefined) counts[c]++; });
      return {
        k: t.k, label: t.t, n: used.length, base: withMode.length,
        cells: cats.map(c => ({ k: c[0], label: c[1], n: counts[c[0]], pct: pct(counts[c[0]], withMode.length) }))
      };
    })
  };
}

/** 付费洞察：免费/会员/API/积分/单位/不清楚付费模式 用户比例 */
function payInsights(records) {
  const ans14 = records.filter(r => Array.isArray(r.answers.q14) && r.answers.q14.length);
  const base = ans14.length;
  const has = (keys) => ans14.filter(r => r.answers.q14.some(k => keys.includes(k))).length;
  const items = [
    { key: 'free', label: '免费用户（从未付费）', n: has(['A']) },
    { key: 'member', label: '会员订阅用户（月度/年度会员）', n: has(['B', 'C']) },
    { key: 'api', label: 'API按量付费用户', n: has(['E']) },
    { key: 'credit', label: '积分/额度购买用户', n: has(['D']) },
    { key: 'org', label: '单位或学校付费用户', n: has(['G']) },
    { key: 'third', label: '第三方平台购买用户', n: has(['F']) },
    { key: 'uncertain', label: '不确定是否付费的用户', n: has(['I']) }
  ].map(x => Object.assign(x, { pct: pct(x.n, base) }));

  const q33 = LOGIC.QMAP.q33;
  const ans33 = records.filter(r => Array.isArray(r.answers.q33) && r.answers.q33.length === 1);
  const cat33 = { A: 0, B: 0, C: 0, D: 0, E: 0 };
  ans33.forEach(r => { if (cat33[r.answers.q33[0]] !== undefined) cat33[r.answers.q33[0]]++; });
  const unclear = cat33.D;
  return {
    base,
    items,
    q33: {
      base: ans33.length,
      options: q33.options.map(o => ({ k: o.k, label: o.t, n: cat33[o.k], pct: pct(cat33[o.k], ans33.length) })),
      unclear: { n: unclear, pct: pct(unclear, ans33.length), label: '完全不清楚付费模式' }
    }
  };
}

/* ---------------- 汇总入口 ---------------- */
function buildStats(allRecords, filters) {
  const isEffective = r => dataTypeOf(r) === 'formal';
  const validAll = allRecords.filter(isEffective);
  const filteredAll = filterRecords(allRecords, filters);
  const records = filteredAll.filter(isEffective); // 统计只用正式有效答卷（排除测试/无效数据）

  const today = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
  const d7 = new Date(Date.now() + 8 * 3600 * 1000 - 6 * 86400 * 1000).toISOString().slice(0, 10);

  const dists = {};
  SCHEMA.questions.forEach(q => {
    if (q.type === 'text') return; // 开放反馈为自由文本，不做选项分布
    if (q.type === 'single') dists[q.id] = singleDist(records, q);
    else if (q.type === 'multi') dists[q.id] = multiDist(records, q);
    else dists[q.id] = matrixDist(records, q);
  });

  // ---- v1.2：填写时长与质量统计（正式有效答卷口径） ----
  const BUCKETS = [
    { k: 'b1', label: '<1分钟', min: 0, max: 60 },
    { k: 'b2', label: '1—2分钟', min: 60, max: 120 },
    { k: 'b3', label: '2—4分钟', min: 120, max: 240 },
    { k: 'b4', label: '4—6分钟', min: 240, max: 360 },
    { k: 'b5', label: '6—10分钟', min: 360, max: 600 },
    { k: 'b6', label: '10—20分钟', min: 600, max: 1200 },
    { k: 'b7', label: '20分钟以上', min: 1200, max: Infinity }
  ];
  const bucketize = (vals) => BUCKETS.map(b => ({ k: b.k, label: b.label, n: vals.filter(v => v >= b.min && v < b.max).length }));
  const withElapsed = records.filter(r => Number.isFinite(r.elapsedSeconds));
  const elapsedVals = withElapsed.map(r => r.elapsedSeconds);
  const activeVals = records.filter(r => Number.isFinite(r.activeSeconds)).map(r => r.activeSeconds);
  const median = arr => { if (!arr.length) return null; const s2 = arr.slice().sort((x, y) => x - y); const m = Math.floor(s2.length / 2); return s2.length % 2 ? s2[m] : Math.round((s2[m - 1] + s2[m]) / 2); };
  const mean = arr => arr.length ? Math.round(arr.reduce((x, y) => x + y, 0) / arr.length) : null;
  const byBranch = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K'].map(k => {
    const g = records.filter(r => first(r, 'q2') === k && Number.isFinite(r.elapsedSeconds));
    if (!g.length) return null;
    const o = LOGIC.QMAP && LOGIC.QMAP.q2 ? (LOGIC.QMAP.q2.options.find(x => x.k === k) || {}) : {};
    return { k, label: o.t || k, n: g.length, medianSeconds: median(g.map(r => r.elapsedSeconds)), meanSeconds: mean(g.map(r => r.elapsedSeconds)) };
  }).filter(Boolean);
  const timingStats = {
    base: withElapsed.length,
    elapsedBuckets: bucketize(elapsedVals),
    activeBuckets: bucketize(activeVals),
    elapsedMedianSeconds: median(elapsedVals),
    elapsedMeanSeconds: mean(elapsedVals),
    byBranch,
    anomaly: {
      short: records.filter(r => r.timeQualityFlag === 'short').length,
      long: records.filter(r => r.timeQualityFlag === 'long').length,
      incomplete: records.filter(r => (r.timeQualityFlag || 'incomplete') === 'incomplete').length,
      timeReview: records.filter(r => r.timeQualityFlag === 'review').length,
      answerReview: records.filter(r => r.qualityFlag === 'answerReview').length,
      manualReview: records.filter(r => r.manualReview === true).length,
      overallReview: records.filter(r => r.timeQualityFlag === 'review' || r.qualityFlag === 'answerReview' || r.manualReview === true).length
    },
    qualityStates: [
      { key: 'normal', label: '暂无明显异常', n: records.filter(r => r.manualReview !== true && r.qualityFlag !== 'answerReview' && (r.timeQualityFlag || 'normal') === 'normal').length },
      { key: 'short', label: '时间偏短', n: records.filter(r => r.manualReview !== true && r.qualityFlag !== 'answerReview' && r.timeQualityFlag === 'short').length },
      { key: 'long', label: '时间偏长', n: records.filter(r => r.manualReview !== true && r.qualityFlag !== 'answerReview' && r.timeQualityFlag === 'long').length },
      { key: 'incomplete', label: '计时数据不完整', n: records.filter(r => r.manualReview !== true && r.qualityFlag !== 'answerReview' && (r.timeQualityFlag || 'incomplete') === 'incomplete').length },
      { key: 'answerReview', label: '答案逻辑待复核', n: records.filter(r => r.manualReview !== true && r.qualityFlag === 'answerReview').length },
      { key: 'overallReview', label: '综合质量待复核', n: records.filter(r => r.manualReview === true || r.timeQualityFlag === 'review' || r.qualityFlag === 'answerReview').length }
    ]
  };

  // 免费/付费方式归类（第13题 q12：使用方式）
  const pmLabels = { free: '仅使用免费方式', paid: '包含付费方式', org: '学校/公司提供账号', unknown: '不清楚使用方式', never: '从未使用过AI' };
  const pmCounts = { free: 0, paid: 0, org: 0, unknown: 0, never: 0 };
  let pmBase = 0;
  records.forEach(r => { const c = payModeCategory(r); if (c) { pmCounts[c]++; pmBase++; } });
  const freePaid = { base: pmBase, parts: Object.keys(pmLabels).map(k => ({ key: k, label: pmLabels[k], n: pmCounts[k], pct: pct(pmCounts[k], pmBase) })) };

  const usageSummary = (recs) => ({
    total: recs.length,
    used: recs.filter(r => aiUsage(r) === 'used').length,
    never: recs.filter(r => aiUsage(r) === 'never').length,
    uncertain: recs.filter(r => aiUsage(r) === 'uncertain').length,
    paid: recs.filter(r => paidStatus(r) === 'paid').length,
    org: recs.filter(r => paidStatus(r) === 'org').length
  });

  const versions = Array.from(new Set(allRecords.map(r => r.version))).sort();
  if (!versions.includes(SCHEMA.version)) versions.push(SCHEMA.version);

  return {
    generatedAt: new Date().toISOString(),
    schemaVersion: SCHEMA.version,
    threshold: THRESHOLD,
    timingStats,
    meta: {
      allSubmissions: allRecords.length,
      validAll: validAll.length,
      formalAll: validAll.length,
      testAll: allRecords.filter(r => dataTypeOf(r) === 'test').length,
      invalidAll: allRecords.filter(r => dataTypeOf(r) === 'invalid').length,
      filteredAll: filteredAll.length,
      valid: records.length,
      filteredTest: filteredAll.filter(r => dataTypeOf(r) === 'test').length,
      invalid: filteredAll.filter(r => dataTypeOf(r) === 'invalid').length,
      today: validAll.filter(r => r.date === today).length,
      last7Days: validAll.filter(r => r.date >= d7).length,
      versions,
      versionCounts: versions.map(v => ({ version: v, n: validAll.filter(r => r.version === v).length }))
    },
    usage: usageSummary(records),
    dists,
    freePaid,
    payInsights: payInsights(records),
    cross: {
      ageUsage: usedGroup(records, 'q1', AGE_KEYS),
      identityUsage: usedGroup(records, 'q2', LOGIC.QMAP.q2.options.map(o => o.k)),
      ageNeeds: groupNeeds(records, 'q1'),
      identityNeeds: groupNeeds(records, 'q2'),
      // ---- v1.1 新增交叉分析（原始计数表，前端按图表类型渲染） ----
      ageFreq: crossTab(records, 'q1', 'q8'),                 // 第1题年龄 × 第8题使用频率
      identityTools: crossTab(records, 'q2', 'q7'),           // 第2题身份 × 第7题实际使用过的AI工具（多选）
      freqPaid: derivedCross(records, 'q8', paidStatus, PAID_CATS),     // 使用频率 × 第15题 q14 派生付费情况
      awareWilling: derivedCross(records, 'q5', willingStatus, WILL_CATS), // 第5题 AI认知 × 第18题 q17 派生付费意愿
      spendPrice: crossTab(records, 'q27', 'q28'),            // 第28题 q27 过去一年真实消费 × 第29题 q28 可接受价格
      prefService: crossTab(records, 'q1', 'q29'),            // 第1题年龄 × 第30题 q29 更喜欢的AI服务方式
      payAbilityAge: payAbilityByGroup(records, 'q1'),        // 不同年龄 × 愿意付费的能力
      payAbilityIdentity: payAbilityByGroup(records, 'q2'),   // 不同身份 × 愿意付费的能力
      toolPayMode: toolPayMode(records)                       // 不同工具 × 免费/付费使用方式
    }
  };
}

/** 匿名漏斗聚合：仅基于会话级事件（打开/开始答题/部分完成/部分退出/分支/成功提交） */
function buildFunnel(sessions) {
  const list = Array.isArray(sessions) ? sessions : [];
  const evOf = s => (s && s.events) || {};
  const count = fn => list.filter(fn).length;
  const sumObj = obj => Object.values(obj || {}).reduce((a, b) => a + (Number(b) || 0), 0);
  const avg = arr => arr.length ? Math.round(arr.reduce((a, b) => a + b, 0) / arr.length) : null;
  const parts = [1, 2, 3, 4, 5, 6].map(no => ({
    no,
    completed: count(s => !!evOf(s).partComplete && !!evOf(s).partComplete[String(no)]),
    exits: list.reduce((a, s) => a + (Number((evOf(s).partExit || {})[String(no)]) || 0), 0)
  }));
  const branchLabels = (LOGIC.QMAP.q2 ? LOGIC.QMAP.q2.options : []).reduce((m, o) => { m[o.k] = o.t; return m; }, {});
  const branches = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K'].map(k => ({
    k,
    label: branchLabels[k] || k,
    completed: count(s => (!!evOf(s).branchComplete && !!evOf(s).branchComplete[k]) || (s.submitted === true && s.branch === k))
  })).filter(b => b.completed > 0);
  const submittedSessions = list.filter(s => s && s.submitted === true);
  return {
    totalSessions: list.length,
    opened: count(s => !!evOf(s).opened),
    started: count(s => !!evOf(s).started),
    submitted: submittedSessions.length,
    avgElapsedSeconds: avg(submittedSessions.map(s => s.elapsedSeconds).filter(Number.isFinite)),
    avgActiveSeconds: avg(submittedSessions.map(s => s.activeSeconds).filter(Number.isFinite)),
    partExitsTotal: list.reduce((a, s) => a + sumObj(evOf(s).partExit), 0),
    parts,
    branches
  };
}

module.exports = {
  THRESHOLD, pct, aiUsage, paidStatus, willingStatus, payModeCategory, payInsights, dataTypeOf,
  parseFilters, matches, filterRecords, buildStats, buildFunnel, crossTab, singleDist, multiDist, matrixDist
};
