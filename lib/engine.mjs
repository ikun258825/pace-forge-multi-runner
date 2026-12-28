import {check, day, stamp, id, number, asMs, cleanText, errorText, redact, realClock} from './util.mjs';
import {routesFor, selectAccounts} from './routes.mjs';
import {connect} from './http.mjs';
import {prepareEntry, reportFailure, summarizeLogs} from './store.mjs';
import {listRecords, totals, schedule, quota, planProblems, hasServerBlock, verifyRecord} from './records.mjs';

function finish(entry, outcome, message) {
  entry.outcome = outcome;
  entry.message = message;
}
function captureLogs(ctx, entry, result) {
  summarizeLogs(entry,result);
  for(const s of entry.logs) ctx.print('  run.logs ' + cleanText(s));
}
function verifyTime(ctx) {
  check(!ctx.cancelled(), '收到停止请求，已停止后续任务');
  check(day(ctx.clock.now()) === ctx.date,'上海日期已改变，停止旧任务，请重新运行');
}
async function current(ctx, a) {
  const book = await ctx.api.accounts();
  check(book.current === a.id, '当前账号被外部切换，停止本轮');
  const logged = book.accounts.get(a.id);
  check(logged?.loggedIn, a.name + ' 未登录');
  return logged;
}
async function waitUntil(ctx, when) {
  check(day(when) === ctx.date,'下一次可提交时间已跨日，停止本轮');
  const deadline = when;
  ctx.print('  等待至 ' + stamp(deadline) + '，等待期间不操作控制台');
  while (ctx.clock.now() < deadline) {
    verifyTime(ctx);
    await ctx.clock.sleep(Math.max(0,Math.min(1000, deadline - ctx.clock.now())));
  }
  verifyTime(ctx);
  ctx.assertOwner();
}
async function checkGate(ctx, expected) {
  const g = await ctx.api.gates();
  check(!g.ignoreDailyLimit && g.ignoreCheatFlag === expected,'闸门与预期不一致，停止提交，请检查控制台。');
}

// Only the account being processed may use its grant. Never carry it into another account or a sleep.
async function temporaryGate(ctx, a, submit) {
  const {api, store, initial} = ctx;
  await checkGate(ctx,initial.ignoreCheatFlag);
  check(!initial.ignoreCheatFlag || a.authorized,'控制台已忽略违规名单，本账号没有授权，停止。');
  if (!a.authorized || initial.ignoreCheatFlag) return submit();
  store.markGate(a.id,initial);
  let problem;
  try {
    await api.setGate(true);
    await checkGate(ctx,true);
    await submit();
  } catch (e) { problem = e; }
  finally {
    // An empty POST response might still mean that the setting changed. Read back first.
    try {
      ctx.assertOwner();
      const actual = await api.gates();
      check(!actual.ignoreDailyLimit,'每日上限开关被其他操作者更改');
      if (actual.ignoreCheatFlag) await api.setGate(false);
      await checkGate(ctx,false);
      store.clearGate();
    } catch (e) {
      throw new Error([problem && errorText(problem),'闸门恢复未确认！请在桌面控制台手动恢复违规名单检查。',errorText(e)].filter(Boolean).join(' '));
    }
  }
  if (problem) throw problem;
}

function beginPending(ctx, state, entry, rows) {
  const sent = ctx.clock.now();
  state.pending = {sent, date:ctx.date, route:entry.route, capM:entry.quota.capM,plannedMeters:entry.plan.actualLength,
    durationMs:Math.round(entry.request.duration*60000), startAtMs:entry.request.startAtMs ?? null,
    priorIds:rows.filter(r=>day(r.start)===ctx.date).map(r=>r.rrid)};
  ctx.store.save(state);
  entry.sentAt = stamp(sent);
}
async function verify(ctx,a,state,entry,rows,rrid,recovered) {
  const row = rows.find(r=>r.rrid === rrid);
  check(row && day(row.start) === state.pending.date && !state.pending.priorIds.includes(rrid),
    '新记录编号未出现在对应日期的新增记录中，保持待核对');
  entry.rrid = rrid;
  entry.record = redact(await ctx.api.record(rrid));
  await current(ctx,a);
  entry.verification = verifyRecord(entry.record,row,rrid,a.id);
  const v = entry.verification, pending = state.pending;
  if (pending.startAtMs != null) check(Math.abs(v.start-pending.startAtMs) < 1000,'实际开始时刻与预定不符，停止后续提交');
  check(v.stop <= ctx.clock.now() + 1000,'核验发现结束时间在未来');
  const previous = rows.filter(r=>r.rrid!==rrid && day(r.start) === pending.date);
  check(!previous.some(r=>!r.stop || (r.stop>v.start && r.start<v.stop)), '核验发现时间重叠或缺失，停止后续提交');
  if (a.kind === 'outdoor') check(row.meters >= 1500,'实际户外记录不足 1500 米');
  const cap = pending.capM;
  check(Number.isFinite(row.meters) && previous.every(r=>Number.isFinite(r.meters)), '无法核对实际里程');
  check(previous.reduce((sum,r)=>sum+r.meters,row.meters) <= cap,'实际记录合计超过上限，停止后续提交');
  entry.verifiedHistory = {rrid,route:pending.route,sent:pending.sent,finishedAt:pending.finishedAt,stop:v.stop,start:v.start,date:pending.date};
  const note = recovered ? '，原运行告警请查对应回执' : entry.runWarnings.length ?
    '，识别到运行告警 ' + entry.runWarnings.length + ' 条' : '，实际运行告警以完整日志为准';
  finish(entry,recovered?'recovered':'verified',(recovered?'已核对此前提交':'已核验入账') +
    '，rrid=' + rrid + '，有效 ' + v.validDis + ' 米' + note);
}
async function reconcile(ctx,a,state,entry) {
  const p = state.pending;
  entry.route = p.route;
  entry.originalSubmitTime = stamp(p.sent);
  const rows = await listRecords(ctx.api,p.date);
  const acct = await current(ctx,a);
  const fresh = rows.filter(r=>day(r.start)===p.date && !p.priorIds.includes(r.rrid));
  const expectedEnd = p.startAtMs == null ? p.sent : p.startAtMs+p.durationMs;
  const latest = number(acct.last) > 0 ? asMs(acct.last,'lastSubmitMs') : 0;
  const matching = fresh.filter(r=>r.stop && Math.abs((r.stop-r.start)-p.durationMs)<=2000 &&
    (p.startAtMs != null ? Math.abs(r.start-p.startAtMs) < 1000 :
     r.stop >= expectedEnd-2000 && r.stop <= (p.finishedAt ?? p.sent)+2000));
  entry.candidates = fresh.map(r=>({rrid:r.rrid,start:r.start,stop:r.stop,meters:r.meters}));
  const explicit = ctx.args.resolve;
  if (explicit) check(!p.rrid || p.rrid === explicit,'指定编号与已知提交编号冲突');
  let selected = p.rrid ?? explicit;
  if (!selected && matching.length === 1 && fresh.length === 1 && p.finishedAt &&
      latest >= p.sent-1000 && latest <= p.finishedAt+1000 && matching[0].meters === p.plannedMeters) {
    selected = matching[0].rrid;
  }
  if (!selected || !fresh.some(r=>r.rrid === selected) ||
      (explicit && !p.rrid && !matching.some(r=>r.rrid === explicit))) {
    finish(entry,'paused','此前提交结果不明，尚不能从编号和时间唯一确认。仅暂停本账号，绝不自动补发。');
    return;
  }
  await verify(ctx,a,state,entry,rows,selected,true);
}

async function submitOnce(ctx,a,state,entry,rows) {
  const {api,clock,store} = ctx;
  await checkGate(ctx, a.authorized);
  const account = await current(ctx,a);
  check(a.authorized || !(account.flagged || a.knownFlagged), '账号被标记且未获授权');
  const scheduleNow = schedule(rows,state.history,clock.now(),Math.round(entry.request.duration*60000),ctx.cfg.bufferMs,account);
  check(scheduleNow.until <= clock.now() && scheduleNow.startAtMs === entry.request.startAtMs,'提交前冷却或时间条件已变化，停止');
  verifyTime(ctx);
  beginPending(ctx,state,entry,rows);
  try {
    const response = await api.run(entry.request);
    entry.run = redact(response);
    captureLogs(ctx,entry,entry.run);
    const result = response.data;
    if (result.recordId != null && String(result.recordId) !== '0') {
      state.pending.rrid = entry.rrid = id(result.recordId);
    }
    check(result.submitted === true && entry.rrid, '提交未确认或缺少记录编号，暂停本账号核对');
    check(!hasServerBlock(result), '实际运行返回服务端拦截，立即停止');
    for (const key of ['status','isCheat','stepFreqStatus']) {
      check(result[key] == null || result[key] === 0,'实际运行返回 ' + key + ' 异常，立即停止');
    }
  } catch (e) {
    if (e.payload) {
      entry.run = e.payload;
      captureLogs(ctx,entry,e.payload);
    }
    throw e;
  } finally {
    state.pending.finishedAt = clock.now();
    store.save(state);
  }
  await current(ctx,a);
  const updated = await listRecords(api,ctx.date);
  await verify(ctx,a,state,entry,updated,entry.rrid,false);
}
async function attemptPlan(ctx,entry,a) {
  const remaining = entry.quota.capM - entry.quota.usedM;
  for (let i=1;i<=ctx.cfg.planAttempts;i++) {
    verifyTime(ctx);
    await current(ctx,a);
    let response;
    try { response = await ctx.api.plan(entry.request); }
    catch (e) { if(e.payload) entry.planAttempts.push({response:e.payload}); throw e; }
    const d = response.data;
    const problems = planProblems(d,remaining,a.kind === 'outdoor');
    entry.planAttempts.push({attempt:i,problems,response:redact(response)});
    entry.plan = {actualLength:d.actualLength,duration:d.duration,steps:d.steps,avgCadence:d.avgCadence,
      blocked:d.blocked,issueSummary:d.issueSummary,checkpointPassed:d.checkpointPassed,checkpointTotal:d.checkpointTotal};
    check(!hasServerBlock(d), '预检返回服务端拦截，禁止重试');
    if (!problems.length) return true;
    ctx.print('  第 ' + i + ' 次预检未通过，' + problems.join('，'));
  }
  finish(entry,'rejected','预检重试已用完，未提交');
  return false;
}
function watermark(rows,date) {
  return JSON.stringify(rows.filter(r=>day(r.start)===date).map(r=>[r.rrid,r.start,r.stop,r.meters]));
}
// A decision is scoped to this plan and this account. It is never saved to config.
async function reviewWarnings(ctx,a,entry) {
  if(!ctx.confirm) return a;
  if(entry.planAttempts.length>1) {
    const rejected = entry.planAttempts.slice(0,-1);
    const issues = [...new Set(rejected.flatMap(x=>x.problems))].join('、');
    entry.warnings.push('之前有 '+rejected.length+' 次预检未通过（'+issues+'）。本次新计划已通过。');
  }
  if (ctx.previousWarning) entry.warnings.push(ctx.previousWarning);
  if (a.authorized) entry.warnings.push('该账号的配置已允许临时忽略历史违规名单，本次运行后将恢复原设置。');
  if (!entry.warnings.length) return a;
  const requireGrant = !!(a.knownFlagged && !a.authorized);
  const request = {name:a.name,route:entry.route,meters:entry.plan.actualLength,minutes:entry.request.duration,
    used:entry.quota.usedM,cap:entry.quota.capM,requireGrant,
    warnings:entry.warnings.map(v=>cleanText(v).slice(0,500))};
  const decision=await ctx.confirm(request);
  const accept=decision==='submit' && !requireGrant || decision==='submit-with-grant' && requireGrant;
  entry.decision={choice:accept?'submit':decision==='skip'?'skip':'stop',at:stamp(ctx.clock.now()),
    temporaryPermission:accept && requireGrant};
  if(!accept){
    ctx.userStop=decision!=='skip';
    finish(entry,'declined',ctx.userStop?'已取消本轮，本条未提交。':'已选择不提交，跳过该账号。');
    return null;
  }
  verifyTime(ctx);
  return requireGrant ? {...a,authorized:true} : a;
}

async function confirmFreshData(ctx,a,entry,rows,info) {
  verifyTime(ctx);
  ctx.assertOwner();
  await current(ctx,a);
  const updated=await listRecords(ctx.api,ctx.date);
  check(watermark(updated,ctx.date)===watermark(rows,ctx.date),'预检期间记录已变化，停止以避免重复');
  if(entry.decision?.choice==='submit'){
    const summary=await ctx.api.summary(a.id);
    const totalsNow=totals(updated,summary,ctx.date,a.runsPerDay);
    check(!totalsNow.done && totalsNow.n===info.n && totalsNow.usedM===info.usedM,
      '等待确认期间，次数或里程已改变。本条未提交。');
    if(a.goalKm!=null) check(number(summary.semester?.validDis)<a.goalKm*1000,'学期目标状态已变化，未提交');
    if(a.kind==='stadium'){
      await current(ctx,a);
      const cap=quota(a,await ctx.api.recommend(entry.request),totalsNow.usedM);
      check(cap.capM===entry.quota.capM && cap.fallback===entry.quota.fallback &&
        cap.capM-cap.usedM>=entry.plan.actualLength,'等待确认期间，当日额度或来源已改变。本条未提交。');
    }
  }
  const beforeSend=await current(ctx,a);
  check(!beforeSend.flagged || a.authorized,'当前账号出现违规标记，已停止。');
  verifyTime(ctx);
  return updated;
}
async function processStep(ctx,a,state,entry) {
  const {api,args,clock,cfg,date} = ctx;
  verifyTime(ctx);
  await current(ctx,a);
  if (state.pending) {
    if (args.planOnly) return finish(entry,'paused','有待核对的提交，仅预检模式不更新台账');
    return reconcile(ctx,a,state,entry);
  }
  if (args.resolve) return finish(entry,'skipped','没有待核对的记录');
  let attempts = 0;
  while(true) {
    verifyTime(ctx);
    const before = await current(ctx,a);
    if (before.flagged && !args.planOnly && !a.authorized) throw new Error('账号出现违规标记且未明确授权，立即停止。');
    entry.stage='今日汇总';
    const summary = await api.summary(a.id);
    entry.stage='记录列表';
    const rows = await listRecords(api,date);
    const acc = await current(ctx,a);
    const info = totals(rows,summary,date,a.runsPerDay);
    entry.accountSnapshot = {todayCount:info.n,todayKm:summary.todayKm,semesterValidDis:summary.semester?.validDis,
      cooldownLeftSec:acc.cooldown,lastSubmitMs:acc.last,countSource:summary.todayCount == null?'records':'summary + records'};
    check(state.history.filter(x=>x.date===date).every(x=>info.today.some(r=>r.rrid === x.rrid)),
      '已核验过的当天记录未出现在列表，停止以避免重复');
    if (info.done) return finish(entry,'skipped','今天已达目标次数 ' + info.n + '/' + a.runsPerDay);
    if (acc.cooldown == null) entry.warnings.push('缺少 cooldownLeftSec，使用 lastSubmitMs 核算静默期');
    if (summary.todayCount == null) entry.warnings.push('缺少 todayCount，使用上海日期筛选记录计算次数');
    if (a.goalKm != null) {
      const done = number(summary.semester?.validDis);
      check(Number.isFinite(done) && done >= 0,'已设置学期目标但无法读取学期里程');
      if (done >= a.goalKm*1000) return finish(entry,'skipped','已达到学期目标');
    }
    entry.stage='路线与额度';
    const pool = routesFor(a,state.history.map(h=>h.route));
    entry.warnings = [...new Set([...entry.warnings,...pool.notes])];
    const route = pool.routes[0];
    if (!route) return finish(entry,'skipped','没有尚未使用的路线');
    entry.route = route.name;
    const marked = acc.flagged || a.knownFlagged;
    if (marked && !a.authorized && !args.planOnly && (acc.flagged || !ctx.confirm)) throw new Error('账号有违规标记且未明确授权，立即停止。');
    if (marked && !entry.warnings.includes('账号存在历史或当前违规标记')) entry.warnings.push('账号存在历史或当前违规标记');
    if (!args.planOnly && ctx.initial.ignoreCheatFlag && !a.authorized) throw new Error('控制台已开启忽略违规名单，本账号没有授权，停止。');
    if (a.kind === 'outdoor' && Math.min(5000,a.fallbackCapM)-info.usedM < 1500) {
      entry.quota = quota(a,null,info.usedM);
      return finish(entry,'skipped','今天的剩余额度不足 1500 米');
    }
    const timing = schedule(rows,state.history,clock.now(),Math.round(route.body.duration*60000),cfg.bufferMs,acc);
    if (!args.planOnly && timing.until > clock.now()) {
      check(++attempts <= 10,'冷却状态持续变化，已停止');
      await waitUntil(ctx,timing.until);
      await current(ctx,a);
      continue;
    }
    entry.request = {...route.body,...(timing.startAtMs != null ? {startAtMs:timing.startAtMs} : {})};
    entry.earliest = stamp(Math.max(timing.until,clock.now()));
    await current(ctx,a);
    const rec = a.kind === 'stadium' ? await api.recommend(entry.request) : null;
    entry.quota = quota(a,rec,info.usedM);
    if (entry.quota.fallback) entry.warnings.push('dailyCapM=0，采用 ' + entry.quota.source + ' ' + entry.quota.capM + ' 米。' + entry.quota.policyNote);
    const left = entry.quota.capM-info.usedM;
    if (left <= 0 || (a.kind === 'outdoor' && left < 1500)) return finish(entry,'skipped','今天的剩余额度不足');
    entry.stage='路线预检';
    if (!await attemptPlan(ctx,entry,a)) return;
    await current(ctx,a);
    if (args.planOnly) return finish(entry,'planned','预检通过，未提交。实际运行仍可能出现告警。');
    verifyTime(ctx);
    entry.stage='确认提醒';
    const permitted=await reviewWarnings(ctx,a,entry);
    if(!permitted) return;
    entry.stage='提交前复核';
    const refreshed=await confirmFreshData(ctx,a,entry,rows,info);
    ctx.store.checkOutput(date);
    entry.stage='提交与核验';
    await temporaryGate(ctx,permitted,()=>submitOnce(ctx,permitted,state,entry,refreshed));
    ctx.previousWarning=entry.runWarnings.length ?
      '上一条（'+a.name+'）已提交，运行时出现 '+entry.runWarnings.length+' 条告警，不能撤回。请决定是否提交本条。' : null;
    return;
  }
}

async function processAccount(ctx,a) {
  const {api,store,clock} = ctx;
  const state = store.get(a.id);
  let initialized = false;
  for (let step=0;step<a.runsPerDay+2;step++) {
    const entry = prepareEntry(a,clock);
    let error;
    try {
      verifyTime(ctx);
      if (!initialized) {
        const book = await api.accounts();
        if (!book.accounts.get(a.id)?.loggedIn && state.pending && !ctx.args.resolve) {
          finish(entry,'paused','账号未登录，待确认记录继续保留，暂停本账号');
        } else if (!book.accounts.get(a.id)?.loggedIn) {
          throw new Error(a.name+' 未登录');
        } else if (book.current!==a.id) {
          ctx.assertOwner();
          ctx.changedAccount = true;
          await api.switchTo(a.id);
        }
        initialized = true;
      }
      if (entry.outcome !== 'paused') await processStep(ctx,a,state,entry);
    } catch (e) { error = e; reportFailure(entry,e); }
    entry.finishedAt = stamp(clock.now());
    entry.pending = Boolean(state.pending && (!entry.verifiedHistory || error));
    const file = store.receipt(entry);
    if (!error && entry.verifiedHistory) {
      state.history.push(entry.verifiedHistory);
      state.pending = null;
      store.save(state);
    }
    for (const s of entry.warnings) ctx.print('  注意 ' + cleanText(s));
    ctx.print('[' + a.name + '] ' + entry.message + '\n  回执 ' + file);
    ctx.results.push({outcome:entry.outcome,file,runWarnings:entry.runWarnings.length});
    if (error) throw error;
    if (!entry.verifiedHistory || ctx.args.resolve) break;
    if (entry.outcome === 'verified' && entry.accountSnapshot.todayCount + 1 >= a.runsPerDay) break;
  }
}

export async function runBatch(cfg, args, store, deps = {}) {
  const accounts = selectAccounts(cfg,args);
  if ((cfg.strictNoWarnings || args.strict) && !args.planOnly && !args.resolve) {
    throw new Error('仅靠此 API 无法保证实际运行零告警，已禁止自动提交。请仅预检或人工处理。');
  }
  const clock = deps.clock ?? realClock;
  const ctx = {cfg,args,store,clock,date:day(clock.now()),results:[],confirm:deps.confirm,
    print:deps.print ?? console.log,cancelled:deps.cancelled ?? (()=>false)};
  const release = store.acquire();
  const errors = [];
  try {
    const link = await (deps.connect ?? connect)(cfg,accounts);
    ctx.api = link.api;
    ctx.assertOwner = link.assertOwner;
    const book = await ctx.api.accounts();
    ctx.original = book.current;
    ctx.initial = await ctx.api.gates();
    check(!ctx.initial.ignoreDailyLimit,'控制台已开启忽略每日上限，请先关闭该选项');
    const dirty = store.dirtyGate();
    if (dirty) {
      check(dirty.initial?.ignoreCheatFlag === false && !ctx.initial.ignoreCheatFlag,
        '检测到上次异常退出，先手动恢复违规名单检查后再运行');
      store.clearGate();
    }
    ctx.print('上海日期 ' + ctx.date + '，控制台 ' + ctx.api.url + '，' +
      (args.planOnly ? '仅预检' : args.resolve ? '只核对记录' : '顺序执行'));
    for (const a of accounts) {
      await processAccount(ctx,a);
      if(ctx.userStop)break;
    }
  } catch (e) { errors.push(errorText(e)); }
  finally {
    if (ctx.changedAccount) {
      try {
        ctx.assertOwner();
        const {current:now} = await ctx.api.accounts();
        if (now !== ctx.original) await ctx.api.switchTo(ctx.original);
        check((await ctx.api.accounts()).current === ctx.original,'切回后当前账号不符');
      } catch (e) { errors.push('原账号恢复未确认，请手动检查。' + errorText(e)); }
    }
    try { release(); } catch (e) { errors.push('锁释放失败。' + errorText(e)); }
  }
  if (errors.length) throw new Error(errors.join(' | '));
  return ctx.results;
}
