import {asMs, day, check, number, count, positive, id, object, cleanText} from './util.mjs';

function rowOf(raw) {
  const start = asMs(raw.startTime ?? raw.start_time ?? raw.startAtMs, '记录开始');
  const endRaw = raw.stopTime ?? raw.stop_time ?? raw.endTime;
  const stop = endRaw == null ? null : asMs(endRaw,'记录结束');
  check(stop == null || stop > start,'记录结束时间不合理');
  const meters = number(raw.totalDis ?? raw.totalDistance ?? raw.validDis ?? raw.validDistance);
  return {rrid:id(raw.rrid ?? raw.recordId ?? raw.id), start, stop, meters,raw};
}
export async function listRecords(api, forDay) {
  const rows = [], seen = new Set();
  for (let page = 1; page <= 100; ++page) {
    const data = await api.records(page);
    const list = Array.isArray(data) ? data : data?.records ?? data?.list;
    check(Array.isArray(list),'记录列表结构异常');
    if (data.page != null) check(+data.page === page,'记录分页编号不一致');
    const startIndex = rows.length;
    for (const raw of list) {
      const r = rowOf(raw);
      check(!seen.has(r.rrid),'分页内容重复，无法可靠计算今日次数');
      seen.add(r.rrid);
      rows.push(r);
    }
    const more = number(data.total) > rows.length;
    if (!list.length && more) throw new Error('记录列表分页不完整');
    if (list.length < 50 && !more) {
      return rows.sort((a,b)=>b.start-a.start);
    }
    // If page is full, verify ordering before relying on an older complete page.
    if (list.length && rows.slice(startIndex).every(r => day(r.start)<forDay)
        && rows.every((r,i)=>i === 0 || rows[i-1].start >= r.start)) return rows;
  }
  throw new Error('无法确认记录分页完整性');
}
export function totals(rows, info, date, target) {
  const today = rows.filter(r=>day(r.start) === date);
  const reported = info.todayCount == null ? null : number(info.todayCount);
  check(reported === null || count(reported),'todayCount 字段异常');
  const n = Math.max(today.length,reported ?? 0);
  if (n >= target) return {n, today, done:true};
  check(reported === null || reported === today.length,'记录条数与汇总不一致，无法可靠去重');
  const summaryM = info.todayKm == null ? null : number(info.todayKm)*1000;
  check(summaryM == null || (Number.isFinite(summaryM) && summaryM >= 0), 'todayKm 非法');
  check(n > 0 || !summaryM,'已有里程但未查到记录，停止核对');
  check(today.every(r=>positive(r.meters)), '记录缺少可靠距离');
  const actualM = today.reduce((s,r)=>s+r.meters,0);
  return {n,today,done:false,usedM:Math.max(actualM,Math.round((summaryM ?? 0)*1000)/1000)};
}
export function cooldown(account, history, now, bufferMs) {
  const sec = account.cooldown == null ? null : number(account.cooldown);
  check(sec === null || (Number.isFinite(sec) && sec >= 0 && sec <= 86400), '冷却秒数不合理');
  const last = account.last == null ? null : (number(account.last) === 0 ? 0 : asMs(account.last,'lastSubmitMs'));
  const ledger = history.at(-1)?.finishedAt ?? history.at(-1)?.sent ?? 0;
  check(sec !== null || last !== null, '缺少 cooldownLeftSec 和 lastSubmitMs，停止提交');
  check(!last || last <= now + 60000, '上次提交时间在未来，请核对电脑时钟');
  const until = Math.max(last ?? 0, ledger) + 600000 + bufferMs;
  return Math.max(until,sec ? now + Math.ceil(sec*1000) + bufferMs : 0);
}
export function schedule(rows, history, now, durationMs, bufferMs, account) {
  let until = cooldown(account,history,now,bufferMs);
  const latest = rows[0];
  if (latest) check(latest.start <= now,'记录开始时间在未来，停止提交');
  const prior = rows.filter(r=>day(r.start) === day(now));
  const maxEnd = Math.max(0,...rows.map(r=>r.stop || 0), history.at(-1)?.stop ?? 0);
  const recent = latest && latest.start >= now-durationMs-120000-7200000;
  if (recent || prior.length) {
    check(prior.every(r=>r.stop) && latest?.stop,'上一条缺少结束时间，无法排除重叠');
    check(maxEnd <= now,'上一条记录尚未结束');
  }
  let startAtMs;
  if (prior.length || maxEnd > now-durationMs-120000) {
    startAtMs = maxEnd + 120000;
    check(day(startAtMs) === day(now), '下一条记录会跨日，停止本轮');
    until = Math.max(until,startAtMs + durationMs + 60000);
  } else if (day(now-durationMs) !== day(now)) {
    until = Math.max(until,Date.parse(day(now) + 'T00:00:00+08:00')+durationMs+60000);
  }
  return {until,startAtMs};
}

export function quota(account, rec, usedM) {
  if (account.kind === 'outdoor') return {capM:Math.min(5000,account.fallbackCapM),source:'户外任务上限',usedM};
  const raw = rec?.policy?.dailyCapM;
  const live = number(raw);
  check(raw != null && Number.isFinite(live) && live >= 0, 'dailyCapM 缺失或格式异常，请核实接口');
  const fallback = live === 0;
  const capM = fallback ? account.fallbackCapM : live;
  const source = fallback ? account.capSource : '实时 /api/recommend';
  return {capM,usedM,source,reportedCapM:live,policyNote:cleanText(rec.policyNote ?? ''),fallback};
}
export function planProblems(d, remainingM, outdoor) {
  check(object(d),'plan 数据结构异常');
  const reasons = [];
  if (d.blocked !== false) reasons.push('blocked 未通过');
  if (d.issueSummary !== '全部通过') reasons.push('预检未全部通过');
  if (!count(d.checkpointTotal) || !d.checkpointTotal || d.checkpointPassed !== d.checkpointTotal) reasons.push('检查点不足');
  if (!positive(d.actualLength) || d.actualLength > remainingM) reasons.push('距离异常或超过剩余额度');
  if (outdoor && d.actualLength < 1500) reasons.push('户外不足 1500 米');
  const issues = [d.issues,d.logs].flat().filter(x=>x!=null);
  if (issues.some(x=>/⚠|警告|致命|\bwarn(?:ing)?\b|\bfatal\b|TRACK_SELF_CROSSING|PACE_OUT_BODY/i.test(JSON.stringify(x)))) reasons.push('明细包含警告或致命问题');
  return reasons;
}
export function hasServerBlock(d) {
  return d?.flagged === true || d?.cheatFlag === true || d?.gateBlocked === true ||
    (d?.isCheat != null && number(d.isCheat) !== 0) ||
    /(?:违规名单|违规闸门|黑名单|cheat.flag|cheat.gate).{0,24}(?:拦截|拒绝|阻止|禁止|blocked)|已被标记|命中违规名单/i.test(
      JSON.stringify([d?.issueSummary,d?.reason,d?.logs,d?.error]));
}
export function verifyRecord(detail, row, rrid, uid) {
  check(object(detail) && row?.rrid === rrid, '最新列表中没有对应的记录编号');
  const got = detail.rrid ?? detail.recordId ?? detail.id;
  if (got != null) check(id(got) === rrid,'详情记录编号不符');
  if (detail.accountId != null) check(String(detail.accountId) === uid,'记录账号不符');
  for (const [k,expected] of Object.entries({status:0,isCheat:0,stepFreqStatus:0,complete:true})) {
    check(detail[k] === expected && (row.raw[k] === undefined || row.raw[k] === expected),
      '服务端核验失败：' + k + ' 异常或缺失，立即停止');
  }
  const validDis = number(detail.validDis ?? detail.validDistance);
  check(Number.isFinite(validDis) && validDis >= 0,'记录缺少有效的 validDis');
  const startRaw = detail.startTime ?? detail.start_time ?? detail.startAtMs;
  if (startRaw != null) check(Math.abs(asMs(startRaw,'详情起点') - row.start) < 1000,'详情与记录起点不一致');
  const stopRaw = detail.stopTime ?? detail.stop_time ?? detail.endTime;
  const stop = stopRaw == null ? row.stop : asMs(stopRaw,'详情结束');
  check(stop && stop > row.start && (!row.stop || Math.abs(row.stop-stop) < 1000),'详情缺少结束时间或时间不一致');
  return {status:0,isCheat:0,stepFreqStatus:0,complete:true,validDis,start:row.start,stop};
}
