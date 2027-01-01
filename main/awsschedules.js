'use strict';
// What AWS starts by itself and when, for main/aws.js, which signs in, asks and says what went wrong. Its CALLS lists every request there is.
//
// Schedules are in two places: EventBridge Scheduler, and the older scheduled rules of EventBridge, which are always on its default bus. Both are only
// read. What a schedule hands to its job can hold secrets, so the page gets the names of the job, its queue and its definition, and nothing else of it.
// Working out the next start: renderer/shared/awscron.js.
// Must not require Electron at load time.
const { enc } = require('./awssign');

const PAGES = 20, AT_ONCE = 5; // of 100 schedules or rules; of the questions that take one schedule each
const USUAL = 5, RUN_PAGES = 5; // how many runs say how long a job usually takes; of 100 jobs, which AWS may fill less
const OVER = new Set(['SUCCEEDED', 'FAILED']);

const last = (arn) => String(arn || '').split('/').at(-1);
const ms = (seconds) => (seconds ? Math.round(+seconds * 1000) || 0 : 0);
// A definition without its version, as AWS filters jobs by
const bare = (definition) => last(definition).replace(/:\d+$/, '');
const field = (o, name) => { const k = Object.keys(o || {}).find((x) => x.toLowerCase() === name); return typeof o?.[k] === 'string' ? o[k] : ''; };
const json = (s) => { try { const o = JSON.parse(s); return o && typeof o === 'object' ? o : {}; } catch { return {}; } };

// What a target's address says it is: arn:aws:scheduler:::aws-sdk:batch:submitJob, or arn:aws:batch:…:job-queue/nightly
const SUBMIT = /^arn:[\w-]+:scheduler:::aws-sdk:batch:submitJob$/i;
const KINDS = { states: 'Step Functions', lambda: 'Lambda', ecs: 'ECS', glue: 'Glue', sqs: 'SQS', sns: 'SNS', batch: 'AWS Batch', events: 'EventBridge', sagemaker: 'SageMaker', codebuild: 'CodeBuild', codepipeline: 'CodePipeline', ssm: 'Systems Manager' };
const isBatch = (arn) => SUBMIT.test(arn) || /^arn:[\w-]+:batch:[^:]*:[^:]*:job-queue\//.test(arn);
function kindOf(arn) { const sdk = /:scheduler:::aws-sdk:(\w+):/i.exec(arn), service = (sdk?.[1] || String(arn).split(':')[2] || '').toLowerCase(); return KINDS[service] || service || 'unknown'; }
const jobOf = (arn, { name = '', queue = '', definition = '' } = {}) => ({ batch: isBatch(arn), kind: kindOf(arn), job: name, queue: last(queue), definition: last(definition), target: /aws-sdk:/i.test(arn) ? String(arn).split('aws-sdk:')[1] : String(arn).split(/[/:]/).at(-1) });

// → { key, from: 'scheduler' | 'rule', name, group, on, expression, zone, start, end, base (when a rate began to count, 0 = AWS doesn't say), flexible: minutes, batch, kind, job, queue, definition, target }
function scheduleOf(s) {
  const t = s.Target || {}, input = json(t.Input), start = ms(s.StartDate);
  return { key: `scheduler ${s.GroupName || 'default'}/${s.Name}`, from: 'scheduler', name: s.Name, group: s.GroupName || 'default', on: s.State !== 'DISABLED', expression: s.ScheduleExpression || '', zone: s.ScheduleExpressionTimezone || 'UTC',
    start, end: ms(s.EndDate), base: start || ms(s.CreationDate), flexible: s.FlexibleTimeWindow?.Mode === 'FLEXIBLE' ? +s.FlexibleTimeWindow.MaximumWindowInMinutes || 0 : 0,
    ...jobOf(t.Arn, SUBMIT.test(t.Arn) ? { name: field(input, 'jobname'), queue: field(input, 'jobqueue'), definition: field(input, 'jobdefinition') } : {}) };
}
const ruleOf = (r, t) => ({ key: `rule ${r.Name}/${t.Id}`, from: 'rule', name: r.Name, group: '', on: r.State !== 'DISABLED', expression: r.ScheduleExpression, zone: 'UTC', start: 0, end: 0, base: 0, flexible: 0,
  ...jobOf(t.Arn, t.BatchParameters ? { name: t.BatchParameters.JobName, queue: t.Arn, definition: t.BatchParameters.JobDefinition } : {}) });

const median = (list) => { const s = [...list].sort((a, b) => a - b); return s.length ? s[Math.floor((s.length - 1) / 2)] : 0; };

// Does fn for each, a few at a time. What fails ends it.
async function each(list, fn) { const left = [...list]; await Promise.all(Array.from({ length: AT_ONCE }, async () => { while (left.length) await fn(left.shift()); })); }

// send, call: main/aws.js's. jobs(at, args): one page of ListJobs. → operations for its page, by name
function scheduleOps({ send, call, jobs, homeRegion, regionOf, otherAddress, endpoint }) {
  async function ask(at, op, path, query = {}) {
    const region = regionOf(homeRegion(at)), q = Object.entries(query).filter(([, v]) => v).map(([k, v]) => `${k}=${enc(String(v))}`).join('&');
    const said = (await send(at, op, { url: `${endpoint('scheduler', region, otherAddress(at))}${path}${q ? `?${q}` : ''}`, region })).body.toString('utf8');
    try { return JSON.parse(said); } catch { throw new Error('This is not AWS\'s answer: is there a proxy or sign-in page in between?'); }
  }
  const SOURCES = {
    async scheduler(at, all, put) {
      const found = []; let next = '';
      for (let i = 0; i < PAGES && (!i || next); i++) { const r = await ask(at, 'ListSchedules', '/schedules', { MaxResults: 100, NextToken: next }); found.push(...(r.Schedules || [])); next = r.NextToken || ''; }
      // The list doesn't say when they start, so each one is asked for.
      await each(found.filter((s) => all || isBatch(s.Target?.Arn)), async (s) => {
        try { put(scheduleOf(await ask(at, 'GetSchedule', `/schedules/${enc(s.Name)}`, { groupName: s.GroupName }))); } catch (err) { if (err.code !== 'ResourceNotFoundException') throw err; } // deleted meanwhile
      });
      return { more: !!next };
    },
    async rule(at, all, put) {
      const found = []; let NextToken = '';
      for (let i = 0; i < PAGES && (!i || NextToken); i++) { const r = await call(at, 'ListRules', { Limit: 100, ...(NextToken && { NextToken }) }); found.push(...(r.Rules || []).filter((x) => x.ScheduleExpression)); NextToken = r.NextToken || ''; }
      await each(found, async (rule) => {
        let r; try { r = await call(at, 'ListTargetsByRule', { Rule: rule.Name }); } catch (err) { if (err.code === 'ResourceNotFoundException') return; throw err; }
        for (const t of r.Targets || []) if (all || isBatch(t.Arn)) put(ruleOf(rule, t));
      });
      return { more: !!NextToken };
    },
  };
  return {
    // all: also what starts something other than a Batch job. What one of the two places answers is kept when the other can't be read.
    // → { schedules, sources: { scheduler, rule: { ok, denied, error, more } } }
    async schedules({ all = false, ...at }) {
      const schedules = [], sources = {};
      await Promise.all(Object.entries(SOURCES).map(async ([name, read]) => {
        try { sources[name] = { ok: true, denied: false, error: '', ...await read(at, all === true, (s) => schedules.push(s)) }; } catch (err) { if (err.signIn) throw err; sources[name] = { ok: false, denied: !!err.denied, error: err.message, more: false }; }
      }));
      return { schedules: schedules.sort((a, b) => a.key.localeCompare(b.key)), sources };
    },
    // The newest runs of a job definition in a queue, whoever started them and whatever they were called.
    // → { going: [{ id, name, status, since }], usual: ms (0 = not known), of: how many runs say so, last: when the newest one was made }
    async jobRuns({ queue, definition, ...at }) {
      const found = [], good = () => found.filter((j) => j.status === 'SUCCEEDED' && j.started && j.stopped > j.started); let nextToken = '';
      for (let i = 0; i < RUN_PAGES && (!i || nextToken) && good().length < USUAL; i++) { const r = await jobs(at, { jobQueue: last(queue), maxResults: 100, filters: [{ name: 'JOB_DEFINITION', values: [bare(definition)] }], ...(nextToken && { nextToken }) }); found.push(...r.jobs); nextToken = r.next; }
      const sortedJobs = found.sort((a, b) => b.created - a.created), took = good().slice(0, USUAL).map((j) => j.stopped - j.started);
      return { going: sortedJobs.filter((j) => !OVER.has(j.status)).map((j) => ({ id: j.id, name: j.name, status: j.status, since: j.started || j.created })), usual: median(took), of: took.length, last: sortedJobs[0]?.created || 0 };
    },
  };
}

module.exports = { scheduleOps, scheduleOf, ruleOf, isBatch };
