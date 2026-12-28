import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseArgs} from 'node:util';
import {check, errorText, id} from './lib/util.mjs';
import {loadConfig, routesFor} from './lib/routes.mjs';
import {inspectDesktop, desktopCandidates} from './lib/http.mjs';
import {Storage} from './lib/store.mjs';
import {runBatch} from './lib/engine.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const usage = [
  'Pace Forge Multi Runner 1.0  |  Windows · Node.js >= 22.12 · 控制台 0.2.1',
  '原项目 IRmsk/pace-forge · https://github.com/IRmsk/pace-forge · 本工具独立维护',
  '  node index.mjs --check-config         仅查本地进度与配置，包含停用项',
  '  node index.mjs --diagnose             仅检查 Windows 进程来源和端口',
  '  node index.mjs --plan-only            只预检，可能切换并恢复当前账号',
  '  node index.mjs --all                  处理所有启用账号',
  '  node index.mjs --account 名称或ID --runs 1',
  '  node index.mjs --account 名称或ID --resolve-rrid 编号   只核对待确认记录',
  '  --config 路径                         缺省为程序目录下的 config.json',
  '  --base-url http://127.0.0.1:端口      可用 PACE_FORGE_BASE_URL',
  '  --allow-ignore-cheat                  本次显式授权，作用于选中的账号',
  '  --strict-no-warnings                  无法保证实际运行零告警，禁止提交',
  '  没有 --all 或 --account 时默认仅预检。--runs 设置当天目标总次数。',
  '  退出状态 0 完成或正常跳过，1 错误，2 拒绝或待核对，130 已中断。'
].join('\n');
function argumentsOf() {
  const bool = {type:'boolean'}, str = {type:'string'};
  const {values:v,tokens} = parseArgs({strict:true,allowPositionals:false,tokens:true,options:{
    help:{type:'boolean',short:'h'},all:bool,account:str,runs:str,config:str,'base-url':str,
    'plan-only':bool,'check-config':bool,diagnose:bool,'allow-ignore-cheat':bool,
    'strict-no-warnings':bool,'resolve-rrid':str
  }});
  check(new Set(tokens.map(t=>t.name)).size === tokens.length,'同一参数不能重复传入');
  check(!(v.account!=null && v.all),'--all 和 --account 不能同时使用');
  check(!v.runs || v.account,'--runs 需要 --account 指明账号');
  if (v.runs!=null) check(/^[1-9]\d?$/.test(v.runs),'--runs 需填写正整数');
  const resolve = v['resolve-rrid'] == null ? null : id(v['resolve-rrid']);
  if (resolve) check(v.account && !v['plan-only'] && !v.runs && !v['allow-ignore-cheat'], '核对模式只能配合 --account 使用');
  check(!(v.diagnose && v['check-config']), '请分开进行本地检查和进程诊断');
  const planOnly = v['plan-only'] || (!v.all && v.account==null);
  check(!v['allow-ignore-cheat'] || !planOnly, '仅预检不会更改闸门，请去掉授权参数');
  return {help:v.help,diagnose:v.diagnose,local:v['check-config'],account:v.account,resolve,
    runs:v.runs==null?null:Number(v.runs),planOnly,allowIgnore:!!v['allow-ignore-cheat'],
    strict:!!v['strict-no-warnings'],file:path.resolve(v.config ?? path.join(here,'config.json')),baseUrl:v['base-url']};
}

let stopped = false;
function interrupt() {
  if (!stopped) console.error('正在安全停止，等待当前请求结束并恢复设置，请勿强制关闭。');
  stopped = true;
}
async function main() {
  const args = argumentsOf();
  if (args.help) { console.log(usage); return; }
  const cfg = loadConfig(args.file,args);
  if (args.local) {
    for (const a of cfg.accounts) {
      const p = routesFor(a);
      console.log(a.name, a.enabled?'已启用':'停用', '可选路线',p.routes.length,
        '回退上限',a.fallbackCapM,'米',a.knownFlagged?'有历史标记':'',p.notes.join('，'));
    }
    console.log('本地配置与文件检查完成，未连接控制台。');
    return;
  }
  if (args.diagnose) {
    const list = inspectDesktop();
    for (const app of list) console.log('PID',app.pid,'版本',app.version,'Explorer',app.explorer,
      '监听端口',app.ports.map(p=>p.port).join(',') || '无');
    const matches = desktopCandidates(list,cfg.baseUrl);
    console.log('符合进程条件',matches.length,'项，尚未连接接口。');
    return;
  }
  check(process.env.LOCALAPPDATA,'找不到 Windows LOCALAPPDATA');
  process.on('SIGINT',interrupt);
  process.on('SIGTERM',interrupt);
  if (process.platform === 'win32') process.on('SIGBREAK',interrupt);
  const store = new Storage(path.join(process.env.LOCALAPPDATA,'pace-forge-cli'),path.join(here,'submissions'));
  const results = await runBatch(cfg,args,store,{cancelled:()=>stopped});
  if (results.some(r=>['rejected','paused'].includes(r.outcome))) process.exitCode=2;
  console.log('本轮回执',results.length,'份。');
}
main().catch(e=>{
  console.error('已停止。' + errorText(e));
  process.exitCode = 1;
}).finally(()=>{ if(stopped) process.exitCode = 130; });
