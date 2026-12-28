import test from 'node:test';
import assert from 'node:assert/strict';
import {mock} from '../fixtures/console.mjs';
import {connect} from '../lib/http.mjs';
import {overview,execute} from '../launcher/desktop.mjs';

function bridge(m,act,uid,events) {
  return execute(m.cfg,act,uid,m.store,e=>events.push(e),{
    clock:m.clock,cancelled:()=>!!m.interrupted,connect:(c,s)=>connect(c,s,()=>[m.process])
  });
}
test('启动器只读检查过滤停用账号并显示保护状态，未发请求',async t=>{
  const m=await mock(t);m.a.knownFlagged=true;
  const view=overview(m.cfg,()=>[m.process]);
  assert.equal(view.accounts.length,1);assert.equal(view.disabled,1);
  assert.equal(view.accounts[0].guarded,true);assert.equal(view.available,true);
  assert.equal(overview(m.cfg,()=>[]).available,false);
  assert.equal(m.log.length,0);
});
test('启动器预检、账号选择及重复执行与原命令行共用台账',async t=>{
  const m=await mock(t,{two:true}), events=[];
  await bridge(m,'plan','all',events);
  assert.equal(events.at(-1).total.planned,2);assert.equal(m.runs.length,0);
  await bridge(m,'run','202',events);
  assert.equal(events.at(-1).total.verified,1);
  assert.equal(m.runs.length,1);assert.equal(m.runs[0].uid,'202');
  await bridge(m,'run','all',events);
  assert.equal(events.at(-1).total.skipped,1);assert.equal(m.runs.length,2);
  assert.equal(m.runs[1].uid,'101');assert.equal(m.current,'303');
});
test('一键任务不隐式授权，也不为停用账号开放入口',async t=>{
  const m=await mock(t);
  m.a.knownFlagged=true;
  await assert.rejects(bridge(m,'run','all',[]),/未明确授权/);
  await assert.rejects(bridge(m,'run','202',[]),/已停用/);
  await assert.rejects(bridge(m,'other','all',[]),/无效/);
  assert.equal(m.runs.length,0);assert.equal(m.gates.length,0);
});
test('一键运行等待期支持安全停止和账号还原',async t=>{
  const m=await mock(t);
  m.last[101]=m.tick-500000;
  m.onSleep=()=>{m.interrupted=true;};
  await assert.rejects(bridge(m,'run','all',[]),/停止请求/);
  assert.equal(m.runs.length,0);assert.equal(m.current,'303');
  const release=m.store.acquire();release();
});
