/* 提交成功页：后续参与意愿登记（完全自愿、选填；独立存储，不与答卷关联） */
(function () {
  'use strict';
  var btn = document.getElementById('optin-btn');
  var msg = document.getElementById('optin-msg');
  var contact = document.getElementById('optin-contact');
  var agree = document.getElementById('optin-agree');
  if (btn) btn.addEventListener('click', function () {
    msg.textContent = '';
    msg.style.color = '';
    if (!agree.checked) { msg.textContent = '请先勾选同意用途说明'; msg.style.color = '#c0392b'; return; }
    var c = contact.value.trim();
    if (!c) { msg.textContent = '请填写联系方式，或直接跳过'; msg.style.color = '#c0392b'; return; }
    btn.disabled = true; btn.textContent = '提交中…';
    fetch('/api/optin', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ contact: c, agree: true }) })
      .then(function (r) { return r.json().then(function (j) { return { status: r.status, j: j }; }); })
      .then(function (res) {
        if (res.status === 201) {
          msg.textContent = '✓ 已登记，感谢！';
          msg.style.color = '#1e7e34';
          contact.value = ''; agree.checked = false;
        } else {
          msg.textContent = (res.j && res.j.error) || '提交失败，请稍后再试';
          msg.style.color = '#c0392b';
        }
      })
      .catch(function () { msg.textContent = '网络异常，请稍后再试'; msg.style.color = '#c0392b'; })
      .finally(function () { btn.disabled = false; btn.textContent = '登记参与意愿'; });
  });
})();
