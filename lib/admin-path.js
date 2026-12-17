'use strict';
/*
 * 管理后台独立访问路径。
 * 后台页面（admin/ 目录）不放在公开静态目录 public/ 中，也不在任何公开页面留下链接；
 * 只能通过这里定义的“独立入口路径”访问，且页面本身仍需管理员密码登录。
 * 可用环境变量 ADMIN_PATH 覆盖（须以 / 开头，如 /manage-xxxx），未设置时使用默认值。
 */
const DEFAULT_PATH = '/manage-9qk4x2m7';

function normalize(raw) {
  let p = String(raw || '').trim();
  if (!p) return DEFAULT_PATH;
  if (!p.startsWith('/')) p = '/' + p;
  p = p.replace(/\/+$/, '');
  if (!p || p === '/') return DEFAULT_PATH;
  return p;
}

module.exports = {
  path: normalize(process.env.ADMIN_PATH),
  defaultPath: DEFAULT_PATH
};
