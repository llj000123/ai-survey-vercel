/* 数据可视化页：10 张图表，全部基于 /api/admin/stats 的真实有效答卷 */
(function () {
  'use strict';
  const SCHEMA = window.AI_SURVEY_SCHEMA;
  const { $, esc, api, toast, qs } = window.App;
  const QMAP = {};
  SCHEMA.questions.forEach(q => { QMAP[q.id] = q; });
  // 题号统一由当前 v1.1 题库推导，避免硬编码题号与 qid 错位
  const QNo = qid => { const q = QMAP[qid]; return q ? q.no : qid; };

  const PALETTE = ['#1f5fd6', '#2f9e8f', '#e8a33d', '#8b5cf6', '#e0575b', '#3fa7d6', '#6b8f3a', '#c66ac4', '#d97706', '#0e7490', '#be185d', '#64748b'];
  const TYPE_LABELS = { bar: '柱状图', hbar: '条形图', pie: '饼图', line: '折线图', stacked: '堆叠柱状图', grouped: '分组柱状图' };

  const CHARTS = [
    { id: 'tools', title: 'AI工具使用人数', sub: '第' + QNo('q7') + '题 实际使用过哪些AI工具（多选，不含“从未使用/不确定”）', types: ['bar', 'hbar', 'pie', 'line'], def: 'bar', get: s => qData(s, 'q7', ['L', 'M']) },
    { id: 'aware', title: 'AI工具认知程度', sub: '第' + QNo('q5') + '题 您是否听说过人工智能（AI）', types: ['bar', 'hbar', 'pie', 'line'], def: 'bar', get: s => qData(s, 'q5') },
    { id: 'freq', title: 'AI工具使用频率', sub: '第' + QNo('q8') + '题 您使用AI工具的频率', types: ['bar', 'hbar', 'pie', 'line'], def: 'bar', get: s => qData(s, 'q8') },
    { id: 'freepaid', title: 'AI免费与付费方式分布', sub: '第' + QNo('q12') + '题 使用方式归类（含付费方式 / 仅免费 / 学校或公司提供 / 不清楚 / 未使用）', types: ['pie', 'bar', 'hbar'], def: 'pie', get: s => ({ labels: s.freePaid.parts.map(p => p.label), values: s.freePaid.parts.map(p => p.n), base: s.freePaid.base }) },
    { id: 'spend', title: 'AI付费金额分布', sub: '第' + QNo('q15') + '题 每月在AI工具上的个人支出（仅个人承担）', types: ['bar', 'hbar', 'pie', 'line'], def: 'bar', get: s => qData(s, 'q15') },
    { id: 'ageUsage', title: '不同年龄群体AI使用情况对比', sub: '各年龄群体的AI使用率、付费率与从未使用比例（横轴括号内为样本量）', types: ['bar', 'line'], def: 'bar', get: s => crossData(s.cross.ageUsage) },
    { id: 'identityUsage', title: '不同身份群体AI使用情况对比', sub: '各身份群体的AI使用率、付费率与从未使用比例（横轴括号内为样本量）', types: ['bar', 'line'], def: 'bar', get: s => crossData(s.cross.identityUsage) },
    { id: 'needs', title: '不同群体AI需求分布', sub: '第' + QNo('q19') + '题 最希望AI帮助自己解决的问题（最多选3项）按群体拆分，可切换年龄/身份分组', types: ['stacked', 'grouped'], def: 'stacked', groupSelect: true, get: (s, group) => needsData(s, group) },
    { id: 'payTypes', title: '愿意付费的服务类型分布', sub: '第' + QNo('q17') + '题 愿意为什么样的AI能力付费（最多选3项，不含“暂时不愿意/无法判断”）', types: ['bar', 'hbar', 'pie', 'line'], def: 'bar', get: s => qData(s, 'q17', ['K', 'L']) },
    { id: 'price', title: '价格接受度分布', sub: '第' + QNo('q28') + '题 如果有一项真正能解决问题的服务，可接受的价格', types: ['bar', 'hbar', 'pie', 'line'], def: 'bar', get: s => qData(s, 'q28') },
    // ================= V1.1 新增交叉分析 =================
    { id: 'ageFreq', title: '年龄与AI使用频率交叉分析', sub: '第' + QNo('q1') + '题年龄群体 × 第' + QNo('q8') + '题AI使用频率（人数；横轴括号内为各年龄组样本量）', types: ['stacked', 'grouped'], def: 'stacked', get: s => tblData(s.cross.ageFreq, s) },
    { id: 'identityTools', title: '身份与AI工具使用交叉分析', sub: '第' + QNo('q2') + '题身份群体 × 第' + QNo('q7') + '题实际使用过的AI工具（多选；仅展示 DeepSeek/豆包/元宝/WorkBuddy/通义/Kimi/文心/ChatGPT/WPS AI/Copilot 十款）', types: ['stacked', 'grouped'], def: 'stacked', get: s => tblData(s.cross.identityTools, s, { colFilter: c => ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J'].indexOf(c.k) >= 0 }) },
    { id: 'freqPaid', title: '使用频率与付费情况交叉分析', sub: '第' + QNo('q8') + '题使用频率 × 第' + QNo('q14') + '题实际付费经历派生付费状态（从未付费 / 个人付费 / 仅学校或公司承担 / 不确定；人数）', types: ['stacked', 'grouped'], def: 'stacked', get: s => tblData(s.cross.freqPaid, s) },
    { id: 'awareWilling', title: 'AI认知与付费意愿交叉分析', sub: '第' + QNo('q5') + '题AI认知程度 × 第' + QNo('q17') + '题派生付费意愿（愿意付费 / 暂时不愿意 / 不了解无法判断；人数）', types: ['stacked', 'grouped'], def: 'stacked', get: s => tblData(s.cross.awareWilling, s) },
    { id: 'spendPrice', title: '真实消费与价格接受度交叉分析', sub: '第' + QNo('q27') + '题过去一年真实消费 × 第' + QNo('q28') + '题可接受的AI服务价格（人数）', types: ['stacked', 'grouped'], def: 'stacked', get: s => tblData(s.cross.spendPrice, s) },
    { id: 'prefService', title: '不同年龄群体的AI服务方式偏好', sub: '第' + QNo('q1') + '题年龄群体 × 第' + QNo('q29') + '题更喜欢的AI服务方式（人数）', types: ['stacked', 'grouped'], def: 'stacked', get: s => tblData(s.cross.prefService, s) },
    { id: 'toolPayMode', title: '不同工具的免费与付费使用方式分布', sub: '使用过该AI工具的用户中，第' + QNo('q12') + '题使用方式的归类分布（人数；含免费/付费/学校或公司提供/不清楚）', types: ['stacked', 'grouped'], def: 'stacked', get: s => toolPayData(s.cross.toolPayMode, s) },
    { id: 'payAbilityAge', title: '不同年龄群体愿意付费的AI能力对比', sub: '第' + QNo('q17') + '题愿意为什么样的AI能力付费（最多选3项，多选计数）按年龄群体拆分', types: ['stacked', 'grouped'], def: 'stacked', get: s => payAbilityData(s.cross.payAbilityAge, s) },
    { id: 'payInsights', title: '付费用户结构（免费/会员/API/积分/单位付费/不清楚）', sub: '第' + QNo('q14') + '题多选实际付费经历派生比例 + 第' + QNo('q33') + '题“完全不清楚收费模式”比例（数值为百分比 %）', types: ['hbar', 'bar', 'pie'], def: 'hbar', get: s => payInsightsData(s) }
  ];

  /* ---------- V1.1 交叉表数据转换 ---------- */
  function tblData(tbl, s, opts) {
    opts = opts || {};
    if (!tbl || !tbl.rows) return { labels: [], base: 0 };
    const th = (s && s.threshold) || 30;
    const rawCols = tbl.cols ? tbl.cols : (tbl.colKeys || []);
    const cols = rawCols.filter(c => !c.exclusive && (!opts.colFilter || opts.colFilter(c)));
    const rows = tbl.rows;
    const base = rows.reduce((a, r) => a + (r.base !== undefined ? r.base : r.n), 0);
    const lowGroups = rows.filter(r => r.n > 0 && r.n < th).map(r => r.label);
    return {
      labels: rows.map(r => `${r.label}（n=${r.n}）`),
      base,
      multiSeries: true,
      series: cols.map(c => ({
        name: c.label,
        values: rows.map(r => { const cell = (r.cells || []).find(x => x.k === c.k); return cell ? cell.n : 0; })
      })),
      lowGroups,
      foot: `各组样本量见横轴括号 · 各行有效作答基数合计 ${base} · 多选题各系列合计可超过100%`
    };
  }

  function toolPayData(tbl, s) {
    if (!tbl || !tbl.rows) return { labels: [], base: 0 };
    const th = (s && s.threshold) || 30;
    const rows = tbl.rows;
    return {
      labels: rows.map(r => `${r.label}（n=${r.n}）`),
      base: rows.reduce((a, r) => a + r.base, 0),
      multiSeries: true,
      series: tbl.cats.map(c => ({ name: c.label, values: rows.map(r => { const cell = r.cells.find(x => x.k === c.k); return cell ? cell.n : 0; }) })),
      lowGroups: rows.filter(r => r.n > 0 && r.n < th).map(r => r.label),
      foot: '每行样本量 n=使用过该工具的人数（不含从未使用）；图中为人数，占比可参考统计汇总表'
    };
  }

  function payAbilityData(tbl, s) {
    if (!tbl || !tbl.groups) return { labels: [], base: 0 };
    const th = (s && s.threshold) || 30;
    const groups = tbl.groups;
    return {
      labels: groups.map(g => `${g.label}（n=${g.n}）`),
      base: groups.reduce((a, g) => a + g.base, 0),
      multiSeries: true,
      series: tbl.needOptions.map((o, i) => ({ name: o.k + '. ' + o.label, values: groups.map(g => g.counts[i]) })),
      lowGroups: groups.filter(g => g.n > 0 && g.n < th).map(g => g.label),
      foot: '样本量 n=该群体人数；作答基数为选择任意付费能力（排除暂时不愿意/无法判断）的人数合计'
    };
  }

  function payInsightsData(s) {
    const pi = s.payInsights;
    if (!pi) return { labels: [], base: 0 };
    const labels = pi.items.map(it => it.label).concat([pi.q33.unclear.label + '（第' + QNo('q33') + '题选D）']);
    const values = pi.items.map(it => it.pct).concat([pi.q33.unclear.pct]);
    return {
      labels, values, base: pi.base, percentSingle: true,
      foot: `数值为百分比(%) · 第${QNo('q14')}题实际付费经历样本基数 n=${pi.base} · 第${QNo('q33')}题收费模式认知样本基数 n=${pi.q33.base}`
    };
  }

  let stats = null;
  let filtersUI = null;
  let filters = {};
  let registry = {}; // id -> { cfg, chart, type, group }

  /* ---------- 数据提取 ---------- */
  function qData(s, qid, excludeKeys) {
    const d = s.dists[qid];
    if (!d) return { labels: [], values: [], base: 0 };
    const ex = excludeKeys || [];
    const list = d.options.filter(o => ex.indexOf(o.k) < 0);
    return { labels: list.map(o => o.label), values: list.map(o => o.n), base: d.base, maxSelect: d.maxSelect, na: d.na };
  }

  function crossData(list) {
    const rows = list || [];
    return {
      labels: rows.map(g => `${g.label}（n=${g.n}）`),
      base: rows.reduce((a, g) => a + g.n, 0),
      multiSeries: true,
      series: [
        { name: '使用过AI（%）', values: rows.map(g => g.usedPct) },
        { name: '为AI付费（%）', values: rows.map(g => g.paidPct) },
        { name: '从未使用AI（%）', values: rows.map(g => g.neverPct) }
      ]
    };
  }

  function needsData(s, group) {
    const tbl = group === 'identity' ? s.cross.identityNeeds : s.cross.ageNeeds;
    const groups = tbl.groups || [];
    const labels = groups.map(g => `${g.label}（n=${g.n}）`);
    const series = tbl.needOptions.map((o, i) => ({
      name: o.k + '. ' + o.label,
      values: groups.map(g => g.counts[i])
    }));
    return { labels, base: groups.reduce((a, g) => a + g.n, 0), multiSeries: true, series };
  }

  /* ---------- ECharts option ---------- */
  function baseTooltip(trigger) {
    return { trigger: trigger, confine: true, textStyle: { fontSize: 12 } };
  }

  function buildOption(cfg, type, data) {
    const labels = data.labels || [];
    const values = data.values || [];
    const hasData = (data.base || 0) > 0 && labels.length > 0;
    if (!hasData) return null;

    if (data.multiSeries) {
      const isLine = type === 'line';
      const isStacked = type === 'stacked';
      return {
        color: PALETTE,
        tooltip: baseTooltip('axis'),
        legend: { type: 'scroll', bottom: 0, textStyle: { fontSize: 11 } },
        grid: { left: 8, right: 16, top: 24, bottom: 54, containLabel: true },
        xAxis: { type: 'category', data: labels, axisLabel: { interval: 0, rotate: labels.length > 5 ? 24 : 0, fontSize: 11, width: 90, overflow: 'break' }, axisTick: { alignWithLabel: true } },
        yAxis: type === 'bar' || isLine ? { type: 'value', axisLabel: { formatter: '{value}' } } : { type: 'value' },
        series: data.series.map(s => ({
          name: s.name, type: isLine ? 'line' : 'bar',
          stack: isStacked ? 'total' : undefined,
          barMaxWidth: isStacked ? 26 : 18,
          emphasis: { focus: 'series' },
          data: s.values
        }))
      };
    }

    if (type === 'pie') {
      return {
        color: PALETTE,
        tooltip: { trigger: 'item', confine: true, formatter: '{b}<br/>{c} 人（{d}%）' },
        legend: { type: 'scroll', bottom: 0, textStyle: { fontSize: 11 } },
        series: [{
          type: 'pie', radius: ['34%', '62%'], center: ['50%', '44%'],
          avoidLabelOverlap: true,
          itemStyle: { borderColor: '#fff', borderWidth: 2, borderRadius: 4 },
          label: { formatter: '{b}\n{c}人 {d}%', fontSize: 11 },
          data: labels.map((l, i) => ({ name: l, value: values[i] }))
        }]
      };
    }

    if (type === 'hbar') {
      return {
        color: PALETTE,
        tooltip: baseTooltip('axis'),
        grid: { left: 8, right: 40, top: 10, bottom: 10, containLabel: true },
        xAxis: { type: 'value' },
        yAxis: { type: 'category', inverse: true, data: labels, axisLabel: { fontSize: 11, width: 150, overflow: 'break' } },
        series: [{ type: 'bar', barMaxWidth: 20, itemStyle: { borderRadius: [0, 4, 4, 0] }, label: { show: true, position: 'right', fontSize: 11, formatter: '{c}' }, data: values }]
      };
    }

    if (type === 'line') {
      return {
        color: PALETTE,
        tooltip: baseTooltip('axis'),
        grid: { left: 8, right: 20, top: 24, bottom: 16, containLabel: true },
        xAxis: { type: 'category', data: labels, axisLabel: { interval: 0, rotate: labels.length > 6 ? 26 : 0, fontSize: 11, width: 96, overflow: 'break' } },
        yAxis: { type: 'value' },
        series: [{ type: 'line', data: values, symbolSize: 6, lineStyle: { width: 2.5 }, areaStyle: { opacity: .08 } }]
      };
    }

    // 默认柱状图
    return {
      color: PALETTE,
      tooltip: baseTooltip('axis'),
      grid: { left: 8, right: 20, top: 24, bottom: 16, containLabel: true },
      xAxis: { type: 'category', data: labels, axisLabel: { interval: 0, rotate: labels.length > 5 ? 26 : 0, fontSize: 11, width: 96, overflow: 'break' } },
      yAxis: { type: 'value', minInterval: 1 },
      series: [{ type: 'bar', data: values, barMaxWidth: 34, itemStyle: { borderRadius: [4, 4, 0, 0] }, label: { show: labels.length <= 9, position: 'top', fontSize: 11 } }]
    };
  }

  /* ---------- 渲染 ---------- */
  function buildCards() {
    const grid = $('#chart-grid');
    grid.innerHTML = CHARTS.map((c, i) => `
      <div class="chart-card" data-id="${c.id}">
        <div class="c-head">
          <div>
            <div class="c-title">${i + 1}. ${esc(c.title)} <span class="pill warn hidden" data-role="low"></span></div>
            <div class="c-sub">${esc(c.sub)}</div>
          </div>
          <div class="c-tools">
            ${c.groupSelect ? '<select data-role="group" aria-label="分组方式"><option value="age">按年龄群体</option><option value="identity">按身份群体</option></select>' : ''}
            <select data-role="type" aria-label="图表类型">${c.types.map(t => `<option value="${t}">${TYPE_LABELS[t]}</option>`).join('')}</select>
            <button type="button" class="btn btn-sm" data-role="png">下载图片</button>
          </div>
        </div>
        <div class="chart-box${c.id === 'needs' ? ' tall' : ''}" data-role="box"></div>
        <div class="chart-empty hidden" data-role="empty">
          <div class="big">∅</div>
          <div>暂无有效数据</div>
          <div class="small" style="margin-top:4px">提交问卷后，图表会基于真实答卷自动生成</div>
        </div>
        <div class="small muted" data-role="foot" style="margin-top:6px"></div>
      </div>`).join('');

    registry = {};
    CHARTS.forEach(c => {
      const card = grid.querySelector(`.chart-card[data-id="${c.id}"]`);
      registry[c.id] = {
        cfg: c, card,
        type: c.def, group: 'age',
        chart: null
      };
      const typeSel = card.querySelector('select[data-role="type"]');
      typeSel.value = c.def;
      typeSel.addEventListener('change', () => { registry[c.id].type = typeSel.value; renderChart(c.id); });
      const groupSel = card.querySelector('select[data-role="group"]');
      if (groupSel) groupSel.addEventListener('change', () => { registry[c.id].group = groupSel.value; renderChart(c.id); });
      card.querySelector('button[data-role="png"]').addEventListener('click', () => downloadPng(c.id));
    });
  }

  function renderChart(id) {
    const r = registry[id];
    if (!r || !stats) return;
    const box = r.card.querySelector('[data-role="box"]');
    const empty = r.card.querySelector('[data-role="empty"]');
    const low = r.card.querySelector('[data-role="low"]');
    const foot = r.card.querySelector('[data-role="foot"]');
    const data = r.cfg.get(stats, r.group);
    const threshold = stats.threshold || 30;

    const has = (data.base || 0) > 0;
    low.classList.add('hidden');
    if (!has) {
      if (r.chart) { r.chart.dispose(); r.chart = null; }
      box.classList.add('hidden');
      empty.classList.remove('hidden');
      foot.textContent = '';
      return;
    }
    box.classList.remove('hidden');
    empty.classList.add('hidden');

    const opt = buildOption(r.cfg, r.type, data);
    if (!opt) {
      if (r.chart) { r.chart.dispose(); r.chart = null; }
      box.classList.add('hidden'); empty.classList.remove('hidden');
      return;
    }
    if (!r.chart) {
      r.chart = echarts.init(box, null, { renderer: 'canvas' });
    }
    r.chart.setOption(opt, true);
    r.chart.resize();

    // 样本量提示
    let lowGroups = data.lowGroups || [];
    if (id === 'ageUsage' || id === 'identityUsage') {
      const list = id === 'ageUsage' ? stats.cross.ageUsage : stats.cross.identityUsage;
      lowGroups = list.filter(g => g.n > 0 && g.n < threshold).map(g => g.label);
    }
    if (lowGroups.length) {
      low.textContent = '样本较少（n<' + threshold + '）：' + lowGroups.join('、');
      low.classList.remove('hidden');
    } else if (data.base < threshold) {
      low.textContent = `样本较少（n=${data.base}）`;
      low.classList.remove('hidden');
    }
    if (data.foot) {
      foot.textContent = data.foot;
      return;
    }
    const parts = [`样本基数 n=${data.base}`];
    if (data.na) parts.push(`不适用 ${data.na}`);
    if (data.maxSelect) parts.push(`最多选${data.maxSelect}项（多选题，占比合计可超过100%）`);
    if (data.multiSeries && data.series && data.series[0] && /%/.test(data.series[0].name)) parts.push('数值为百分比（%）');
    foot.textContent = parts.join(' · ');
  }

  function downloadPng(id) {
    const r = registry[id];
    if (!r || !r.chart) { toast('当前没有可下载的图表（暂无数据）', 'err'); return; }
    const url = r.chart.getDataURL({ type: 'png', pixelRatio: 2, backgroundColor: '#ffffff' });
    const a = document.createElement('a');
    a.href = url;
    a.download = r.cfg.title + '.png';
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  function renderAll() {
    CHARTS.forEach(c => renderChart(c.id));
  }

  function beijingDate(offsetDays) {
    const t = new Date(Date.now() + 8 * 3600 * 1000 + (offsetDays || 0) * 86400 * 1000);
    return t.toISOString().slice(0, 10);
  }

  async function loadStats() {
    try {
      const data = await api('/api/admin/stats' + qs(filters));
      stats = data.stats;
      $('#threshold-text').textContent = stats.threshold;
      $('#viz-updated').textContent = `当前筛选正式有效答卷 ${stats.meta.valid} 份（已排除测试数据 ${stats.meta.testAll} 份）· 更新时间 ${new Date().toLocaleTimeString('zh-CN', { hour12: false })}`;
      // 版本下拉框随数据更新
      const vSel = document.getElementById('f-version');
      if (vSel) {
        const cur = vSel.value;
        const versions = stats.meta.versions.length ? stats.meta.versions : [SCHEMA.version];
        vSel.innerHTML = '<option value="all">全部版本</option>' + versions.map(v => `<option value="${esc(v)}">${esc(v)}</option>`).join('');
        vSel.value = versions.indexOf(cur) >= 0 ? cur : 'all';
      }
      renderAll();
    } catch (e) {
      if (e.status === 401) { window.App.showLoginGuard('请先登录管理员账号'); return; }
      $('#viz-alert').innerHTML = `<div class="alert err">数据加载失败：${esc(e.message)}</div>`;
    }
  }

  function applyFilters() {
    filters = filtersUI.getQuery();
    const from = filters.from || '', to = filters.to || '';
    $('#range-tip').textContent = (from || to) ? `当前范围：${from || '不限'} 至 ${to || '不限'}` : '当前范围：全部时间';
    loadStats();
  }

  function initTimeRange() {
    document.querySelectorAll('button[data-range]').forEach(btn => {
      btn.addEventListener('click', () => {
        const r = btn.dataset.range;
        const from = document.getElementById('f-from');
        const to = document.getElementById('f-to');
        if (r === 'all') { from.value = ''; to.value = ''; }
        else { from.value = beijingDate(-(Number(r) - 1)); to.value = beijingDate(0); }
        applyFilters();
      });
    });
  }

  async function boot() {
    try {
      const me = await api('/api/admin/me');
      if (!me.authed) { window.App.showLoginGuard('请先登录管理员账号'); return; }
    } catch (e) {
      window.App.showLoginGuard('无法验证登录状态');
      return;
    }
    // 图表统计口径固定为正式数据（已排除测试/无效数据），因此不提供数据类型切换
    filtersUI = window.SurveyFilters.render($('#filters'), { versions: [SCHEMA.version], hideDataType: true, hideTimeQuality: true });
    filtersUI.onChange(applyFilters);
    initTimeRange();
    buildCards();
    $('#btn-refresh').addEventListener('click', loadStats);
    window.addEventListener('resize', () => { Object.keys(registry).forEach(id => registry[id].chart && registry[id].chart.resize()); });
    await loadStats();
  }

  boot();
})();
