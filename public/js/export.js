/* 数据导出页 */
(function () {
  'use strict';
  const SCHEMA = window.AI_SURVEY_SCHEMA;
  const { $, esc, api, toast, qs } = window.App;

  let filtersUI = null;

  function currentQuery() { return filtersUI ? filtersUI.getQuery() : {}; }

  function triggerDownload(url) {
    const a = document.createElement('a');
    a.href = url;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  async function loadPreview() {
    try {
      const data = await api('/api/admin/stats' + qs(currentQuery()));
      const m = data.stats.meta;
      $('#export-kpis').innerHTML = [
        { l: '筛选范围内记录', v: m.filteredAll, s: `其中正式 ${m.valid} · 测试 ${m.filteredTest} · 无效 ${m.invalid}` },
        { l: '筛选范围内正式有效', v: m.valid, s: '用于统计汇总表' },
        { l: '全部正式有效答卷', v: m.validAll, s: `数据库共 ${m.allSubmissions} 条` },
        { l: '测试数据', v: m.testAll, s: '默认不纳入统计与导出' }
      ].map(k => `<div class="kpi"><div class="k-label">${k.l}</div><div class="k-val">${k.v}</div><div class="k-sub">${k.s}</div></div>`).join('');
      $('#export-updated').textContent = '数据更新时间：' + new Date().toLocaleTimeString('zh-CN', { hour12: false });
      const vSel = document.getElementById('f-version');
      if (vSel) {
        const cur = vSel.value;
        const versions = m.versions.length ? m.versions : [SCHEMA.version];
        vSel.innerHTML = '<option value="all">全部版本</option>' + versions.map(v => `<option value="${esc(v)}">${esc(v)}</option>`).join('');
        vSel.value = versions.indexOf(cur) >= 0 ? cur : 'all';
      }
    } catch (e) {
      if (e.status === 401) { window.App.showLoginGuard('请先登录管理员账号'); return; }
      toast('加载失败：' + e.message, 'err');
    }
  }

  function needAdmin(fn) {
    return async function () {
      try { await fn(); }
      catch (e) {
        if (e.status === 401) window.App.showLoginGuard('登录已过期，请重新登录');
        else toast(e.message || '导出失败', 'err');
      }
    };
  }

  async function boot() {
    try {
      const me = await api('/api/admin/me');
      if (!me.authed) { window.App.showLoginGuard('请先登录管理员账号'); return; }
    } catch (e) { window.App.showLoginGuard('无法验证登录状态'); return; }

    filtersUI = window.SurveyFilters.render($('#filters'), { versions: [SCHEMA.version] });
    filtersUI.onChange(loadPreview);
    await loadPreview();

    // 默认“导出全部”仅导出正式数据（自动排除测试数据与无效数据）
    $('#btn-all-csv').addEventListener('click', needAdmin(async () => {
      triggerDownload('/api/admin/export' + qs({ format: 'csv', dataType: 'formal' }));
      toast('已开始下载全部正式数据 CSV（不含测试数据）', 'ok');
    }));
    $('#btn-all-xlsx').addEventListener('click', needAdmin(async () => {
      triggerDownload('/api/admin/export' + qs({ format: 'xlsx', dataType: 'formal' }));
      toast('已开始下载全部正式数据 Excel（不含测试数据）', 'ok');
    }));
    // 单独导出测试数据（仅管理员可见/需登录）
    const testCsv = document.getElementById('btn-test-csv');
    if (testCsv) testCsv.addEventListener('click', needAdmin(async () => {
      triggerDownload('/api/admin/export' + qs({ format: 'csv', dataType: 'test' }));
      toast('已开始下载测试数据 CSV', 'ok');
    }));
    const testXlsx = document.getElementById('btn-test-xlsx');
    if (testXlsx) testXlsx.addEventListener('click', needAdmin(async () => {
      triggerDownload('/api/admin/export' + qs({ format: 'xlsx', dataType: 'test' }));
      toast('已开始下载测试数据 Excel', 'ok');
    }));
    $('#btn-filter-csv').addEventListener('click', needAdmin(async () => {
      triggerDownload('/api/admin/export' + qs(Object.assign({ format: 'csv' }, currentQuery())));
      toast('已开始下载筛选后原始数据 CSV', 'ok');
    }));
    $('#btn-filter-xlsx').addEventListener('click', needAdmin(async () => {
      triggerDownload('/api/admin/export' + qs(Object.assign({ format: 'xlsx' }, currentQuery())));
      toast('已开始下载筛选后原始数据 Excel', 'ok');
    }));
    $('#btn-summary-csv').addEventListener('click', needAdmin(async () => {
      triggerDownload('/api/admin/export' + qs(Object.assign({ format: 'summary_csv' }, currentQuery())));
      toast('已开始下载统计汇总 CSV', 'ok');
    }));
    $('#btn-summary-xlsx').addEventListener('click', needAdmin(async () => {
      triggerDownload('/api/admin/export' + qs(Object.assign({ format: 'summary_xlsx' }, currentQuery())));
      toast('已开始下载统计汇总 Excel', 'ok');
    }));
  }

  boot();
})();
