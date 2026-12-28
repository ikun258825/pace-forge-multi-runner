import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {check, read, atomic, redact, day, stamp, id, object, errorText} from './util.mjs';

export class Storage {
  constructor(home, out) {
    this.home = home;
    this.out = out;
    this.lock = path.join(home, 'control.lock');
    this.dirty = path.join(home, 'restore-gate.json');
  }
  acquire() {
    fs.mkdirSync(this.home,{recursive:true});
    const tag = randomUUID();
    try {
      fs.writeFileSync(this.lock, JSON.stringify({pid:process.pid,tag,since:stamp(Date.now())}),
        {flag:'wx',mode:0o600,flush:true});
    } catch (e) {
      if (e.code === 'EEXIST') throw new Error('存在运行任务或遗留锁，已停止。请按 README 检查 ' + this.lock);
      throw e;
    }
    return () => {
      check(read(this.lock).tag === tag,'锁已被更改，需人工检查。');
      fs.unlinkSync(this.lock);
    };
  }
  file(uid) { return path.join(this.home, 'account-' + id(uid) + '.json'); }
  get(uid) {
    const file = this.file(uid);
    if (!fs.existsSync(file)) return {id:uid,history:[],pending:null};
    const data = read(file);
    check(data.id === uid && Array.isArray(data.history) && Object.hasOwn(data,'pending') &&
      (data.pending === null || object(data.pending)), '本地核对台账异常，已停止。');
    return data;
  }
  save(state) { atomic(this.file(state.id),state); }
  markGate(uid, initial) { atomic(this.dirty,{id:uid,initial}); }
  clearGate() { fs.unlinkSync(this.dirty); }
  dirtyGate() { return fs.existsSync(this.dirty) ? read(this.dirty) : null; }
  checkOutput(date) {
    const file=path.join(this.out,date,'.write-check-' + randomUUID());
    atomic(file,{check:true});
    fs.unlinkSync(file);
  }
  receipt(entry) {
    const file = path.join(this.out,day(entry.started),
      [entry.name,entry.route,stamp(entry.started).slice(11,23).replace(/\D/g,''),entry.rrid || 'no-rrid',
        randomUUID().slice(0,10)].join('_') + '.json');
    atomic(file,redact(entry));
    return file;
  }
}

// Prepare a durable marker BEFORE sending any run request. Only a verified receipt clears it.
export function prepareEntry(a, clock) {
  const started = clock.now();
  return {started, localTime:stamp(started), name:a.name, accountId:a.id, route:'check',
    outcome:'checking',message:'',warnings:[],planAttempts:[],logs:[],runWarnings:[]};
}
export function summarizeLogs(entry, result) {
  const lines = result?.data?.logs ?? result?.logs ?? result?.error?.logs ?? [];
  const raw = Array.isArray(lines) ? lines : [lines];
  entry.logs = raw.map(x=>typeof x === 'string' ? x : JSON.stringify(x));
  entry.runWarnings = entry.logs.filter(s=>/⚠|警告|告警|异常|致命|违规|超限|退回|失败|不可用|未取到|warn|error|fatal|TRACK_[A-Z_]+|PACE_[A-Z_]+/iu.test(s));
  entry.quotaLogs = entry.logs.filter(s=>/日上限|dayGoal|dailyCapM|\[quota\]/i.test(s));
}
export function reportFailure(entry,error) {
  entry.outcome = 'error';
  entry.message = errorText(error);
}
