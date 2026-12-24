/** A stand-in Codex gate for the macOS end-to-end run: answers every Responses request with one short message. */
import http from 'node:http';
import fs from 'node:fs';
// usage: mock-gate.mjs <log> [port]; prints its port
const log = process.argv[2];
http.createServer(async (req, res) => {
  const parts = []; for await (const chunk of req) parts.push(chunk);
  const body = Buffer.concat(parts).toString();
  fs.appendFileSync(log, req.method + ' ' + req.url + ' ' + body.length + '\n');
  if (req.method !== 'POST') { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"models":[]}'); return; }
  let model = 'mock'; try { model = JSON.parse(body).model; } catch { /* not JSON */ }
  const item = { type: 'message', id: 'msg_1', status: 'completed', role: 'assistant', content: [{ type: 'output_text', text: 'MOCK-REPLY-OK', annotations: [] }] };
  const response = { id: 'resp_1', object: 'response', status: 'completed', model, output: [item],
    usage: { input_tokens: 1000, output_tokens: 5, total_tokens: 1005, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } };
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  let n = 0; const send = (type, data) => res.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, sequence_number: n++, ...data }) + '\n\n');
  send('response.created', { response: { ...response, status: 'in_progress', output: [] } });
  send('response.output_item.added', { output_index: 0, item: { ...item, status: 'in_progress', content: [] } });
  send('response.content_part.added', { item_id: 'msg_1', output_index: 0, content_index: 0, part: { type: 'output_text', text: '', annotations: [] } });
  send('response.output_text.delta', { item_id: 'msg_1', output_index: 0, content_index: 0, delta: 'MOCK-REPLY-OK' });
  send('response.output_text.done', { item_id: 'msg_1', output_index: 0, content_index: 0, text: 'MOCK-REPLY-OK' });
  send('response.content_part.done', { item_id: 'msg_1', output_index: 0, content_index: 0, part: item.content[0] });
  send('response.output_item.done', { output_index: 0, item });
  send('response.completed', { response });
  res.end();
}).listen(Number(process.argv[3] ?? 0), 'localhost', function () { console.log(this.address().port); });
