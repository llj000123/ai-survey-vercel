/* 管理后台：登录、统计概览、筛选、交叉分析、答卷明细、备份恢复 */
(function () {
  'use strict';
  const SCHEMA = window.AI_SURVEY_SCHEMA;
  const LOGIC = window.AI_SURVEY_LOGIC;
  const { $, esc, api, toast, qs } = window.App;
  const QMAP = {};
  SCHEMA.questions.forEach(q => { QMAP[q.id] = q; });
  // 题号统一由当前 v1.1 题库推导，避免硬编码题号与 qid 错位
  const QNo = qid => { const q = QMAP[qid]; return q ? q.no : qid; };

  const state = {
    filters: null, stats: null,
    respPage: 1, respSize: 20, respTotal: 0, respQ: '',
    respRecords: {}, crossRow: 'q1', crossCol: 'q14'
  };

  /* ---------- 标签与文本 ---------- */
  function optLabel(q, k) {
    if (q.type === 'matrix') {
      const r = q.rows.find(x => x[0] === k);
      return r ? r[1] : k;
    }
    const o = (q.options || []).find(x => x.k === k);
    return o ? o.t : k;
  }

  function questionStatus(rec, q) {
    if ((rec.notApplicable || []).includes(q.id)) return 'na';
    const v = rec.answers && rec.answers[q.id];
    if (v === undefined || v === null) return 'empty';
    if (q.type === 'matrix') return q.rows.every(r => v[r[0]]) ? 'answered' : 'empty';
    return (Array.isArray(v) && v.length) ? 'answered' : 'empty';
  }

  function answerText(rec, q) {
    const st = questionStatus(rec, q);
    if (st === 'na') return '不适用（该题未向此受访者展示）';
    if (st === 'empty') return '未填写';
    const v = rec.answers[q.id];
    if (q.type === 'matrix') return q.rows.map(r => `${r[0]}. ${r[1]}：${optLabel({ options: q.cols.map(c => ({ k: c[0], t: c[1] })) }, v[r[0]])}`).join('；');
    return v.map(k => `${k}. ${optLabel(q, k)}`).join('；');
  }

  /* ---------- 登录 ---------- */
  function showLogin(msg) {
    $('#login-view').classList.remove('hidden');
    $('#app-view').classList.add('hidden');
    $('#btn-logout').classList.add('hidden');
    if (msg) $('#login-alert').innerHTML = `<div class="alert err">${esc(msg)}</div>`;
    const p = $('#login-password');
    if (p) p.focus();
  }

  async function doLogin(e) {
    e.preventDefault();
    const btn = $('#login-btn');
    const pw = $('#login-password').value;
    if (!pw) return;
    btn.disabled = true; btn.textContent = '登录中…';
    $('#login-alert').innerHTML = '';
    try {
      await api('/api/admin/login', { method: 'POST', body: { password: pw } });
      const next = new URLSearchParams(location.search).get('next');
      if (next && next.startsWith('/') && !next.startsWith('//')) { location.replace(next); return; }
      await showApp();
    } catch (err) {
      $('#login-alert').innerHTML = `<div class="alert err">${esc(err.message)}</div>`;
      btn.disabled = false; btn.textContent = '登录';
    }
  }

  async function logout() {
    try { await api('/api/admin/logout', { method: 'POST' }); } catch (e) { /* ignore */ }
    location.reload();
  }

  function handleErr(e) {
    if (e.status === 401) { window.App.showLoginGuard('登录已过期，请重新登录'); return; }
    toast(e.message || '操作失败', 'err');
  }

  /* ---------- 概览 ---------- */
  function renderKpis(meta) {
    const items = [
      { label: '总提交量', val: meta.allSubmissions, sub: `正式 ${meta.formalAll} · 测试 ${meta.testAll} · 无效 ${meta.invalidAll}` },
      { label: '正式有效答卷', val: meta.validAll, sub: '已排除测试/无效数据' },
      { label: '测试数据', val: meta.testAll, sub: '默认不纳入统计与导出' },
      { label: '当前筛选正式有效', val: meta.valid, sub: `筛选范围内记录 ${meta.filteredAll} 条` },
      { label: '近7天新增', val: meta.last7Days, sub: '仅统计正式数据' }
    ];
    $('#kpis').innerHTML = items.map(k =>
      `<div class="kpi"><div class="k-label">${esc(k.label)}</div><div class="k-val">${k.val}</div><div class="k-sub">${esc(k.sub)}</div></div>`
    ).join('');
  }

  function barRows(d) {
    if (!d || !d.base) return '<div class="empty-state">暂无有效数据</div>';
    return `<div style="display:flex;flex-direction:column;gap:8px">` + d.options.map(o => {
      const w = Math.max(0, Math.min(100, o.pct));
      return `<div>
        <div style="display:flex;justify-content:space-between;gap:8px;font-size:13px;margin-bottom:2px">
          <span>${esc(o.k)}. ${esc(o.label)}${o.exclusive ? ' <span class="pill">互斥项</span>' : ''}</span>
          <span class="muted" style="white-space:nowrap"><b style="color:var(--ink)">${o.n}</b> 人 · ${o.pct}%</span>
        </div>
        <div style="height:6px;background:#eef2f8;border-radius:999px;overflow:hidden"><div style="height:100%;width:${w}%;background:var(--brand);border-radius:999px"></div></div>
      </div>`;
    }).join('') + `</div>
      <div class="small muted" style="margin-top:10px">作答人数 ${d.base}${d.na ? ' · 不适用 ' + d.na : ''}${d.missing ? ' · 未填写 ' + d.missing : ''}${d.maxSelect ? ' · 最多选' + d.maxSelect + '项' : ''}</div>`;
  }

  function matrixTable(d) {
    if (!d || !d.base) return '<div class="empty-state">暂无有效数据</div>';
    return `<div class="table-scroll"><table class="data"><thead><tr><th>项目</th>${d.cols.map(c => `<th class="num">${esc(c.k)}. ${esc(c.label)}</th>`).join('')}<th class="num">均值</th></tr></thead><tbody>` +
      d.rows.map(r => `<tr><td>${esc(r.k)}. ${esc(r.label)}</td>${r.cols.map(c => `<td class="num">${c.n}（${c.pct}%）</td>`).join('')}<td class="num">${r.mean}</td></tr>`).join('') +
      `</tbody></table></div><div class="small muted" style="margin-top:8px">作答人数 ${d.base}${d.na ? ' · 不适用 ' + d.na : ''}</div>`;
  }

  function distCard(title, qid) {
    const d = state.stats.dists[qid];
    const Q = QMAP[qid];
    if (!d) return '';
    return `<div class="card">
      <div style="font-weight:600;margin-bottom:2px">${esc(title)}</div>
      <div class="small muted" style="margin-bottom:10px">第${Q.no}题 ${esc(Q.text)}</div>
      ${d.type === 'matrix' ? matrixTable(d) : barRows(d)}
    </div>`;
  }

  function payInsightCard() {
    const pi = state.stats.payInsights;
    if (!pi) return '';
    const bar = (label, n, p, color) => '<div><div style="display:flex;justify-content:space-between;gap:8px;font-size:13px;margin-bottom:2px"><span>' + esc(label) + '</span><span class="muted" style="white-space:nowrap"><b style="color:var(--ink)">' + n + '</b> 人 · ' + p + '%</span></div><div style="height:6px;background:#eef2f8;border-radius:999px;overflow:hidden"><div style="height:100%;width:' + Math.max(0, Math.min(100, p)) + '%;background:' + color + ';border-radius:999px"></div></div></div>';
    const rows = pi.items.map(it => bar(it.label, it.n, it.pct, 'var(--brand)')).join('');
    return '<div class="card"><div style="font-weight:600;margin-bottom:2px">付费用户结构（v1.1 付费洞察）</div><div class="small muted" style="margin-bottom:10px">基于第' + QNo('q14') + '题多选实际付费经历（样本基数 ' + pi.base + ' 人）与第' + QNo('q33') + '题收费模式认知（样本基数 ' + pi.q33.base + ' 人）；多选各项占比合计可超过100%</div><div style="display:flex;flex-direction:column;gap:8px">' + rows + bar(pi.q33.unclear.label + '（第' + QNo('q33') + '题选D）', pi.q33.unclear.n, pi.q33.unclear.pct, '#e8a33d') + '</div></div>';
  }

  function renderDists() {
    const core = [
      ['年龄群体分布（第' + QNo('q1') + '题）', 'q1'], ['身份群体分布（第' + QNo('q2') + '题）', 'q2'],
      ['AI工具认知程度（第' + QNo('q5') + '题）', 'q5'], ['实际使用过的AI工具（第' + QNo('q7') + '题，多选）', 'q7'],
      ['AI工具使用频率（第' + QNo('q8') + '题）', 'q8'], ['付费情况（第' + QNo('q14') + '题，实际付费经历·多选）', 'q14'],
      ['收费模式认知（第' + QNo('q33') + '题，v1.1新增）', 'q33'],
      ['每月AI个人支出（第' + QNo('q15') + '题，仅个人承担）', 'q15'], ['未付费原因（第' + QNo('q16') + '题，仅从未付费者）', 'q16'],
      ['最希望AI解决的问题（第' + QNo('q19') + '题，最多选3项）', 'q19'],
      ['可接受的服务价格（第' + QNo('q28') + '题）', 'q28'], ['免费与付费方式分布（第' + QNo('q12') + '题，使用方式）', 'q12']
    ];
    $('#dist-grid').innerHTML = payInsightCard() + core.map(x => distCard(x[0], x[1])).join('');

    // 全部题目
    $('#all-dists').innerHTML = SCHEMA.questions.map(q => {
      const d = state.stats.dists[q.id];
      if (!d) { // text 等无选项分布的题目（如 v1.2 q34 开放反馈）
        const typeLabel = q.type === 'text' ? '开放文本（选填）' : q.type;
        return `<div style="margin-bottom:18px">
          <div style="font-weight:600">第${q.no}题 ${esc(q.text)}</div>
          <div class="small muted" style="margin:4px 0 8px">题型：${esc(typeLabel)}</div>
          <div class="small muted">开放题为自由文本，不做选项分布；请在答卷明细中查看原文，导出文件包含该列。</div>
        </div>`;
      }
      return `<div style="margin-bottom:18px">
        <div style="font-weight:600">第${q.no}题 ${esc(q.text)}</div>
        <div class="small muted" style="margin:4px 0 8px">题型：${q.type === 'single' ? '单选' : q.type === 'multi' ? '多选' + (q.maxSelect ? '（最多' + q.maxSelect + '项）' : '') : q.type === 'matrix' ? '矩阵单选' : esc(q.type)}</div>
        ${d.type === 'matrix' ? matrixTable(d) : `<div class="table-scroll"><table class="data"><thead><tr><th>选项</th><th class="num">人数</th><th class="num">占比</th></tr></thead><tbody>` +
          (d.base ? d.options.map(o => `<tr><td>${esc(o.k)}. ${esc(o.label)}${o.exclusive ? ' <span class="pill">互斥项</span>' : ''}</td><td class="num">${o.n}</td><td class="num">${o.pct}%</td></tr>`).join('') : `<tr><td colspan="3" class="muted">暂无有效数据</td></tr>`) +
          `</tbody></table></div><div class="small muted" style="margin-top:6px">作答人数 ${d.base}${d.na ? ' · 不适用 ' + d.na : ''}${d.missing ? ' · 未填写 ' + d.missing : ''}${q.id === 'q12' ? '（多选题，占比合计可超过100%）' : ''}</div>`}
      </div>`;
    }).join('');
  }

  /* ---------- 交叉分析 ---------- */
  function initCrossSelectors() {
    const singles = SCHEMA.questions.filter(q => q.type === 'single');
    const cols = SCHEMA.questions.filter(q => q.type === 'single' || q.type === 'multi');
    const mk = list => list.map(q => `<option value="${q.id}">第${q.no}题 ${esc(q.text.length > 18 ? q.text.slice(0, 18) + '…' : q.text)}${q.type === 'multi' ? '（多选）' : ''}</option>`).join('');
    const row = $('#cross-row'), col = $('#cross-col');
    row.innerHTML = mk(singles); col.innerHTML = mk(cols);
    row.value = state.crossRow; col.value = state.crossCol;
  }

  async function loadCross() {
    state.crossRow = $('#cross-row').value;
    state.crossCol = $('#cross-col').value;
    const box = $('#cross-result');
    box.innerHTML = '<div class="empty-state">计算中…</div>';
    try {
      const data = await api('/api/admin/crosstab' + qs(Object.assign({ row: state.crossRow, col: state.crossCol }, state.filters)));
      const t = data.table;
      if (!t.rows.some(r => r.n > 0)) {
        box.innerHTML = '<div class="empty-state"><div class="big">∅</div>当前筛选条件下暂无有效答卷</div>';
        return;
      }
      box.innerHTML = `<div class="small muted" style="margin-bottom:8px">行：${esc(t.rowTitle)} ｜ 列：${esc(t.colTitle)} ｜ 单元格：人数（行内占比）｜ 样本量 &lt; ${state.stats.threshold} 的行已标注，仅供参考</div>
        <table class="data"><thead><tr><th>${esc(t.rowTitle)}</th><th class="num">样本量</th>${t.cols.map(c => `<th class="num">${esc(c.k)}. ${esc(c.label)}</th>`).join('')}</tr></thead><tbody>` +
        t.rows.map(r => {
          const low = r.n > 0 && r.n < state.stats.threshold;
          return `<tr${low ? ' style="background:#fffaf0"' : ''}><td>${esc(r.k)}. ${esc(r.label)}${low ? ' <span class="pill warn">样本少</span>' : ''}</td><td class="num"><b>${r.n}</b></td>` +
            r.cells.map(c => `<td class="num">${r.n ? c.n + '（' + c.pct + '%）' : '-'}</td>`).join('') + '</tr>';
        }).join('') + '</tbody></table>';
    } catch (e) {
      handleErr(e);
      box.innerHTML = `<div class="empty-state">${esc(e.message || '加载失败')}</div>`;
    }
  }

  /* ---------- 答卷明细 ---------- */
  function recordDataType(r) {
    if (r.valid !== true) return 'invalid';
    if (r.test) return 'test';
    return 'formal';
  }
  function dataTypePill(r) {
    const t = recordDataType(r);
    if (t === 'test') return '<span class="pill warn">测试数据</span>';
    if (t === 'invalid') return '<span class="pill err">无效数据</span>';
    return '<span class="pill ok">正式数据</span>';
  }
  function includeInStats(r) { return recordDataType(r) === 'formal'; }

  /* ---------- 填写计时（隐藏式，受访者不可见） ---------- */
  const TIME_FLAG_LABELS = { normal: '暂无明显异常', short: '时间偏短', long: '时间偏长', incomplete: '计时数据不完整', review: '综合质量待复核' };
  /* v1.2 内容质量（与计时互相独立；综合提示由三者合成） */
  const QUALITY_FLAG_LABELS = { ok: '暂无明显异常', answerReview: '答案逻辑待复核' };
  function adminOverallQuality(r) {
    if (r.manualReview === true || r.timeQualityFlag === 'review') return '综合质量待复核';
    if (r.qualityFlag === 'answerReview') return '答案逻辑待复核';
    if (r.timeQualityFlag === 'short') return '时间偏短';
    if (r.timeQualityFlag === 'long') return '时间偏长';
    if ((r.timeQualityFlag || 'incomplete') === 'incomplete' && r.version === 'v1.2') return '计时数据不完整';
    return '暂无明显异常';
  }
  function qualityPill(r) {
    const t = adminOverallQuality(r);
    const cls = t === '暂无明显异常' ? 'ok' : 'warn';
    return '<span class="pill ' + cls + '">' + esc(t) + '</span>';
  }
  function renderAnalysis(stats) {
    const qBox = document.getElementById('quality-analysis');
    if (qBox) {
      const qs = (stats.timingStats && stats.timingStats.qualityStates) || [];
      qBox.innerHTML = qs.length ? '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:10px">' +
        qs.map(x => '<div style="border:1px solid var(--line);border-radius:10px;padding:10px 12px"><div class="small muted">' + esc(x.label) + '</div><div style="font-size:22px;font-weight:700;margin-top:4px">' + Number(x.n || 0) + '</div></div>').join('') + '</div>' +
        '<div class="small muted" style="margin-top:8px">六态为互斥/叠加提示口径：前四项为时间质量，答案逻辑待复核单列，综合质量待复核包含人工标记、时间待复核或答案逻辑待复核。各项只标记不自动判无效，不影响统计口径。</div>' : '<div class="empty-state">暂无质量数据</div>';
    }
    const fBox = document.getElementById('funnel-analysis');
    if (!fBox) return;
    const f = stats.funnel || { opened: 0, started: 0, submitted: 0, parts: [], branches: [], totalSessions: 0, partExitsTotal: 0 };
    const steps = [
      { label: '打开问卷', n: f.opened || 0 },
      { label: '开始答题', n: f.started || 0 },
      { label: '成功提交', n: f.submitted || 0 }
    ];
    const max = Math.max(1, ...steps.map(s => s.n));
    const pctOf = (a, b) => b > 0 ? Math.round((a / b) * 1000) / 10 + '%' : '—';
    let html = '<div class="small muted">统计口径：匿名会话级事件（打开 / 首次操作开始 / 部分完成 / 部分退出 / 分支 / 成功提交），不记录逐题选择与按键内容；退出次数为轻量估算。</div>';
    html += '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:10px;margin-top:10px;align-items:end">' + steps.map((s, i) => {
      const prev = i > 0 ? steps[i - 1].n : null;
      return '<div><div class="small">' + s.label + '</div><div style="background:#eef2f7;border-radius:8px;height:16px;margin:4px 0"><div style="background:var(--brand);height:16px;border-radius:8px;width:' + Math.round((s.n / max) * 100) + '%"></div></div><div><b style="font-size:20px">' + s.n + '</b>' + (prev != null ? ' <span class="small muted">转化 ' + pctOf(s.n, prev) + '</span>' : '') + '</div></div>';
    }).join('') + '</div>';
    html += '<div class="small" style="margin-top:10px">成功提交平均总填写时长：<b>' + (f.avgElapsedSeconds != null ? fmtDuration(f.avgElapsedSeconds) : '—') + '</b> · 平均有效活跃时长：<b>' + (f.avgActiveSeconds != null ? fmtDuration(f.avgActiveSeconds) : '—') + '</b> · 部分退出上报合计：' + (f.partExitsTotal || 0) + ' 次</div>';
    const parts = f.parts || [];
    if (parts.some(p => p.completed || p.exits)) {
      html += '<div class="small" style="margin-top:10px;font-weight:600">各部分完成情况</div><div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:8px;margin-top:6px">' +
        parts.map(p => '<div style="border:1px solid var(--line);border-radius:8px;padding:8px 10px"><div class="small">第 ' + p.no + ' 部分</div><div>完成 <b>' + (p.completed || 0) + '</b> · 退出 <b>' + (p.exits || 0) + '</b></div></div>').join('') + '</div>';
    }
    const branches = f.branches || [];
    if (branches.length) {
      html += '<div class="small" style="margin-top:10px">分支完成记录：' + branches.map(b => '<span class="tag" style="margin:2px">' + esc(b.label) + ' ' + b.completed + '</span>').join(' ') + '</div>';
    }
    fBox.innerHTML = html;
  }
  function fmtDuration(sec) {
    if (sec == null || !Number.isFinite(sec)) return '—';
    if (sec < 60) return sec + ' 秒';
    const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s2 = sec % 60;
    if (h) return h + '小时' + m + '分' + String(s2).padStart(2, '0') + '秒';
    return m + '分' + String(s2).padStart(2, '0') + '秒';
  }
  function timeFlagPill(r) {
    const flag = r.timeQualityFlag || 'incomplete';
    const label = TIME_FLAG_LABELS[flag] || flag;
    const cls = { normal: 'ok', short: 'warn', long: 'warn', incomplete: '', review: 'brand' }[flag] || '';
    return '<span class="pill ' + cls + '">' + esc(label) + '</span>';
  }
  function startedTimeText(r) {
    const ms = r.surveyStartedAt ? Date.parse(r.surveyStartedAt) : NaN;
    if (!Number.isFinite(ms)) return '—';
    const d = new Date(ms + 8 * 3600 * 1000);
    const p = n => String(n).padStart(2, '0');
    return d.getUTCFullYear() + '-' + p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate()) + ' ' + p(d.getUTCHours()) + ':' + p(d.getUTCMinutes()) + ':' + p(d.getUTCSeconds());
  }

  function filterQuery() {
    return Object.assign({}, state.filters || {});
  }

  async function loadResponses() {
    const box = $('#resp-table');
    box.innerHTML = '<div class="empty-state">加载中…</div>';
    try {
      const data = await api('/api/admin/responses' + qs(Object.assign({
        page: state.respPage, size: state.respSize, q: state.respQ || undefined
      }, filterQuery())));
      state.respTotal = data.total;
      state.respRecords = {};
      data.records.forEach(r => { state.respRecords[r.id] = r; });
      $('#resp-count').textContent = `共 ${data.total} 条`;
      const totalPages = Math.max(1, Math.ceil(data.total / state.respSize));
      $('#resp-page-info').textContent = `第 ${data.page} / ${totalPages} 页 · 每页 ${state.respSize} 条`;
      $('#resp-prev').disabled = data.page <= 1;
      $('#resp-next').disabled = data.page >= totalPages;
      if (!data.records.length) {
        box.innerHTML = '<div class="empty-state"><div class="big">∅</div>当前筛选条件下暂无答卷</div>';
        return;
      }
      box.innerHTML = `<table class="data"><thead><tr>
          <th>答卷编号</th><th>提交时间（北京时间）</th><th>数据类型</th><th>总填写时长</th><th>活跃时长</th><th>时间质量</th><th>综合质量</th><th>年龄</th><th>身份</th><th>AI使用</th><th>备注</th><th>操作</th>
        </tr></thead><tbody>` +
        data.records.map(r => {
          const age = r.answers.q1 ? optLabel(QMAP.q1, r.answers.q1[0]) : '—';
          const identity = r.answers.q2 ? optLabel(QMAP.q2, r.answers.q2[0]) : '—';
          const used = (r.answers.q7 || []).includes('L') ? '从未使用' : (r.answers.q7 || []).includes('M') ? '不确定' : (Array.isArray(r.answers.q7) && r.answers.q7.length ? '使用过' : '—');
          const dt = recordDataType(r);
          return `<tr>
            <td style="font-family:ui-monospace,Consolas,monospace;font-size:12.5px">${esc(r.id)}</td>
            <td>${esc(r.date)} ${esc(r.timeCN || '')}</td>
            <td>${dataTypePill(r)}${dt === 'formal' ? '' : '<div class="small muted" style="margin-top:2px">不纳入统计</div>'}${r.minor ? ' <span class="pill brand">未成年人</span>' : ''}</td>
            <td>${esc(fmtDuration(r.elapsedSeconds))}</td>
            <td>${esc(fmtDuration(r.activeSeconds))}</td>
            <td>${timeFlagPill(r)}</td>
            <td>${qualityPill(r)}</td>
            <td>${esc(age)}</td><td>${esc(identity)}</td><td>${esc(used)}</td>
            <td class="small"${r.testNote ? ' title="' + esc(r.testNote) + '"' : ''}>${esc(r.testNote || '—')}</td>
            <td style="white-space:nowrap">
              <button type="button" class="btn btn-sm" data-act="view" data-id="${esc(r.id)}">查看</button>
              ${r.test
                ? '<button type="button" class="btn btn-sm" data-act="mark" data-action="formal" data-id="' + esc(r.id) + '">恢复为正式数据</button>'
                : '<button type="button" class="btn btn-sm" data-act="mark" data-action="test" data-id="' + esc(r.id) + '">标记为测试数据</button>'}
              ${r.manualReview === true
                ? '<button type="button" class="btn btn-sm" data-act="mark" data-action="formalFromReview" data-id="' + esc(r.id) + '">恢复为正常</button>'
                : '<button type="button" class="btn btn-sm" data-act="mark" data-action="review" data-id="' + esc(r.id) + '">标记为待复核</button>'}
              ${r.valid === false
                ? '<button type="button" class="btn btn-sm" data-act="mark" data-action="restore" data-id="' + esc(r.id) + '">恢复为有效</button>'
                : '<button type="button" class="btn btn-sm btn-danger" data-act="mark" data-action="invalid" data-id="' + esc(r.id) + '">标记为无效</button>'}
              <button type="button" class="btn btn-sm btn-danger" data-act="del" data-id="${esc(r.id)}">删除</button>
            </td></tr>`;
        }).join('') + '</tbody></table>';
    } catch (e) {
      handleErr(e);
      box.innerHTML = `<div class="empty-state">${esc(e.message || '加载失败')}</div>`;
    }
  }

  function openDetail(id) {
    const r = state.respRecords[id];
    if (!r) return;
    let html = `<div class="modal-mask" id="modal-mask"><div class="modal" role="dialog" aria-modal="true">
      <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px">
        <div><h3 style="margin-bottom:4px">答卷详情</h3>
          <div class="small muted">编号 ${esc(r.id)} · 问卷版本 ${esc(r.version)} · ${esc(r.date)} ${esc(r.timeCN || '')}（北京时间）</div></div>
        <button type="button" class="btn btn-sm" id="modal-close">关闭</button>
      </div>
      <div style="margin:12px 0;display:flex;gap:6px;flex-wrap:wrap">
        ${dataTypePill(r)}
        <span class="pill">是否纳入正式统计：${includeInStats(r) ? '是' : '否'}</span>
        ${r.testMarkedAt ? `<span class="pill">标记时间：${esc(new Date(r.testMarkedAt).toLocaleString('zh-CN', { hour12: false }))}</span>` : ''}
        ${r.minor ? `<span class="pill brand">未成年人 · 监护人同意：${r.guardianConsent ? '已同意' : '未同意'}</span>` : '<span class="pill">成年人</span>'}
      </div>
      ${r.testNote ? `<div class="alert info" style="margin:8px 0">备注：${esc(r.testNote)}</div>` : ''}
      <div class="card" style="margin:10px 0;padding:12px 14px">
        <div style="font-weight:600;margin-bottom:6px">填写计时（对受访者不可见，仅管理员可见）</div>
        <div class="small" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:6px 18px">
          <div>开始答题时间：${esc(startedTimeText(r))}（北京时间）</div>
          <div>提交时间：${esc(r.date)} ${esc(r.timeCN || '')}（北京时间）</div>
          <div>总填写时长：<b>${esc(fmtDuration(r.elapsedSeconds))}</b>${r.elapsedSeconds != null ? '（' + r.elapsedSeconds + ' 秒）' : ''}</div>
          <div>有效活跃时长：<b>${esc(fmtDuration(r.activeSeconds))}</b>${r.activeSeconds != null ? '（' + r.activeSeconds + ' 秒）' : ''}</div>
          <div>时间质量标记：${timeFlagPill(r)}</div>
        </div>
        ${r.timeQualityNote ? `<div class="small muted" style="margin-top:6px">时间异常说明：${esc(r.timeQualityNote)}</div>` : ''}
        ${!(r.surveyStartedAt || r.elapsedSeconds != null) ? `<div class="small muted" style="margin-top:6px">该答卷无计时数据（旧版本答卷或前端未上报），标记为“计时不完整”，不伪造时长。</div>` : ''}
      </div>
      <div class="card" style="margin:10px 0;padding:12px 14px">
        <div style="font-weight:600;margin-bottom:6px">内容质量与综合判断（v1.2，辅助指标，不影响统计口径）</div>
        <div class="small" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:6px 18px">
          <div>实际作答题数：<b>${r.answeredCount != null ? r.answeredCount : '—'}</b></div>
          <div>适用题数：<b>${r.applicableCount != null ? r.applicableCount : '—'}</b></div>
          <div>答案完整度：<b>${r.completeness != null ? r.completeness + '%' : '—'}</b></div>
          <div>内容质量：<b>${esc(QUALITY_FLAG_LABELS[r.qualityFlag] || '—')}</b></div>
          <div>综合质量：${qualityPill(r)}</div>
        </div>
        ${Array.isArray(r.qualitySignals) && r.qualitySignals.length ? `<div class="alert info" style="margin-top:8px">质量信号：<ul style="margin:6px 0 0 18px">${r.qualitySignals.map(x => '<li>' + esc(x) + '</li>').join('')}</ul></div>` : '<div class="small muted" style="margin-top:6px">未检出明显逻辑矛盾或机械式作答信号。</div>'}
        ${Array.isArray(r.markHistory) && r.markHistory.length ? `<div class="small muted" style="margin-top:8px">标记操作留痕：${r.markHistory.map(m => esc(new Date(m.at).toLocaleString('zh-CN', { hour12: false })) + ' ' + esc(m.action) + (m.note ? '（' + esc(m.note) + '）' : '')).join('；')}</div>` : ''}
      </div>`;
    const versionQs = (SCHEMA.questionsFor ? SCHEMA.questionsFor(r.version) : SCHEMA.questions);
    const versionParts = (SCHEMA.partsFor ? SCHEMA.partsFor(r.version) : SCHEMA.parts);
    versionParts.forEach(part => {
      const partQs = part.qids
        ? part.qids.map(qid => versionQs.find(q => q.id === qid)).filter(Boolean)
        : versionQs.filter(q => q.part === part.no);
      if (!partQs.length) return;
      html += `<div class="q-part" style="margin-top:14px">${esc(part.title)}</div>`;
      partQs.forEach(q => {
        const st = questionStatus(r, q);
        const na = st === 'na';
        html += `<div style="padding:8px 0;border-bottom:1px solid var(--line);opacity:${na ? .6 : 1}">
          <div style="font-weight:500">${q.no}. ${esc(q.text)}</div>
          <div class="small" style="margin-top:2px;color:${na ? 'var(--ink-3)' : 'var(--ink-2)'}">${esc(answerText(r, q))}</div>
        </div>`;
      });
    });
    html += '</div></div>';
    $('#modal-root').innerHTML = html;
    const close = () => { $('#modal-root').innerHTML = ''; };
    $('#modal-close').addEventListener('click', close);
    $('#modal-mask').addEventListener('click', e => { if (e.target.id === 'modal-mask') close(); });
    document.addEventListener('keydown', function escClose(e) {
      if (e.key === 'Escape') { close(); document.removeEventListener('keydown', escClose); }
    });
  }

  /* v1.2 通用人工标记弹窗（确认后才提交；只改标记不动原始答案） */
  const MARK_META = {
    test: { title: '标记为测试数据', btn: '确认标记为测试数据', askNote: true, desc: '标记后该答卷将<strong>不纳入正式统计与默认导出</strong>；原始答卷与提交时间完整保留，可随时恢复。' },
    formal: { title: '恢复为正式数据', btn: '确认恢复为正式数据', askNote: false, desc: '恢复后该答卷将重新纳入正式统计与默认导出，原测试备注会被清除；原始答卷与提交时间保持不变。' },
    review: { title: '标记为待复核', btn: '确认标记为待复核', askNote: true, desc: '人工标记为待复核仅作管理提示（综合质量列显示“管理员标记待复核”），<strong>不影响统计口径</strong>。' },
    formalFromReview: { title: '恢复为正常', btn: '确认恢复为正常', askNote: false, desc: '取消人工待复核标记。' },
    invalid: { title: '标记为无效数据', btn: '确认标记为无效数据', askNote: true, desc: '标记后该答卷将<strong>不纳入正式统计与默认导出</strong>；原始答卷保留，可随时“恢复为有效”。' },
    restore: { title: '恢复为有效数据', btn: '确认恢复为有效数据', askNote: false, desc: '恢复此前的有效/无效状态，重新参与统计口径判定。' }
  };
  function openMarkDialog(rec, action) {
    const meta = MARK_META[action];
    if (!meta) return;
    const html = `<div class="modal-mask" id="modal-mask"><div class="modal" role="dialog" aria-modal="true">
      <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px">
        <h3 style="margin-bottom:4px">${esc(meta.title)}</h3>
        <button type="button" class="btn btn-sm" id="mark-cancel">取消</button>
      </div>
      <div class="small muted">答卷编号 ${esc(rec.id)} · 提交时间 ${esc(rec.date)} ${esc(rec.timeCN || '')}（北京时间）</div>
      <div style="margin:10px 0;display:flex;gap:6px;flex-wrap:wrap">${dataTypePill(rec)}${qualityPill(rec)}${timeFlagPill(rec)}</div>
      <p class="small">${meta.desc}</p>
      ${meta.askNote
        ? `<label class="field" for="mark-note">备注（选填，最多 200 字）</label>
           <textarea id="mark-note" rows="3" maxlength="200" style="width:100%;resize:vertical">${esc(rec.testNote || rec.manualReviewNote || (rec.markHistory && rec.markHistory.length && rec.markHistory[rec.markHistory.length - 1].note) || '')}</textarea>`
        : ''}
      <div style="margin-top:14px;display:flex;justify-content:flex-end;gap:8px">
        <button type="button" class="btn" id="mark-cancel2">取消</button>
        <button type="button" class="btn btn-primary" id="mark-confirm">${esc(meta.btn)}</button>
      </div>
    </div></div>`;
    $('#modal-root').innerHTML = html;
    const close = () => { $('#modal-root').innerHTML = ''; };
    $('#mark-cancel').addEventListener('click', close);
    $('#mark-cancel2').addEventListener('click', close);
    $('#modal-mask').addEventListener('click', e => { if (e.target.id === 'modal-mask') close(); });
    document.addEventListener('keydown', function escMark(e) {
      if (e.key === 'Escape') { close(); document.removeEventListener('keydown', escMark); }
    });
    const confirmBtn = $('#mark-confirm');
    confirmBtn.addEventListener('click', async () => {
      confirmBtn.disabled = true; confirmBtn.textContent = '提交中…';
      try {
        const body = { id: rec.id, action: action };
        if (meta.askNote) body.note = $('#mark-note').value.trim();
        const res = await api('/api/admin/responses/flag', { method: 'POST', body });
        toast(res.message || (meta.title + '完成'), 'ok');
        close();
        await refreshAll();
      } catch (err) {
        confirmBtn.disabled = false;
        confirmBtn.textContent = meta.btn;
        handleErr(err);
      }
    });
  }

  function openFlagDialog(rec) {
    const marking = !rec.test;
    const html = `<div class="modal-mask" id="modal-mask"><div class="modal" role="dialog" aria-modal="true">
      <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px">
        <h3 style="margin-bottom:4px">${marking ? '标记为测试数据' : '恢复为正式数据'}</h3>
        <button type="button" class="btn btn-sm" id="flag-cancel">取消</button>
      </div>
      <div class="small muted">答卷编号 ${esc(rec.id)} · 提交时间 ${esc(rec.date)} ${esc(rec.timeCN || '')}（北京时间）</div>
      <div style="margin:10px 0;display:flex;gap:6px;flex-wrap:wrap">${dataTypePill(rec)}<span class="pill">当前${includeInStats(rec) ? '纳入' : '不纳入'}正式统计</span></div>
      ${marking
        ? `<p class="small">标记为测试数据后，该答卷将<strong>不纳入数据总览、各题分布、交叉分析与默认 CSV / Excel 导出</strong>；原始答卷与提交时间完整保留，可随时恢复为正式数据。</p>
           <label class="field" for="flag-note">备注（选填，最多 200 字）</label>
           <textarea id="flag-note" rows="3" maxlength="200" style="width:100%;resize:vertical" placeholder="例如：管理员进行网站功能测试时提交">${esc(rec.testNote || '')}</textarea>`
        : `<p class="small"><strong>确认恢复为正式数据？</strong>恢复后该答卷将重新纳入正式统计与默认导出，原测试备注会被清除；原始答卷与提交时间保持不变。</p>`}
      <div style="margin-top:14px;display:flex;justify-content:flex-end;gap:8px">
        <button type="button" class="btn" id="flag-cancel2">取消</button>
        <button type="button" class="btn ${marking ? 'btn-primary' : ''}" id="flag-confirm">${marking ? '确认标记为测试数据' : '确认恢复为正式数据'}</button>
      </div>
    </div></div>`;
    $('#modal-root').innerHTML = html;
    const close = () => { $('#modal-root').innerHTML = ''; };
    $('#flag-cancel').addEventListener('click', close);
    $('#flag-cancel2').addEventListener('click', close);
    $('#modal-mask').addEventListener('click', e => { if (e.target.id === 'modal-mask') close(); });
    document.addEventListener('keydown', function escFlag(e) {
      if (e.key === 'Escape') { close(); document.removeEventListener('keydown', escFlag); }
    });
    const confirmBtn = $('#flag-confirm');
    confirmBtn.addEventListener('click', async () => {
      confirmBtn.disabled = true; confirmBtn.textContent = '提交中…';
      try {
        const body = { id: rec.id, test: marking };
        if (marking) body.note = $('#flag-note').value.trim();
        await api('/api/admin/responses/flag', { method: 'POST', body });
        toast(marking ? '已标记为测试数据（不纳入正式统计）' : '已恢复为正式数据', 'ok');
        close();
        await refreshAll();
      } catch (err) {
        confirmBtn.disabled = false;
        confirmBtn.textContent = marking ? '确认标记为测试数据' : '确认恢复为正式数据';
        handleErr(err);
      }
    });
  }

  async function onRespAction(e) {
    const btn = e.target.closest('button[data-act]');
    if (!btn) return;
    const id = btn.dataset.id;
    const act = btn.dataset.act;
    if (act === 'view') return openDetail(id);
    if (act === 'mark') {
      const rec = state.respRecords[id];
      if (rec) openMarkDialog(rec, btn.dataset.action);
      return;
    }
    if (act === 'flag') {
      const rec = state.respRecords[id];
      if (rec) openFlagDialog(rec);
      return;
    }
    if (act === 'del') {
      if (!confirm(`确定删除答卷 ${id} 吗？此操作不可恢复，建议先在“数据备份”中下载备份。`)) return;
      try {
        const res = await api('/api/admin/responses', { method: 'DELETE', body: { ids: [id] } });
        toast(`已删除 ${res.removed} 条答卷`, 'ok');
        await refreshAll();
      } catch (err) { handleErr(err); }
    }
  }

  /* ---------- 数据加载 ---------- */
  async function loadStats() {
    const data = await api('/api/admin/stats' + qs(state.filters));
    state.stats = data.stats;
    renderKpis(state.stats.meta);
    renderDists();
    renderAnalysis(state.stats);
    $('#updated-at').textContent = '数据更新时间：' + new Date().toLocaleString('zh-CN', { hour12: false });

    // 版本下拉框随数据更新
    const vSel = document.getElementById('f-version');
    if (vSel) {
      const cur = vSel.value;
      const versions = state.stats.meta.versions.length ? state.stats.meta.versions : [SCHEMA.version];
      vSel.innerHTML = '<option value="all">全部版本</option>' + versions.map(v => `<option value="${esc(v)}">${esc(v)}</option>`).join('');
      vSel.value = versions.indexOf(cur) >= 0 ? cur : 'all';
    }
  }

  async function refreshAll() {
    try {
      await loadStats();
      await Promise.all([loadResponses(), loadCross()]);
    } catch (e) { handleErr(e); }
  }

  async function onFiltersChanged() {
    state.filters = state.filtersUI.getQuery();
    state.respPage = 1;
    await refreshAll();
  }

  async function showApp() {
    $('#login-view').classList.add('hidden');
    $('#app-view').classList.remove('hidden');
    $('#btn-logout').classList.remove('hidden');

    if (!state.filtersUI) {
      state.filtersUI = window.SurveyFilters.render($('#filters'), { versions: [SCHEMA.version] });
      state.filtersUI.onChange(onFiltersChanged);
      initCrossSelectors();
      $('#cross-run').addEventListener('click', loadCross);
      $('#cross-row').addEventListener('change', loadCross);
      $('#cross-col').addEventListener('change', loadCross);
      $('#resp-prev').addEventListener('click', () => { if (state.respPage > 1) { state.respPage--; loadResponses(); } });
      $('#resp-next').addEventListener('click', () => { state.respPage++; loadResponses(); });
      const doSearch = () => { state.respQ = $('#resp-search').value.trim(); state.respPage = 1; loadResponses(); };
      $('#resp-search-btn').addEventListener('click', doSearch);
      $('#resp-search').addEventListener('keydown', e => { if (e.key === 'Enter') doSearch(); });
      $('#resp-table').addEventListener('click', onRespAction);
      $('#btn-clear-invalid').addEventListener('click', async () => {
        if (!confirm('将删除所有“无效”或“已标记为测试数据”的答卷，有效答卷不受影响。确定继续吗？')) return;
        try {
          const res = await api('/api/admin/responses', { method: 'DELETE', body: { mode: 'invalid' } });
          toast(`已清理 ${res.removed} 条测试/无效数据`, 'ok');
          await refreshAll();
        } catch (err) { handleErr(err); }
      });
      $('#btn-server-backup').addEventListener('click', async () => {
        try {
          const res = await api('/api/admin/backup-file', { method: 'POST', body: {} });
          toast(`服务器备份已生成：${res.name}（${res.count} 条）`, 'ok');
        } catch (err) { handleErr(err); }
      });
      $('#btn-restore').addEventListener('click', async () => {
        const input = $('#restore-file');
        const file = input.files && input.files[0];
        if (!file) { toast('请先选择备份 JSON 文件', 'err'); return; }
        if (!confirm('恢复会按答卷编号去重合并到现有数据，不会覆盖已有答卷。确定继续吗？')) return;
        try {
          const text = await file.text();
          const data = JSON.parse(text);
          const res = await api('/api/admin/restore', { method: 'POST', body: data });
          input.value = '';
          toast(`恢复完成，新增 ${res.added} 条，当前共 ${res.total} 条`, 'ok');
          await refreshAll();
        } catch (err) {
          if (err instanceof SyntaxError) toast('备份文件不是合法的 JSON', 'err');
          else handleErr(err);
        }
      });
      $('#optins-load').addEventListener('click', loadOptins);
      $('#tc-save').addEventListener('click', saveTimingConfig);
      $('#tc-recompute').addEventListener('click', recomputeTiming);
      loadTimingConfig();
      $('#pwd-form').addEventListener('submit', async e => {
        e.preventDefault();
        const oldPw = $('#pwd-old').value, n1 = $('#pwd-new').value, n2 = $('#pwd-new2').value;
        if (n1 !== n2) { toast('两次输入的新密码不一致', 'err'); return; }
        if (n1.length < 8) { toast('新密码至少需要8位', 'err'); return; }
        try {
          const res = await api('/api/admin/password', { method: 'POST', body: { oldPassword: oldPw, newPassword: n1 } });
          alert(res.message || '密码已更新，请重新登录。');
          location.replace(window.App.adminBase());
        } catch (err) { handleErr(err); }
      });
    }

    state.filters = state.filtersUI.getQuery();
    await refreshAll();
  }

  /* ---------- 后续参与意愿登记（独立存储） ---------- */
  async function loadOptins() {
    const box = $('#optins-box');
    box.innerHTML = '<div class="small muted">加载中…</div>';
    try {
      const data = await api('/api/admin/optins');
      if (!data.records.length) { box.innerHTML = '<div class="empty-state">暂无登记记录</div>'; return; }
      box.innerHTML = '<table class="data"><thead><tr><th>登记编号</th><th>登记时间（北京时间）</th><th>联系方式</th><th>保留至</th><th>操作</th></tr></thead><tbody>' +
        data.records.map(o => {
          const d = new Date(o.agreedAt);
          const p2 = n => String(n).padStart(2, '0');
          const bj = new Date(d.getTime() + 8 * 3600 * 1000);
          const until = new Date(o.retentionUntil);
          return '<tr><td style="font-family:ui-monospace,Consolas,monospace;font-size:12.5px">' + esc(o.id) + '</td>' +
            '<td>' + bj.getUTCFullYear() + '-' + p2(bj.getUTCMonth() + 1) + '-' + p2(bj.getUTCDate()) + ' ' + p2(bj.getUTCHours()) + ':' + p2(bj.getUTCMinutes()) + '</td>' +
            '<td style="max-width:260px;word-break:break-all">' + esc(o.contact) + '</td>' +
            '<td class="small muted">' + until.getFullYear() + '-' + p2(until.getMonth() + 1) + '-' + p2(until.getDate()) + '</td>' +
            '<td><button type="button" class="btn btn-sm btn-danger" data-optin="' + esc(o.id) + '">删除</button></td></tr>';
        }).join('') + '</tbody></table>';
      box.querySelectorAll('button[data-optin]').forEach(btn => {
        btn.addEventListener('click', async () => {
          if (!confirm('确定删除该条意愿登记？此操作不可恢复。')) return;
          try {
            await api('/api/admin/optins', { method: 'DELETE', body: { id: btn.dataset.optin } });
            toast('已删除该条登记', 'ok');
            loadOptins();
          } catch (e) { handleErr(e); }
        });
      });
    } catch (e) { box.innerHTML = '<div class="empty-state">' + esc(e.message || '加载失败') + '</div>'; }
  }

  /* ---------- 填写计时阈值配置 ---------- */
  async function loadTimingConfig() {
    try {
      const data = await api('/api/admin/timing-config');
      const c = data.config;
      $('#tc-enabled').checked = !!c.enabled;
      $('#tc-base').value = c.baseSeconds;
      $('#tc-per').value = c.perQuestionSeconds;
      $('#tc-factor').value = c.shortFactor;
      $('#tc-long').value = c.longMinutes;
      $('#tc-ratio').value = c.minActiveRatio;
      $('#tc-maxh').value = c.maxElapsedHours;
      $('#tc-hint').textContent = '当前预期时长公式：' + c.baseSeconds + ' 秒 + 适用题数 × ' + c.perQuestionSeconds + ' 秒；低于预期 × ' + c.shortFactor + ' 判「时间偏短」，超过 ' + c.longMinutes + ' 分钟判「时间偏长」，活跃占比低于 ' + c.minActiveRatio + ' 判「待复核」。';
    } catch (e) { const el = $('#tc-hint'); if (el) el.textContent = '加载失败：' + (e.message || e); }
  }
  async function saveTimingConfig() {
    const btn = $('#tc-save');
    btn.disabled = true; btn.textContent = '保存中…';
    try {
      const body = {
        enabled: $('#tc-enabled').checked,
        baseSeconds: Number($('#tc-base').value),
        perQuestionSeconds: Number($('#tc-per').value),
        shortFactor: Number($('#tc-factor').value),
        longMinutes: Number($('#tc-long').value),
        minActiveRatio: Number($('#tc-ratio').value),
        maxElapsedHours: Number($('#tc-maxh').value)
      };
      const r = await api('/api/admin/timing-config', { method: 'POST', body });
      toast(r.message || '已保存', 'ok');
      await loadTimingConfig();
    } catch (e) { handleErr(e); }
    btn.disabled = false; btn.textContent = '保存计时阈值';
  }
  async function recomputeTiming() {
    const btn = $('#tc-recompute');
    if (!window.confirm('确定按当前阈值重算全部答卷的计时标记？此操作只更新标记与说明，不修改原始答案。')) return;
    btn.disabled = true; btn.textContent = '重算中…';
    try {
      const r = await api('/api/admin/timing-recompute', { method: 'POST', body: {} });
      toast(r.message || ('已重算 ' + r.changed + ' 份'), 'ok');
      await refreshAll();
    } catch (e) { handleErr(e); }
    btn.disabled = false; btn.textContent = '重算计时标记';
  }

  async function boot() {
    $('#btn-logout').addEventListener('click', logout);
    $('#login-form').addEventListener('submit', doLogin);
    const reason = new URLSearchParams(location.search).get('reason');
    try {
      const me = await api('/api/admin/me');
      if (me.authed) await showApp();
      else showLogin(reason || '');
    } catch (e) {
      showLogin('无法连接服务器：' + e.message);
    }
  }

  boot();
})();
