// Read-only MCP adapter (feature 015) over stdio: newline-delimited JSON-RPC 2.0, the subset a
// tools-only server needs (initialize, ping, tools/list, tools/call). One tool per service operation;
// no sync, admin, SQL or write tool exists. The token comes from server start, never from tool
// arguments, and the service re-verifies it on every call, so an expired token ends access.
import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import { TOOL_VERSION } from '../render.ts';
import { inputSchema, isOperation, OPERATIONS, type Operation, type Service } from '../service.ts';
import { PublicError, stableStringify } from '../util.ts';

const PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const MAX_LINE = 64 * 1024;

const TOOLS = (Object.keys(OPERATIONS) as Operation[]).map((name) => ({
  name, description: OPERATIONS[name].description, inputSchema: inputSchema(name),
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
}));

type Message = { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: any };

async function handle(service: Service, token: string, m: Message): Promise<unknown> {
  switch (m.method) {
    case 'initialize':
      return {
        protocolVersion: PROTOCOLS.includes(m.params?.protocolVersion) ? m.params.protocolVersion : PROTOCOLS[0],
        capabilities: { tools: {} }, serverInfo: { name: 'archintel', version: TOOL_VERSION.split(' ')[1] },
        instructions: 'Read-only architecture evidence. Answers cite span handles; resolve them with resolveCitation. Nothing here writes to any source.',
      };
    case 'ping': return {};
    case 'tools/list': return { tools: TOOLS };
    case 'tools/call': {
      const name = String(m.params?.name);
      if (!isOperation(name)) throw { code: -32602, message: 'Unknown tool.' };
      try {
        const result = await service[name](token, (m.params?.arguments ?? {}) as never);
        return { content: [{ type: 'text', text: stableStringify(result) }], structuredContent: result };
      } catch (e) {
        const err = e instanceof PublicError ? e : new PublicError('INTERNAL', 'The request failed.');
        return { content: [{ type: 'text', text: stableStringify({ error: { code: err.code, message: err.message } }) }], isError: true };
      }
    }
    default: throw { code: -32601, message: 'Method not found.' };
  }
}

/** Serve requests from `input` until it ends; one response line per request, in order. */
export async function mcpServer(service: Service, token: string, input: Readable, output: Writable): Promise<void> {
  const reply = (id: unknown, body: object) => output.write(JSON.stringify({ jsonrpc: '2.0', id, ...body }) + '\n');
  for await (const line of createInterface({ input, crlfDelay: Infinity })) {
    if (!line.trim()) continue;
    let m: Message;
    try { m = line.length > MAX_LINE ? null : JSON.parse(line); } catch { reply(null, { error: { code: -32700, message: 'Parse error.' } }); continue; }
    if (!m || typeof m !== 'object' || m.jsonrpc !== '2.0' || typeof m.method !== 'string') { reply(m?.id ?? null, { error: { code: -32600, message: 'Invalid request.' } }); continue; }
    if (m.id === undefined) continue; // notifications (e.g. notifications/initialized) get no answer
    try { reply(m.id, { result: await handle(service, token, m) }); } catch (e: any) {
      reply(m.id, { error: typeof e?.code === 'number' ? { code: e.code, message: e.message } : { code: -32603, message: 'Internal error.' } });
    }
  }
}
