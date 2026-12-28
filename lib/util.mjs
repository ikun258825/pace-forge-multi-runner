import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export function check(ok, message) {
  if (!ok) throw new Error(message);
}
export const object = x => !!x && typeof x === 'object' && !Array.isArray(x);
export const number = x => typeof x === 'number' ? x :
  typeof x === 'string' && /^\d+(?:\.\d+)?$/.test(x) ? Number(x) : NaN;
export const positive = x => Number.isFinite(x) && x > 0;
export const count = x => Number.isSafeInteger(x) && x >= 0;
export function id(x, name = '记录编号') {
  const value = typeof x === 'string' || Number.isSafeInteger(x) ? String(x) : '';
  check(/^[1-9]\d{0,23}$/.test(value), name + ' 格式异常');
  return value;
}
export function parseJSON(s) {
  return JSON.parse(s.replace(/^\uFEFF/, ''), (_key, v, ctx) =>
    Number.isInteger(v) && !Number.isSafeInteger(v) && ctx?.source ? ctx.source : v);
}
export function read(file) {
  const forbidden = candidate => /(?:^|[\\/])session\.json(?:[. ]*|:.*)$/i.test(candidate);
  check(!forbidden(file) && (!fs.existsSync(file) || !forbidden(fs.realpathSync(file))),
    '拒绝访问会话文件');
  try { return parseJSON(fs.readFileSync(file, 'utf8')); }
  catch (e) { throw new Error('不能读取 ' + file + '（' + (e.code ?? 'JSON 格式有误') + '）'); }
}
export function atomic(file, obj) {
  fs.mkdirSync(path.dirname(file), {recursive: true});
  const tmp = file + '.' + randomUUID() + '.tmp';
  try {
    fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n', {flag:'wx', mode:0o600, flush:true});
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch {}
    throw new Error('写盘失败 ' + file + '（' + (e.code ?? '未知') + '）');
  }
}
const shanghai = new Intl.DateTimeFormat('sv-SE', {
  timeZone:'Asia/Shanghai', year:'numeric', month:'2-digit', day:'2-digit',
  hourCycle:'h23', hour:'2-digit', minute:'2-digit', second:'2-digit'
});
export const stamp = ms => shanghai.format(ms).replace(' ', 'T') + '.' + String(ms % 1000).padStart(3, '0') + '+08:00';
export const day = ms => stamp(ms).slice(0, 10);
export function asMs(v, label) {
  let n = number(v);
  if (n >= 1e9 && n < 1e11) n *= 1000;
  if (Number.isNaN(n) && typeof v === 'string' && /^\d{4}-\d{2}-\d{2}[ T]\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)?$/.test(v)) {
    n = Date.parse(v.replace(' ', 'T') + (/(Z|[+-]\d\d:\d\d)$/.test(v) ? '' : '+08:00'));
  }
  check(Number.isSafeInteger(n) && n >= 1e12 && n < 1e13, label + ' 时间格式不明');
  return n;
}
export const secretKey = /password|pass_?word|passwd|pwd|phone|mobile|telephone|username|token|secret|cookie|authorization|session|credential|手机号|密码|口令|令牌/i;
export function cleanText(value) {
  return String(value)
    .replace(/\x1b\[[0-9;]*[a-z]/gi, '')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ')
    .replace(/\bBearer\s+\S+|eyJ[\w-]+\.[\w-]+\.[\w-]+/gi, '[已脱敏]')
    .replace(/(?<!\d)(?:\+?86[- ]?)?1[3-9]\d(?:[- ]?\d){8}(?!\d)/g, '[已脱敏]')
    .replace(/((?:\w*(?:password|passwd|pwd|token|secret|cookie|authorization|session|credential|username|mobile|phone)\w*|密码|手机号|令牌|口令)["']?\s*[:=：]\s*)[^\r\n]*/gi, '$1[已脱敏]');
}
export function redact(v) {
  if (typeof v === 'string') return cleanText(v);
  if (Number.isInteger(v) && /^(?:86)?1[3-9]\d{9}$/.test(String(v))) return '[已脱敏]';
  if (Array.isArray(v)) return v.map(redact);
  if (object(v)) return Object.fromEntries(Object.entries(v)
    .filter(([key]) => !secretKey.test(key)).map(([k,x]) => [k, redact(x)]));
  return v;
}
export function errorText(e) {
  return cleanText(e?.message ?? '未知错误').slice(0, 1000);
}
export const realClock = {
  now: () => Date.now(),
  sleep: ms => new Promise(resolve => setTimeout(resolve, ms))
};
