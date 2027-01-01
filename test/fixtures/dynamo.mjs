// DynamoDB for the stand-in in aws.mjs: two made-up tables, answered in AWS's own form.
const no = (code, message = `${code} was said`) => ({ status: 400, o: { __type: `com.amazonaws.dynamodb.v20120810#${code}`, message } });
const key = (HASH, RANGE) => [{ AttributeName: HASH, KeyType: 'HASH' }, ...(RANGE ? [{ AttributeName: RANGE, KeyType: 'RANGE' }] : [])];
const two = (n) => String(n).padStart(2, '0');

export function dynamo(state) {
  const orders = Array.from({ length: 120 }, (_x, i) => ({ customerId: { S: i < 110 ? 'C-2201' : 'C-1874' }, orderKey: { S: `2026-${two(1 + Math.floor(i / 10))}-${two(10 + (i % 10))}#${100400 + i}` }, status: { S: i % 3 ? 'SHIPPED' : 'PAID' }, total: { N: '48.20' }, lines: { L: [{ M: { sku: { S: 'B-19' }, quantity: { N: '1' } } }] }, ...(i % 2 && { address: { M: { city: { S: 'Utrecht' }, country: { S: 'NL' } } } }) }));
  const runs = [1, 2, 10].map((n) => ({ job: { N: String(n) }, big: { N: '12345678901234567890123456789012345678' }, tags: { SS: ['a', 'b'] }, raw: { B: 'AAEC' }, gone: { NULL: true }, ok: { BOOL: true } }));
  const tables = {
    'shop-orders': { items: orders, by: { '': ['customerId', 'orderKey'], 'by-status': ['status', 'orderKey'] }, about: { AttributeDefinitions: ['customerId', 'orderKey', 'status'].map((AttributeName) => ({ AttributeName, AttributeType: 'S' })), KeySchema: key('customerId', 'orderKey'), ItemCount: 120, TableSizeBytes: 96_300, GlobalSecondaryIndexes: [{ IndexName: 'by-status', KeySchema: key('status', 'orderKey'), Projection: { ProjectionType: 'KEYS_ONLY' }, IndexStatus: 'ACTIVE' }] } },
    'shop-job-runs': { items: runs, by: { '': ['job'] }, about: { AttributeDefinitions: [{ AttributeName: 'job', AttributeType: 'N' }], KeySchema: key('job'), ItemCount: 3, TableSizeBytes: 400 } },
  };
  const names = [...Object.keys(tables), ...Array.from({ length: 101 }, (_x, i) => `zz-${1000 + i}`)].sort();
  const raw = (v) => (v.N !== undefined ? +v.N : v.S ?? v.B);
  return function answer(op, a) {
    if (op === 'ListTables') { const from = a.ExclusiveStartTableName ? names.indexOf(a.ExclusiveStartTableName) + 1 : 0, some = names.slice(from, from + a.Limit); return { status: 200, o: { TableNames: some, ...(from + a.Limit < names.length && { LastEvaluatedTableName: some.at(-1) }) } }; }
    const t = tables[a.TableName]; if (!t || (a.IndexName && !t.by[a.IndexName])) return no('ResourceNotFoundException');
    if (state.full) return no('ProvisionedThroughputExceededException');
    if (op === 'DescribeTable') return { status: 200, o: { Table: { TableName: a.TableName, TableStatus: 'ACTIVE', ...t.about } } };
    const [hash, range] = t.by[a.IndexName || '']; let found = [...t.items];
    if (op === 'Query') {
      const n = a.ExpressionAttributeNames, v = Object.fromEntries(Object.entries(a.ExpressionAttributeValues).map(([k, x]) => [k, raw(x)])), c = a.KeyConditionExpression;
      if (n['#k0'] !== hash || (n['#s'] && n['#s'] !== range)) return no('ValidationException', 'Query condition missed key schema element');
      const m = /^#k0 = :k0(?: AND (?:begins_with\(#s, :s\)|#s (=|>=|<=|>|<|BETWEEN) :s(?: AND :t)?))?$/.exec(c); if (!m) return no('ValidationException', c);
      const fits = { '=': (x) => x === v[':s'], '>=': (x) => x >= v[':s'], '<=': (x) => x <= v[':s'], '>': (x) => x > v[':s'], '<': (x) => x < v[':s'], BETWEEN: (x) => x >= v[':s'] && x <= v[':t'] }[m[1]] || ((x) => x.startsWith(v[':s']));
      found = found.filter((i) => raw(i[hash]) === v[':k0'] && (!n['#s'] || fits(raw(i[range])))).sort((x, y) => (range && raw(x[range]) > raw(y[range]) ? 1 : -1)); if (!a.ScanIndexForward) found.reverse();
    } else if (op !== 'Scan') return no('UnknownOperationException');
    const from = a.ExclusiveStartKey ? found.findIndex((i) => JSON.stringify(i[range || hash]) === JSON.stringify(a.ExclusiveStartKey[range || hash])) + 1 : 0, some = found.slice(from, from + a.Limit), last = some.at(-1);
    return { status: 200, o: { Items: some, Count: some.length, ScannedCount: some.length, ConsumedCapacity: { TableName: a.TableName, CapacityUnits: 0.5 }, ...(from + a.Limit < found.length && { LastEvaluatedKey: { [hash]: last[hash], ...(range && { [range]: last[range] }) } }) } };
  };
}
