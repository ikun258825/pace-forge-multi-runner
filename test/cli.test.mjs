import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {mock} from '../fixtures/console.mjs';
import {LocalAPI, localOrigin, desktopCandidates} from '../lib/http.mjs';
import {read, atomic, day, parseJSON} from '../lib/util.mjs';
import {quota, planProblems, totals, listRecords} from '../lib/records.mjs';
import {loadConfig,routesFor} from '../lib/routes.mjs';

test('1. 正常入账，清洁路线、同一请求体、逐条回执、恢复账号，第二次跳过',async t=>{
  const m=await mock(t);
  const orig=fs.readFileSync(m.a.progressFile);
  const result=await m.go();
  assert.equal(result[0].outcome,'verified');
  assert.equal(m.runs.length,1);
  assert.deepEqual(m.plans[0],m.runs[0].body);
  assert.equal(m.plans[0].distance,2);
  assert.equal(m.plans[0].expectUid,'101');
  assert.equal(m.plans[0].mode,'stadium_spatial');
  assert.deepEqual(m.switches,['101','303']);
  assert.equal(m.current,'303');
  assert.equal(m.gates.length,0);
  const r=read(result[0].file);
  assert.equal(r.verification.validDis,2000);
  assert.equal(r.planAttempts[0].response.ok,true);
  assert.equal(r.record.rrid,r.run.data.recordId);
  assert.ok(!JSON.stringify(r).includes('DO_NOT_STORE'));
  assert.ok(!JSON.stringify(r).includes('139' + '1'.repeat(4) + '2'.repeat(4)));
  assert.match(path.basename(result[0].file),/账号101_cleanPlan_\d+_9001_/);
  assert.equal(path.basename(path.dirname(result[0].file)),'2026-10-02');
  assert.equal((await m.go())[0].outcome,'skipped');
  assert.equal(m.runs.length,1);
  assert.deepEqual(fs.readFileSync(m.a.progressFile),orig);
  assert.equal(m.store.get('101').pending,null);
});
test('2. 警告、致命问题和检查点不足用完重试次数，无 run', async t=>{
  const m=await mock(t);
  m.plan=(_,i)=>[{issueSummary:'有警告'},{blocked:true,issueSummary:'致命'},{checkpointPassed:2}][i-1];
  const result=await m.go();
  assert.equal(result[0].outcome,'rejected');
  assert.equal(m.plans.length,3);
  assert.equal(m.runs.length,0);
  assert.equal(m.receipts()[0].planAttempts.length,3);
});
test('2b. 仅重试本地预检，严格判断通过文本和 blocked',async t=>{
  const m=await mock(t);
  m.plan=(_,i)=>i===1?{issueSummary:'全部通过 '}:i===2?{blocked:0}:{};
  await m.go();
  assert.equal(m.plans.length,3);assert.equal(m.runs.length,1);
});
test('3. 今天已有记录走数组格式，缺 todayCount 仍跳过',async t=>{
  const m=await mock(t);
  m.rows[101].push(m.row());m.array=true;m.noCount=true;
  const result=await m.go();
  assert.equal(result[0].outcome,'skipped');
  assert.equal(m.plans.length,0);assert.equal(m.runs.length,0);
});
test('4. 违规标记未授权中止，CLI 授权仅本轮使用并恢复',async t=>{
  const m=await mock(t);
  m.flagged='101';
  await assert.rejects(m.go(),/未明确授权/);
  assert.equal(m.gates.length,0);assert.equal(m.runs.length,0);
  await m.go({allowIgnore:true});
  assert.equal(m.runs[0].gate.ignoreCheatFlag,true);
  assert.deepEqual(m.gates.map(g=>g.ignoreCheatFlag),[true,false]);
  assert.ok(!m.gates.some(g=>g.ignoreDailyLimit));
  assert.equal(m.current,'303');assert.equal(m.store.dirtyGate(),null);
});
test('4b. 单个账号授权不影响其他账号，提前开启的闸门不能当成授权',async t=>{
  const m=await mock(t,{two:true});
  m.a.allowIgnoreCheatFlag=true;
  await m.go();
  assert.deepEqual(m.runs.map(r=>r.gate.ignoreCheatFlag),[true,false]);
  m.gate.ignoreCheatFlag=true;
  m.rows[202]=[];m.store.save({id:'202',history:[],pending:null});
  await assert.rejects(m.go({account:'202'}),/没有授权/);
  assert.equal(m.gate.ignoreCheatFlag,true);
});
test('5. 三条未使用路线正好 5000 米，600 秒、额外冷却和非重叠均满足',async t=>{
  const m=await mock(t,{outdoor:true});
  m.cooldown=key=>Math.max(0,Math.ceil(((m.last[key]||0)+900000-m.tick)/1000));
  const start=m.tick;
  const result=await m.go();
  assert.deepEqual(result.map(r=>r.outcome),['verified','verified','verified']);
  assert.equal(m.runs.length,3);
  assert.deepEqual(m.runs.map(r=>r.body.distance),[1.5,1.6,1.9]);
  assert.equal(m.runs.reduce((n,r)=>n+r.body.distance*1000,0),5000);
  const rows=[...m.rows[101]].reverse();
  for(const [i,r] of m.runs.entries()){
    assert.deepEqual(r.body,m.plans[i]);assert.equal(r.body.sportType,6);
    assert.ok(r.body.customPath.length);
    if(i===0) continue;
    assert.equal(r.body.startAtMs,rows[i-1].stopTime+120000);
    assert.ok(r.time>=m.runs[i-1].time+605000);
    assert.ok(r.time>=m.runs[i-1].time+900000);
    assert.ok(r.time>=r.body.startAtMs+r.body.duration*60000+60000);
  }
  assert.ok(m.tick-start>=1800000);
  assert.equal((await m.go())[0].outcome,'skipped');
  assert.equal(m.runs.length,3);
  assert.equal(m.current,'303');
});
test('5b. 户外不足 1500 或超过剩余额度拒绝，进度标记优先',async t=>{
  const m=await mock(t,{outdoor:true});
  m.plan=()=>({actualLength:1499});
  assert.equal((await m.go())[0].outcome,'rejected');
  assert.equal(m.runs.length,0);
  assert.match(m.receipts()[0].warnings[0],/run-01/);
  m.rows[101].push(m.row(m.tick-2500000,3700));
  assert.equal((await m.go())[0].outcome,'skipped');
  assert.equal(m.runs.length,0);
});
test('6. 闸门 POST 500 空体只尝试一次，停止所有账号并提示从桌面启动',async t=>{
  const m=await mock(t,{two:true});
  m.failGate=true;m.a.allowIgnoreCheatFlag=true;
  await assert.rejects(m.go(),/500 空响应.*桌面/);
  assert.equal(m.runs.length,0);assert.equal(m.gates.length,1);
  assert.equal(m.current,'303');
});
test('6b. 保存虽报错但已生效时，仅回读确认后还原',async t=>{
  const m=await mock(t);
  m.failGate=true;m.saveBeforeFail=true;m.a.allowIgnoreCheatFlag=true;
  await assert.rejects(m.go(),/500/);
  assert.equal(m.runs.length,0);assert.deepEqual(m.gates.map(g=>g.ignoreCheatFlag),[true,false]);
  assert.equal(m.gate.ignoreCheatFlag,false);
});
test('7. 实际日志告警全部保留并展示，按服务端结果判断',async t=>{
  const m=await mock(t);
  m.logs=['[warn] TRACK_SELF_CROSSING','⚠ PACE_OUT_BODY','[quota] 日上限 5000m 来自 dayGoal','token=NEVER_SAVE'];
  const result=await m.go();
  const r=read(result[0].file);
  assert.equal(r.outcome,'verified');assert.equal(r.runWarnings.length,2);
  assert.equal(r.quotaLogs.length,1);
  assert.ok(m.output.some(s=>s.includes('PACE_OUT_BODY')));
  assert.ok(!JSON.stringify(r).includes('NEVER_SAVE'));
});
test('公开示例全部停用，回退上限按账号区分，实时正值优先',()=>{
  const cfg=loadConfig(fileURLToPath(new URL('../config.example.json',import.meta.url)),{baseUrl:''});
  assert.ok(cfg.accounts.every(a=>!a.enabled && !a.allowIgnoreCheatFlag));
  for(const a of cfg.accounts) assert.equal(routesFor(a).routes[0].body.expectUid,a.id);
  const qs=cfg.accounts.map(a=>quota(a,{policy:{dailyCapM:0}},0));
  assert.deepEqual(qs.map(q=>q.capM),[2000,3000]);
  assert.match(qs[0].source,/示例/);
  assert.equal(quota(cfg.accounts[0],{policy:{dailyCapM:2100}},0).capM,2100);
  assert.throws(()=>routesFor({...cfg.accounts[0], enabled:true}),/示例计划只可用于本地检查/);
});
test('每日上限为 0 时回退，保留来源和警告，严格使用剩余额度',async t=>{
  const m=await mock(t);m.cap=0;m.a.fallbackCapM=2000;m.a.runsPerDay=2;
  m.rows[101].push(m.row(m.tick-1800000,300));
  const result=await m.go();const r=read(result[0].file);
  assert.equal(r.quota.usedM,300);assert.equal(r.quota.capM,2000);
  assert.match(r.warnings[0],/实时规则暂不可用/);
  assert.equal(m.runs.length,0);assert.equal(r.outcome,'rejected');
});
test('断线且不唯一时只暂停该账号，其他账号可继续，不自动补发',async t=>{
  const m=await mock(t,{two:true});m.disconnect=true;
  await assert.rejects(m.go(),/网络异常|响应读取中断/);
  assert.equal(m.runs.length,1);assert.ok(m.store.get('101').pending);
  m.disconnect=false;
  m.rows[101].push(m.row(m.tick-1600000));
  const results=await m.go();
  assert.deepEqual(results.map(x=>x.outcome),['paused','verified']);
  assert.deepEqual(m.runs.map(x=>x.uid),['101','202']);
  assert.ok(m.store.get('101').pending);
  const resolve=await m.go({account:'101',resolve:'9001'});
  assert.equal(resolve[0].outcome,'recovered');
  assert.equal(m.runs.length,2);
});
test('人工给定编号也不绕过轨迹重叠检查',async t=>{
  const m=await mock(t);
  m.noId=true;
  await assert.rejects(m.go(),/缺少记录编号/);
  m.rows[101].push(m.row(m.tick-730000));
  await assert.rejects(m.go({account:'101',resolve:'9001'}),/时间重叠/);
  assert.ok(m.store.get('101').pending);
  assert.equal(m.runs.length,1);
});
test('无编号时下次运行核对独一新增记录和轨迹时间再恢复',async t=>{
  const m=await mock(t);
  m.noId=true;
  await assert.rejects(m.go(),/缺少记录编号/);
  const r=await m.go();
  assert.equal(r[0].outcome,'recovered');assert.equal(m.runs.length,1);
  assert.equal(m.store.get('101').pending,null);
});
for (const [field,val] of [['status',1],['isCheat',1],['stepFreqStatus',1],['complete',false]]) {
  test('详情 '+field+' 异常立即中止并恢复设置',async t=>{
    const m=await mock(t,{two:true});m.a.allowIgnoreCheatFlag=true;
    m.detail={[field]:val};
    await assert.rejects(m.go(),new RegExp(field));
    assert.equal(m.runs.length,1);
    assert.equal(m.gate.ignoreCheatFlag,false);assert.equal(m.current,'303');
    assert.ok(m.store.get('101').pending.rrid);
  });
}
test('仅预检不提交、不改闸门，绝对零告警禁止实提',async t=>{
  const m=await mock(t);
  m.a.knownFlagged=true;m.a.allowIgnoreCheatFlag=true;
  assert.equal((await m.go({planOnly:true}))[0].outcome,'planned');
  await assert.rejects(m.go({strict:true}),/零告警/);
  assert.equal(m.runs.length,0);assert.equal(m.gates.length,0);assert.equal(m.current,'303');
});
test('冷却字段缺失由上次提交计算，时间都未知则停止',async t=>{
  const m=await mock(t);m.noCooldown=true;m.noLast=true;
  await assert.rejects(m.go(),/lastSubmitMs/);
  m.noLast=false;m.last[101]=m.tick-600000;
  await m.go();
  assert.equal(m.delay,5000);
});
test('等待中切换账号和中断操作均停止，不会错号提交',async t=>{
  const m=await mock(t);m.last[101]=m.tick-600000;
  m.onSleep=()=>{m.current='202';};
  await assert.rejects(m.go(),/外部切换/);
  assert.equal(m.current,'303');
  m.last[101]=m.tick-600000;
  m.onSleep=()=>{m.interrupted=true;};
  await assert.rejects(m.go(),/停止请求/);
  assert.equal(m.runs.length,0);assert.equal(m.current,'303');
});
test('锁排斥其他进程，旧路线不能替代缺失的 cleanPlan',async t=>{
  const m=await mock(t);const release=m.store.acquire();
  await assert.rejects(m.go(),/遗留锁/);assert.equal(m.log.length,0);
  release();
  const p=read(m.a.progressFile);delete p.cleanPlan;atomic(m.a.progressFile,p);
  await assert.rejects(m.go(),/cleanPlan/);
  assert.equal(m.plans.length,0);
});
test('非本机地址、端口不匹配、来源不明、版本不合和登录丢失全部停止',async t=>{
  for (const s of ['https://localhost:9000','http://example.com:80','http://localhost:9000/api','http://x@localhost:90','http://127.0.0.1:65536','http://127.1:80']) assert.throws(()=>localOrigin(s));
  const m=await mock(t);
  assert.throws(()=>desktopCandidates([m.process],'http://127.0.0.1:1'));
  m.process.explorer=false;
  await assert.rejects(m.go(),/桌面/);
  assert.equal(m.log.length,0);
  m.process.explorer=true;m.version='0.3.0';
  await assert.rejects(m.go(),/版本不符/);
  m.version='0.2.1';m.loggedOut='101';
  await assert.rejects(m.go(),/未登录/);assert.equal(m.plans.length,0);
});
test('HTTP 错误、非 JSON、空响应、重定向、超时均不重试',async t=>{
  const m=await mock(t);const api=new LocalAPI(m.url,150);
  for (const [status,text,pattern] of [[500,'',/500 空响应/],[200,'abc',/非 JSON/],[302,'{}',/302/],[200,'',/空响应/],[200,'{"ok":false}',/业务失败/]]) {
    m.intercept=(_req,res)=>{res.writeHead(status);res.end(text);return true;};
    await assert.rejects(api.health(),pattern);
  }
  m.intercept=()=>true;
  await assert.rejects(api.health(),/请求超时/);
  assert.equal(m.log.length,6);
});
test('时区、秒时间戳、分页、长编号无精度丢失',async()=>{
  const at=Date.parse('2026-10-01T16:00:00Z');
  assert.equal(day(at),'2026-10-02');assert.equal(day(at-1),'2026-10-01');
  const id=parseJSON('{"rrid":12345678901234567890}').rrid;
  assert.equal(id,'12345678901234567890');
  const rows=await listRecords({records:async n=> n===1?{records:Array.from({length:50},(_,i)=>({rrid:i+1,startTime:at/1000+60-i,totalDis:1})),total:51}:
    {records:[{rrid:id,startTime:at/1000-1,totalDis:1}],total:51}},day(at));
  assert.equal(rows.length,51);assert.equal(totals(rows,{},day(at),51).n,50);
  assert.ok(planProblems({actualLength:100,blocked:false,checkpointTotal:0,checkpointPassed:0,issueSummary:'全部通过'},120,false).length);
});
