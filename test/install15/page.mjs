// page.mjs <url> <user:password> <words> <expected>: the page's own socket, as the browser uses it
const [url, auth, words, expected] = process.argv.slice(2), seen = [];
const ws = new WebSocket(url.replace('http', 'ws') + '/ws', { headers: { authorization: 'Basic ' + btoa(auth), origin: url } });
const end = (code, why) => { console.log(why, [...new Set(seen)].join(' ')); process.exit(code); };
setTimeout(() => end(1, 'no answer'), 60000);
ws.onerror = () => end(1, 'refused'); ws.onclose = () => end(1, 'closed');
ws.onmessage = ({ data }) => { const m = JSON.parse(data); seen.push(m.type);
  if (m.type === 'welcome' && !globalThis.said) { globalThis.said = true; ws.send(JSON.stringify({ type: 'user-message', content: words })); }
  else if (globalThis.said && m.type === 'message-appended' && JSON.stringify(m).includes(expected)) end(0, 'answered'); };
