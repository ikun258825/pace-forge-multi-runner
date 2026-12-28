import path from 'node:path';
import fs from 'node:fs';
import {check, read, id, object, positive, count, secretKey} from './util.mjs';
import {localOrigin} from './http.mjs';

export function loadConfig(file, override = {}) {
  const input = read(file);
  check(object(input) && Array.isArray(input.accounts) && input.accounts.length, '配置必须提供 accounts 数组');
  const cfg = {planAttempts:20, timeoutMs:60000, bufferMs:5000, strictNoWarnings:false, ...input};
  for (const key of Object.keys(input)) {
    check(['accounts','baseUrl','planAttempts','timeoutMs','bufferMs','strictNoWarnings'].includes(key), '存在不支持的全局配置字段');
  }
  check(count(cfg.planAttempts) && cfg.planAttempts >= 1 && cfg.planAttempts <= 30,'planAttempts 范围为 1 到 30');
  check(count(cfg.timeoutMs) && cfg.timeoutMs >= 1000 && cfg.timeoutMs <= 300000,'timeoutMs 范围为 1000 到 300000');
  check(count(cfg.bufferMs) && cfg.bufferMs >= 1000 && cfg.bufferMs <= 600000,'bufferMs 范围为 1000 到 600000');
  check(typeof cfg.strictNoWarnings === 'boolean', 'strictNoWarnings 必须是布尔值');
  cfg.baseUrl = override.baseUrl ?? process.env.PACE_FORGE_BASE_URL ?? input.baseUrl ?? '';
  if (cfg.baseUrl !== '') cfg.baseUrl = localOrigin(cfg.baseUrl);
  const names = new Set(), ids = new Set();
  cfg.accounts = input.accounts.map(a => {
    check(object(a) && !Object.keys(a).some(k => secretKey.test(k)), '账号配置格式有误或包含凭据字段');
    const uid = id(a.id, '账号 ID');
    check(typeof a.name === 'string' && /^[\p{L}\p{N}_ -]{1,60}$/u.test(a.name) && a.name.trim() &&
      !names.has(a.name) && !ids.has(uid), '账号名称或 ID 无效、重复');
    names.add(a.name);
    ids.add(uid);
    check(['stadium','outdoor'].includes(a.kind), a.name + ' 缺少合法 kind');
    check(typeof a.progressFile === 'string' && /^progress\.json$/i.test(path.basename(a.progressFile)) &&
      !/^(?:\\\\|\/\/)/.test(a.progressFile), a.name + ' 必须指定本机 progress.json');
    check(typeof a.enabled === 'boolean' && typeof a.allowIgnoreCheatFlag === 'boolean' &&
      typeof (a.knownFlagged ?? false) === 'boolean', a.name + ' 开关必须用 true 或 false');
    check(count(a.runsPerDay) && a.runsPerDay > 0 && a.runsPerDay <= (a.kind === 'outdoor' ? 3 : 50), a.name + ' 每日次数不合法');
    check(count(a.fallbackCapM) && a.fallbackCapM > 0 && typeof a.capSource === 'string' && a.capSource.trim(), a.name + ' 请设置有效回退上限及来源');
    if (a.goalKm != null) check(positive(a.goalKm), 'goalKm 必须是正数');
    return {...a, id:uid, progressFile:path.resolve(path.dirname(file),a.progressFile)};
  });
  return cfg;
}

export function selectAccounts(cfg, args) {
  let selected = cfg.accounts.filter(a => a.enabled);
  if (args.account != null) {
    const found = cfg.accounts.filter(a => a.id === args.account || a.name === args.account);
    check(found.length === 1, '账号不存在或不唯一');
    check(found[0].enabled, '该账号已停用，不能用命令行覆盖 enabled。');
    selected = found;
  }
  check(selected.length, '没有启用的账号。');
  return selected.map(a => {
    const runs = args.runs ?? a.runsPerDay;
    check(count(runs) && runs >= 1 && runs <= (a.kind === 'outdoor' ? 3 : 50), '每日目标次数超出范围');
    return {...a, runsPerDay:runs, authorized:a.allowIgnoreCheatFlag === true || args.allowIgnore === true};
  });
}

function checkedFile(file) {
  const st = fs.lstatSync(file);
  check(st.isFile() && !st.isSymbolicLink() && st.size < 32 * 1024 * 1024, '路线文件须是本机常规文件');
  check(!/^session\.json$/i.test(path.basename(fs.realpathSync(file))), '拒绝访问会话文件');
  return read(file);
}
function verifyAccount(a, doc, required = false) {
  const ids = [doc?.accountId,doc?.account].filter(x=>x!=null);
  check((ids.length || !required) && ids.every(x=>String(x) === a.id), a.name + ' 的进度或路线文件账号不匹配');
}
function point(pt) {
  return Array.isArray(pt) && pt.length === 2 && pt.every(Number.isFinite) &&
    Math.abs(pt[0]) <= 90 && Math.abs(pt[1]) <= 180;
}
function body(a, plan, outdoor) {
  const anchor = outdoor ? plan.anchor : [plan.start?.lat, plan.start?.lng];
  check(!(a.enabled && plan.exampleOnly === true), a.name + ' 的示例计划只可用于本地检查，请改用本人的进度文件');
  const lane = outdoor ? 1 : plan.lane;
  check(point(anchor) && positive(plan.targetKm) && positive(plan.targetMin) && plan.targetMin <= 120 &&
    Number.isInteger(lane) && lane >= 1 && lane <= 8, a.name + ' 路线字段缺失或无效');
  check((plan.start?.coord ?? plan.coord ?? 'gcj02') === 'gcj02', '坐标系与需求不一致');
  if (outdoor) {
    check(Array.isArray(plan.customPath) && plan.customPath.length >= 2 && plan.customPath.every(point), '户外路径无效');
  } else {
    check((plan.mode ?? 'stadium_spatial') === 'stadium_spatial', 'cleanPlan 模式不符');
  }
  return {distance:plan.targetKm,duration:plan.targetMin,runMode:outdoor?2:1,sportType:outdoor?6:1,
    mode:outdoor?'free':'stadium_spatial',lane,preferRoads:true,lat:anchor[0],lng:anchor[1],
    coord:'gcj02', ...(outdoor?{customPath:plan.customPath}:{}),expectUid:a.id};
}
function routeName(x) {
  const value = object(x) ? x.id ?? x.route : x;
  const match = /^(?:routes[\\/])?(run-\d{2,})(?:\.json)?$/.exec(String(value));
  check(match,'户外路线标识不符合 run-XX 格式');
  return match[1];
}
export function routesFor(a, used = []) {
  const p = checkedFile(a.progressFile);
  verifyAccount(a,p,true);
  if (a.kind !== 'outdoor') {
    check(object(p.cleanPlan), a.name + ' 没有 cleanPlan，拒绝使用旧路线');
    return {routes:[{name:'cleanPlan',body:body(a,p.cleanPlan,false)}],notes:[]};
  }
  const dir = path.dirname(a.progressFile);
  const manifest = checkedFile(path.join(dir,'routes-manifest.json'));
  verifyAccount(a,manifest);
  check(Array.isArray(p.completed) && count(manifest.completedAdditionalCount) && count(manifest.remainingAdditionalCount),
    '户外进度或清单字段不完整');
  const completed = new Map();
  for (const row of p.completed) {
    const key = routeName(row.route);
    check(!completed.has(key), '户外进度中有重复路线');
    completed.set(key,id(row.rrid));
  }
  check(completed.size === manifest.completedAdditionalCount, '进度与清单已完成数量不一致，暂停户外任务');
  const entries = fs.readdirSync(path.join(dir,'routes')).filter(f=>/^run-\d{2,}\.json$/.test(f)).sort();
  const remaining = manifest.remainingAdditionalCount;
  check((remaining === 0) === (manifest.nextRoute === null), 'nextRoute 与剩余数量不一致');
  const next = remaining ? routeName(manifest.nextRoute) : null;
  const catalog = Array.isArray(manifest.routes) ? new Set(manifest.routes.map(routeName)) : null;
  const candidates = [], notes = [];
  for (const file of entries) {
    const key = routeName(file);
    const detail = checkedFile(path.join(dir,'routes',file));
    verifyAccount(a,detail);
    if (detail.id != null) check(routeName(detail.id) === key, '户外路线文件名与 id 不符');
    if (completed.has(key)) {
      if (!detail.usedOn || !detail.rrid || String(detail.rrid) !== completed.get(key)) {
        notes.push(key + ' 使用标记不完整或不一致，按已使用处理');
      }
      continue;
    }
    if (detail.usedOn || detail.rrid || !remaining || (catalog && !catalog.has(key))) continue;
    candidates.push({name:key,body:body(a,detail,true)});
  }
  if (!remaining) return {routes:[],notes};
  check(candidates.length === remaining && candidates.some(r => r.name === next),
    '清单与可选路线不一致，拒绝猜测未使用路线');
  const sorted = candidates.sort((l,r) => l.name === next ? -1 : r.name === next ? 1 :
    l.name.localeCompare(r.name,'en',{numeric:true}));
  return {routes:sorted.filter(r => !used.includes(r.name)), notes};
}
