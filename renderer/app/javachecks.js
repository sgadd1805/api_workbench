// A request's checks as Java: assertions (JS expressions over status and body) and the test(…) and pm.test(…) blocks of its script
// after the response. Reads the part of JavaScript that such checks use, and says why where it can't: a check is never left out silently.
//
// checksFor({ assertions, scripts }, { secrets, jackson }) → { groups: [{ title, lines: [Java statement] } | { title, why }], needs: Set of helper names (javatest.js writes them) }
// In the Java code: `response` is the HttpResponse<String>, `body` the parsed JsonNode, `elapsedMs` the time it took.
import { isCredentialName, redactCredentials } from '../shared/redact.js';

class No extends Error {}
const no = (why) => { throw new No(why); };

// A Java string literal; only ASCII, so the file's encoding doesn't matter.
export const javaString = (s) => JSON.stringify(String(s)).replace(/[^\x20-\x7e]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

// ---- reading JavaScript
const TOKEN = /\s+|\/\/[^\n]*|\/\*[\s\S]*?\*\/|(?<num>\d+(?:\.\d+)?(?:e[+-]?\d+)?(?![\w.]))|(?<id>[A-Za-z_$][\w$]*)|(?<str>"(?:[^"\\\n]|\\[\s\S])*"|'(?:[^'\\\n]|\\[\s\S])*'|`(?:[^`\\]|\\[\s\S])*`)|(?<op>=>|\?\.(?!\d)|===|!==|==|!=|<=|>=|&&|\|\||\?\?|\.\.\.|[-+*/%<>!=.,;:?()[\]{}&|^~])/y;
const VALUE_ENDS = new Set([')', ']', '}']);
function tokens(text) {
  const out = []; let i = 0;
  while (i < text.length) {
    const last = out.at(-1), afterValue = last && (last.k === 'num' || last.k === 'str' || last.k === 're' || (last.k === 'id' && last.v !== 'return' && last.v !== 'typeof') || (last.k === 'op' && VALUE_ENDS.has(last.v)));
    const re = !afterValue && text[i] === '/' && !/[/*]/.test(text[i + 1] || '') && /^\/((?:[^/\\[\n]|\\.|\[(?:[^\]\\\n]|\\.)*\])+)\/([a-z]*)/.exec(text.slice(i));
    if (re) { out.push({ k: 're', v: re[1], flags: re[2], at: i, end: i + re[0].length }); i += re[0].length; continue; }
    TOKEN.lastIndex = i;
    const m = TOKEN.exec(text); if (!m) no('it uses JavaScript that isn\'t read here');
    const k = Object.keys(m.groups).find((x) => m.groups[x] !== undefined);
    if (k) out.push({ k, v: m[0], at: i, end: i + m[0].length });
    i += m[0].length;
  }
  return out;
}
const ESC = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', v: '\v', 0: '\0' };
function stringOf(raw) {
  if (raw[0] === '`' && raw.includes('${')) no('it builds a text with ${…}');
  return raw.slice(1, -1).replace(/\\(?:u\{([\da-f]+)\}|u([\da-f]{4})|x([\da-f]{2})|\r?\n|([\s\S]))/gi, (_m, a, b, c, d) => (a || b || c ? String.fromCodePoint(parseInt(a || b || c, 16)) : d === undefined ? '' : ESC[d] ?? d));
}

const LEVELS = [['||', '??'], ['&&'], ['===', '!==', '==', '!='], ['<', '>', '<=', '>=', 'in', 'instanceof'], ['+', '-'], ['*', '/', '%']];
class Reader {
  constructor(text) { this.text = text; this.t = tokens(text); this.i = 0; }
  is(v) { const t = this.t[this.i]; return !!t && t.v === v && t.k !== 'str' && t.k !== 're'; }
  eat(v) { if (this.is(v)) { this.i++; return true; } return false; }
  need(v) { if (!this.eat(v)) no('it uses JavaScript that isn\'t read here'); }
  // Every node knows its own text, for the message of the Java assertion.
  expr(level = 0) {
    const from = this.t[this.i]?.at;
    if (level === 0) { const f = this.arrow(); if (f) return f; }
    let a = level === LEVELS.length ? this.unary() : this.expr1(level);
    while (level < LEVELS.length && LEVELS[level].some((op) => this.is(op))) {
      const op = this.t[this.i++].v;
      a = { t: 'bin', op, a, b: this.expr1(level), src: '' };
      a.src = this.text.slice(from, this.t[this.i - 1].end);
    }
    if (level === 0 && this.is('?')) no('it chooses between values with ? :');
    return a;
  }
  expr1(level) { return level + 1 === LEVELS.length ? this.unary() : this.expr(level + 1); }
  unary() {
    const from = this.t[this.i]?.at; let n;
    if (this.eat('!')) n = { t: 'un', op: '!', a: this.unary() };
    else if (this.eat('-')) { n = this.unary(); if (n.t !== 'lit' || typeof n.v !== 'number') no('it calculates'); n = { t: 'lit', v: -n.v }; } else if (this.is('typeof')) { this.i++; n = { t: 'un', op: 'typeof', a: this.unary() }; } else n = this.postfix();
    n.src = this.text.slice(from, this.t[this.i - 1].end);
    return n;
  }
  postfix() {
    let n = this.primary();
    for (;;) {
      const opt = this.eat('?.');
      if (opt && !this.is('[') && !this.is('(')) n = { t: 'mem', o: n, p: this.name(), opt };
      else if (!opt && this.eat('.')) n = { t: 'mem', o: n, p: this.name() };
      else if (this.eat('[')) {
        const p = this.expr(); this.need(']');
        if (p.t !== 'lit' || !(typeof p.v === 'string' || (Number.isInteger(p.v) && p.v >= 0))) no('it looks something up by a calculated name');
        n = { t: 'mem', o: n, p: p.v, opt };
      } else if (this.eat('(')) n = { t: 'call', f: n, args: this.list(')') };
      else return n;
    }
  }
  name() { const t = this.t[this.i++]; if (t?.k !== 'id') no('it uses JavaScript that isn\'t read here'); return t.v; }
  list(end) { const out = []; while (!this.eat(end)) { out.push(this.expr()); if (!this.is(end)) this.need(','); } return out; }
  arrow() {
    const at = this.i; let params = null;
    this.eat('async');
    if (this.eat('function')) { if (this.t[this.i]?.k === 'id') this.i++; this.need('('); params = this.params(); if (!params) no('it uses JavaScript that isn\'t read here'); return { t: 'fn', params, body: this.block() }; }
    if (this.t[this.i]?.k === 'id' && this.t[this.i + 1]?.v === '=>') { params = [this.t[this.i].v]; this.i++; } else if (this.eat('(')) params = this.params();
    if (!params || !this.eat('=>')) { this.i = at; return null; }
    return { t: 'fn', params, body: this.is('{') ? this.block() : [{ t: 'return', a: this.expr() }] };
  }
  params() { const out = []; while (!this.eat(')')) { if (this.t[this.i]?.k !== 'id') return null; out.push(this.t[this.i++].v); if (!this.is(')') && !this.eat(',')) return null; } return out; }
  block() { this.need('{'); const out = []; while (!this.eat('}')) { if (!this.eat(';')) out.push(this.statement()); } return out; }
  statement() {
    if (['const', 'let', 'var'].some((w) => this.eat(w))) { const n = this.name(); this.need('='); return { t: 'let', n, a: this.expr() }; }
    if (this.eat('return')) return { t: 'return', a: this.expr() };
    if (['if', 'for', 'while', 'throw', 'try', 'switch', 'await'].some((w) => this.is(w))) no('it has steps such as if, for or throw');
    return { t: 'do', a: this.expr() };
  }
  primary() {
    const t = this.t[this.i++]; if (!t) no('it isn\'t complete');
    if (t.k === 'num') return { t: 'lit', v: Number(t.v) };
    if (t.k === 'str') return { t: 'lit', v: stringOf(t.v) };
    if (t.k === 're') return { t: 're', v: t.v, flags: t.flags };
    if (t.k === 'id') return Object.hasOwn(WORDS, t.v) ? { t: 'lit', v: WORDS[t.v] } : { t: 'id', n: t.v };
    if (t.v === '(') { const a = this.expr(); this.need(')'); return a; }
    if (t.v === '[') return { t: 'arr', items: this.list(']') };
    return no('it uses JavaScript that isn\'t read here');
  }
}
const WORDS = { true: true, false: false, null: null, undefined };

// ---- writing Java. A value: { k: kind, j: Java code, … }
//   json: a JsonNode (deep: the same, but throws when it isn't there, as JavaScript does for what is read from undefined)
//   num: a Java number, str: a String or null, bool: a boolean (loose: put it in parentheses when joined), stream: Stream<JsonNode>,
//   lit: a JavaScript value (v), list: literals (v), and what only leads somewhere: response, headers, pm, expect …
const num = (v) => (Number.isInteger(v) ? (Math.abs(v) > 0x7fffffff ? `${v}L` : String(v)) : String(v));
const same = (v) => (typeof v === 'number' && Number.isInteger(v) ? `${v}L` : typeof v === 'string' ? javaString(v) : String(v)); // as value() gives it
const wrap = (b) => (b.loose ? `(${b.j})` : b.j);
const TAKEN = new Set(('abstract assert boolean break byte case catch char class const continue default do double else enum extends final finally float for goto if implements import instanceof int interface long native new package private protected public return short static strictfp super switch synchronized this throw throws transient try void volatile while var record yield true false null '
  + 'body response request client started elapsedMs value number text length truthy includes stream json').split(' '));
export const isTaken = (name) => TAKEN.has(name);

// Source text as the generated file may show it: what is compared with a credential stays out.
const shownSource = (s, secrets) => {
  const one = s.replace(/\s+/g, ' ').trim(), hides = (x) => redactCredentials(x) !== x || secrets.some((v) => x.includes(v));
  const texts = one.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`/g, (x) => (isCredentialName(one) || hides(x.slice(1, -1)) ? "'…'" : x));
  return secrets.some((v) => texts.includes(v)) || /\beyJ[\w-]{5,}\./.test(texts) ? '' : texts.length > 160 ? `${texts.slice(0, 159)}…` : texts;
};

function writer({ secrets = [], needs, jackson = 2 }) {
  const use = (h) => { needs.add(h); return h; };
  const secretText = (s) => redactCredentials(s) !== s || secrets.some((x) => s.includes(x));
  const lit = (v) => { if (typeof v === 'string' && secretText(v)) no('it holds a credential'); return { k: 'lit', v }; };
  const jsonOf = (j, deep = j, more = {}) => ({ k: 'json', j, deep, ...more });
  const bodyNode = (plain) => { needs.add('body'); if (plain) needs.add('looseBody'); return jsonOf('body', 'body', { root: true }); };
  const text = (x) => (x.k === 'json' ? `${use('text')}(${x.j})` : x.k === 'str' ? x.j : no('it uses JavaScript that isn\'t read here'));

  function mem(n, env) {
    const o = ev(n.o, env, true), p = n.p;
    if (o.k === 'ns') return (o.at[p] || (() => no(`it uses ${n.src || p}`)))();
    if (o.k === 'headers') return { k: 'str', j: `response.headers().firstValue(${javaString(p)}).orElse(null)`, secret: isCredentialName(String(p)) };
    if (o.k === 'json') {
      if (p === 'length') return { k: 'num', j: `${use('length')}(${o.j})` };
      const from = n.opt || o.soft ? o.j : o.deep, arg = typeof p === 'number' ? p : javaString(p);
      return jsonOf(`${from}.path(${arg})`, `${from}.required(${arg})`, { soft: n.opt || o.soft, secret: typeof p === 'string' && isCredentialName(p) });
    }
    if (o.k === 'str' && p === 'length') return { k: 'num', j: `${o.j}.length()` };
    if (o.k === 'stream' && p === 'length') return { k: 'num', j: `${o.j}.count()` };
    return no(`it uses .${p}`);
  }
  // A function of one item, as a Java lambda
  function lambda(f, env) {
    if (f?.t !== 'fn' || f.params.length !== 1 || f.body.length !== 1 || f.body[0].t !== 'return') no('it goes through a list in a way that isn\'t read here');
    const used = new Set(Object.values(env).map((x) => x.j)); let name = f.params[0].replace(/\W/g, '') || 'item';
    while (isTaken(name) || used.has(name) || name === '_') name += name === '_' ? 'item' : '1';
    return `${name} -> ${bool(f.body[0].a, { ...env, [f.params[0]]: jsonOf(name) }).j}`;
  }
  const items = (o) => (o.k === 'stream' ? o.j : o.k === 'json' ? `${use('stream')}(${o.j})` : no('it goes through a list in a way that isn\'t read here'));

  function call(n, env) {
    const { f, args } = n, one = () => (args.length === 1 ? args[0] : no('it uses JavaScript that isn\'t read here'));
    if (f.t !== 'mem') {
      if (f.t === 'id' && env[f.n]?.call) return env[f.n].call(args, env);
      return no(`it calls ${f.n || 'a function'}`);
    }
    const name = f.p;
    if (f.o.t === 'id' && !env[f.o.n]) {
      if (f.o.n === 'Array' && name === 'isArray') { const x = ev(one(), env); return x.k === 'json' ? { k: 'bool', j: `${x.j}.isArray()` } : no('it uses JavaScript that isn\'t read here'); }
      if (f.o.n === 'Number' && name === 'isInteger') return { k: 'bool', j: `${number(ev(one(), env))} % 1 == 0`, loose: true };
      if (f.o.n === 'Object' && name === 'keys') { const x = ev(one(), env); return x.k === 'json' ? { k: 'keys', j: x.j } : no('it uses JavaScript that isn\'t read here'); }
    }
    if (f.o.t === 're' && name === 'test') return { k: 'bool', j: `${regex(f.o)}.matcher(${text(ev(one(), env))}).find()` };
    const o = ev(f.o, env, name !== 'json');
    if (o.k === 'ns' && o.at[name]) { const x = o.at[name](); return x.call ? x.call(args, env) : no(`it calls ${name}`); }
    if (name === 'every' || name === 'some') return { k: 'bool', j: `${items(o)}.${name === 'every' ? 'allMatch' : 'anyMatch'}(${lambda(one(), env)})` };
    if (name === 'filter') return { k: 'stream', j: `${items(o)}.filter(${lambda(one(), env)})` };
    if (name === 'includes') {
      if (o.k === 'list') { const x = ev(one(), env), list = (f_) => `Arrays.asList(${o.v.map(f_).join(', ')})`; needs.add('Arrays');
        if (x.j === 'response.statusCode()') return { k: 'bool', j: `${list(num)}.contains(${x.j})` };
        if (x.k === 'str') return { k: 'bool', j: `${list(same)}.contains(${x.j})` };
        return x.k === 'json' ? { k: 'bool', j: `${list(same)}.contains(${use('value')}(${x.j}))` } : no('it uses JavaScript that isn\'t read here'); }
      const x = ev(one(), env); if (x.k !== 'lit') no('it looks for a value that isn\'t written out');
      if (o.secret) no('it holds a credential');
      return o.k === 'json' ? { k: 'bool', j: `${use('includes')}(${o.j}, ${same(x.v)})` } : typeof x.v === 'string' ? { k: 'bool', j: `${text(o)}.contains(${javaString(x.v)})` } : no('it uses JavaScript that isn\'t read here');
    }
    if (name === 'startsWith' || name === 'endsWith') { const x = ev(one(), env); if (x.k !== 'lit' || typeof x.v !== 'string') no('it looks for a value that isn\'t written out'); if (o.secret) no('it holds a credential'); return { k: 'bool', j: `${text(o)}.${name}(${javaString(x.v)})` }; }
    if (['trim', 'toLowerCase', 'toUpperCase'].includes(name) && !args.length) return { k: 'str', j: `${text(o)}.${name}(${name === 'trim' ? '' : 'Locale.ROOT'})`, secret: o.secret, ...(name !== 'trim' && needs.add('Locale') && {}) };
    return no(`it uses .${name}()`);
  }
  function regex({ v, flags }) {
    if (/[^i]/.test(flags) || /&&|\[\^?\]|\(\?<\$|\\[cpPk]|\\u\{/.test(v) || /\[(?:[^\]\\]|\\.)*\[/.test(v)) no('its regular expression means something else in Java');
    if (secretText(v)) no('it holds a credential');
    needs.add('Pattern');
    return `Pattern.compile(${javaString(v)}${flags ? ', Pattern.CASE_INSENSITIVE' : ''})`;
  }
  const number = (x) => (x.k === 'json' ? `${use('number')}(${x.j})` : x.k === 'num' ? x.j : x.k === 'lit' && typeof x.v === 'number' ? num(x.v) : no('it compares things other than numbers by size'));

  function ev(n, env, leads = false) {
    switch (n.t) {
      case 'lit': return lit(n.v);
      case 'arr': { const v = n.items.map((x) => (x.t === 'lit' && x.v != null ? lit(x.v).v : no('it has a list with more than plain values'))); return { k: 'list', v }; }
      case 'id': { const x = env[n.n]; if (!x) no(`it uses ${n.n}`); return x.root ? bodyNode(x.plain && !leads) : x.make ? x.make() : x; }
      case 'mem': {
        const x = n.o.t === 'call' && n.p === 'length' ? ev(n.o, env) : null; if (x?.k === 'keys') return { k: 'num', j: `${x.j}.size()` };
        // Length or a method of the whole body: it may be text then
        if (n.p === 'length' && n.o.t === 'id' && env[n.o.n]?.root) return { k: 'num', j: `${use('length')}(${bodyNode(env[n.o.n].plain).j})` };
        return mem(n, env);
      }
      case 'call': { if (n.f.t === 'mem' && n.f.o.t === 'id' && env[n.f.o.n]?.plain) needs.add('looseBody'); return call(n, env); }
      case 'un': case 'bin': return boolOf(n, env);
      default: return no('it uses JavaScript that isn\'t read here');
    }
  }
  const asBool = (x) => (x.k === 'bool' ? x : x.k === 'json' ? { k: 'bool', j: `${use('truthy')}(${x.j})` } : x.k === 'num' ? { k: 'bool', j: `${x.j} != 0`, loose: true }
    : x.k === 'str' ? { k: 'bool', j: `${use('filled')}(${x.j})` } : x.k === 'lit' ? { k: 'bool', j: String(!!x.v) } : no('it uses JavaScript that isn\'t read here'));
  const bool = (n, env) => asBool(ev(n, env));
  const TEXTUAL = jackson === 3 ? 'isString' : 'isTextual';
  const TYPES = { string: TEXTUAL, number: 'isNumber', boolean: 'isBoolean', undefined: 'isMissingNode' };

  function equal(a, b, loose) {
    if (a.k === 'lit' && b.k !== 'lit') [a, b] = [b, a];
    if ((a.secret && b.k === 'lit' && typeof b.v === 'string' && b.v) || (b.secret && a.k === 'lit')) no('it holds a credential');
    const nothing = b.k === 'lit' && b.v == null;
    if (nothing && a.k === 'json') return loose ? { j: `(${a.j}.isNull() || ${a.j}.isMissingNode())` } : { j: `${a.j}.${b.v === null ? 'isNull' : 'isMissingNode'}()` };
    if (nothing && a.k === 'str') return { j: `${a.j} == null`, loose: true };
    if (a.k === 'json' && b.k === 'lit') return { j: `Objects.equals(${use('value')}(${a.j}), ${same(b.v)})`, pair: [same(b.v), `${use('value')}(${a.j})`], objects: true };
    if (a.k === 'json' && b.k === 'json') return { j: `Objects.equals(${use('value')}(${a.j}), ${use('value')}(${b.j}))`, pair: [`${use('value')}(${b.j})`, `${use('value')}(${a.j})`], objects: true };
    if ((a.k === 'json' && b.k === 'num') || (a.k === 'num' && b.k === 'json')) return { j: `${number(a)} == ${number(b)}`, loose: true };
    if (a.k === 'num' && b.k === 'num') return { j: `${a.j} == ${b.j}`, loose: true };
    if (a.k === 'num' && b.k === 'lit' && typeof b.v === 'number') return { j: `${a.j} == ${num(b.v)}`, loose: true, pair: [num(b.v), a.j] };
    if (a.k === 'str' && (b.k === 'str' || (b.k === 'lit' && typeof b.v === 'string'))) { const x = b.k === 'str' ? b.j : javaString(b.v); return { j: `Objects.equals(${a.j}, ${x})`, pair: [x, a.j], objects: true }; }
    if (a.k === 'bool' && b.k === 'lit' && typeof b.v === 'boolean') return b.v ? a : { j: `!${wrap(a)}` };
    return no('it compares things that aren\'t read here');
  }
  function compared(n, env) {
    const loose = n.op.length === 2, ts = [[n.a, n.b], [n.b, n.a]].find(([x, y]) => x.t === 'un' && x.op === 'typeof' && y.t === 'lit');
    if (ts) {
      const x = ev(ts[0].a, env), type = ts[1].v;
      if (x.k !== 'json') no('it asks for the type of something other than a value in the body');
      if (type === 'object') return { j: `(${x.j}.isContainerNode() || ${x.j}.isNull())` };
      return Object.hasOwn(TYPES, type) ? { j: `${x.j}.${TYPES[type]}()` } : no('it asks for a type that JSON doesn\'t have');
    }
    return equal(ev(n.a, env), ev(n.b, env), loose);
  }
  function boolOf(n, env) {
    if (n.t === 'un') return n.op === '!' ? { k: 'bool', j: `!${wrap(bool(n.a, env))}` } : no('it uses typeof in a way that isn\'t read here');
    if (n.op === '&&' || n.op === '||') return { k: 'bool', j: `${wrap(bool(n.a, env))} ${n.op} ${wrap(bool(n.b, env))}`, loose: true };
    if (/^[!=]==?$/.test(n.op)) {
      const x = compared(n, env), not = n.op[0] === '!'; if (x.objects) needs.add('Objects');
      return not ? { k: 'bool', j: `!${wrap(x)}` } : { k: 'bool', j: x.j, loose: x.loose };
    }
    if (/^[<>]=?$/.test(n.op)) return { k: 'bool', j: `${number(ev(n.a, env))} ${n.op} ${number(ev(n.b, env))}`, loose: true };
    if (n.op === 'in') { const a = ev(n.a, env), b = ev(n.b, env); if (a.k === 'lit' && typeof a.v === 'string' && b.k === 'json') return { k: 'bool', j: `${b.j}.has(${javaString(a.v)})` }; }
    return no(n.op === '??' || n.op === 'in' || n.op === 'instanceof' ? `it uses ${n.op}` : 'it calculates');
  }

  const say = (src) => { const s = shownSource(src || '', secrets); return s ? `, ${javaString(s)}` : ''; };
  const wants = (assertion) => { needs.add(assertion); return assertion; };
  // An expression that has to be true → Java statements
  function must(n, env) {
    if (n.t === 'bin' && n.op === '&&') return [...must(n.a, env), ...must(n.b, env)];
    if (n.t === 'bin' && /^[!=]==?$/.test(n.op)) {
      const x = compared(n, env), not = n.op[0] === '!';
      if (x.pair) return [`${wants(not ? 'assertNotEquals' : 'assertEquals')}(${x.pair.join(', ')});`];
      return [`${wants(not ? 'assertFalse' : 'assertTrue')}(${x.j}${say(n.src)});`];
    }
    if (n.t === 'un' && n.op === '!') return [`${wants('assertFalse')}(${bool(n.a, env).j}${say(n.src)});`];
    return [`${wants('assertTrue')}(${bool(n, env).j}${say(n.src || '')});`];
  }
  return { needs, ev, must, equal, asBool, number, text, use, wants, no, bodyNode, say, TEXTUAL };
}

// ---- what a script can use
function scriptEnv(w) {
  const { needs } = w;
  const fact = (name, args) => ({ t: 'fact', name, args });
  const time = () => { needs.add('elapsedMs'); return { k: 'num', j: 'elapsedMs' }; }, status = () => ({ k: 'num', j: 'response.statusCode()' });
  const headerCall = { call: (args, env) => { const x = w.ev(args[0] || { t: 'lit' }, env); return x.k === 'lit' && typeof x.v === 'string' ? { k: 'str', j: `response.headers().firstValue(${javaString(x.v)}).orElse(null)`, secret: isCredentialName(x.v) } : w.no('it reads a header by a calculated name'); } };
  const json = () => ({ call: () => w.bodyNode() });
  const headers = () => ({ k: 'headers' });
  const response = { k: 'ns', at: { status, body: () => ({ k: 'str', j: 'response.body()' }), headers, json, header: () => headerCall, time } };
  const statusIs = { call: (args, env) => { const x = w.ev(args[0], env); return x.k === 'lit' && typeof x.v === 'number' ? fact('status', [x.v]) : w.no('it checks the status as text'); } };
  const headerIs = { call: (args, env) => { const h = headerCall.call(args, env); if (!args[1]) return fact('true', [`${h.j} != null`]); return fact('equal', [h, w.ev(args[1], env)]); } };
  const have = () => ({ k: 'ns', at: { status: () => statusIs, header: () => headerIs } });
  const pmHeaders = () => ({ k: 'ns', at: { get: () => headerCall } });
  const pmResponse = () => ({ k: 'ns', at: { code: status, responseTime: time, json, text: () => ({ call: () => ({ k: 'str', j: 'response.body()' }) }), headers: pmHeaders,
    to: () => ({ k: 'ns', at: { have, be: () => ({ k: 'ns', at: { ok: () => fact('true', ['response.statusCode() / 100 == 2']) } }) } }) } });

  // expect(x): the app's own (toBe …) and Chai's words (to.be.above …)
  const expect = { call: (args, env) => {
    const x = w.ev(args[0] || w.no('it isn\'t complete'), env), of = (a) => w.ev(a[0] || w.no('it isn\'t complete'), env);
    const chain = (not, x_) => {
      const o = { k: 'ns', at: {} }, same_ = () => ({ call: (a) => fact('equal', [x_, of(a), not]) }), test_ = (j) => fact('true', [j, not]);
      const holds = () => ({ call: (a) => { const v = of(a); if (v.k !== 'lit') w.no('it looks for a value that isn\'t written out'); if (x_.secret) w.no('it holds a credential');
        return test_(x_.k === 'json' ? `${w.use('includes')}(${x_.j}, ${same(v.v)})` : `${w.text(x_)}.contains(${javaString(v.v)})`); } });
      const size = (op) => () => ({ call: (a) => test_(`${w.number(x_)} ${op} ${w.number(of(a))}`) });
      const type = () => ({ call: (a) => { const v = of(a), is = { string: `${w.TEXTUAL}()`, number: 'isNumber()', boolean: 'isBoolean()', array: 'isArray()', object: 'isObject()', null: 'isNull()' }[v.v]; return x_.k === 'json' && is ? test_(`${x_.j}.${is}`) : w.no('it asks for a type that JSON doesn\'t have'); } });
      const lit = (v) => () => fact('equal', [x_, { k: 'lit', v }, not]);
      for (const word of ['to', 'be', 'been', 'is', 'that', 'and', 'have', 'deep']) o.at[word] = () => o;
      Object.assign(o.at, { not: () => chain(!not, x_), toBe: same_, toEqual: same_, eql: same_, equal: same_, equals: same_, eq: same_, toContain: holds, include: holds, contain: holds, includes: holds, contains: holds,
        toBeTruthy: () => ({ call: () => test_(w.asBool(x_).j) }), ok: () => test_(w.asBool(x_).j), true: lit(true), false: lit(false), null: lit(null), undefined: lit(undefined),
        above: size('>'), greaterThan: size('>'), gt: size('>'), below: size('<'), lessThan: size('<'), lt: size('<'), least: size('>='), gte: size('>='), most: size('<='), lte: size('<='),
        property: () => ({ call: (a) => { const p = of(a); if (x_.k !== 'json' || typeof p.v !== 'string') w.no('it uses JavaScript that isn\'t read here');
          const at = w.ev({ t: 'mem', o: { t: 'id', n: '§' }, p: p.v }, { '§': x_ }); return a[1] ? fact('equal', [at, w.ev(a[1], env), not]) : test_(`${x_.j}.has(${javaString(p.v)})`); } }),
        a: type, an: type, lengthOf: () => ({ call: (a) => { const v = of(a); return v.k === 'lit' && typeof v.v === 'number' ? fact('equal', [w.ev({ t: 'mem', o: { t: 'id', n: '§' }, p: 'length' }, { '§': x_ }), v, not]) : w.no('it uses JavaScript that isn\'t read here'); } }) });
      return o;
    };
    return chain(false, x);
  } };
  const env = { response, expect, pm: { k: 'ns', at: { response: pmResponse, expect: () => expect } } };
  return env;
}

function facts(w, x, src) {
  const [a, b, not] = x.args;
  if (x.name === 'status') return [`${w.wants('assertEquals')}(${num(a)}, response.statusCode());`];
  if (x.name === 'true') return [`${w.wants(b ? 'assertFalse' : 'assertTrue')}(${a}${w.say(src)});`];
  const e = w.equal(a, b, false);
  if (e.pair) return [`${w.wants(not ? 'assertNotEquals' : 'assertEquals')}(${e.pair.join(', ')});`];
  return [`${w.wants(not ? 'assertFalse' : 'assertTrue')}(${e.j}${w.say(src)});`];
}

// One test's function → Java statements
function testLines(fn, known, opts) {
  const w = writer(opts), env = scriptEnv(w), out = [];
  // A name for the body is there once it is declared, in the test or before it: const body = response.json()
  const scope = { ...env, ...Object.fromEntries(known.map((n) => [n, { root: true }])) };
  for (const s of fn.body) {
    if (s.t === 'let') { const x = w.ev(s.a, scope); scope[s.n] = x.root ? { root: true } : x; continue; }
    const at = s.a.src;
    if (s.t === 'do' || s.a.t === 'call' || s.a.t === 'mem') { const x = w.ev(s.a, scope); if (x.t === 'fact') { out.push(...facts(w, x, at)); continue; } if (s.t === 'do') w.no('it has a step that checks nothing'); }
    out.push(...w.must(s.a, scope));
  }
  if (!out.length) w.no('it checks nothing that is read here');
  return out;
}

const attempt = (title, needs, make) => {
  const mine = new Set();
  try { const lines = make(mine); for (const x of mine) needs.add(x); return { title, lines }; } catch (err) { if (!(err instanceof No)) throw err; return { title, why: err.message }; }
};

// The test(…) and pm.test(…) calls of a script, each with its own text, so that one that can't be read doesn't take the others with it.
function testsIn(script) {
  const t = tokens(script), out = [], known = []; let rest = false, depth = 0;
  const JSON_OF = /^(?:const|let|var) ([\w$]+) = (?:pm \. )?response \. json \( \)$/;
  for (let i = 0; i < t.length; i++) {
    const pm = t[i].v === 'pm' && t[i + 1]?.v === '.' && t[i + 2]?.v === 'test', at = pm ? i + 2 : i;
    const n = [9, 7].find((k) => !depth && JSON_OF.test(t.slice(i, i + k + 1).map((x) => x.v).join(' ')));
    if (n) { known.push(t[i + 1].v); i += n; continue; }
    if (!depth && t[i - 1]?.v !== '.' && t[at].k === 'id' && t[at].v === 'test' && t[at + 1]?.v === '(') {
      let d = 0, j = at + 1;
      for (; j < t.length; j++) { if (t[j].k !== 'op') continue; if ('([{'.includes(t[j].v)) d++; else if (')]}'.includes(t[j].v) && --d === 0) break; }
      if (j >= t.length) no('it isn\'t complete');
      out.push(script.slice(t[at].at, t[j].end)); i = j;
    } else {
      if (t[i].k === 'op') { if ('([{'.includes(t[i].v)) depth++; else if (')]}'.includes(t[i].v)) depth--; }
      if (t[i].v !== ';') rest = true;
    }
  }
  return { tests: out, rest, known };
}

export function checksFor({ assertions = [], scripts = [] }, { secrets = [], jackson = 2 } = {}) {
  const needs = new Set(), groups = [], opts = (mine) => ({ secrets, jackson, needs: mine });
  for (const expr of assertions.filter((x) => x?.trim())) {
    groups.push(attempt('', needs, (mine) => {
      const read = new Reader(expr), n = read.expr(); if (read.i < read.t.length) no('it uses JavaScript that isn\'t read here');
      return writer(opts(mine)).must(n, { status: { k: 'num', j: 'response.statusCode()' }, body: { root: true, plain: true } });
    }));
    if (groups.at(-1).why) groups.at(-1).title = shownSource(expr, secrets);
  }
  for (const script of scripts.filter((x) => x?.trim())) {
    let found; try { found = testsIn(script); } catch (err) { if (!(err instanceof No)) throw err; found = { tests: [], rest: true }; }
    for (const text of found.tests) {
      const name = /^test\s*\(\s*("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`)/.exec(text)?.[1], said = name ? name.slice(1, -1).replace(/\\(.)/g, '$1') : '';
      groups.push(attempt(redactCredentials(said) === said ? shownSource(said, secrets) : '', needs, (mine) => {
        const fn = new Reader(text).expr().args?.[1];
        return fn?.t === 'fn' ? testLines(fn, found.known, opts(mine)) : no('it uses JavaScript that isn\'t read here');
      }));
    }
    if (found.rest) groups.push({ title: 'The rest of the script after the response', why: 'only its test(…) and pm.test(…) blocks can become Java' });
  }
  return { groups, needs };
}
