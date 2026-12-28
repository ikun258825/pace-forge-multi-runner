import assert from 'node:assert/strict';
import test from 'node:test';
import {mock} from '../fixtures/console.mjs';
import {connect} from '../lib/http.mjs';
import {execute,checkRecords,decisions} from '../launcher/desktop.mjs';
import {read} from '../lib/util.mjs';

function deps(m,confirm) {
  return {clock:m.clock,confirm,connect:(cfg,selected)=>connect(cfg,selected,()=>[m.process])};
}
function task(m,confirm,act='run') {
  return execute(m.cfg,act,'all',m.store,e=>m.output.push(e),deps(m,confirm));
}
test('真实故障形态：ID 匹配但 todayError，明确归因，未切换闸门、未提交、未询问',async t=>{
  const m=await mock(t);
  m.intercept=(req,res,ok)=>{
    if(!req.path.endsWith('summary'))return false;
    ok({id:'101',todayError:'业务响应不是合法 JSON：expected value at line 1 column 1',semesterError:'同上'});return true;
  };
  await assert.rejects(task(m,()=>assert.fail('不可询问')),/今日汇总查询失败.*业务响应不是合法 JSON/);
  assert.equal(m.gates.length,0);assert.equal(m.runs.length,0);
  const receipt=m.receipts()[0];
  assert.equal(receipt.stage,'今日汇总');assert.equal(receipt.pending,false);
  assert.equal(m.current,'303');
});
test('汇总 ID 不符和业务错误分开处理',async t=>{
  const m=await mock(t);
  m.intercept=(req,res,ok)=>{
    if(!req.path.endsWith('summary'))return false;
    ok({id:'202'});return true;
  };
  await assert.rejects(task(m,()=>assert.fail()),/ID 与目标账号不一致/);
  assert.equal(m.plans.length,0);
});
test('检查记录只读当前账号，记录接口 502 不重试、不切号',async t=>{
  const m=await mock(t);m.current='101';
  m.intercept=(req,res)=>{
    if(req.path!=='/api/records')return false;
    res.writeHead(502);res.end(JSON.stringify({ok:false,error:'业务响应不是合法 JSON'}));return true;
  };
  await assert.rejects(checkRecords(m.cfg,m.store,deps(m)),/HTTP 502.*业务响应不是合法/);
  assert.equal(m.log.filter(x=>x.path==='/api/records').length,1);
  assert.ok(m.log.every(x=>x.method==='GET'));assert.equal(m.current,'101');
  assert.equal(m.store.get('101').pending,null);
  m.intercept=null;
  assert.match((await checkRecords(m.cfg,m.store,deps(m))).message,/未切号、未提交/);
  assert.ok(m.log.every(x=>x.method==='GET'));
});
test('提交前弹窗未作决定时静止，选择仅本次提交后才运行',async t=>{
  const m=await mock(t); m.cap=0;
  let notify;const called=new Promise(r=>notify=r);
  let answer;const paused=new Promise(r=>answer=r);
  const result=task(m,data=>{notify(data);return paused;});
  const prompt=await called;
  assert.equal(prompt.name,m.a.name);assert.equal(prompt.cap,5000);assert.equal(prompt.requireGrant,false);
  assert.match(prompt.warnings.join(''),/dailyCapM=0/);
  assert.equal(m.runs.length,0);assert.equal(m.gates.length,0);
  answer('submit');await result;
  assert.equal(m.runs.length,1);assert.equal(m.receipts()[0].decision.choice,'submit');
  assert.equal(m.current,'303');
});
test('不点提交、关闭弹窗或无有效答复均不提交，也不修改闸门',async t=>{
  for(const response of ['stop',undefined,'unexpected']){
    const m=await mock(t,{two:true});m.cap=0;
    await task(m,()=>response);
    assert.equal(m.runs.length,0);assert.equal(m.gates.length,0);
    assert.equal(m.current,'303');assert.equal(m.receipts()[0].decision.choice,'stop');
    assert.equal(m.receipts().length,1);
  }
});
test('跳过当前账号不会授权下一账号',async t=>{
  const m=await mock(t,{two:true});m.cap=0;
  const prompts=[];
  await task(m,p=>{prompts.push(p.name);return prompts.length===1?'skip':'submit';});
  assert.equal(prompts.length,2);assert.deepEqual(m.runs.map(r=>r.uid),['202']);
  assert.equal(m.gates.length,0);
});
test('有历史标记时必须单独勾选，授权只限一条，配置不变',async t=>{
  const m=await mock(t,{two:true});m.a.knownFlagged=true;
  const decisionsSeen=[];
  await task(m,p=>{decisionsSeen.push(p);return 'submit-with-grant';});
  assert.equal(decisionsSeen.length,1);assert.equal(decisionsSeen[0].requireGrant,true);
  assert.deepEqual(m.runs.map(r=>r.gate.ignoreCheatFlag),[true,false]);
  assert.deepEqual(m.gates.map(r=>r.ignoreCheatFlag),[true,false]);
  assert.equal(m.a.allowIgnoreCheatFlag,false);
  assert.equal(read(m.a.progressFile).account,'101');
  const fail=await mock(t);fail.a.knownFlagged=true;
  await task(fail,()=>'submit');assert.equal(fail.gates.length,0);assert.equal(fail.runs.length,0);
});
test('服务端拦截、始终有本地警告、预检模式均不开放提交决策',async t=>{
  const m=await mock(t);m.cap=0;
  m.plan=()=>({blocked:true,issueSummary:'命中违规名单'});
  await assert.rejects(task(m,()=>assert.fail()),/服务端拦截/);
  m.plan=()=>({issueSummary:'有警告'});
  await task(m,()=>assert.fail());assert.equal(m.runs.length,0);
  m.plan=()=>({});await task(m,()=>assert.fail(),'plan');
  assert.equal(m.runs.length,0);
});
test('上次预检有警告，新计划合格后提示再选',async t=>{
  const m=await mock(t);
  m.plan=(_,n)=>n===1?{issueSummary:'有警告'}:{};
  await task(m,p=>{assert.match(p.warnings.join(''),/本次新计划已通过/);return 'submit';});
  assert.equal(m.runs.length,1);
});
test('确认期间账号、额度、日期或记录改变，拒绝执行',async t=>{
  for (const kind of ['id','quota','date','records']){
    const m=await mock(t);m.cap=0;
    await assert.rejects(task(m,()=>{
      if(kind==='id')m.current='202';
      if(kind==='quota')m.cap=1500;
      if(kind==='date')m.tick+=86400000;
      if(kind==='records')m.rows[101].push(m.row());
      return 'submit';
    }),/变化|改变|切换/);
    assert.equal(m.runs.length,0);assert.equal(m.gates.length,0);
  }
});
test('已提交后才出现的告警提醒下一条，停止后不再提交',async t=>{
  const m=await mock(t,{two:true});m.logs=['[WARN] PACE_OUT_BODY'];
  const seen=[];
  await task(m,p=>{seen.push(p);return 'stop';});
  assert.equal(m.runs.length,1);assert.equal(seen.length,1);
  assert.equal(seen[0].name,'账号202');assert.match(seen[0].warnings.join(''),/已提交.*不能撤回/);
  assert.match(m.output.at(-1).message,/提交后出现 1 条告警/);
});
test('弹窗回复只对对应请求有效，旧回复、错误 ID 和重复消息不能复用',async()=>{
  const questions=[];
  const review=decisions(x=>questions.push(x));
  const one=review.ask({name:'A'});
  review.answer('decision not-a-valid-key submit');
  review.answer('decision '+questions[0].key+' skip');
  assert.equal(await one,'skip');
  const two=review.ask({name:'B'});
  review.answer('decision '+questions[0].key+' submit');
  review.cancel();assert.equal(await two,'stop');
});
