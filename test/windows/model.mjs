// A stand-in for the Anthropic API. It echoes, says how many user messages it was given, and calls a tool when asked:
//   CALL <part of a tool's name> <json input>
import http from 'node:http';
import fs from 'node:fs';
const log = process.argv[2];
const text = c => typeof c === 'string' ? c : (c ?? []).filter(b => b.type === 'text').map(b => b.text).join('\n');
const server = http.createServer(async (req, res) => {
  let raw = ''; for await (const part of req) raw += part;
  if (!req.url.includes('/v1/messages') || req.method !== 'POST') { res.writeHead(404, { 'content-type': 'application/json' }); return res.end('{}'); }
  const body = JSON.parse(raw), last = body.messages.at(-1), all = body.messages.filter(m => m.role === 'user').map(m => text(m.content)).join('\n');
  const result = Array.isArray(last.content) ? last.content.find(b => b.type === 'tool_result') : null;
  const tools = (body.tools ?? []).map(t => t.name);
  fs.appendFileSync(log, JSON.stringify({ tools, result: result ?? undefined, last: text(last.content).slice(-300) }) + '\n');
  const said = [...all.matchAll(/word-\w+/gu)].map(m => m[0]), call = result ? null : [...text(last.content).matchAll(/CALL (\S+) (\{.*\})/gu)].at(-1);
  const name = call && tools.find(t => t.includes(call[1]));
  const block = name ? { type: 'tool_use', id: 'toolu_' + Date.now(), name, input: {} } : { type: 'text', text: '' };
  const answer = result ? 'RESULT ' + text(result.content) : call && !name ? 'NO TOOL ' + call[1] + ' among ' + tools.join(' ') : 'HEARD ' + [...new Set(said)].join(' ');
  const delta = name ? { type: 'input_json_delta', partial_json: call[2] } : { type: 'text_delta', text: answer };
  const usage = { input_tokens: Math.ceil(raw.length / 4), output_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
  if (!body.stream) { res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ id: 'm', type: 'message', role: 'assistant', model: body.model, content: [name ? { ...block, input: JSON.parse(call[2]) } : { type: 'text', text: answer }], stop_reason: name ? 'tool_use' : 'end_turn', stop_sequence: null, usage })); }
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const e of [{ type: 'message_start', message: { id: 'm' + Date.now(), type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage } },
    { type: 'content_block_start', index: 0, content_block: block }, { type: 'content_block_delta', index: 0, delta }, { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: name ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } }, { type: 'message_stop' }])
    res.write('event: ' + e.type + '\ndata: ' + JSON.stringify(e) + '\n\n');
  res.end();
});
server.listen(Number(process.argv[3] ?? 0), '127.0.0.1', () => console.log(server.address().port));
