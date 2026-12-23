// GraphQL subscriptions: finding them in a query, and the conversation with the server once
// renderer/app/protocols.js has opened the connection. Two ways to connect (r.graphql.subscription.over):
//   'ws'  WebSocket. Both subprotocols are offered and the server picks: graphql-transport-ws (the graphql-ws
//         library) or the older graphql-ws (subscriptions-transport-ws). Some older servers accept the first
//         one offered and then hang up, so those are tried again with only the older one.
//   'sse' Server-Sent Events: the operation is POSTed and results stream back (graphql-sse, "distinct connections").

export const WS_PROTOCOLS = ['graphql-transport-ws', 'graphql-ws'];

// The operations a document defines: [{ kind, name }]. Comments, strings and nested fields don't count.
export function operations(query) {
  const text = String(query || '').replace(/"""[\s\S]*?"""|"(?:\\.|[^"\\\n])*"|#[^\n]*/g, ' ');
  const out = [];
  let depth = 0, fragment = false;
  for (const [tok, word] of text.matchAll(/[{}()]|([A-Za-z_]\w*)(?:\s+([A-Za-z_]\w*))?/g)) {
    if (tok === '{' || tok === '(') depth++;
    else if (tok === '}' || tok === ')') { depth--; if (!depth && tok === '}') fragment = false; }
    else if (depth) continue;
    else if (word === 'fragment') fragment = true;
    else if (!fragment && ['query', 'mutation', 'subscription'].includes(word)) out.push({ kind: word, name: tok.split(/\s+/)[1] || '' });
  }
  return out;
}

export function isSubscription(r) {
  if (r?.kind !== 'graphql') return false;
  const ops = operations(r.graphql?.query);
  return (ops.find((o) => o.name && o.name === r.graphql.operationName) || ops[0])?.kind === 'subscription';
}

// What one stream event means for a subscription.
// sub (tab.stream.sub): { over, body: { query, variables … }, params: connection parameters, legacy?: the older subprotocol, acked? }
// → { log: [entry for the stream log], send: [message for the server], state?, close?: true to disconnect,
//     retry?: [subprotocol] to connect again with },
//   or null when it's an ordinary stream event.
export function subscriptionEvent(sub, e) {
  if (sub.over === 'sse') {
    if (e.type !== 'message') return null;
    return e.event === 'complete' ? { log: finished().log } : { log: [result(e.data)] };
  }
  if (e.type === 'open') {
    sub.legacy = e.protocol === 'graphql-ws';
    return { log: [{ dir: 'sys', data: `Connected (${e.protocol}) in ${e.ms} ms, waiting for the server to accept` }], send: [{ type: 'connection_init', payload: sub.params }] };
  }
  if (e.type === 'close' && e.code === 1002 && !sub.acked && !sub.legacy) {
    sub.legacy = true;
    return { state: 'connecting', log: [{ dir: 'sys', data: 'The server hung up on graphql-transport-ws, trying the older graphql-ws' }], retry: ['graphql-ws'] };
  }
  if (e.type !== 'message') return null;
  let m; try { m = JSON.parse(e.data); } catch { return null; }
  switch (m?.type) {
    case 'connection_ack': sub.acked = true; return { state: 'open', log: [{ dir: 'sys', data: 'Subscribed' }], send: [{ id: '1', type: sub.legacy ? 'start' : 'subscribe', payload: sub.body }] };
    case 'next': case 'data': return { log: [result(JSON.stringify(m.payload ?? null))] };
    case 'error': case 'connection_error': return { log: [{ dir: 'sys', error: true, data: errorText(m.payload) }], close: true };
    case 'complete': return finished();
    case 'ping': return { log: [], send: [{ type: 'pong' }] };
    case 'pong': case 'ka': return { log: [] };
    default: return null;
  }
}

// The message that ends a running subscription, sent before disconnecting.
export const endMessage = (sub) => ({ id: '1', type: sub.legacy ? 'stop' : 'complete' });

const finished = () => ({ log: [{ dir: 'sys', data: 'The server completed the subscription' }], close: true });

function result(data) {
  let errors; try { errors = JSON.parse(data)?.errors; } catch {}
  return { dir: 'in', data, size: new TextEncoder().encode(data).length, ...(errors?.length && { error: true }) };
}

function errorText(payload) {
  const list = [payload].flat().filter(Boolean).map((x) => x.message || JSON.stringify(x));
  return `The server refused the subscription${list.length ? ': ' + list.join(' · ') : ''}`;
}
