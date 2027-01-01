// Command-line arguments for bin/api-workbench.js. parseCli(argv) → { command, ... } or throws UsageError.
import { parseArgs } from 'node:util';

export class UsageError extends Error {}

export const USAGE = `Usage:
  api-workbench run [<project>] [options]   run a project's requests (or one folder / feature) and report pass / fail
  api-workbench preflight <check> [options] run a database check; use it before starting a job
  api-workbench pipeline <name> [options]   run a pipeline
  api-workbench task <name> [options]       run a task until it ends
  api-workbench snapshot take <set> --out <file>                 save the rows of a snapshot set
  api-workbench snapshot compare <set> <before> <after>          compare two of them
  api-workbench list [options]              list projects, with what can be run in them
  api-workbench --help | --version

Where the project comes from (one of):
  <project>                 a project in the app's data, by name
  --data <dir>              the app's data folder (default: the app's own user-data folder)
  --config <file>           an api-client.json; <project> may then be left out
  -p, --project <name>      for the other commands, when two projects have one of that name

What to run:
  -e, --env <name>          environment (default: the project's active one)
  -f, --folder <name>       only this folder
      --feature <name>      only the requests of this feature group
  -n, --iterations <n>      run everything n times (default 1)
  -d, --data-file <file>    CSV (first row = column names) or JSON array: one pass per row, columns as variables
      --delay <ms>          pause between requests
      --bail                stop at the first failure
      --var <name=value>    set a variable (repeatable); AW_VAR_<name> environment variables work too

Network (override the environment's Network settings):
  -k, --insecure            don't check TLS certificates
      --ca-file <file>      extra trusted CA certificate (PEM)
      --cert <file> --key <file> | --pfx <file>   client certificate; passphrase from AW_PASSPHRASE
      --proxy <url>         http://[user:pass@]host:port
      --http2               HTTP/2 for https URLs

Databases and AWS (only read, never changed):
                            password from AW_DB_PASSWORD, or AW_DB_PASSWORD_<CONNECTION> when there are
                            several connections, or the connection's password command
                            AWS (preflight checks) from the project's profile, AWS_ACCESS_KEY_ID … or AWS_PROFILE
      --allow-warnings      preflight: a rule that only warns doesn't stop it
  -o, --out <file>          snapshot take: the file to save it in (it holds the rows, unencrypted)
      --label <text>        snapshot take: a note to tell it by
      --allow <kinds>       snapshot compare: differences that are fine, of added,removed,changed
      --allow-empty         snapshot compare: no rows on either side is fine
      --pairs               snapshot compare: compare each query with the one it is paired with; one file will do

Output:
      --junit <file>        write JUnit XML
      --json <file>         write the results as JSON
  -v, --verbose             also show script logs and warnings, all output of steps, and the rows that differ
      --no-color            plain text (also NO_COLOR=1)

Exit code: 0 all passed, 1 something failed, 2 bad arguments or setup, or a database or AWS that couldn't
be read or compared. For snapshot compare, any difference that isn't allowed is a failure.`;

const OPTIONS = {
  data: { type: 'string' },
  config: { type: 'string' },
  project: { type: 'string', short: 'p' },
  env: { type: 'string', short: 'e' },
  folder: { type: 'string', short: 'f' },
  feature: { type: 'string' },
  iterations: { type: 'string', short: 'n' },
  'data-file': { type: 'string', short: 'd' },
  delay: { type: 'string' },
  bail: { type: 'boolean' },
  'allow-warnings': { type: 'boolean' },
  out: { type: 'string', short: 'o' },
  label: { type: 'string' },
  allow: { type: 'string' },
  'allow-empty': { type: 'boolean' },
  pairs: { type: 'boolean' },
  var: { type: 'string', multiple: true },
  insecure: { type: 'boolean', short: 'k' },
  'ca-file': { type: 'string' },
  cert: { type: 'string' },
  key: { type: 'string' },
  pfx: { type: 'string' },
  proxy: { type: 'string' },
  http2: { type: 'boolean' },
  junit: { type: 'string' },
  json: { type: 'string' },
  verbose: { type: 'boolean', short: 'v' },
  'no-color': { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean' },
};

// What the commands for saved things take, beside --data, --config, --project, --env, --var and how to print. An option that would do
// nothing is refused, so that a script doesn't count on it.
const COMMON = ['data', 'config', 'project', 'no-color'], RUN = [...COMMON, 'env', 'var', 'json', 'verbose'];
const NETWORK = ['insecure', 'ca-file', 'cert', 'key', 'pfx', 'proxy', 'http2'];
const TAKES = { pipeline: [...RUN, ...NETWORK, 'junit'], task: RUN, 'snapshot take': [...COMMON, 'env', 'var', 'out', 'label'], 'snapshot compare': [...COMMON, 'json', 'junit', 'verbose', 'allow', 'allow-empty', 'pairs'] };
const OWN = ['project', 'out', 'label', 'allow', 'allow-empty', 'pairs']; // not for run and list
const KINDS = ['added', 'removed', 'changed'];

// The name and files of such a command → { command, name, files }
function savedCommand([first, ...rest], v) {
  const snapshot = first === 'snapshot', command = snapshot ? `snapshot ${rest.shift() || ''}`.trim() : first;
  if (!TAKES[command]) throw new UsageError('Use snapshot take <set> or snapshot compare <set> <before> <after>');
  for (const k of Object.keys(v)) if (!TAKES[command].includes(k)) throw new UsageError(`--${k} doesn't go with ${command}`);
  const [name, ...files] = rest; if (!name) throw new UsageError(`Name the ${snapshot ? 'snapshot set' : first}`);
  const most = command === 'snapshot compare' ? 2 : 0;
  if (files.length > most) throw new UsageError(`Unexpected argument "${files.at(-1)}" (quote names that contain spaces)`);
  if (most && files.length < (v.pairs ? 1 : 2)) throw new UsageError('Name two snapshots to compare, the earlier one first');
  if (command === 'snapshot take' && !v.out) throw new UsageError('Say where to save it: --out <file>');
  return { command, name, files };
}

const int = (s, name, min) => {
  if (s === undefined) return undefined;
  if (!/^\d+$/.test(s) || Number(s) < min) throw new UsageError(`--${name} must be a whole number${min ? ` of at least ${min}` : ''}, not "${s}"`);
  return Number(s);
};

// "name=value" → [name, value]; the value may itself contain '='.
export function parseVar(s) {
  const i = s.indexOf('=');
  if (i <= 0) throw new UsageError(`--var needs name=value, not "${s}"`);
  return [s.slice(0, i).trim(), s.slice(i + 1)];
}

export function parseCli(argv) {
  let parsed;
  try { parsed = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true, strict: true }); } catch (err) { throw new UsageError(err.message); }
  const { values: v, positionals } = parsed;
  if (v.version) return { command: 'version' };
  const [command, ...rest] = positionals;
  if (v.help || !command || command === 'help') return { command: 'help' };
  const saved = ['pipeline', 'task', 'snapshot'].includes(command) ? savedCommand(positionals, v) : null;
  if (!saved && !['run', 'list', 'preflight'].includes(command)) throw new UsageError(`Unknown command "${command}"`);
  if (!saved && rest.length > (command === 'list' ? 0 : 1)) throw new UsageError(`Unexpected argument "${rest.at(-1)}" (quote names that contain spaces)`);
  if (command === 'run' && !rest[0] && !v.config) throw new UsageError('Name the project to run, or give --config <api-client.json>');
  if (command === 'preflight' && !rest[0]) throw new UsageError('Name the preflight check to run');
  const odd = !saved && OWN.find((k) => v[k] !== undefined && !(k === 'project' && command === 'preflight'));
  if (odd) throw new UsageError(`--${odd} doesn't go with ${command}`);
  const allow = (v.allow || '').split(',').map((x) => x.trim()).filter(Boolean), unknown = allow.find((x) => !KINDS.includes(x));
  if (unknown) throw new UsageError(`--allow takes ${KINDS.join(', ')}, not "${unknown}"`);
  if (v['allow-warnings'] && command !== 'preflight') throw new UsageError('--allow-warnings only goes with preflight');
  if (v.folder && v.feature) throw new UsageError('Use --folder or --feature, not both');
  if (v.cert && !v.key) throw new UsageError('--cert needs --key');
  if (v.key && !v.cert) throw new UsageError('--key needs --cert');
  const vars = (v.var || []).map(parseVar);
  const network = {
    ...(v.insecure && { insecure: true }),
    ...(v['ca-file'] && { caFile: v['ca-file'] }),
    ...(v.cert && { certFile: v.cert, keyFile: v.key, pfxFile: '' }),
    ...(v.pfx && { pfxFile: v.pfx, certFile: '', keyFile: '' }),
    ...(v.proxy && { proxy: v.proxy }),
    ...(v.http2 && { http2: true }),
  };
  return {
    command: saved?.command || command,
    project: command === 'run' ? rest[0] || null : null,
    place: v.project ?? null,
    name: saved?.name || (command === 'preflight' ? rest[0] : null), // of the check, pipeline, task or snapshot set
    files: saved?.files || [],
    out: v.out || null,
    label: v.label || '',
    allow,
    allowEmpty: !!v['allow-empty'],
    pairs: !!v.pairs,
    allowWarnings: !!v['allow-warnings'],
    dataDir: v.data || null,
    config: v.config || null,
    env: v.env ?? null,
    folder: v.folder ?? null,
    feature: v.feature ?? null,
    iterations: int(v.iterations, 'iterations', 1) ?? 1,
    dataFile: v['data-file'] || null,
    delayMs: int(v.delay, 'delay', 0) ?? 0,
    bail: !!v.bail,
    vars,
    network,
    junit: v.junit || null,
    json: v.json || null,
    verbose: !!v.verbose,
    color: !v['no-color'],
  };
}
