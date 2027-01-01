// EventBridge Scheduler and EventBridge rules for the stand-in in aws.mjs. state.denied takes the names of the requests.
const SDK = 'arn:aws:scheduler:::aws-sdk', QUEUE = 'arn:aws:batch:eu-west-1:123456789012:job-queue/nightly', DEF = 'arn:aws:batch:eu-west-1:123456789012:job-definition';
const no = (code) => ({ status: code === 'AccessDeniedException' ? 403 : 404, o: { message: `${code} was said` }, type: code });
export const one = (Name, ScheduleExpression, more = {}, GroupName = 'default') => ({ Name, GroupName, ScheduleExpression, State: 'ENABLED', CreationDate: 1767225600.5, FlexibleTimeWindow: { Mode: 'OFF' },
  Target: { Arn: `${SDK}:batch:submitJob`, RoleArn: 'arn:aws:iam::123456789012:role/x', Input: JSON.stringify({ JobName: Name.replace('-nightly', ''), JobQueue: QUEUE, JobDefinition: 'orders', Parameters: { password: 'hunter2hunter2' } }) }, ...more });

export function schedules(state) {
  const made = [one('orders-export-nightly', 'cron(0 2 * * ? *)'), one('late', 'cron(30 6 ? * MON-FRI *)', { ScheduleExpressionTimezone: 'America/New_York', FlexibleTimeWindow: { Mode: 'FLEXIBLE', MaximumWindowInMinutes: 15 } }, 'shop'),
    one('off', 'rate(6 hours)', { State: 'DISABLED' }), one('flow', 'rate(1 day)', { Target: { Arn: 'arn:aws:states:eu-west-1:123456789012:stateMachine:month-end', Input: '{"token":"hunter2hunter2"}' } }), one('gone', 'rate(1 day)')];
  const list = () => [...made, ...(state.more || [])];
  const rules = [{ Name: 'stock-sync', ScheduleExpression: 'rate(6 hours)', State: 'ENABLED' }, { Name: 'on-upload', EventPattern: '{}', State: 'ENABLED' }, { Name: 'ping', ScheduleExpression: 'rate(5 minutes)', State: 'ENABLED' }];
  const targets = { 'stock-sync': [{ Id: '1', Arn: QUEUE, Input: '{"password":"hunter2hunter2"}', BatchParameters: { JobName: 'stock-sync', JobDefinition: `${DEF}/stock:3` } }], ping: [{ Id: '1', Arn: 'arn:aws:lambda:eu-west-1:123456789012:function:ping' }] };
  return {
    // Pages of two
    scheduler(req) {
      const all = list(), u = new URL(req.url, 'http://x'), name = /^\/schedules\/(.+)$/.exec(u.pathname)?.[1];
      if (state.denied.has(name ? 'GetSchedule' : 'ListSchedules')) return no('AccessDeniedException');
      if (name) { const s = all.find((x) => x.Name === name && x.GroupName === u.searchParams.get('groupName') && name !== 'gone'); return s ? { status: 200, o: s } : no('ResourceNotFoundException'); }
      const n = +u.searchParams.get('NextToken') || 0;
      return { status: 200, o: { Schedules: all.slice(n, n + 2).map(({ Name, GroupName, State, Target }) => ({ Name, GroupName, State, Target: { Arn: Target.Arn } })), ...(all.length > n + 2 && { NextToken: String(n + 2) }) } };
    },
    events(op, a) {
      if (state.denied.has(op)) return { status: 400, o: { __type: 'AccessDeniedException', message: 'no' } };
      if (op === 'ListTargetsByRule') return { status: 200, o: { Targets: targets[a.Rule] || [] } };
      const n = +a.NextToken || 0; return { status: 200, o: { Rules: rules.slice(n, n + 2), ...(rules.length > n + 2 && { NextToken: String(n + 2) }) } };
    },
  };
}
