/* 通用筛选器组件：后台概览 / 数据可视化 / 数据导出 三页共用 */
(function () {
  'use strict';
  const SCHEMA = window.AI_SURVEY_SCHEMA;
  const { esc } = window.App;

  function optsHtml(list, allLabel) {
    return `<option value="all">${allLabel || '全部'}</option>` +
      list.map(o => `<option value="${esc(o.k)}">${esc(o.k)}. ${esc(o.t)}</option>`).join('');
  }

  function render(container, options) {
    options = options || {};
    const Q = {};
    SCHEMA.questions.forEach(q => { Q[q.id] = q; });
    const versions = options.versions || [SCHEMA.version];
    const hideValidity = !!options.hideValidity;
    const hideDataType = !!options.hideDataType;
    const hideTimeQuality = !!options.hideTimeQuality;

    container.innerHTML = `
      <div class="filters">
        <div class="f-item"><label class="field" for="f-age">年龄</label><select id="f-age">${optsHtml(Q.q1.options)}</select></div>
        <div class="f-item"><label class="field" for="f-identity">身份</label><select id="f-identity">${optsHtml(Q.q2.options)}</select></div>
        <div class="f-item"><label class="field" for="f-tool">使用过的AI工具（第${Q.q7.no}题）</label><select id="f-tool">${optsHtml(Q.q7.options.filter(o => !o.exclusive))}</select></div>
        <div class="f-item"><label class="field" for="f-freq">AI使用频率（第${Q.q8.no}题）</label><select id="f-freq">${optsHtml(Q.q8.options)}</select></div>
        <div class="f-item"><label class="field" for="f-usage">AI使用方式（第${Q.q12.no}题）</label><select id="f-usage">${optsHtml(Q.q12.options.filter(o => !o.exclusive))}</select></div>
        <div class="f-item"><label class="field" for="f-paid">付费情况（第${Q.q14.no}题）</label><select id="f-paid">${optsHtml(Q.q14.options)}</select></div>
        <div class="f-item"><label class="field" for="f-need">需求类别（第${Q.q19.no}题）</label><select id="f-need">${optsHtml(Q.q19.options)}</select></div>
        <div class="f-item"><label class="field" for="f-from">提交时间-起</label><input type="date" id="f-from"></div>
        <div class="f-item"><label class="field" for="f-to">提交时间-止</label><input type="date" id="f-to"></div>
        <div class="f-item"><label class="field" for="f-version">问卷版本</label>
          <select id="f-version"><option value="all">全部版本</option>${versions.map(v => `<option value="${esc(v)}">${esc(v)}</option>`).join('')}</select></div>
        ${hideDataType ? '' : `<div class="f-item"><label class="field" for="f-dataType">数据类型</label>
          <select id="f-dataType"><option value="formal">正式数据（默认）</option><option value="test">测试数据</option><option value="invalid">无效数据</option><option value="all">全部数据</option></select></div>`}
        ${hideTimeQuality ? '' : `<div class="f-item"><label class="field" for="f-timeQuality">时间质量</label>
          <select id="f-timeQuality"><option value="all">全部</option><option value="normal">正常</option><option value="short">时间偏短</option><option value="long">时间偏长</option><option value="incomplete">计时不完整</option><option value="review">待复核</option></select></div>`}
        <div class="f-item f-actions">
          <button type="button" class="btn btn-sm" id="f-reset">重置筛选</button>
        </div>
      </div>`;

    const ids = ['age', 'identity', 'tool', 'freq', 'usage', 'paid', 'need', 'from', 'to', 'version', 'dataType', 'timeQuality'];
    function getQuery() {
      const out = {};
      ids.forEach(k => {
        const el = document.getElementById('f-' + k);
        if (!el) return;
        const v = el.value;
        // 数据类型默认 formal（请求时省略）；选择 test / invalid / all 时显式带入
        if (k === 'dataType') { if (v && v !== 'formal') out.dataType = v; return; }
        if (v && v !== 'all') out[k] = v;
      });
      return out;
    }
    function setFromQuery(q) {
      ids.forEach(k => {
        const el = document.getElementById('f-' + k);
        if (!el) return;
        el.value = k === 'dataType' ? ((q && q.dataType) || 'formal') : ((q && q[k]) || 'all');
      });
    }
    function onChange(cb) {
      ids.forEach(k => {
        const el = document.getElementById('f-' + k);
        if (el) el.addEventListener('change', cb);
      });
      const reset = document.getElementById('f-reset');
      if (reset) reset.addEventListener('click', () => { setFromQuery({}); cb(); });
    }
    return { getQuery, setFromQuery, onChange, element: container };
  }

  window.SurveyFilters = { render };
})();
