/**
 * A stand-in for the model, for checks that must cost nothing: it speaks OpenAI's Responses API and Anthropic's Messages API.
 *   bun tools/stand-in.mjs <port> <directory for what it was asked>
 * A message is answered with STAND-IN-REPLY and how many messages it saw. `CALL <tool> <JSON arguments>` in the last message
 * calls that tool, and what the tool said comes back after TOOL-SAID. A request without tools is a summary being written.
 */
import fs from 'node:fs';
import path from 'node:path';

const words = value => typeof value === 'string' ? value : Array.isArray(value) ? value.map(each => each.text ?? words(each.content ?? each.output)).join(' ') : value === undefined || value === null ? '' : JSON.stringify(value);

function answer(items, tools) {
  if (!tools?.length) return 'STAND-IN-SUMMARY of ' + items.length + ' messages.';
  const said = items.map(item => ({ result: item.type === 'function_call_output' || (Array.isArray(item.content) && item.content.some(each => each.type === 'tool_result')), text: words(item.content ?? item.output), user: item.role === 'user' }));
  const asked = said.findLastIndex(each => each.user && !each.result && /\bCALL \S+ \{/u.test(each.text)), last = said.findLastIndex(each => each.user && !each.result && each.text.trim());
  if (asked >= 0 && asked >= last - 1) {
    const result = said.slice(asked + 1).find(each => each.result);
    if (result) return 'TOOL-SAID ' + result.text.slice(0, 2000);
    const [, name, rest] = /\bCALL (\S+) (\{.*)/su.exec(said[asked].text);
    for (let end = rest.indexOf('}'); end >= 0; end = rest.indexOf('}', end + 1)) try { return { name, input: JSON.parse(rest.slice(0, end + 1)) }; } catch { /* a longer one */ }
  }
  return 'STAND-IN-REPLY to ' + items.length + ' messages.';
}
const stream = events => new Response(events.map(([type, data], i) => 'event: ' + type + '\ndata: ' + JSON.stringify({ type, sequence_number: i, ...data }) + '\n\n').join(''), { headers: { 'content-type': 'text/event-stream' } });

function responses(k, request, said, tokens) {
  const call = typeof said !== 'string', item = call ? { type: 'function_call', id: 'fc_' + k, call_id: 'call_' + k, status: 'completed', name: said.name, arguments: JSON.stringify(said.input) }
    : { type: 'message', id: 'msg_' + k, role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: said, annotations: [] }] };
  const response = { id: 'resp_' + k, object: 'response', status: 'completed', model: request.model, output: [item], usage: { input_tokens: tokens, output_tokens: 20, total_tokens: tokens + 20,
    input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } }, at = { item_id: item.id, output_index: 0 };
  if (!request.stream) return Response.json(response);
  return stream([['response.created', { response: { ...response, status: 'in_progress', output: [] } }], ['response.output_item.added', { output_index: 0, item: { ...item, status: 'in_progress', ...(call ? { arguments: '' } : { content: [] }) } }],
    ...(call ? [['response.function_call_arguments.delta', { ...at, delta: item.arguments }], ['response.function_call_arguments.done', { ...at, arguments: item.arguments }]]
      : [['response.content_part.added', { ...at, content_index: 0, part: { type: 'output_text', text: '', annotations: [] } }], ['response.output_text.delta', { ...at, content_index: 0, delta: said }],
        ['response.output_text.done', { ...at, content_index: 0, text: said }], ['response.content_part.done', { ...at, content_index: 0, part: item.content[0] }]]),
    ['response.output_item.done', { output_index: 0, item }], ['response.completed', { response }]]);
}
function messages(k, request, said, tokens) {
  if (STRICT.test(request.model) && request.stream) return thinks(k, request, said, tokens);
  const call = typeof said !== 'string', block = call ? { type: 'tool_use', id: 'toolu_' + k, name: said.name, input: said.input } : { type: 'text', text: said };
  const usage = { input_tokens: tokens, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 20 }, stop = call ? 'tool_use' : 'end_turn';
  const message = { id: 'msg_' + k, type: 'message', role: 'assistant', model: request.model, content: [block], stop_reason: stop, stop_sequence: null, usage };
  if (!request.stream) return Response.json(message);
  return stream([['message_start', { message: { ...message, content: [], stop_reason: null } }], ['content_block_start', { index: 0, content_block: call ? { ...block, input: {} } : { type: 'text', text: '' } }],
    ['content_block_delta', { index: 0, delta: call ? { type: 'input_json_delta', partial_json: JSON.stringify(said.input) } : { type: 'text_delta', text: said } }],
    ['content_block_stop', { index: 0 }], ['message_delta', { delta: { stop_reason: stop, stop_sequence: null }, usage }], ['message_stop', {}]]);
}

function thinks(k, request, said, tokens) {
  const call = typeof said !== 'string', block = call ? { type: 'tool_use', id: 'toolu_' + k, name: said.name, input: said.input } : { type: 'text', text: said };
  const usage = { input_tokens: tokens, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 20 }, stop = call ? 'tool_use' : 'end_turn';
  return stream([['message_start', { message: { id: 'msg_' + k, type: 'message', role: 'assistant', model: request.model, content: [], stop_reason: null, stop_sequence: null, usage } }],
    ['content_block_start', { index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } }], ['content_block_delta', { index: 0, delta: { type: 'signature_delta', signature: 'sig-' + prefix(request, request.messages.length) } }], ['content_block_stop', { index: 0 }],
    ['content_block_start', { index: 1, content_block: call ? { ...block, input: {} } : { type: 'text', text: '' } }], ['content_block_delta', { index: 1, delta: call ? { type: 'input_json_delta', partial_json: JSON.stringify(said.input) } : { type: 'text_delta', text: said } }], ['content_block_stop', { index: 1 }],
    ['message_delta', { delta: { stop_reason: stop, stop_sequence: null }, usage }], ['message_stop', {}]]);
}
/** What Anthropic's pages say that these models refuse, and the check of a thinking block against the conversation it came from. */
const STRICT = /^claude-(opus-5-[56]|sonnet-5-[56]|fable-5-[12]|haiku-5-5)$/u;
const hash = value => new Bun.CryptoHasher('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 24);
const bare = messages => messages.map(m => ({ role: m.role, content: (Array.isArray(m.content) ? m.content : [{ type: 'text', text: m.content }]).map(({ cache_control, ...rest }) => rest) }));
const prefix = (request, upto) => hash([bare([{ role: 's', content: request.system ?? '' }]), (request.tools ?? []).map(({ cache_control, ...rest }) => rest), bare(request.messages.slice(0, upto))]);
export function refusal(request, headers) {
  if (!STRICT.test(request.model)) return /^claude-/u.test(request.model) ? null : 'model: ' + request.model;
  const t = request.thinking, betas = headers.get('anthropic-beta') ?? '';
  if (t && t.type !== 'adaptive' && !(t.type === 'disabled' && request.model === 'claude-haiku-5-5')) return 'thinking.type.' + t.type + ' is not supported for this model';
  for (const key of ['temperature', 'top_p', 'top_k']) if (key in request) return key + ' is not supported for this model';
  if (['any', 'tool'].includes(request.tool_choice?.type)) return 'tool_choice';
  if (request.messages.at(-1).role === 'assistant') return 'prefill';
  if (request.max_tokens > 128000) return 'max_tokens';
  if (request.output_config?.effort && !['low', 'medium', 'high', 'xhigh', 'max'].includes(request.output_config.effort)) return 'effort';
  if (t?.block_binding && !betas.includes('thinking-binding-controls-2026-08-01')) return 'block_binding without its beta';
  for (const [i, m] of request.messages.entries()) if (m.role === 'assistant' && Array.isArray(m.content)) for (const b of m.content) if (b.type === 'thinking' && b.signature !== 'sig-' + prefix(request, i)) {
    fs.appendFileSync('/tmp/strict.log', 'mismatch ' + (t?.block_binding?.prefix_mismatch_behavior ?? 'none') + '\n');
    if (t?.block_binding?.prefix_mismatch_behavior !== 'drop_block') return 'thinking block bound to a different conversation';
  } else if (b.type === 'thinking') fs.appendFileSync('/tmp/strict.log', 'match\n');
  return null;
}
/** Answers one request; what it was asked is kept in `dir`. */
export function answers(dir) {
  fs.mkdirSync(dir, { recursive: true });
  let n = 0;
  return async asked => {
    const { pathname } = new URL(asked.url), body = await asked.text();
    if (asked.method !== 'POST') { fs.appendFileSync(path.join(dir, 'log'), JSON.stringify({ k: 0, path: pathname, model: null, key: (asked.headers.get('x-api-key') ?? asked.headers.get('authorization') ?? '').slice(0, 32) }) + '\n'); return Response.json({ data: [], models: [] }); }
    const request = JSON.parse(body), k = ++n, tokens = Math.ceil(body.length / 4);
    fs.writeFileSync(path.join(dir, k + '.json'), body);
    fs.writeFileSync(path.join(dir, k + '.headers.json'), JSON.stringify(Object.fromEntries([...asked.headers].map(([a, b]) => [a, /key|auth/u.test(a) ? b.slice(0, 26) : b]))));
    if (request.messages) { const no = refusal(request, asked.headers); if (no) { fs.appendFileSync(path.join(dir, 'refused'), request.model + ': ' + no + '\n'); return Response.json({ type: 'error', error: { type: 'invalid_request_error', message: no } }, { status: 400 }); } }
    if (pathname.endsWith('/count_tokens')) return Response.json({ input_tokens: tokens });
    const items = request.messages ?? (typeof request.input === 'string' ? [{ role: 'user', content: request.input }] : request.input ?? []), said = answer(items, request.tools);
    fs.appendFileSync(path.join(dir, 'log'), JSON.stringify({ k, at: Date.now(), path: pathname, model: request.model, key: (asked.headers.get('x-api-key') ?? asked.headers.get('authorization') ?? '').slice(0, 32), tools: request.tools?.length ?? 0, items: items.length, tokens, said: typeof said === 'string' ? said.slice(0, 80) : said }) + '\n');
    return request.messages ? messages(k, request, said, tokens) : responses(k, request, said, tokens);
  };
}
export const standIn = (port, dir) => Bun.serve({ port, hostname: 'localhost', idleTimeout: 120, fetch: answers(dir) });
if (import.meta.main) { const [port, dir] = process.argv.slice(2); standIn(+port, dir); console.log('stand-in on ' + port); }
