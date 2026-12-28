// End-to-end Windows UI test. A fresh directory contains no config, API client or account data.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';

const root=fileURLToPath(new URL('../',import.meta.url));
const tmp=fs.realpathSync(os.tmpdir());
const fx=path.join(process.env.SystemRoot,'Microsoft.NET/Framework64/v4.0.30319');
const sample=[
  "import fs from 'node:fs';",
  "import readline from 'node:readline';",
  "const emit=x=>console.log(JSON.stringify(x));",
  "const [mode,id]=process.argv.slice(2);",
  "if (mode==='overview') emit({kind:'ready',accounts:['示例甲','示例乙','示例丙'].map((name,i)=>({name,id:String((i+1)*101),runs:1,authorized:false,guarded:false})),available:true,strict:false,port:'12345',date:'2026-10-02',disabled:1});",
  "else if(mode==='plan' && id==='101') emit({kind:'finish',review:false,stopped:false,message:'OK'});",
  "else if(mode==='records') emit({kind:'finish',review:false,stopped:false,message:'Mock records'});",
  "else if(mode==='run' && id==='101'){",
  "  const input=readline.createInterface({input:process.stdin});",
  "  const expected=['skip','submit','submit-with-grant','stop']; let n=0;",
  "  const ask=()=>emit({kind:'decision',key:'one-'+n,name:['示例甲','示例乙','示例丙','示例丁'][n],meters:2000,minutes:15.2,cap:2000,used:0,requireGrant:n===2,warnings:['未取到实时上限，本条按历史记录中的 2000 米检查。']});",
  "  input.on('line',line=>{if(line.trim()!=='decision one-'+n+' '+expected[n])process.exit(5);if(++n<4)return ask();emit({kind:'finish',review:false,stopped:false,message:'Done'});input.close();process.stdin.destroy();});",
  "  ask();",
  "}",
  "else if (mode==='run' && id==='all') {",
  "  fs.writeFileSync('started','mock only',{flag:'wx'});",
  "  const input=readline.createInterface({input:process.stdin});",
  "  input.on('line',line=>{ fs.writeFileSync('signal',line); if(line.trim()==='stop'){emit({kind:'failure',stopped:true,message:'Stopped'});input.close();process.stdin.destroy();}});",
  "} else process.exitCode=1;"
].join('\n');

function run(folder,program,args){
  execFileSync(program,args,{windowsHide:true,encoding:'utf8',timeout:75000,cwd:folder});
}
const dir=fs.mkdtempSync(path.join(tmp,'pf-window-check-'));
try {
  fs.mkdirSync(path.join(dir,'launcher'));
  fs.writeFileSync(path.join(dir,'launcher/desktop.mjs'),sample);
  fs.writeFileSync(path.join(dir,'mock-only'),'');
  fs.copyFileSync(path.join(root,process.argv.includes('--stage')?'PaceForgeRunner.next.exe':'PaceForgeRunner.exe'),path.join(dir,'PaceForgeRunner.exe'));
  const target=path.join(dir,'WindowTest.exe');
  run(dir,path.join(fx,'csc.exe'),['/nologo','/target:winexe','/platform:x64','/codepage:65001','/out:'+target,
    '/reference:System.Xaml.dll',...['PresentationFramework','PresentationCore','WindowsBase'].map(n=>'/reference:'+path.join(fx,'WPF',n+'.dll')),
    path.join(root,'fixtures/WindowTest.cs')]);
  const report=path.join(dir,'result.txt');
  run(dir,target,['cancel']);
  assert.equal(fs.existsSync(path.join(dir,'started')),false);
  const first=fs.readFileSync(report,'utf8');
  assert.match(first,/armed\ncancelled\nplanned\nrecords\nskip\naccept\naccept once\nclose\nconfirmed/);
  if(process.argv.includes('--capture')){
    run(dir,path.join(dir,'PaceForgeRunner.exe'),['--snapshot','--auto']);
    fs.copyFileSync(path.join(dir,'launcher/preview.png'),path.join(root,'docs/launcher.png'));
    fs.copyFileSync(path.join(dir,'warning.png'),path.join(root,'docs/warning.png'));
    assert.equal(fs.existsSync(path.join(dir,'started')),false);
  }
  console.log('PASS 取消倒计时、选择账号、仅预检、检查记录、弹窗跳过、仅本次提交、单独授权、关闭取消');
  run(dir,target,['auto']);
  const data=fs.readFileSync(report,'utf8');
  assert.match(data,/armed\nstarted \d+\nstopped\nduplicate prevented/);
  assert.equal(fs.readFileSync(path.join(dir,'signal'),'utf8').trim(),'stop');
  const ms=Number(data.match(/started (\d+)/)[1]);
  assert.ok(ms>=7700 && ms<15000);
  console.log('PASS 一键倒计时 '+ms+' ms、重复打开保护、安全停止');
} catch(e){
  const out=path.join(dir,'result.txt');
  if (fs.existsSync(out)) console.error(fs.readFileSync(out,'utf8').slice(0,1500));
  if (fs.existsSync(path.join(dir,'signal')))console.error('Stop bytes',fs.readFileSync(path.join(dir,'signal')));
  if(e.stdout)console.error(e.stdout);
  throw e;
} finally {
  const abs=fs.realpathSync(dir);
  assert.equal(path.dirname(abs),tmp);
  assert.match(path.basename(abs),/^pf-window-check-[a-zA-Z0-9]+$/);
  fs.rmSync(abs,{recursive:true,force:true});
}
