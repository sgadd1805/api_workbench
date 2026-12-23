// The region and service an AWS address belongs to, for AWS Signature auth when they're left empty. Used by the
// request editor, the cURL command and main/signin.js.
const REGION = /^[a-z]{2}(-[a-z]+){1,3}-\d{1,2}$/;
// Where the name in the address isn't the name AWS signs with.
const SIGNS_AS = { email: 'ses', 'bedrock-runtime': 'bedrock', 'bedrock-agent': 'bedrock', 'bedrock-agent-runtime': 'bedrock', 's3-accelerate': 's3', 'lambda-url': 'lambda' };
const AFTER_REGION = new Set(['es', 'aoss']); // search domains: name.region.es.amazonaws.com

// given: what the request says itself, which wins. → { region, service }, '' for what can't be told
export function awsTarget(url, { region = '', service = '' } = {}) {
  let host = ''; try { host = new URL(url).hostname.toLowerCase(); } catch { /* not a full URL (yet) */ }
  const m = /^(.+)\.(?:amazonaws\.com(?:\.cn)?|on\.aws)$/.exec(host), found = { region: '', service: '' };
  if (m) {
    const labels = m[1].split('.').filter((x) => x !== 'dualstack' && x !== 'vpce'), at = labels.findLastIndex((x) => REGION.test(x)), after = labels[at + 1];
    const name = at < 0 ? labels.at(-1) : AFTER_REGION.has(after) ? after : labels[at - 1] || '';
    found.region = at < 0 ? 'us-east-1' : labels[at]; // addresses without one are the global services'
    found.service = SIGNS_AS[name] || name.replace(/-fips$/, '');
  }
  return { region: region.trim() || found.region, service: service.trim() || found.service };
}
