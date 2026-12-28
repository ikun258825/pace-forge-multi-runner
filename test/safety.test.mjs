import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {mock} from '../fixtures/console.mjs';
import {loadConfig,selectAccounts,routesFor} from '../lib/routes.mjs';
import {read,atomic,redact} from '../lib/util.mjs';
import {Storage} from '../lib/store.mjs';
import {connect} from '../lib/http.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
const launch=(args,env={})=>spawnSync(process.execPath,['index.mjs',...args],{
  cwd:root,encoding:'utf8',windowsHide:true,timeout:10000,env:{...process.env,PACE_FORGE_BASE_URL:'',...env}});
test('命令行本地检查、停用保护、参数冲突、严格零告警均不连接真实服务',async t=>{
  const m=await mock(t);
  const c=['--config',path.join(m.dir,'config.json')];
  const result=launch([...c,'--check-config']);
  assert.equal(result.status,0,result.stderr);
  assert.match(result.stdout,/未连接控制台/);
  for (const [args,err] of [
    [['--all','--account','101'],/不能同时/],
    [['--all','--strict-no-warnings'],/零告警/],
    [['--all','--base-url','http://8.8.8.8:9999'],/仅接受/],
    [['--account','202'],/停用/],
    [['--runs','3'],/需要/]
  ]) {
    const r=launch([...c,...args],{LOCALAPPDATA:m.dir});
    assert.equal(r.status,1);assert.match(r.stderr,err);
    assert.doesNotMatch(r.stderr,/at file:/);
  }
  assert.equal(m.log.length,0);
});
test('真实第二个 Node 进程不能抢占控制台锁',async t=>{
  const m=await mock(t);
  const state=new Storage(path.join(m.dir,'pace-forge-cli'),m.store.out);
  const release=state.acquire();
  try {
    const r=launch(['--config',path.join(m.dir,'config.json'),'--all'],{LOCALAPPDATA:m.dir});
    assert.equal(r.status,1);assert.match(r.stderr,/遗留锁/);
    assert.equal(m.log.length,0);
  } finally {release();}
});
test('动态端口仅按进程发现，二次检查发现进程替换',async t=>{
  const m=await mock(t);m.cfg.baseUrl='';
  const ctrl=await connect(m.cfg,[m.a],()=>[m.process]);
  assert.equal(ctrl.api.url,m.url);
  assert.deepEqual(m.log.map(r=>r.path),['/api/health','/api/accounts']);
  m.process={...m.process,birth:'another'};
  assert.throws(ctrl.assertOwner,/重启/);
});
test('命令行覆盖环境变量和配置，不接受文本型授权值',async t=>{
  const m=await mock(t);
  const file=path.join(m.dir,'config.json');
  const prev=process.env.PACE_FORGE_BASE_URL;
  try {
    process.env.PACE_FORGE_BASE_URL='http://localhost:9876';
    assert.equal(loadConfig(file).baseUrl,'http://127.0.0.1:9876');
    assert.equal(loadConfig(file,{baseUrl:m.url}).baseUrl,m.url);
    const cfg=read(file);cfg.accounts[0].allowIgnoreCheatFlag='false';atomic(file,cfg);
    assert.throws(()=>loadConfig(file),/开关/);
  } finally {
    if (prev==null) delete process.env.PACE_FORGE_BASE_URL;
    else process.env.PACE_FORGE_BASE_URL=prev;
  }
});
test('模拟未写入回执目录时的失败，禁止向 run 发请求',async t=>{
  const m=await mock(t,{two:true});
  fs.writeFileSync(m.store.out,'blocks directory creation');
  await assert.rejects(m.go(),/ENOTDIR|EEXIST|ENOENT|EPERM|无法|写盘/);
  assert.equal(m.runs.length,0);assert.equal(m.current,'303');
});
test('计划时发现服务端闸门拦截不重试，日志中的本地警告可以重试',async t=>{
  const m=await mock(t);
  m.plan=()=>({blocked:true,issueSummary:'违规名单拦截'});
  await assert.rejects(m.go(),/服务端拦截/);
  assert.equal(m.plans.length,1);
  m.plan=()=>({logs:['[WARN] TRACK_SELF_CROSSING']});
  await m.go();assert.equal(m.plans.length,4);assert.equal(m.runs.length,0);
});
test('HTTP 500 的推荐接口不能作为 dailyCapM=0 处理',async t=>{
  const m=await mock(t);
  m.intercept=(req,res)=>{
    if (req.path!=='/api/recommend') return false;
    res.writeHead(500);res.end();return true;
  };
  await assert.rejects(m.go(),/500/);
  assert.equal(m.plans.length,0);assert.equal(m.runs.length,0);
});
test('预检期间新增记录不能再次提交，恢复原账号',async t=>{
  const m=await mock(t);
  m.plan=()=>{m.rows[101].push(m.row());return {};};
  await assert.rejects(m.go(),/记录已变化/);
  assert.equal(m.runs.length,0);assert.equal(m.current,'303');
});
test('延迟跨越上海午夜时不自动挪到次日',async t=>{
  const m=await mock(t);
  m.tick=Date.parse('2026-10-02T23:59:00+08:00');
  m.last[101]=m.tick-60000;
  await assert.rejects(m.go(),/跨日/);
  assert.equal(m.runs.length,0);
});
test('控制台切换响应未确认时不提交，尝试切回原账号',async t=>{
  const m=await mock(t);
  m.intercept=(req,res,ok)=>{
    if(req.path!=='/api/accounts/101/switch') return false;
    m.current='101';ok({current:'303'});return true;
  };
  await assert.rejects(m.go(),/正确确认/);assert.equal(m.runs.length,0);
  assert.equal(m.current,'303');
});
test('闸门恢复失败留存标记，下次未恢复前禁止新提交',async t=>{
  const m=await mock(t,{two:true});
  m.a.allowIgnoreCheatFlag=true;
  m.intercept=(req,res)=>{
    if(req.path!=='/api/gates'||req.body?.ignoreCheatFlag!==false) return false;
    res.writeHead(500);res.end();return true;
  };
  await assert.rejects(m.go(),/恢复未确认/);
  assert.equal(m.runs.length,1);assert.ok(m.store.dirtyGate());
  await assert.rejects(m.go(),/上次异常退出/);
  assert.equal(m.runs.length,1);
  m.gate.ignoreCheatFlag=false;
  m.intercept=null;
  await m.go();
  assert.equal(m.store.dirtyGate(),null);
  assert.equal(m.runs.filter(r=>r.uid==='101').length,1);
});
test('已有日上限忽略开关则拒绝，不把控制台预置开关当成授权',async t=>{
  const m=await mock(t);
  m.gate.ignoreDailyLimit=true;
  await assert.rejects(m.go({allowIgnore:true}),/每日上限/);
  assert.equal(m.runs.length,0);assert.equal(m.gates.length,0);
});
test('户外清单耗尽时绝不复用，停用不能被 --account 覆盖',async t=>{
  const m=await mock(t,{outdoor:true});
  const file=path.join(path.dirname(m.a.progressFile),'routes-manifest.json');
  const manifest=read(file);
  manifest.remainingAdditionalCount=0;manifest.nextRoute=null;atomic(file,manifest);
  assert.equal(routesFor(m.a).routes.length,0);
  const result=await m.go();
  assert.equal(result[0].outcome,'skipped');assert.equal(m.runs.length,0);
  m.a.enabled=false;assert.throws(()=>selectAccounts(m.cfg,{account:'101'}),/停用/);
});
test('账号错误或未在控制台上找到，不能调用预检',async t=>{
  const m=await mock(t);
  const doc=read(m.a.progressFile);doc.account='999';atomic(m.a.progressFile,doc);
  await assert.rejects(m.go(),/账号不匹配/);
  m.a.id='999';await assert.rejects(m.go(),/缺少指定账号/);
  assert.equal(m.plans.length,0);
});
test('错误响应的日志保留脱敏告警，立即停止整个批次',async t=>{
  const m=await mock(t,{two:true});
  m.intercept=(req,res)=>{
    if (req.path!=='/api/run') return false;
    res.writeHead(500);res.end(JSON.stringify({ok:false,error:'记录写入失败',logs:['警告 TRACK_SELF_CROSSING','password=secretValue']}));return true;
  };
  await assert.rejects(m.go(),/记录写入失败/);
  const r=m.receipts()[0];
  assert.equal(r.runWarnings.length,1);
  assert.doesNotMatch(JSON.stringify(r),/secretValue/);
  assert.equal(m.log.filter(l=>l.path==='/api/run').length,1);
  assert.ok(m.store.get('101').pending);
});
test('保护回执字段和自由文本中的常见敏感信息',()=>{
  const phone='138' + '0'.repeat(8);
  const v=redact({phone,authorization:'private',data:{passWord:'private',token:'private'},
    logs:['+86'+phone,'手机号：'+phone,'Bearer secret','accessToken=private']});
  assert.doesNotMatch(JSON.stringify(v),new RegExp('private|'+phone+'|secret'));
});
test('即便传错配置路径也在读文件前拒绝会话文件名',()=>{
  assert.throws(()=>read(path.join('nonexistent','SESSION.json')),/拒绝访问会话文件/);
});
test('真实计划与实际距离不同，核验超限即停且不自动重发',async t=>{
  const m=await mock(t,{two:true});
  m.cap=2000;m.actual=2020;
  await assert.rejects(m.go(),/超过上限/);
  assert.equal(m.runs.length,1);assert.ok(m.store.get('101').pending);
  assert.equal(m.current,'303');
});
test('已在进度中完成的路线即使缺少 usedOn 也不会加入候选',async t=>{
  const m=await mock(t,{outdoor:true});
  const pool=routesFor(m.a);
  assert.deepEqual(pool.routes.map(r=>r.name),['run-02','run-03','run-04']);
  assert.match(pool.notes[0],/run-01/);
});
