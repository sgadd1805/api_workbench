'use strict';
// DynamoDB tables, for main/aws.js, which signs in, asks and says what went wrong. Its CALLS lists every request there is.
//
// Reading only, and little of it: reads use up what a table can take, and the programs that need it then have to wait. So items are found by
// their key (Query, PAGE at a time), and the only Scan is for the first FEW items, never for more.
// Must not require Electron at load time.
const PAGE = 50, FEW = 25, LISTS = 10; // items of one search; of a first look; requests for names, of 100 each

const fail = (message, more = {}) => Object.assign(new Error(message), more);
const NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i;
const COMPARE = { is: '=', from: '>=', to: '<=', after: '>', before: '<' };

function tableOf(name) {
  const t = String(name ?? '').trim(); if (!t) throw fail('Choose a table');
  if (!/^[\w.-]{3,255}$/.test(t)) throw fail(`${t.slice(0, 60)} is not a table's name`);
  return t;
}
// A key's value in AWS's own form. A binary one is typed as base64.
function valueOf(key, value) {
  const v = String(value ?? ''), type = ['S', 'N', 'B'].includes(key?.type) ? key.type : 'S'; if (!v) throw fail(`Fill in the value of ${key?.name}`);
  if (type === 'N' && !NUMBER.test(v.trim())) throw fail(`${key.name} is a number, and ${v.slice(0, 40)} isn't one`);
  return { [type]: type === 'N' ? v.trim() : v };
}
// keys: [{ name, type, value }], every one of the partition key. sort: { name, type, how, value, to }, or nothing for all of them.
function conditionOf(keys, sort) {
  if (!keys?.length) throw fail('Fill in the key');
  const names = {}, values = {}, all = keys.map((k, i) => { names[`#k${i}`] = k.name; values[`:k${i}`] = valueOf(k, k.value); return `#k${i} = :k${i}`; });
  if (sort?.name && String(sort.value ?? '')) {
    names['#s'] = sort.name; values[':s'] = valueOf(sort, sort.value);
    if (sort.how === 'between') { values[':t'] = valueOf(sort, sort.to); all.push('#s BETWEEN :s AND :t'); } else if (sort.how === 'begins') { if (sort.type === 'N') throw fail('Only text can begin with something'); all.push('begins_with(#s, :s)'); } else if (Object.hasOwn(COMPARE, sort.how)) all.push(`#s ${COMPARE[sort.how]} :s`); else throw fail('Choose how to compare');
  }
  return { KeyConditionExpression: all.join(' AND '), ExpressionAttributeNames: names, ExpressionAttributeValues: values };
}
// An index can have more than one attribute in each part of its key.
function keysOf(schema = [], types) { const part = (kind) => schema.filter((k) => k.KeyType === kind).map((k) => ({ name: k.AttributeName, type: types[k.AttributeName] || 'S' })); return { hash: part('HASH'), range: part('RANGE') }; }
function describe(t) {
  const types = Object.fromEntries((t.AttributeDefinitions || []).map((a) => [a.AttributeName, a.AttributeType]));
  const index = (i) => ({ name: i.IndexName, ...keysOf(i.KeySchema, types), part: !!i.Projection?.ProjectionType && i.Projection.ProjectionType !== 'ALL', ready: !i.IndexStatus || i.IndexStatus === 'ACTIVE' || i.IndexStatus === 'UPDATING' });
  return { name: t.TableName, status: t.TableStatus || '', items: +t.ItemCount || 0, bytes: +t.TableSizeBytes || 0, ...keysOf(t.KeySchema, types), indexes: [...(t.GlobalSecondaryIndexes || []), ...(t.LocalSecondaryIndexes || [])].map(index) };
}

// call: main/aws.js's. → operations for its page, by name
function dynamoOps({ call, homeRegion }) {
  const ask = async (at, op, table, args) => {
    try { return await call(at, op, { TableName: table, ...args }); } catch (err) {
      if (err.code === 'ResourceNotFoundException') throw fail(args?.IndexName ? `There is no index ${args.IndexName} on ${table} any more` : `There is no table ${table} in ${homeRegion(at)}`, { missing: true });
      if (/ThroughputExceeded|RequestLimitExceeded/.test(err.code || '')) throw fail('This table is being read as much as it can take right now. Nothing was asked again, to leave room for the programs that use it: try later.', { busy: true });
      throw err;
    }
  };
  const found = (r) => ({ items: r.Items || [], next: r.LastEvaluatedKey && Object.keys(r.LastEvaluatedKey).length ? r.LastEvaluatedKey : null, units: +r.ConsumedCapacity?.CapacityUnits || 0 });
  return {
    async ddbTables({ next, ...at }) {
      const tables = []; let from = String(next || '');
      for (let i = 0; i < LISTS && (!i || from); i++) { const r = await call(at, 'ListTables', { Limit: 100, ...(from && { ExclusiveStartTableName: from }) }); tables.push(...(r.TableNames || [])); from = r.LastEvaluatedTableName || ''; }
      return { tables, next: from };
    },
    async ddbTable({ table, ...at }) { const t = tableOf(table); return { item: describe((await ask(at, 'DescribeTable', t)).Table || {}) }; },
    // Items by their key, in the order of the sort key. next: where the last answer stopped
    async ddbFind({ table, index, keys, sort, last, next, ...at }) {
      const t = tableOf(table), IndexName = index ? tableOf(index) : '';
      return found(await ask(at, 'Query', t, { ...(IndexName && { IndexName }), ...conditionOf(keys, sort), Limit: PAGE, ScanIndexForward: !last, ReturnConsumedCapacity: 'TOTAL', ...(next && { ExclusiveStartKey: next }) }));
    },
    // A few items, in no order, to see what a table holds. There is no way to go on.
    async ddbFew({ table, index, ...at }) {
      const t = tableOf(table), IndexName = index ? tableOf(index) : '', r = found(await ask(at, 'Scan', t, { ...(IndexName && { IndexName }), Limit: FEW, ReturnConsumedCapacity: 'TOTAL' }));
      return { ...r, next: null, more: !!r.next };
    },
  };
}

module.exports = { dynamoOps, conditionOf, PAGE, FEW };
