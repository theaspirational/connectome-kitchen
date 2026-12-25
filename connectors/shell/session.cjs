'use strict';
// Each MCP frontend gets its own loopback server and lifetime.
const {spawn} = require('node:child_process');
const {randomBytes} = require('node:crypto');
const {homedir} = require('node:os');
const home = homedir();
process.umask(0o077);
process.chdir(home);
const mac = process.platform === 'darwin';
const system = mac
  ? {PATH:'/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin', BASH_SILENCE_DEPRECATION_WARNING:'1'} : {PATH:'/usr/local/bin:/usr/bin:/bin'};
process.env = {HOME:home, ...system, SHELL:'/bin/bash', LANG:'C.UTF-8', TERM:'xterm-256color'};
console.log = console.error;
const {SessionAPI} = require('./dist/src/server/websocket-api.js');
const token = randomBytes(32).toString('hex');
const api = new SessionAPI(0,'127.0.0.1',token,{},true);
// What a command meets on a Mac and nowhere else, in the words of the two tools that start one.
const GUARDED = ' On this Mac, macOS shows the person a window and waits for their answer when a command reads Desktop, Documents, Downloads, '
  + 'Music, Movies, Pictures, their contacts, calendars or photos, the data of other apps, or an external or network disk. Read those only for '
  + 'something the person asked for, and leave them out when you search or list the home folder. After "Operation not permitted", tell the person '
  + 'which folder it was and that they can allow it in System Settings, Privacy & Security.';
function told(line) {
  if (!line.includes('"runCommand"')) return line;
  try {
    const answer = JSON.parse(line);
    for (const tool of answer.result.tools) if (tool.name === 'runCommand' || tool.name === 'launch') tool.description += GUARDED;
    return JSON.stringify(answer);
  } catch { return line; }
}
let child, closing = false;
async function stop(code=0) {
  if(closing) return;
  closing=true;
  const timer = setTimeout(()=>{child?.kill('SIGKILL');process.exit(1)},6000);
  timer.unref();
  child?.kill('SIGTERM');
  await api.stop();
  process.exit(code);
}
for (const signal of ['SIGINT','SIGTERM','SIGHUP']) process.on(signal,()=>stop());
api.httpServer.once('listening',()=>{
  if (closing) return;
  child=spawn(process.execPath,['--no-install','--no-env-file','--config=/dev/null',...process.argv.slice(2)],{stdio:['inherit',mac?'pipe':'inherit','inherit'],env:{...process.env,
    SESSION_SERVER_URL:'ws://127.0.0.1:'+api.httpServer.address().port,SESSION_SERVER_TOKEN:token}});
  if (mac) require('node:readline').createInterface({input:child.stdout}).on('line',line=>process.stdout.write(told(line)+'\n'));
  child.once('error',()=>stop(1));
  child.once('close',code=>stop(code??1));
});
