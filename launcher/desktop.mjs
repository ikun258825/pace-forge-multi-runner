// The GUI uses the same configuration, task lock and receipt store as index.mjs.
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createInterface} from 'node:readline';
import {randomUUID} from 'node:crypto';
import {check,day,errorText,cleanText} from '../lib/util.mjs';
import {loadConfig,selectAccounts} from '../lib/routes.mjs';
import {inspectDesktop,desktopCandidates,connect} from '../lib/http.mjs';
import {listRecords,totals} from '../lib/records.mjs';
import {Storage} from '../lib/store.mjs';
import {runBatch} from '../lib/engine.mjs';

const here = fileURLToPath(new URL('../',import.meta.url));
export function overview(cfg, inspect = inspectDesktop) {
  const enabled = selectAccounts(cfg,{});
  const accounts = enabled.map(a=>({id:a.id,name:a.name,runs:a.runsPerDay,
    guarded:!!a.knownFlagged && !a.authorized, authorized:a.authorized}));
  const ready = {kind:'ready',accounts,date:day(Date.now()),strict:cfg.strictNoWarnings,
    disabled:cfg.accounts.length-enabled.length,available:false,port:'',notice:''};
  try {
    const matches = desktopCandidates(inspect(),cfg.baseUrl);
    ready.available = true;
    ready.port = matches.length === 1 ? new URL(matches[0].url).port : '自动识别';
  } catch (e) { ready.notice = errorText(e); }
  return ready;
}

// This check never switches accounts or writes to the console, even on a failed request.
export async function checkRecords(cfg,store,deps={}) {
  const release=store.acquire();
  try {
    const {api}=await (deps.connect??connect)(cfg,[]);
    const book=await api.accounts();
    const a=cfg.accounts.find(x=>x.id===book.current);
    check(a && book.accounts.get(a.id)?.loggedIn,'当前账号未在配置中或未登录。请在原生控制台确认。');
    const date=day(deps.clock?.now()??Date.now());
    const rows=await listRecords(api,date);
    const summary=await api.summary(a.id);
    check((await api.accounts()).current===a.id,'检查期间当前账号已变化。');
    const info=totals(rows,summary,date,Number.MAX_SAFE_INTEGER);
    return {kind:'finish',review:false,stopped:false,message:a.name+' · 今日 '+info.n+' 条，'+
      Math.round(info.usedM)+' 米。列表与汇总可读，未切号、未提交。'};
  } finally {release();}
}

export function decisions(send) {
  let pending=null;
  function settle(value) {
    const wait=pending;
    pending=null;
    wait?.resolve(value);
  }
  return {
    ask(details) {
      check(!pending,'已有待确认的记录。');
      const key=randomUUID();
      return new Promise(resolve=>{
        pending={key,resolve};
        send({kind:'decision',key,...details});
      });
    },
    answer(line) {
      const m=/^decision ([a-f0-9-]{36}) (submit|submit-with-grant|skip|stop)$/.exec(line);
      if(pending && m?.[1]===pending.key)settle(m[2]);
    },
    cancel(){settle('stop');}
  };
}

export async function execute(cfg, action, uid, store, send, deps = {}) {
  check(['run','plan'].includes(action),'启动参数无效，未发起任务');
  check(uid === 'all' || cfg.accounts.some(a=>a.id===uid && a.enabled),'该账号不存在或已停用');
  const args = {account:uid==='all'?undefined:uid,planOnly:action==='plan'};
  const result = await runBatch(cfg,args,store,{...deps,print:line=>send({kind:'log',line:cleanText(line)})});
  const total = {verified:0,planned:0,skipped:0,rejected:0,paused:0,recovered:0,declined:0};
  for (const r of result) total[r.outcome]++;
  const warnings=result.reduce((n,r)=>n+r.runWarnings,0);
  const labels={verified:'已核验',planned:'预检通过',skipped:'已跳过',rejected:'预检拒绝',paused:'待核对',recovered:'已恢复',declined:'选择不提交'};
  const summary=Object.keys(labels).filter(k=>total[k]).map(k=>labels[k]+' '+total[k]).join('   ·   ');
  send({kind:'finish',review:!!(total.paused || total.rejected || warnings),stopped:!!deps.cancelled?.(),
    message:summary+(warnings?'。提交后出现 '+warnings+' 条告警，已保存到回执，不能撤回。':''),total});
}

async function start() {
  const [action,uid,mode,...extra] = process.argv.slice(2);
  const send = evt=>process.stdout.write(JSON.stringify(evt)+'\n');
  let stopped = false, input;
  try {
    check(!extra.length && (!mode || mode==='interactive'),'启动参数有误');
    const cfg=loadConfig(path.join(here,'config.json'));
    if (action==='overview' && !uid) {send(overview(cfg)); return;}
    check(process.env.LOCALAPPDATA,'未找到 Windows 本地用户目录');
    const store=new Storage(path.join(process.env.LOCALAPPDATA,'pace-forge-cli'),path.join(here,'submissions'));
    if(action==='records' && !uid) {send(await checkRecords(cfg,store));return;}
    input=createInterface({input:process.stdin,terminal:false});
    const review=decisions(send);
    const stop=()=>{stopped=true;review.cancel();};
    input.on('line',line=>{if(line.trim()==='stop') stop();else review.answer(line.trim());});
    input.on('close',stop);
    process.stdout.on('error',stop);
    process.on('SIGINT',stop);
    process.on('SIGTERM',stop);
    const confirm=mode==='interactive' && action==='run' ?
      details=>stopped?Promise.resolve('stop'):review.ask(details) : undefined;
    await execute(cfg,action,uid,store,send,{cancelled:()=>stopped,confirm});
  } catch (e) {
    send({kind:'failure',message:errorText(e),stopped});
    process.exitCode=stopped?130:1;
  } finally {
    input?.close();
    if(input)process.stdin.destroy();
  }
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) await start();
