/* 问卷填写页逻辑（v1.2：主题分组分页、部分制进度、服务端会话计时、分支跳转、答案总览、大字体模式） */
(function () {
  'use strict';
  const SCHEMA = window.AI_SURVEY_SCHEMA;
  const LOGIC = window.AI_SURVEY_LOGIC;
  const { $, esc, toast } = window.App;

  const DRAFT_KEY = 'ai_survey_draft_v2';
  const BIGFONT_KEY = 'ai_survey_bigfont';
  const RESULT_KEY = 'ai_survey_last_result';
  const qRoot = $('#q-root');
  const errorArea = $('#error-area');
  const btnPrev = $('#btn-prev');
  const btnNext = $('#btn-next');
  const btnReview = $('#btn-review');
  const btnBigfont = $('#btn-bigfont');
  const navTip = $('#nav-tip');
  const draftStatus = $('#draft-status');
  const reviewRoot = $('#review-root');
  const hp = $('#hp-website');

  let state = null;
  let pages = [];           // 当前答案下的适用分页（v1.2 布局）
  let submitting = false;
  let submitDone = false;   // 提交成功后置位：停止计时、不再写草稿
  let hasTrackedStart = false;
  let lastExitAt = 0;

  /* ---------- 轻量漏斗埋点（仅部分级，不记录逐题选择/按键内容） ---------- */
  function track(event, data, beacon) {
    if (!state || !state.sessionId) return;
    const payload = { sessionId: state.sessionId, event: event, data: data || {} };
    try {
      if (beacon && navigator.sendBeacon) {
        navigator.sendBeacon('/api/track', new Blob([JSON.stringify(payload)], { type: 'application/json' }));
        return;
      }
      fetch('/api/track', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      }).then(function (r) { return r.text(); }).catch(function () {});
    } catch (e) { /* 埋点失败不影响填写 */ }
  }

  /* ---------- 隐藏式计时（受访者不可见） ----------
     - 开始时间由服务端生成（/api/session/start 返回 sessionId + startedAt），刷新/断网恢复沿用草稿里的 sessionId
     - activeMs：仅在「页面可见且闲置判定时间内有操作（点击/滚动/按键）」时每秒累计
     - 不记录任何按键内容或行为序列，仅累加秒数；提交时交由后端校验与合理限制 */
  const DEFAULT_IDLE_MS = 60000;
  let ACTIVITY_IDLE_MS = DEFAULT_IDLE_MS;
  let activeTickTimer = null;

  function newToken() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID().replace(/-/g, '');
    return 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 12);
  }

  function freshState() {
    return {
      answers: {},
      consent: { guardian: false },
      token: newToken(),
      currentQid: 'q1',
      currentPageIdx: 0,
      startedAt: Date.now(),
      savedAt: Date.now(),
      surveyStartedAt: null,     // v1.2：以服务端会话开始时间为准（回退时本地生成）
      sessionId: null,           // 服务端会话 ID
      activeMs: 0,
      lastActivityAt: Date.now()
    };
  }

  function loadDraft() {
    try {
      const raw = localStorage.getItem(DRAFT_KEY);
      if (!raw) return null;
      const d = JSON.parse(raw);
      if (!d || !d.answers || !d.token) return null;
      return d;
    } catch (e) { return null; }
  }

  function saveDraft() {
    if (submitDone || !state) return; // 提交成功后不再保存草稿
    state.savedAt = Date.now();
    try {
      localStorage.setItem(DRAFT_KEY, JSON.stringify(state));
      const t = new Date();
      draftStatus.textContent = '草稿已自动保存 ' + String(t.getHours()).padStart(2, '0') + ':' + String(t.getMinutes()).padStart(2, '0');
    } catch (e) { /* 隐私模式下可能无法写入本地存储，忽略 */ }
  }

  /* ---------- 分组分页 ---------- */
  function computePages() {
    const layout = SCHEMA.pages || [];
    pages = layout.map(p => {
      const qids = p.qids.filter(qid => LOGIC.isApplicable(qid, state.answers));
      return { part: p.part, qids: qids };
    }).filter(p => p.qids.length > 0);
  }

  function currentPage() { return pages[state.currentPageIdx] || pages[0]; }
  function partTitle(partNo) {
    const p = SCHEMA.parts.find(x => x.no === partNo);
    return p ? p.title : '';
  }
  function pageIndexForQid(qid) {
    return pages.findIndex(p => p.qids.indexOf(qid) >= 0);
  }

  /* ---------- 大字体 / 老年人模式 ---------- */
  function isSeniorByAnswers() {
    if (!state) return false;
    return LOGIC.first(state.answers.q1) === 'H' || LOGIC.first(state.answers.q2) === 'J';
  }

  function applyFontMode() {
    let pref = null;
    try { pref = localStorage.getItem(BIGFONT_KEY); } catch (e) { /* ignore */ }
    let on;
    if (pref === '1') on = true;
    else if (pref === '0') on = false;
    else on = isSeniorByAnswers();
    document.body.classList.toggle('senior', !!on);
    if (btnBigfont) {
      btnBigfont.textContent = on ? '标准字体' : '大字体';
      btnBigfont.classList.toggle('on', !!on);
      btnBigfont.setAttribute('aria-pressed', on ? 'true' : 'false');
      btnBigfont.title = on ? '点击恢复标准字体' : '点击切换更大的字体，方便阅读';
    }
  }

  function toggleFontMode() {
    const on = !document.body.classList.contains('senior');
    try { localStorage.setItem(BIGFONT_KEY, on ? '1' : '0'); } catch (e) { /* ignore */ }
    applyFontMode();
  }

  /* ---------- 进度条（部分制） ---------- */
  function updateProgress() {
    const page = currentPage();
    const partNos = [];
    pages.forEach(p => { if (partNos.indexOf(p.part) < 0) partNos.push(p.part); });
    const total = partNos.length;
    const idx = partNos.indexOf(page.part);
    const pct = total ? Math.max(4, Math.round(((idx + 1) / total) * 100)) : 4;
    $('#progress-text').textContent = `第 ${idx + 1} / ${total} 部分`;
    $('#progress-pct').textContent = pct + '%';
    $('#progress-fill').style.width = pct + '%';
    btnPrev.disabled = state.currentPageIdx <= 0;
    const isLast = state.currentPageIdx === pages.length - 1;
    btnNext.textContent = isLast ? '提交问卷' : '下一部分';
    navTip.textContent = isLast ? '提交前可点上方“检查 / 修改答案”核对' : '';
    btnPrev.textContent = '上一部分';
  }

  function answeredCountInPage(page) {
    return page.qids.filter(qid => {
      const q = LOGIC.QMAP[qid];
      return q && LOGIC.isAnswered(q, LOGIC.normalizeAnswer(q, state.answers[qid]));
    }).length;
  }

  function renderConsentBox() {
    const minor = LOGIC.isMinor(state.answers);
    if (!minor) return '';
    const checked = state.consent.guardian ? ' checked' : '';
    return `
      <div class="consent-box" id="consent-box">
        <h4>监护人知情同意（未满18周岁必填）</h4>
        <p>本问卷匿名填写，不收集姓名、身份证号、联系方式等任何个人身份信息，答案仅用于汇总统计分析。请确认您的监护人已了解本次调查并同意您参与。详见 <a href="/privacy" target="_blank" rel="noopener">隐私政策与数据保留规则</a>。</p>
        <label class="consent-check">
          <input type="checkbox" id="guardian-consent"${checked}>
          <span>我的监护人已阅读并同意我参与本次匿名调查</span>
        </label>
        <div class="err-text hidden" id="consent-err">请先取得监护人知情同意后再提交问卷</div>
      </div>`;
  }

  function renderOptions(q, value) {
    const multi = q.type === 'multi';
    const selected = multi ? (Array.isArray(value) ? value : []) : (Array.isArray(value) ? [value[0]] : []);
    const atMax = multi && q.maxSelect && selected.length >= q.maxSelect;
    return `<div class="options" role="${multi ? 'group' : 'radiogroup'}" data-qoptions="${q.id}">` +
      q.options.map(o => {
        const on = selected.indexOf(o.k) >= 0;
        const disable = multi && atMax && !on && !o.exclusive;
        return `<label class="opt${on ? ' selected' : ''}${disable ? ' disabled' : ''}" data-key="${o.k}" data-qid="${q.id}">
          <input type="${multi ? 'checkbox' : 'radio'}" name="${q.id}" value="${o.k}"${on ? ' checked' : ''}${disable ? ' disabled' : ''}>
          <span class="opt-key">${o.k}.</span>
          <span class="opt-text">${esc(o.t)}</span>
        </label>`;
      }).join('') + '</div>';
  }

  function renderMatrix(q, value) {
    const v = value && typeof value === 'object' ? value : {};
    const groups = [];
    for (let i = 0; i < q.rows.length; i += 5) groups.push(q.rows.slice(i, i + 5));
    return `<div class="mx-wrap" data-matrix="${q.id}">` + groups.map((group, gi) => {
      const head = `<div class="mx-head"><div class="mx-label">项目</div>${q.cols.map(c => `<div class="mx-col">${c[0]}. ${esc(c[1])}</div>`).join('')}</div>`;
      const rows = group.map(r => {
        const done = !!v[r[0]];
        const cells = q.cols.map(c => {
          const on = v[r[0]] === c[0];
          return `<label class="mx-opt${on ? ' selected' : ''}">
            <input type="radio" name="${q.id}_${r[0]}" data-row="${r[0]}" value="${c[0]}"${on ? ' checked' : ''} aria-label="${esc(r[1])} ${esc(c[1])}">
            <span class="mx-opt-key">${c[0]}</span><span class="mx-opt-text">${esc(c[1])}</span>
          </label>`;
        }).join('');
        return `<div class="mx-row${done ? ' row-done' : ' row-missing'}" data-row="${r[0]}">
          <div class="mx-label"><span class="mx-key">${r[0]}.</span>${esc(r[1])}</div>
          <div class="mx-cells">${cells}</div>
        </div>`;
      }).join('');
      return `<div class="mx-group"><div class="mx-group-title">第 ${gi + 1} 组</div>${head}${rows}</div>`;
    }).join('') + '</div>';
  }

  function renderText(q, value) {
    const v = typeof value === 'string' ? value : '';
    return `<div class="text-wrap">
      <textarea id="qtext-${q.id}" maxlength="${q.maxLength || 200}" rows="4" placeholder="最多 ${q.maxLength || 200} 字">${esc(v)}</textarea>
      <div class="small muted" style="margin-top:4px"><span id="qtext-count">${v.length}</span> / ${q.maxLength || 200} 字</div>
    </div>`;
  }

  function questionHints(q) {
    const hints = [];
    if (q.maxSelect) hints.push(`本题为多选题，最多选择 ${q.maxSelect} 项`);
    if (q.type === 'multi' && q.id !== 'q7' && q.id !== 'q14') hints.push('选择“其他/从未/没有/暂时没有/从未付费/不确定”等互斥选项时，会自动取消其它已选项');
    if (q.id === 'q7') hints.push('如选择“从未使用过AI工具”，将自动跳过后续部分使用深度题');
    if (q.id === 'q14') hints.push('本题可同时选择多种付费方式；“从未付费”和“不确定”与其他选项互斥');
    if (q.id === 'q16') hints.push('本题仅对从未购买过AI付费服务的受访者展示');
    if (q.type === 'matrix') hints.push('请按第一印象选择，不必反复斟酌；本题选答，可按实际情况填写，不必每行都填');
    return hints;
  }

  function questionBlock(q, isLastPage) {
    let body = '';
    if (q.type === 'matrix') body = renderMatrix(q, state.answers[q.id]);
    else if (q.type === 'text') body = renderText(q, state.answers[q.id]);
    else body = renderOptions(q, state.answers[q.id]);
    const hints = questionHints(q);
    return `
      <div class="q-item" data-qid="${q.id}">
        <div class="q-title"><span class="q-no">${q.no}.</span>${esc(q.text)}
          ${LOGIC.isRequired(q, state.answers) ? '<span class="q-required">必答</span>' : '<span class="q-optional">选答</span>'}
        </div>
        ${q.instruction ? `<div class="q-instr">${esc(q.instruction)}</div>` : ''}
        ${hints.length ? `<div class="q-instr">${hints.map(esc).join('；')}</div>` : ''}
        ${body}
        ${LOGIC.isMinor(state.answers) && q.id === 'q1' ? '<div class="minor-note">提示：未满18周岁的受访者，提交前需由监护人知情并同意。</div>' : ''}
      </div>`;
  }

  function renderPage(opts = {}) {
    computePages();
    if (state.currentPageIdx >= pages.length) state.currentPageIdx = pages.length - 1;
    if (state.currentPageIdx < 0) state.currentPageIdx = 0;
    const page = currentPage();
    const isLast = state.currentPageIdx === pages.length - 1;
    const part = SCHEMA.parts.find(x => x.no === page.part);
    const doneInPage = answeredCountInPage(page);

    let body = page.qids.map(qid => questionBlock(LOGIC.QMAP[qid], isLast)).join('<hr class="q-sep">');
    if (isLast) body += renderConsentBox();

    qRoot.innerHTML = `
      <div class="card q-card" id="q-card">
        <div class="q-part">${esc(part ? part.title : '')} <span class="muted small">本页 ${doneInPage}/${page.qids.length} 题已答</span></div>
        ${body}
        <div class="err-text hidden" id="q-err"></div>
      </div>`;

    bindPageEvents(page);
    applyFontMode();
    updateProgress();
    errorArea.innerHTML = '';
    if (!opts.keepScroll) window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function bindPageEvents(page) {
    const card = $('#q-card');
    page.qids.forEach(qid => {
      const q = LOGIC.QMAP[qid];
      if (!q) return;
      if (q.type === 'single' || q.type === 'multi') {
        card.querySelectorAll(`.opt[data-qid="${q.id}"] input`).forEach(inp => {
          inp.addEventListener('change', () => {
            const k = inp.value;
            if (q.type === 'single') {
              state.answers[q.id] = [k];
            } else {
              let cur = Array.isArray(state.answers[q.id]) ? state.answers[q.id].slice() : [];
              const opt = q.options.find(o => o.k === k);
              if (inp.checked) {
                if (opt.exclusive) {
                  cur = [k];
                } else {
                  cur = cur.filter(x => !(q.options.find(o => o.k === x) || {}).exclusive);
                  if (cur.indexOf(k) < 0) cur.push(k);
                  if (q.maxSelect && cur.length > q.maxSelect) {
                    cur = cur.slice(0, q.maxSelect);
                    toast(`本题最多选择 ${q.maxSelect} 项`);
                  }
                }
              } else {
                cur = cur.filter(x => x !== k);
              }
              state.answers[q.id] = q.options.map(o => o.k).filter(x => cur.indexOf(x) >= 0);
              if (state.answers[q.id].length === 0) delete state.answers[q.id];
            }
            saveDraft();
            // 逻辑会因第1题(未成年/大字体)、第2题(身份分支)、第7题(从未使用)、第15题 q14(是否展示第17题 q16)变化
            if (q.id === 'q1' || q.id === 'q2' || q.id === 'q7' || q.id === 'q14') {
              const keepQid = q.id;
              const keepY = window.scrollY;
              renderPage({ keepScroll: true });
              state.currentQid = keepQid;
              window.scrollTo({ top: keepY, behavior: 'auto' });
            } else {
              refreshOptionsInPage(q);
              updatePageCounter();
            }
          });
        });
      } else if (q.type === 'matrix') {
        card.querySelectorAll(`.mx-wrap input[name^="${q.id}_"]`).forEach(inp => {
          inp.addEventListener('change', () => {
            const row = inp.dataset.row;
            const obj = Object.assign({}, state.answers[q.id] || {});
            obj[row] = inp.value;
            state.answers[q.id] = obj;
            saveDraft();
            updatePageCounter();
            const rowEl = inp.closest('.mx-row');
            if (rowEl) { rowEl.classList.remove('row-missing'); rowEl.classList.add('row-done'); }
          });
        });
      } else if (q.type === 'text') {
        const ta = card.querySelector(`#qtext-${q.id}`);
        if (ta) {
          ta.addEventListener('input', () => {
            const t = ta.value.replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, '');
            if (t !== ta.value) ta.value = t;
            const max = q.maxLength || 200;
            state.answers[q.id] = t.length ? t.slice(0, max) : undefined;
            if (!state.answers[q.id]) delete state.answers[q.id];
            const cnt = $('#qtext-count');
            if (cnt) cnt.textContent = String(Math.min(t.length, max));
            saveDraft();
            updatePageCounter();
          });
        }
      }
    });
    const consent = $('#guardian-consent');
    if (consent) {
      consent.addEventListener('change', () => {
        state.consent.guardian = consent.checked;
        saveDraft();
        const err = $('#consent-err');
        if (consent.checked && err) err.classList.add('hidden');
      });
    }
    if (!hasTrackedStart) {
      card.addEventListener('pointerdown', function () {
        if (hasTrackedStart) return;
        hasTrackedStart = true;
        track('start');
      });
    }
  }

  function refreshOptionsInPage(q) {
    const card = $('#q-card');
    if (!card) return;
    const wrap = card.querySelector(`.options[data-qoptions="${q.id}"]`);
    if (!wrap) return;
    const selected = Array.isArray(state.answers[q.id]) ? state.answers[q.id] : [];
    const atMax = q.type === 'multi' && q.maxSelect && selected.length >= q.maxSelect;
    wrap.querySelectorAll('.opt').forEach(label => {
      const k = label.dataset.key;
      const on = selected.indexOf(k) >= 0;
      const opt = q.options.find(o => o.k === k);
      const disable = q.type === 'multi' && atMax && !on && !(opt && opt.exclusive);
      label.classList.toggle('selected', on);
      label.classList.toggle('disabled', !!disable);
      const inp = label.querySelector('input');
      inp.checked = on;
      inp.disabled = !!disable;
    });
  }

  function updatePageCounter() {
    const page = currentPage();
    const span = $('#q-card .q-part .muted');
    if (span) span.textContent = `本页 ${answeredCountInPage(page)}/${page.qids.length} 题已答`;
  }

  /* ---------- 检查 / 修改答案 ---------- */
  function closeReview() {
    reviewRoot.innerHTML = '';
    document.removeEventListener('keydown', escCloseReview);
  }
  function escCloseReview(e) { if (e.key === 'Escape') closeReview(); }

  function openReview() {
    computePages();
    const allApplicable = pages.reduce((acc, p) => acc.concat(p.qids), []);
    const answeredCount = allApplicable.filter(qid => {
      const q = LOGIC.QMAP[qid];
      return q && LOGIC.isAnswered(q, LOGIC.normalizeAnswer(q, state.answers[qid]));
    }).length;
    let html = `<div class="modal-mask" id="review-mask"><div class="modal" role="dialog" aria-modal="true" aria-label="检查或修改答案">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:10px">
        <h3 style="margin:0">检查 / 修改答案</h3>
        <button type="button" class="btn btn-sm" id="review-close">关闭</button>
      </div>
      <div class="small muted" style="margin-top:6px">已答 ${answeredCount} / ${allApplicable.length} 题（仅列出当前需要作答的题目）。点击任意题目即可跳转到对应部分修改。</div>
      <div class="review-list">`;
    let curPart = 0;
    allApplicable.forEach(qid => {
      const q = LOGIC.QMAP[qid];
      const partNo = (SCHEMA.parts.find(p => p.qids && p.qids.indexOf(qid) >= 0) || {}).no || q.part;
      if (partNo !== curPart) {
        curPart = partNo;
        html += `</div><div class="review-section-title">${esc(partTitle(partNo))}</div><div class="review-list">`;
      }
      const done = LOGIC.isAnswered(q, LOGIC.normalizeAnswer(q, state.answers[qid]));
      const onCur = currentPage() && currentPage().qids.indexOf(qid) >= 0 ? ' current' : '';
      html += `<button type="button" class="review-item${onCur}" data-qid="${q.id}">
        <span class="rq-text"><span class="rq-no">${q.no}.</span>${esc(q.text)}</span>
        <span class="pill ${done ? 'ok' : 'warn'}">${done ? '已答' : '未答'}</span>
      </button>`;
    });
    html += '</div></div></div>';
    reviewRoot.innerHTML = html;
    $('#review-close').addEventListener('click', closeReview);
    $('#review-mask').addEventListener('click', e => { if (e.target.id === 'review-mask') closeReview(); });
    reviewRoot.querySelectorAll('.review-item').forEach(btn => {
      btn.addEventListener('click', () => {
        const qid = btn.dataset.qid;
        const pi = pageIndexForQid(qid);
        closeReview();
        if (pi >= 0) state.currentPageIdx = pi;
        state.currentQid = qid;
        saveDraft();
        renderPage();
      });
    });
    document.addEventListener('keydown', escCloseReview);
  }

  /* ---------- 校验与翻页 ---------- */
  function validatePage() {
    const page = currentPage();
    const qErr = $('#q-err');
    if (qErr) qErr.classList.add('hidden');
    for (const qid of page.qids) {
      const q = LOGIC.QMAP[qid];
      if (!q || !LOGIC.isRequired(q, state.answers)) continue;
      const ans = LOGIC.normalizeAnswer(q, state.answers[qid]);
      if (!LOGIC.isAnswered(q, ans)) {
        let msg = q.type === 'matrix' ? `第${q.no}题每一行都需要选择一项` : `第${q.no}题为必答题，请先完成作答`;
        if (q.type === 'multi' && q.maxSelect) msg += `（最多选${q.maxSelect}项）`;
        if (qErr) { qErr.textContent = msg; qErr.classList.remove('hidden'); }
        toast(msg, 'err');
        return false;
      }
      if (q.type === 'multi' && Array.isArray(state.answers[qid]) && q.maxSelect) {
        const exCount = state.answers[qid].filter(k => (q.options.find(o => o.k === k) || {}).exclusive).length;
        if (exCount === 0 && state.answers[qid].length > q.maxSelect) {
          const msg = `第${q.no}题最多选择${q.maxSelect}项`;
          if (qErr) { qErr.textContent = msg; qErr.classList.remove('hidden'); }
          toast(msg, 'err');
          return false;
        }
      }
    }
    return true;
  }

  function goNext() {
    if (!validatePage()) return;
    computePages();
    const fromPage = currentPage();
    if (state.currentPageIdx < pages.length - 1) {
      if (fromPage) track('part_complete', { part: fromPage.part });
      state.currentPageIdx += 1;
      const page = currentPage();
      state.currentQid = page.qids[0];
      saveDraft();
      renderPage();
    } else {
      submitAll();
    }
  }

  function goPrev() {
    computePages();
    if (state.currentPageIdx > 0) {
      state.currentPageIdx -= 1;
      const page = currentPage();
      state.currentQid = page.qids[0];
      saveDraft();
      renderPage();
    }
  }

  function showErrorSummary(title, errors) {
    errorArea.innerHTML = `<div class="error-summary"><b>${esc(title)}</b><ul>` +
      errors.map(e => `<li>${esc(e)}</li>`).join('') + '</ul></div>';
  }

  async function submitAll() {
    if (submitting) return;
    computePages();
    const result = LOGIC.validate(state.answers, state.consent);
    if (!result.ok) {
      const first = result.errors[0];
      const msgs = result.errors.map(e => e.message);
      if (first.qid === '__consent') {
        state.currentPageIdx = pages.length - 1;
        renderPage();
        const err = $('#consent-err');
        if (err) err.classList.remove('hidden');
        showErrorSummary('提交前请完成以下检查：', msgs);
      } else {
        const pi = pageIndexForQid(first.qid);
        if (pi >= 0) state.currentPageIdx = pi;
        saveDraft();
        renderPage();
        const qErr = $('#q-err');
        if (qErr) { qErr.textContent = first.message; qErr.classList.remove('hidden'); }
        showErrorSummary('提交前请完成以下检查：', msgs);
      }
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }

    submitting = true;
    btnNext.disabled = true;
    btnNext.textContent = '正在提交…';
    errorArea.innerHTML = '';
    const startIso = state.surveyStartedAt || new Date().toISOString();
    const payload = {
      token: state.token,
      answers: state.answers,
      consent: { guardian: !!state.consent.guardian },
      startedAt: state.startedAt,
      website: hp ? hp.value : '',
      // v1.2 会话制计时：服务端以 sessionId 对应的开始时间计算总时长
      sessionId: state.sessionId || undefined,
      timing: {
        surveyStartedAt: startIso,
        clientElapsedSeconds: Math.max(0, Math.round((Date.now() - Date.parse(startIso)) / 1000)),
        activeSeconds: Math.max(0, Math.round(state.activeMs / 1000))
      }
    };
    try {
      const resp = await window.App.api('/api/submit', { method: 'POST', body: payload });
      try {
        submitDone = true;
        if (activeTickTimer) { clearInterval(activeTickTimer); activeTickTimer = null; }
        localStorage.removeItem(DRAFT_KEY);
        sessionStorage.setItem(RESULT_KEY, JSON.stringify({ id: resp.id, at: Date.now(), duplicate: !!resp.duplicate }));
      } catch (e) { /* ignore */ }
      location.replace('/done?id=' + encodeURIComponent(resp.id));
    } catch (e) {
      submitting = false;
      btnNext.disabled = false;
      updateProgress();
      if (e.data && Array.isArray(e.data.errors) && e.data.errors.length) {
        showErrorSummary('提交未通过校验：', e.data.errors.map(x => x.message));
        const pi = pageIndexForQid(e.data.errors[0].qid);
        if (pi >= 0) { state.currentPageIdx = pi; renderPage(); }
      } else {
        showErrorSummary('提交失败：' + e.message, ['您的答案已保留在本页，请检查网络后再次点击“提交问卷”。']);
      }
      toast(e.message || '提交失败，请重试', 'err');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }

  /* ---------- 服务端会话（开始时间由后端生成） ---------- */
  async function ensureSession() {
    if (state.sessionId) return state.sessionId; // 刷新/断网恢复：沿用原会话，不重置计时
    try {
      const resp = await window.App.api('/api/session/start', { method: 'POST', body: {} });
      state.sessionId = resp.sessionId;
      state.surveyStartedAt = resp.startedAt;
      if (resp.clientTiming && resp.clientTiming.idleSeconds) {
        ACTIVITY_IDLE_MS = resp.clientTiming.idleSeconds * 1000;
      }
      saveDraft();
      return state.sessionId;
    } catch (e) {
      // 网络异常时回退：本地生成开始时间（后端提交时若会话缺失，将按客户端上报口径评估并在 timingRaw 标注来源）
      state.surveyStartedAt = state.surveyStartedAt || new Date().toISOString();
      return null;
    }
  }

  /* ---------- 初始化 ---------- */
  function init() {
    if (!SCHEMA || !LOGIC) {
      qRoot.innerHTML = '<div class="card q-card"><div class="empty-state">问卷资源加载失败，请刷新页面重试</div></div>';
      return;
    }
    const draft = loadDraft();
    if (draft) {
      state = Object.assign(freshState(), draft);
      if (!state.consent) state.consent = { guardian: false };
      if (!state.token) state.token = newToken();
      // 计时恢复：沿用服务端会话 ID 与累计活跃时长；缺失或异常时重新起算（不伪造）
      if (!Number.isFinite(state.activeMs) || state.activeMs < 0) state.activeMs = 0;
      state.lastActivityAt = Date.now();
      draftStatus.textContent = '已恢复上次填写的草稿';
    } else {
      state = freshState();
    }
    computePages();
    // 恢复草稿页位置：优先 currentPageIdx；旧草稿按 currentQid 定位
    if (!Number.isInteger(state.currentPageIdx) || state.currentPageIdx < 0 || state.currentPageIdx >= pages.length) {
      const pi = pageIndexForQid(state.currentQid);
      state.currentPageIdx = pi >= 0 ? pi : 0;
    }
    if (!pages[state.currentPageIdx].qids.includes(state.currentQid)) {
      state.currentQid = pages[state.currentPageIdx].qids[0];
    }
    btnPrev.addEventListener('click', goPrev);
    btnNext.addEventListener('click', goNext);
    if (btnReview) btnReview.addEventListener('click', openReview);
    if (btnBigfont) btnBigfont.addEventListener('click', toggleFontMode);
    applyFontMode();
    renderPage();
    startTiming();
    ensureSession().then(function (sid) { if (sid) track('open'); });
  }

  /* ---------- 隐藏式计时：活动监听与秒级累计（不渲染任何 UI） ---------- */
  function startTiming() {
    if (!state) return;
    const mark = () => { state.lastActivityAt = Date.now(); };
    ['pointerdown', 'keydown', 'wheel', 'touchstart', 'scroll'].forEach(evt => {
      document.addEventListener(evt, mark, { passive: true });
    });
    let tickCount = 0;
    activeTickTimer = setInterval(() => {
      if (!state) return;
      tickCount++;
      if (!document.hidden && Date.now() - state.lastActivityAt <= ACTIVITY_IDLE_MS) {
        state.activeMs += 1000;
      }
      // 每 30 秒静默持久化一次活跃时长（刷新/断网后可恢复，不打扰用户）
      if (tickCount % 30 === 0) saveDraft();
    }, 1000);
    // 部分级退出埋点（仅在未提交时上报当前部分，不记录任何答案内容）
    function reportExit() {
      if (submitDone || submitting || !state || !currentPage()) return;
      const now = Date.now();
      if (now - lastExitAt < 3000) return;
      lastExitAt = now;
      track('part_exit', { part: currentPage().part }, true);
    }
    window.addEventListener('pagehide', reportExit);
    document.addEventListener('visibilitychange', function () { if (document.hidden) reportExit(); });
    // 不在 pagehide / visibilitychange 时保存草稿：导航离开会触发这些事件，
    // 会把已清除的草稿复活；活跃时长由上方 30 秒周期保存兜底，刷新后可恢复。
  }

  init();
})();
