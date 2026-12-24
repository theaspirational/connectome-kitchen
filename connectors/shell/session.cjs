'use strict';
// Each MCP frontend gets its own loopback server and lifetime.
const {spawn} = require('node:child_process');
const {randomBytes} = require('node:crypto');
const {homedir} = require('node:os');
const home = homedir();
process.umask(0o077);
process.chdir(home);
const system = process.platform === 'darwin'
  ? {PATH:'/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin', BASH_SILENCE_DEPRECATION_WARNING:'1'} : {PATH:'/usr/local/bin:/usr/bin:/bin'};
process.env = {HOME:home, ...system, SHELL:'/bin/bash', LANG:'C.UTF-8', TERM:'xterm-256color'};
console.log = console.error;
const {SessionAPI} = require('./dist/src/server/websocket-api.js');
const token = randomBytes(32).toString('hex');
const api = new SessionAPI(0,'127.0.0.1',token,{},true);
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
  child=spawn(process.execPath,['--no-install','--no-env-file','--config=/dev/null',...process.argv.slice(2)],{stdio:'inherit',env:{...process.env,
    SESSION_SERVER_URL:'ws://127.0.0.1:'+api.httpServer.address().port,SESSION_SERVER_TOKEN:token}});
  child.once('error',()=>stop(1));
  child.once('exit',code=>stop(code??1));
});
