/**
 * A stand-in Codex gate for the installation test: answers every Responses request with one short message, and a
 * message that holds `RUN-SHELL <command>` with a call of the Shell connector first, whose output it then repeats. To
 * `DO-YOU-KNOW <words>` it says whether an earlier message of the conversation it was sent holds the words.
 * `CALL-TOOL <name> <arguments>` is a call of that tool, whose answer goes to `<log>.got` whole. `CALL-TOOL-7` is answered with TOOL-HAS-SAID-7.
 * To `WHO-ARE-YOU` it says the name that the agent's own notes give it.
 * usage: mock-gate.mjs <log> [port]; prints its port
 */
import http from 'node:http';
import fs from 'node:fs';
const log = process.argv[2];
const text = value => typeof value === 'string' ? value : Array.isArray(value) ? value.map(part => part.text ?? text(part.content)).join(' ') : JSON.stringify(value ?? '');
function answer({ input = [], tools = [], instructions }) {
  if (/WHO-ARE-YOU/u.test(text(input.findLast(item => item.role === 'user')?.content))) {
    const name = /Your name is ([^\n]*?)\. The person/u.exec(text(instructions) + text(input.map(item => text(item.content)).join(' ')))?.[1];
    return { type: 'message', id: 'msg_1', role: 'assistant', text: name ? 'I-AM ' + name : 'NO-NAME' };
  }
  const calling = input.findLastIndex(item => item.role === 'user'), call = /CALL-TOOL(-\d+)? (\S+) (\{.*\})(?=\s|$|<)/u.exec(text(input[calling]?.content));
  if (call) {
    const output = input.slice(calling + 1).findLast(item => item.type === 'function_call_output');
    if (!output) return { type: 'function_call', id: 'fc_1', call_id: 'call_' + Date.now(), name: tools.some(entry => entry.name === call[2]) ? call[2] : 'NO-TOOL-' + call[2], arguments: call[3] };
    const pictures = JSON.stringify(input.slice(calling + 1)).match(/data:image\/[a-z]+;base64,/gu)?.length ?? 0;
    fs.writeFileSync(log + '.got', text(output.output) + '\nPICTURES ' + pictures + '\n');
    return { type: 'message', id: 'msg_1', role: 'assistant', text: 'TOOL-HAS-SAID' + (call[1] ?? '') };
  }
  const at = input.findLastIndex(item => item.role === 'user' && /RUN-SHELL /u.test(text(item.content)));
  const later = at < 0 ? [] : input.slice(at + 1);
  if (at >= 0 && !later.some(item => item.role === 'user')) {
    const output = later.findLast(item => item.type === 'function_call_output');
    if (output) return { type: 'message', id: 'msg_1', role: 'assistant', text: 'SHELL-SAID ' + text(output.output).replace(/\s+/gu, ' ').slice(0, 600) };
    const tool = tools.find(entry => /runCommand$/u.test(entry.name ?? ''));
    if (tool) return { type: 'function_call', id: 'fc_1', call_id: 'call_' + Date.now(), name: tool.name,
      arguments: JSON.stringify({ sessionId: 'e2e', command: /RUN-SHELL ([^\n<]*)/u.exec(text(input[at].content))[1].trim() }) };
    return { type: 'message', id: 'msg_1', role: 'assistant', text: 'NO-SHELL-TOOL ' + tools.map(entry => entry.name).join(',') };
  }
  const last = input.findLastIndex(item => item.role === 'user'), asked = /DO-YOU-KNOW ([^\n<]*)/u.exec(text(input[last]?.content))?.[1].trim();
  if (asked) return { type: 'message', id: 'msg_1', role: 'assistant', text: input.slice(0, last).some(item => item.role === 'user' && text(item.content).includes(asked)) ? 'I-KNOW-THAT' : 'NEVER-HEARD' };
  return { type: 'message', id: 'msg_1', role: 'assistant', text: 'MOCK-REPLY-OK' };
}
http.createServer(async (req, res) => {
  const parts = []; for await (const chunk of req) parts.push(chunk);
  const body = Buffer.concat(parts).toString();
  if (req.method !== 'POST') { fs.appendFileSync(log, req.method + ' ' + req.url + '\n'); res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"models":[]}'); return; }
  let request = {}; try { request = JSON.parse(body); } catch { /* not JSON */ }
  fs.writeFileSync(log + '.tools', (request.tools ?? []).map(entry => entry.name).join('\n') + '\n');
  const { text: words, ...reply } = answer(request), message = reply.type === 'message';
  fs.appendFileSync(log, req.method + ' ' + req.url + ' ' + body.length + ' -> ' + (words ?? reply.name + ' ' + reply.arguments) + '\n');
  const item = { ...reply, status: 'completed', ...(message && { content: [{ type: 'output_text', text: words, annotations: [] }] }) };
  const response = { id: 'resp_1', object: 'response', status: 'completed', model: request.model ?? 'mock', output: [item],
    usage: { input_tokens: 1000, output_tokens: 5, total_tokens: 1005, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } };
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  let n = 0; const send = (type, data) => res.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, sequence_number: n++, ...data }) + '\n\n');
  send('response.created', { response: { ...response, status: 'in_progress', output: [] } });
  send('response.output_item.added', { output_index: 0, item: { ...item, status: 'in_progress', ...(message ? { content: [] } : { arguments: '' }) } });
  if (message) {
    send('response.content_part.added', { item_id: item.id, output_index: 0, content_index: 0, part: { type: 'output_text', text: '', annotations: [] } });
    send('response.output_text.delta', { item_id: item.id, output_index: 0, content_index: 0, delta: words });
    send('response.output_text.done', { item_id: item.id, output_index: 0, content_index: 0, text: words });
    send('response.content_part.done', { item_id: item.id, output_index: 0, content_index: 0, part: item.content[0] });
  } else {
    send('response.function_call_arguments.delta', { item_id: item.id, output_index: 0, delta: item.arguments });
    send('response.function_call_arguments.done', { item_id: item.id, output_index: 0, arguments: item.arguments });
  }
  send('response.output_item.done', { output_index: 0, item });
  send('response.completed', { response });
  res.end();
}).listen(Number(process.argv[3] ?? 0), 'localhost', function () { console.log(this.address().port); });
