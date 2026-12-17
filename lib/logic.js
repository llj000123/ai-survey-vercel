/*
 * 问卷逻辑（前后端共用）
 * ------------------------------------------------------------
 * 负责：选项互斥 / 最多选N项 / 分支跳转 / 必填校验 / 未成年人判定。
 * 服务端在写入前会再跑一遍 validate()，不信任前端提交的结果。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./schema.js'));
  else root.AI_SURVEY_LOGIC = factory(root.AI_SURVEY_SCHEMA);
})(typeof self !== 'undefined' ? self : this, function (SCHEMA) {
  'use strict';

  var QMAP = {};
  SCHEMA.questions.forEach(function (q) { QMAP[q.id] = q; });

  function first(arr) { return Array.isArray(arr) && arr.length ? arr[0] : null; }

  /** 从第7题判断是否“从未使用过AI工具” */
  function neverUsed(answers) {
    var v = answers && answers.q7;
    return Array.isArray(v) && v.indexOf('L') >= 0;
  }

  /**
   * 根据身份（第2题）与年龄（第1题）决定进入哪一道人群分支题。
   * 中学生(A/B)→q20；大专/本科/研究生(C/D/E)→q21；企业职员(F)→q22；
   * 个体经营者/自由职业者(G/H)→q23；退休人员(J)→q24；
   * 家庭照护者/其他(I/K) 且年龄60岁及以上(H)→q24，其余无分支。
   * 年龄与身份不匹配时不修改原始选择，仅按身份优先进入分支。
   */
  function branchQuestion(answers) {
    var identity = first(answers && answers.q2);
    var age = first(answers && answers.q1);
    switch (identity) {
      case 'A': case 'B': return 'q20';
      case 'C': case 'D': case 'E': return 'q21';
      case 'F': return 'q22';
      case 'G': case 'H': return 'q23';
      case 'J': return 'q24';
      case 'I': case 'K': return age === 'H' ? 'q24' : null;
      default: return null;
    }
  }

  var BRANCH_IDS = ['q20', 'q21', 'q22', 'q23', 'q24'];
  // 使用深度题：从未使用AI时跳过频率/设备/用途/自评/使用方式/收费模式认知/付费经历/支出/未付费原因
  // （q8–q16 全部跳过；q33 收费模式认知、q17 付费意愿、q18/q19 需求与痛点、q25–q32 需求判断仍保留）
  var DEPTH_IDS = ['q8', 'q9', 'q10', 'q11', 'q12', 'q13', 'q14', 'q15', 'q16'];

  /** v1.1：第15题（q14，实际付费经历）是否表明“从未购买过AI付费服务”（含仅选择学校/公司承担） */
  function isNeverPaid(q14Value) {
    var v = Array.isArray(q14Value) ? q14Value : [];
    if (!v.length) return false;
    if (v.indexOf('A') >= 0) return true;
    return v.every(function (k) { return k === 'G'; });
  }

  /** 某题在当前答案下是否适用（v1.2 完整跳题逻辑） */
  function isApplicable(qid, answers) {
    if (BRANCH_IDS.indexOf(qid) >= 0) return branchQuestion(answers) === qid;
    // 从未使用AI：所有使用深度/付费经历题都不适用
    if (DEPTH_IDS.indexOf(qid) >= 0 && neverUsed(answers)) return false;
    // 付费相关：只有从未付费（含仅由学校/公司承担）才展示“未付费原因”
    if (qid === 'q16') {
      if (neverUsed(answers)) return false;
      return isNeverPaid(answers && answers.q14);
    }
    return true;
  }

  function applicableIds(answers) {
    return SCHEMA.questions.filter(function (q) { return isApplicable(q.id, answers); })
      .map(function (q) { return q.id; });
  }

  /** 某题在当前答案下是否必填：身份分支需求题（适用时）必答，其余按 schema.required */
  function isRequired(q, answers) {
    var qid = typeof q === 'string' ? q : (q && q.id);
    if (BRANCH_IDS.indexOf(qid) >= 0) return branchQuestion(answers) === qid;
    return !!(q && q.required);
  }

  /** 未成年人：12岁及以下 / 13—15岁 / 16—17岁 */
  function isMinor(answers) {
    var age = first(answers && answers.q1);
    return age === 'A' || age === 'B' || age === 'C';
  }

  function optionMap(q) {
    var m = {};
    if (q.options) q.options.forEach(function (o) { m[o.k] = o; });
    return m;
  }

  /**
   * 规范化单题答案：
   * - 只保留合法选项键、去重、保持原顺序
   * - 互斥项被选中时，只保留互斥项
   * - 多选题超过 maxSelect 时截断（validate 会另行报错）
   * 返回 undefined 表示未作答
   */
  function normalizeAnswer(q, value) {
    if (value === undefined || value === null) return undefined;
    if (q.type === 'single') {
      var v = Array.isArray(value) ? value[0] : value;
      return (typeof v === 'string' && value !== '' && q.options.some(function (o) { return o.k === v; })) ? [v] : undefined;
    }
    if (q.type === 'multi') {
      if (!Array.isArray(value)) return undefined;
      var seen = {}, out = [];
      value.forEach(function (k) { if (typeof k === 'string' && !seen[k]) { seen[k] = 1; out.push(k); } });
      out = out.filter(function (k) { return q.options.some(function (o) { return o.k === k; }); });
      var ex = out.filter(function (k) { return q.options.some(function (o) { return o.k === k && o.exclusive; }); });
      if (ex.length) return [ex[0]];
      return out.length ? out : undefined;
    }
    if (q.type === 'matrix') {
      if (typeof value !== 'object' || Array.isArray(value)) return undefined;
      var obj = {}, any = false;
      q.rows.forEach(function (r) {
        var c = value[r[0]];
        if (typeof c === 'string' && q.cols.some(function (col) { return col[0] === c; })) { obj[r[0]] = c; any = true; }
      });
      return any ? obj : undefined;
    }
    if (q.type === 'text') {
      // 开放反馈（选填）：仅保留普通文本，去控制字符，限长
      if (typeof value !== 'string') return undefined;
      var t = value.replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, '').replace(/\s+/g, ' ').trim();
      if (!t) return undefined;
      var max = q.maxLength || 200;
      return t.slice(0, max);
    }
    return undefined;
  }

  /** 答案是否已完整作答 */
  function isAnswered(q, value) {
    if (value === undefined || value === null) return false;
    if (q.type === 'single') return Array.isArray(value) && value.length === 1;
    if (q.type === 'multi') return Array.isArray(value) && value.length >= 1;
    if (q.type === 'matrix') {
      return q.rows.every(function (r) { return typeof value[r[0]] === 'string' && value[r[0]] !== ''; });
    }
    if (q.type === 'text') return typeof value === 'string' && value.length > 0;
    return false;
  }

  /**
   * 完整校验（服务端权威校验 + 前端提交前检查）
   * 返回 { ok, errors:[{qid,message}], cleaned:{qid:answer}, notApplicable:[qid], minor, guardianConsent }
   */
  function validate(answers, consent) {
    answers = answers && typeof answers === 'object' ? answers : {};
    var errors = [];
    var cleaned = {};
    var notApplicable = [];

    SCHEMA.questions.forEach(function (q) {
      if (!isApplicable(q.id, answers)) {
        notApplicable.push(q.id);
        return;
      }
      var raw = answers[q.id];
      // 原始值合法性检查（截断前）
      if (q.type === 'multi' && Array.isArray(raw)) {
        var exCount = raw.filter(function (k) {
          return q.options.some(function (o) { return o.k === k && o.exclusive; });
        }).length;
        var uniq = raw.filter(function (k, i, a) { return a.indexOf(k) === i; });
        if (exCount === 0 && q.maxSelect && uniq.length > q.maxSelect) {
          errors.push({ qid: q.id, message: '第' + q.no + '题最多选择' + q.maxSelect + '项，当前选择了' + uniq.length + '项' });
        }
      }
      var v = normalizeAnswer(q, raw);
      if (isRequired(q, answers) && !isAnswered(q, v)) {
        errors.push({ qid: q.id, message: '第' + q.no + '题尚未完整作答' });
        return;
      }
      if (v !== undefined) cleaned[q.id] = v;
    });

    var minor = isMinor(answers);
    var guardianConsent = !!(consent && consent.guardian === true);
    if (minor && !guardianConsent) {
      errors.push({ qid: '__consent', message: '未满18岁的受访者须先获得监护人知情同意' });
    }

    return {
      ok: errors.length === 0,
      errors: errors,
      cleaned: cleaned,
      notApplicable: notApplicable,
      minor: minor,
      guardianConsent: minor ? guardianConsent : null
    };
  }

  return {
    QMAP: QMAP,
    first: first,
    neverUsed: neverUsed,
    isNeverPaid: isNeverPaid,
    branchQuestion: branchQuestion,
    isApplicable: isApplicable,
    applicableIds: applicableIds,
    isRequired: isRequired,
    isMinor: isMinor,
    normalizeAnswer: normalizeAnswer,
    isAnswered: isAnswered,
    validate: validate
  };
});
