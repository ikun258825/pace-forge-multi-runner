import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import {execFileSync} from 'node:child_process';
import {check, object, parseJSON, redact, cleanText, errorText, id} from './util.mjs';

export const restart = '请手动退出旧控制台，再从 Windows 桌面用资源管理器双击原生 pace-forge-desktop.exe。';
function dailyQueryProblem(cause) {
  const text = typeof cause === 'string' ? cause : cause?.message;
  if (/业务响应不是合法\s*JSON|expected value at line 1 column 1/i.test(text ?? '')) {
    return '控制台收到的业务响应不是合法 JSON，无法核实今日次数和里程。请先检查原生控制台的记录列表。';
  }
  if (/未登录|登录失效|重新登录|会话过期|登录过期/.test(text ?? '')) return '控制台提示登录状态异常，请在原生控制台核对。';
  return '控制台未能获取今日记录。请在原生控制台核对，防止重复提交。';
}
export function inspectDesktop() {
  check(process.platform === 'win32', '真实控制台仅支持 Windows。');
  const ps = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  try {
    const script = fs.readFileSync(new URL('./desktop.ps1', import.meta.url), 'utf8');
    return parseJSON(execFileSync(ps, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script],
      {windowsHide:true, encoding:'utf8', timeout:20000, stdio:['ignore','pipe','pipe']}));
  } catch { throw new Error('无法查询 Windows 进程和监听端口，已停止。' + restart); }
}

export function localOrigin(input) {
  const match = /^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):([1-9]\d{0,4})\/?$/i.exec(input);
  check(match && +match[2] <= 65535, '仅接受 http://127.0.0.1:端口、http://localhost:端口 或 http://[::1]:端口。');
  return 'http://' + (match[1].toLowerCase() === 'localhost' ? '127.0.0.1' : match[1]) + ':' + match[2];
}
function originFor({host, port}) {
  return localOrigin('http://' + (host === '::1' ? '[::1]' : host) + ':' + port);
}
export function desktopCandidates(list, baseUrl) {
  const selected = baseUrl ? localOrigin(baseUrl) : null;
  check(list.length > 0,'未检测到原生桌面控制台。请从 Windows 桌面双击 pace-forge-desktop.exe。');
  const candidates = [];
  for (const app of list) {
    if (!app.explorer || !app.window || (app.version && !/^0\.2\.1(?:\.0)?$/.test(app.version))) continue;
    for (const endpoint of app.ports) {
      const url = originFor(endpoint);
      if (!selected || selected === url) candidates.push({url, pid:app.pid, birth:app.birth});
    }
  }
  const problems = list.map(app => 'PID ' + app.pid + ' ' +
    (app.reason === 'parent-exited' ? '父进程已退出，无法证明启动来源' :
     !app.explorer ? '来源或用户会话未通过检查' : !app.window ? '未检测到窗口' :
     '请检查版本和端口')).join('，');
  check(candidates.length, problems + '。' + restart);
  return candidates;
}
function exchange(origin, endpoint, body, timeout) {
  const method = body === undefined ? 'GET' : 'POST';
  const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
  const url = new URL(origin);
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname:url.hostname.replace(/^\[|\]$/g, ''), port:url.port || 80, path:endpoint,
      agent:false, method, headers:payload ? {'Content-Type':'application/json', 'Content-Length':payload.length} : {}
    }, res => {
      const buffers = [];
      let n = 0;
      res.on('data', chunk => {
        n += chunk.length;
        if (n > 32 * 1024 * 1024) req.destroy(new Error('响应体过大'));
        else buffers.push(chunk);
      });
      res.on('error', () => reject(new Error('响应读取中断')));
      res.on('end', () => resolve({status:res.statusCode, text:Buffer.concat(buffers).toString('utf8')}));
    });
    const timer = setTimeout(() => req.destroy(new Error('请求超时')), timeout);
    req.on('close', () => clearTimeout(timer));
    req.on('error', e => reject(new Error(e.code ? '网络异常 ' + e.code : e.message)));
    req.end(payload);
  });
}
export class LocalAPI {
  constructor(url, timeout = 60000) {
    this.url = localOrigin(url);
    this.timeout = timeout;
  }
  async request(endpoint, body) {
    const name = endpoint.split('?')[0];
    const gate = name === '/api/gates' && body !== undefined;
    const prefix = (body === undefined ? 'GET ' : 'POST ') + name;
    try {
      const {status,text} = await exchange(this.url, endpoint, body, this.timeout);
      let result;
      if (text.trim()) {
        try { result = parseJSON(text); }
        catch { throw new Error('HTTP ' + status + ' 非 JSON 响应'); }
      }
      if (!text.trim()) throw new Error('HTTP ' + status + ' 空响应');
      if (status < 200 || status >= 300 || result?.ok !== true || result.data == null) {
        const info = result?.error?.message ?? result?.error ?? result?.message;
        const detail = typeof info === 'string' ? cleanText(info).slice(0,360) : '业务失败或响应结构不符';
        const e = new Error('HTTP ' + status + ' ' + detail);
        if (name === '/api/run' || name === '/api/plan') e.payload = redact(result);
        throw e;
      }
      return result;
    } catch (cause) {
      const err = new Error(prefix + ' ' + errorText(cause) + (gate ? '。闸门保存失败，可能无写权限，已停止，禁止盲目重试。' + restart : ''));
      if (cause.payload) err.payload = cause.payload;
      throw err;
    }
  }
  async health() {
    const {data} = await this.request('/api/health');
    check(data.version === '0.2.1', '控制台版本不符，需要 0.2.1。');
  }
  async accounts() {
    const {data} = await this.request('/api/accounts');
    check(Array.isArray(data.accounts), '账号列表结构不符');
    const accounts = new Map();
    for (const a of data.accounts) {
      const key = id(a.id, '控制台账号 ID');
      check(!accounts.has(key), '控制台中出现重复账号');
      const flagged = [a.flagged, a.cheatFlag, a.isCheat, a.inCheatList, a.cheatFlagged, a.isFlagged]
        .some(x => x === true || x === 'true' || Number(x) > 0) || a.cheatStatus === 'flagged';
      accounts.set(key, {loggedIn:a.loggedIn === true, flagged,
        cooldown:a.cooldownLeftSec, last:a.lastSubmitMs});
    }
    const current = id(data.current, '原当前账号');
    check(accounts.has(current),'当前账号不在列表中，无法恢复现场');
    return {current, accounts};
  }
  async switchTo(uid) {
    const {data} = await this.request('/api/accounts/' + id(uid) + '/switch', {});
    check(String(data.current) === uid, '切换账号未得到正确确认。');
  }
  async gates() {
    const {data:g} = await this.request('/api/gates');
    check(typeof g.ignoreDailyLimit === 'boolean' && typeof g.ignoreCheatFlag === 'boolean', '闸门字段不完整');
    return {ignoreDailyLimit:g.ignoreDailyLimit,ignoreCheatFlag:g.ignoreCheatFlag};
  }
  setGate(value) { return this.request('/api/gates', {ignoreDailyLimit:false,ignoreCheatFlag:value}); }
  async summary(uid) {
    const {data} = await this.request('/api/accounts/' + id(uid) + '/summary');
    check(object(data), '账号汇总响应结构不符，缺少数据对象。');
    check(data.id == null || String(data.id) === String(uid),'账号汇总的 ID 与目标账号不一致，停止操作。');
    if(data.todayError) throw new Error('今日汇总查询失败。'+dailyQueryProblem(data.todayError));
    return data;
  }
  async records(page) { return (await this.request('/api/records?page=' + page + '&size=50&type=1')).data; }
  async record(rrid) { return (await this.request('/api/record/' + id(rrid))).data; }
  async recommend({distance,lat,lng}) {
    return (await this.request('/api/recommend?' + new URLSearchParams({sportType:1,distance,lat,lng}))).data;
  }
  plan(body) { return this.request('/api/plan',body); }
  run(body) { return this.request('/api/run',body); }
}

// The real CLI has no "skip process check" option. Tests inject an isolated HTTP adapter.
export async function connect(config, selected, inspect = inspectDesktop) {
  const candidates = desktopCandidates(inspect(), config.baseUrl);
  const matches = [], failures = [];
  for (const app of candidates) {
    try {
      const api = new LocalAPI(app.url, config.timeoutMs);
      await api.health();
      const accountBook = await api.accounts();
      check(selected.every(a => accountBook.accounts.has(a.id)), '控制台缺少指定账号。');
      const assertOwner = () => {
        const ok = desktopCandidates(inspect(), app.url).some(p => p.pid === app.pid && p.birth === app.birth);
        check(ok, '控制台已被重启或端口发生变化。' + restart);
      };
      matches.push({api, assertOwner});
    } catch (e) { failures.push(errorText(e)); }
  }
  check(matches.length > 0, '没有通过核验的控制台。' + failures.join(' / '));
  check(matches.length === 1,'发现多个匹配的控制台，请用 --base-url 指定一个端口。');
  return matches[0];
}
