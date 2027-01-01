/**
 * The agent's page in a real browser, driven over WebDriver.
 * usage: bun web-page.mjs <driver's address> <safari|chrome|firefox> <page's address> <user:password> <words the page shows> [<command to restart the agent>]
 */
const [driver, browser, page, auth, words, ...restart] = process.argv.slice(2);
const ask = async (method, path, body) => {
  const answer = await fetch(driver + path, { method, ...(body ? { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } } : {}) }), { value } = await answer.json();
  if (!answer.ok) throw new Error(method + ' ' + path + ': ' + JSON.stringify(value).slice(0, 600));
  return value;
};
const options = { chrome: { 'goog:chromeOptions': { args: ['--headless=new', '--no-sandbox'] } }, firefox: { 'moz:firefoxOptions': { args: ['-headless'] } }, safari: {}, MiniBrowser: { 'webkitgtk:browserOptions': { binary: process.env.MINIBROWSER, args: ['--automation'] } } }[browser];
const { sessionId, capabilities } = await ask('POST', '/session', { capabilities: { alwaysMatch: { browserName: browser, ...options } } }), at = '/session/' + sessionId;
console.log(capabilities.browserName, capabilities.browserVersion);
const run = script => ask('POST', at + '/execute/sync', { script, args: [] });
const shows = async (what, seconds = 40) => {
  for (let n = 0; n < seconds * 2; n++) { if ((await run('return document.body.innerText')).includes(what)) return; await Bun.sleep(500); }
  throw new Error(browser + ' does not show ' + what + ':\n' + (await run('return document.body.innerText')).slice(0, 1500));
};
let sent = 0;
const say = async text => {
  const before = (await run('return document.body.innerText')).split('MOCK-REPLY-OK').length;
  const [id] = Object.values(await ask('POST', at + '/element', { using: 'css selector', value: 'textarea[placeholder^="Type a message"]' }));
  await ask('POST', at + '/element/' + id + '/value', { text });
  await run('[...document.querySelectorAll("button")].find(b => b.textContent.trim() === "Send").click()');
  for (let n = 0; n < 80; n++) { if ((await run('return document.body.innerText')).split('MOCK-REPLY-OK').length > before) { console.log('answered:', text); return; } await Bun.sleep(500); }
  throw new Error(browser + ' got no answer to ' + text + ':\n' + (await run('return document.body.innerText')).slice(-1500));
};
try {
  await ask('POST', at + '/url', { url: page.replace('://', '://' + auth + '@') + '/' });
  await shows(words); console.log('the conversation is on the page');
  await say('from the page ' + ++sent);
  if (restart.length) {
    const done = Bun.spawnSync(restart); console.log('the agent started anew:', done.exitCode); if (done.exitCode) throw new Error(done.stderr.toString() + done.stdout);
    for (let n = 0; ; n++) { try { await run('return 1'); break; } catch (error) { console.log(String(error).slice(0, 200)); if (n > 5) throw error; await Bun.sleep(3000); } }
    await Bun.sleep(12000); await say('from the page after the restart');
  }
} finally { await ask('DELETE', at).catch(() => {}); }
