// Sends what Kitchen asks auth.openai.com to the rehearsal's stand-in (auth.mjs).
const plain = globalThis.fetch;
globalThis.fetch = Object.assign((url, init) => plain(String(url).replace(/^https:\/\/auth\.openai\.com/u, 'http://127.0.0.1:8443'), init), plain);
