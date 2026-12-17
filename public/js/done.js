(function () {
  'use strict';
  const params = new URLSearchParams(location.search);
  const id = params.get('id');
  if (id) {
    const el = document.getElementById('ref');
    el.innerHTML = '<div class="done-id">答卷编号：' + id.replace(/[^A-Za-z0-9\-]/g, '') + '</div>' +
      '<div class="muted small" style="margin-top:6px">请保存此编号，以便核对提交记录。</div>';
  }
  // 清理上次提交记录，避免误显示
  try { sessionStorage.removeItem('ai_survey_last_result'); } catch (e) { /* ignore */ }
})();
