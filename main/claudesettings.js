'use strict';
// What Claude Code's own settings.json says about Bedrock, to fill in the setup of the Claude chat (renderer/app/actions/chat.js).
// Read only, and only when the person asks. That file can also hold keys and tokens: only the values below leave this module, never
// the rest of the file and never a parser's message, which can quote it. The names are Claude Code's: code.claude.com/docs/en/amazon-bedrock
const fs = require('fs');
const os = require('os');
const path = require('path');
const { parseAddress, modelId, MODELS } = require('./bedrock');
const { folderOf } = require('./sessions');

const fileOf = (env = process.env, home = os.homedir()) => path.join(path.dirname(folderOf(env, home)), 'settings.json');
const isOn = (v) => /^(1|true|yes|on)$/i.test(v);
const FAMILY = { opus: 'OPUS', opusplan: 'OPUS', best: 'OPUS', default: 'OPUS', sonnet: 'SONNET', haiku: 'HAIKU', fable: 'FABLE' };

// settings: the file's content → { values: { profile, region, address, model, caFile }, only those it has, left: [why something wasn't taken] }
// own: this app's own environment, which Claude Code would have too
function setupFrom(settings, own = {}) {
  const env = settings?.env && typeof settings.env === 'object' ? settings.env : {}, values = {}, left = [];
  const plain = (v) => { const s = ['string', 'number', 'boolean'].includes(typeof v) ? String(v).trim() : ''; return s.length <= 300 && !/[\r\n\0]/.test(s) ? s : ''; }, get = (name) => plain(env[name]);
  const mantle = isOn(get('CLAUDE_CODE_USE_MANTLE')), runtimeUrl = get('ANTHROPIC_BEDROCK_BASE_URL'), mantleUrl = get('ANTHROPIC_BEDROCK_MANTLE_BASE_URL');
  const url = mantle && !isOn(get('CLAUDE_CODE_USE_BEDROCK')) ? mantleUrl || runtimeUrl : runtimeUrl || mantleUrl, bedrock = mantle || isOn(get('CLAUDE_CODE_USE_BEDROCK')) || !!url;

  if (get('AWS_PROFILE')) values.profile = get('AWS_PROFILE');
  else if (get('AWS_BEARER_TOKEN_BEDROCK') || get('AWS_ACCESS_KEY_ID')) left.push('It signs in with a key, which the app doesn\'t take over. Choose an AWS profile.');
  else if (bedrock) left.push('It names no AWS profile.');

  let at = null;
  if (url) try { at = parseAddress(url); values.address = `https://${at.host}`; } catch { left.push('Its address isn\'t one of Bedrock\'s own, such as a company gateway. The app can\'t use that.'); }
  else if (bedrock) left.push('It has no private Bedrock address. Leave that empty to use Amazon\'s public one.');
  const region = at?.region || get('AWS_REGION') || get('AWS_DEFAULT_REGION'); if (/^[a-z]{2}(-[a-z]+)+-\d{1,2}$/.test(region)) values.region = region;
  at ||= values.region ? { api: mantle && !isOn(get('CLAUDE_CODE_USE_BEDROCK')) ? 'mantle' : 'runtime', region: values.region } : null;
  // The company's own certificate, where it inspects web traffic
  const ca = get('NODE_EXTRA_CA_CERTS') || plain(own.NODE_EXTRA_CA_CERTS); if (bedrock && path.isAbsolute(ca)) values.caFile = ca;

  // The model as Claude Code finds it: a name like "opus" stands for the one that is pinned for it, and one can be mapped to a profile.
  if (bedrock) {
    const bare = (m) => m.replace(/\[1m\]$/i, ''), pinned = (family) => bare(get(`ANTHROPIC_DEFAULT_${family}_MODEL`)), overrides = settings.modelOverrides && typeof settings.modelOverrides === 'object' ? settings.modelOverrides : {};
    const asked = bare(get('ANTHROPIC_MODEL') || plain(settings.model) || get('ANTHROPIC_DEFAULT_MODEL')), name = asked.toLowerCase();
    let model = !asked ? pinned('OPUS') || pinned('SONNET') : Object.hasOwn(FAMILY, name) ? pinned(FAMILY[name]) : asked;
    if (Object.hasOwn(overrides, model)) model = plain(overrides[model]);
    const known = MODELS.find((m) => m.id === model || (at && modelId(m.id, at) === model));
    if (known) values.model = known.id;
    else if (/anthropic\.|^arn:/.test(model) && /^[\w.:/-]{3,300}$/.test(model)) values.model = model;
    else if (asked || model) left.push(`Its model, ${model || asked}, isn't a Bedrock model id. Choose one.`);
  }
  return { values, left };
}

// → { file, values, left }
function readSetup(file = fileOf()) {
  let text; try { text = fs.readFileSync(file, 'utf8'); } catch (err) { throw new Error(err.code === 'ENOENT' ? `There is no ${file}` : `${file} couldn't be read (${err.code || 'unknown'})`); }
  let settings; try { settings = JSON.parse(text.replace(/^\uFEFF/, '')); } catch { throw new Error(`${file} isn't valid JSON`); }
  return { file, ...setupFrom(settings, process.env) };
}

module.exports = { setupFrom, readSetup, fileOf };
