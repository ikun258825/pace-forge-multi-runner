import { createServer } from 'node:http';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { Storage } from '../lib/store.mjs';
import { runBatch } from '../lib/engine.mjs';
import { loadConfig } from '../lib/routes.mjs';
import { connect } from '../lib/http.mjs';
import { read, atomic } from '../lib/util.mjs';

function account(dir, key, outdoor) {
  const folder = path.join(dir,key);
  const progressFile = path.join(folder,'progress.json');
  const start = {lat:30,lng:120,coord:'gcj02'};
  const cleanPlan = {targetKm:2, targetMin:12, lane:1, start};
  const a={name:'账号'+key,id:key,kind:outdoor?'outdoor':'stadium',enabled:true,
    progressFile, allowIgnoreCheatFlag:false,knownFlagged:false,runsPerDay:outdoor?3:1,
    fallbackCapM:5000,capSource:'历史回退'};
  if (!outdoor) atomic(progressFile,{account:key,cleanPlan,nextVariant:{targetKm:9},daily:{targetKm:9}});
  else {
    const names = ['run-01','run-02','run-03','run-04'];
    atomic(progressFile,{accountId:key,completed:[{route:'run-01',rrid:'21'}]});
    atomic(path.join(folder,'routes-manifest.json'),{account:key,routes:names.map(id=>({id})),
      completedAdditionalCount:1,remainingAdditionalCount:3,nextRoute:'run-02'});
    names.forEach((name,i)=>atomic(path.join(folder,'routes',name+'.json'),
      {account:key,id:name,targetKm:[1.7,1.5,1.6,1.9][i],targetMin:8+i,anchor:[30,120],
       customPath:[[30,120],[30.01,120.01+i/1000]]}));
  }
  return a;
}
export async function mock(t, opts={}) {
  const parent=fs.realpathSync(os.tmpdir());
  const dir=fs.mkdtempSync(path.join(parent,'pf-cli-test-'));
  const app = {
    dir, current:'303', version:'0.2.1', history:[], plans:[], runs:[], gates:[], switches:[],
    rows:{101:[],202:[],303:[]},last:{101:0,202:0,303:0}, gate:{ignoreCheatFlag:false,ignoreDailyLimit:false},
    log:[], output:[], tick:Date.parse('2026-10-02T12:00:00+08:00'), delay:0, sockets:new Set()
  };
  app.clock = {now:()=>app.tick,sleep:async ms=>{app.tick+=ms;app.delay+=ms;app.onSleep?.();}};
  app.store=new Storage(path.join(dir,'state'),path.join(dir,'receipts'));
  let next = 9000;
  const server=createServer(async(req,res)=>{
    try {
      let data = '';
      for await (const buf of req) data += buf;
      const body = data?JSON.parse(data):undefined;
      const url = new URL(req.url,'http://127.0.0.1');
      const name=url.pathname;
      const uid=app.current;
      const log = {path:name,method:req.method,uid,when:app.tick,body,url:req.url};
      app.log.push(log);
      const ok = value=>res.end(JSON.stringify({ok:true,data:value}));
      if (app.intercept && await app.intercept(log,res,ok)) return;
      if (name === '/api/health') return ok({version:app.version});
      if (name === '/api/accounts') return ok({current:uid,accounts:Object.keys(app.rows).map(key=>({
        id:key,loggedIn:app.loggedOut !== key,flagged:app.flagged === key,
        ...(!app.noCooldown?{cooldownLeftSec:app.cooldown?.(key)??0}:{}),
        ...(!app.noLast?{lastSubmitMs:app.last[key]}:{})
      }))});
      if (name === '/api/gates') {
        if (body) {
          app.gates.push({...body});
          if (app.failGate && (app.failGate === 'both' || body.ignoreCheatFlag)) {
            if (app.saveBeforeFail) app.gate={...body};
            res.writeHead(500);res.end();return;
          }
          app.gate={...body};
        }
        return ok(app.gate);
      }
      if (/^\/api\/accounts\/\d+\/switch$/.test(name)) {
        app.current=name.split('/')[3];app.switches.push(app.current);
        return ok({current:app.current});
      }
      if (/^\/api\/accounts\/\d+\/summary$/.test(name)) {
        const rows=app.rows[uid].filter(x=>x.startTime>=Date.parse('2026-10-02T00:00:00+08:00'));
        return ok({id:uid,...(!app.noCount?{todayCount:rows.length}:{}),
          todayKm:rows.reduce((s,r)=>s+r.totalDis,0)/1000,semester:{validDis:2000}});
      }
      if (name === '/api/records') {
        const offset=(+url.searchParams.get('page')-1)*50;
        const records=app.rows[uid].slice(offset,offset+50);
        return ok(app.array ? records : {records,total:app.rows[uid].length,page:offset/50+1});
      }
      if (name.startsWith('/api/record/')) {
        const row = app.rows[uid].find(r=>String(r.rrid)===name.split('/').at(-1));
        return ok({...row,...app.detail,accessToken:'DO_NOT_STORE',phone:'139' + '1'.repeat(4) + '2'.repeat(4)});
      }
      if (name === '/api/recommend') return ok({policy:{dailyCapM:app.cap??5000},policyNote:app.cap===0?'实时规则暂不可用':''});
      if (name === '/api/plan') {
        app.plans.push(body);
        return ok({actualLength:body.distance*1000,duration:body.duration*60,blocked:false,issueSummary:'全部通过',
          issues:[],steps:1700,avgCadence:175,checkpointPassed:3,checkpointTotal:3,...app.plan?.(body,app.plans.length)});
      }
      if (name === '/api/run') {
        app.runs.push({body,time:app.tick,gate:{...app.gate},uid});
        const rrid=String(++next);
        const ms=body.duration*60000;
        const startTime=body.startAtMs??(app.tick-ms);
        const totalDis=app.actual??body.distance*1000;
        app.rows[uid].unshift({rrid,startTime,stopTime:startTime+ms,totalDis,validDis:totalDis,
          complete:true,status:0,isCheat:0,stepFreqStatus:0});
        app.last[uid]=app.tick;
        if (app.disconnect) {req.socket.destroy();return;}
        return ok({submitted:true,...(!app.noId?{recordId:rrid}:{}),logs:app.logs??['done']});
      }
      res.writeHead(404);res.end();
    } catch(e) { app.serverError=e;res.destroy(); }
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(async()=>{
    server.closeAllConnections();
    await new Promise(resolve=>server.close(resolve));
    const abs=fs.realpathSync(dir);
    assert.equal(path.dirname(abs),parent);
    assert.match(path.basename(abs),/^pf-cli-test-[a-zA-Z0-9]+$/);
    fs.rmSync(abs,{recursive:true,force:true});
    assert.ifError(app.serverError);
  });
  const port=server.address().port;
  app.url='http://127.0.0.1:'+port;
  app.process={explorer:true,window:true,version:app.version,pid:100,birth:'ay',ports:[{host:'127.0.0.1',port}]};
  const accounts=[account(dir,'101',opts.outdoor),account(dir,'202',false)];
  accounts[1].enabled=!!opts.two;
  const file=path.join(dir,'config.json');
  atomic(file,{baseUrl:app.url,accounts,planAttempts:3,bufferMs:5000,timeoutMs:2000});
  app.cfg=loadConfig(file,{baseUrl:app.url});
  app.a=app.cfg.accounts[0];
  app.go=(args={})=>runBatch(app.cfg,args,app.store,{clock:app.clock,print:s=>app.output.push(s),
    cancelled:()=>!!app.interrupted,connect:(cfg,selected)=>connect(cfg,selected,()=>[app.process])});
  app.receipts=()=>fs.readdirSync(app.store.out,{recursive:true}).filter(f=>f.endsWith('.json'))
    .map(f=>read(path.join(app.store.out,f)));
  app.row=(start=app.tick-1600000,meters=2000)=>({rrid:String(++next),startTime:start,stopTime:start+720000,totalDis:meters,
    validDis:meters,complete:true,status:0,isCheat:0,stepFreqStatus:0});
  return app;
}
