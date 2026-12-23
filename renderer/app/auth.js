// The auth types with fields of their own to fill in, described once for the request editor, project settings, exports
// and secrets. ("token source" is in tokens.js.) Values are kept on the auth object under these keys everywhere, so
// what holds a secret has the same name in every type: token and pass.
import { esc } from '../shared/html.js';
import { awsTarget } from '../shared/awshost.js';

const USER = { key: 'user', label: 'User' }, PASS = { key: 'pass', label: 'Password', hidden: true };
export const AUTH_FIELDS = {
  bearer: [{ key: 'token', label: 'Token', placeholder: 'token or {{variable}}' }],
  basic: [USER, PASS],
  apikey: [{ key: 'name', label: 'Name', placeholder: 'X-API-Key' }, { key: 'token', label: 'Key', placeholder: 'key or {{variable}}' },
    { key: 'in', label: 'Send as', options: [['header', 'Header'], ['query', 'URL parameter']] }],
  aws: [{ key: 'user', label: 'Access key ID', placeholder: 'AKIA… or {{variable}}' }, { key: 'pass', label: 'Secret access key', hidden: true },
    { key: 'token', label: 'Session token', placeholder: 'only for temporary credentials', hidden: true },
    { key: 'region', label: 'Region', placeholder: 'from the address, e.g. eu-west-1' }, { key: 'service', label: 'Service', placeholder: 'from the address, e.g. execute-api' }],
  digest: [USER, PASS],
  ntlm: [{ ...USER, placeholder: 'user or DOMAIN\\user' }, PASS, { key: 'domain', label: 'Domain', placeholder: 'optional' }],
};
export const AUTH_LABELS = { inherit: 'inherit', none: 'none', bearer: 'bearer', basic: 'basic', apikey: 'API key', aws: 'AWS Signature', digest: 'Digest', ntlm: 'NTLM', token: 'token source' };
export const AUTH_HINTS = {
  apikey: 'Sent with every request as a header or in the URL. A key in a header isn\'t passed on when a redirect leads to another site.',
  aws: 'Signs each request as it is sent (Signature Version 4). Region and service can stay empty for addresses that name them, such as abc.execute-api.eu-west-1.amazonaws.com.',
  digest: 'Sends the request, then again with the answer to the server\'s challenge.',
  ntlm: 'Windows sign-in (NTLMv2). Three requests over one connection, always HTTP/1.1.',
};

// Types that need the finished request or the server's answer, so main/signin.js does them while sending.
const WHILE_SENDING = new Set(['aws', 'digest', 'ntlm']);
export const signsWhileSending = (auth) => WHILE_SENDING.has(auth?.type);

export const newAuth = (type) => ({ type, ...(type === 'apikey' && { name: 'X-API-Key', token: '', in: 'header' }) });

// The keys whose values must not be shared or shown. An AWS access key ID alone opens nothing, but scanners and
// people treat one in a repository as a leak.
export const secretKeys = (auth) => ['token', 'pass', ...(auth?.type === 'aws' ? ['user'] : [])];

// A copy without its secrets; keep(value) says which may stay, such as a {{variable}}. → { auth, dropped: [field label] }
export function withoutSecrets(auth, keep = () => false) {
  const out = { ...auth }, dropped = [];
  for (const k of secretKeys(auth)) if (out[k] && !keep(out[k])) { out[k] = ''; dropped.push((AUTH_FIELDS[auth.type]?.find((f) => f.key === k)?.label || k).toLowerCase()); }
  return { auth: out, dropped };
}

const inputId = (key) => `auth-${key}`;
// The fields in the request editor's Auth tab; events.js saves them by id.
export function authFieldsHtml(auth, url = '') {
  const guess = auth.type === 'aws' ? awsTarget(url) : {};
  const input = (f) => (f.options
    ? `<select id="${inputId(f.key)}">${f.options.map(([v, label]) => `<option value="${v}" ${v === (auth[f.key] || f.options[0][0]) ? 'selected' : ''}>${label}</option>`).join('')}</select>`
    : `<input type="${f.hidden ? 'password' : 'text'}" id="${inputId(f.key)}" value="${esc(auth[f.key] || '')}" placeholder="${esc(guess[f.key] ? `${guess[f.key]} (from the address)` : f.placeholder || '')}" autocomplete="off" spellcheck="false"/>`);
  return `<div class="auth-fields">${AUTH_FIELDS[auth.type].map((f) => `<label for="${inputId(f.key)}">${f.label}</label>${input(f)}`).join('')}</div>
    ${AUTH_HINTS[auth.type] ? `<p class="mt-6 hint">${esc(AUTH_HINTS[auth.type])}</p>` : ''}`;
}
export const AUTH_INPUT_KEYS = [...new Set(Object.values(AUTH_FIELDS).flat().filter((f) => !f.options).map((f) => f.key))].map((key) => [inputId(key), key]);

// The same fields for a dialog (modal.js), each shown only while its type is chosen in the field typeKey.
export function authModalFields(auth, typeKey) {
  return Object.entries(AUTH_FIELDS).flatMap(([type, fields]) => fields.map((f) => ({
    key: `auth-${type}-${f.key}`, label: f.label, when: [typeKey, type], placeholder: f.placeholder, value: (auth?.type === type ? auth : newAuth(type))[f.key] || '',
    ...(f.options ? { type: 'select', options: f.options.map(([value, label]) => ({ value, label })) } : f.hidden && { type: 'password' }),
  })));
}
export function authFromModal(type, values, sourceId = '') {
  if (type === 'token') return { type, sourceId };
  return { type, ...Object.fromEntries((AUTH_FIELDS[type] || []).map((f) => [f.key, values[`auth-${type}-${f.key}`] ?? ''])) };
}

// The Authorization header the main process will add, as far as it's known before sending (for the OpenAPI checks).
const SCHEMES = { aws: 'AWS4-HMAC-SHA256 …', digest: 'Digest …', ntlm: 'NTLM …' };
export const comingAuthorization = (wire) => SCHEMES[wire.auth?.type] || '';

// Headers of an earlier signed-in send: worth nothing in another request, which gets its own.
const OLD_SIGN_IN = /^(authorization|x-amz-(date|security-token|content-sha256))$/i;
export const withoutSignIn = (headers) => Object.fromEntries(Object.entries(headers).filter(([k]) => !OLD_SIGN_IN.test(k)));
