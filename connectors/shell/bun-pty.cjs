'use strict';
// PTY interface (Linux and macOS) used by PersistentSessionServer. Bun owns the PTY and
// reaps the child. Keep a decoder per terminal for split UTF-8 characters.
const { constants } = require('node:os');
exports.spawn = function spawn(file, args, {cwd, env, cols, rows, name}) {
  const decoder = new TextDecoder();
  let onData, onExit;
  const child = Bun.spawn([file, ...args], {
    cwd, env: {...env, TERM: name},
    terminal: {cols, rows, name, data(_tty, bytes) {
      const text = decoder.decode(bytes, {stream:true});
      if (text) onData?.(text);
    }},
    onExit(proc, code, signal) {
      const tail = decoder.decode();
      if (tail) onData?.(tail);
      proc.terminal?.close();
      onExit?.({exitCode: code ?? 0, signal: signal && (constants.signals[signal] ?? signal)});
    }
  });
  const tty = child.terminal;
  return {pid: child.pid, write(data) { tty.write(data); },
    resize(w, h) { tty.resize(w, h); }, kill(signal = 'SIGHUP') { child.kill(signal); },
    onData(fn) { onData = fn; }, onExit(fn) { onExit = fn; }};
};
