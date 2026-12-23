'use strict';
// gRPC server reflection: asks a server which services it has and for the descriptors behind them, so
// calls work without a .proto file. Speaks grpc.reflection.v1, or v1alpha to servers that only know that.
const protobuf = require('protobufjs');
const descriptor = require('protobufjs/ext/descriptor');

// The parts of reflection.proto used here (v1 and v1alpha have the same messages).
const root = protobuf.parse(`syntax = "proto3";
message Request { string host = 1; oneof ask { string file_by_filename = 3; string file_containing_symbol = 4; string list_services = 7; } }
message Files { repeated bytes file_descriptor_proto = 1; }
message Service { string name = 1; }
message Services { repeated Service service = 1; }
message Failure { int32 error_code = 1; string error_message = 2; }
message Response { oneof answer { Files file_descriptor_response = 4; Services list_services_response = 6; Failure error_response = 7; } }`, { keepCase: true }).root;
const Request = root.lookupType('Request'), Response = root.lookupType('Response');

const PATHS = ['v1', 'v1alpha'].map((v) => `/grpc.reflection.${v}.ServerReflection/ServerReflectionInfo`);
const OWN = /^grpc\.reflection\./;
const NOT_FOUND = 5, UNIMPLEMENTED = 12, UNAVAILABLE = 14;

// ended: the stream itself failed (unreachable, unauthorized, timed out…), rather than one question.
const fail = (message, code, extra = {}) => Object.assign(new Error(message), { code, ...extra });

// One reflection stream. Questions are answered in order, so each waits for the one before it.
// → { ask(question) → Response, end() }
function open(client, path, metadata, options, onCall) {
  const call = client.makeBidiStreamRequest(path, (m) => Buffer.from(Request.encode(m).finish()), (b) => Response.decode(b), metadata, options);
  onCall(call);
  let waiting = null, ended = null;
  const stop = (err) => { ended ||= err; waiting?.reject(ended); waiting = null; };
  call.on('data', (m) => { waiting?.resolve(m); waiting = null; });
  call.on('error', (err) => stop(fail(err.details || err.message, err.code, { ended: true, metadata: err.metadata })));
  call.on('status', (s) => stop(fail(s.details || 'The server ended the reflection stream', s.code || UNAVAILABLE, { ended: true, metadata: s.metadata })));
  return {
    ask: (question) => new Promise((resolve, reject) => {
      if (ended) return reject(ended);
      waiting = { resolve, reject };
      call.write(Request.create(question));
    }),
    end: () => { if (!ended) call.end(); },
  };
}

// Runs fn(ask) over a reflection stream, with v1alpha when the server doesn't know v1.
async function withReflection({ client, metadata, options = {}, onCall = () => {} }, fn) {
  for (const path of PATHS) {
    const stream = open(client, path, metadata.clone(), { ...options, 'grpc.max_receive_message_length': -1 }, onCall);
    try { return await fn(stream.ask); } catch (err) {
      if (err.code !== UNIMPLEMENTED) throw err;
    } finally { stream.end(); }
  }
  throw fail("This server doesn't offer reflection, so it can't say which methods it has. Turn reflection on in the server, or choose a .proto file.", UNIMPLEMENTED);
}

const listServices = async (ask) => {
  const res = await ask({ list_services: '*' });
  if (res.error_response) throw fail(res.error_response.error_message || 'The server refused to list its services', res.error_response.error_code);
  return (res.list_services_response?.service || []).map((s) => s.name).filter((n) => !OWN.test(n)).sort();
};

// protobufjs's own copies of Google's common types, which .proto files load with: { name: type JSON } per file.
const COMMON = Object.values(protobuf.common).map((c) => c?.nested?.google?.nested?.protobuf?.nested).filter(Boolean);

// Does a field's type name mean this map entry of message? Absolute from protoc; Node servers send it relative.
const refersTo = (typeName, message, entry) => (typeName.startsWith('.') ? typeName.endsWith(`.${message}.${entry}`) : typeName === entry);

// FileDescriptorProtos → protobufjs JSON, for proto-loader's fromJSON. protobufjs reads descriptors with two
// losses, put right here: maps come out as lists of { key, value }, and defaults (proto2) as whole numbers.
function toJson(files) {
  const json = protobuf.Root.fromDescriptor(descriptor.FileDescriptorSet.create({ file: files })).toJSON();
  const { TYPE_DOUBLE, TYPE_FLOAT, TYPE_STRING } = descriptor.FieldDescriptorProto.Type;
  const fix = (message, at) => {
    for (const f of message.field) {
      const out = at.fields[f.name];
      if (f.defaultValue && f.type === TYPE_STRING) out.options.default = f.defaultValue;
      else if (f.defaultValue && [TYPE_DOUBLE, TYPE_FLOAT].includes(f.type) && Number.isFinite(+f.defaultValue)) out.options.default = +f.defaultValue;
    }
    for (const nested of message.nestedType) {
      const entry = at.nested[nested.name];
      if (!nested.options?.mapEntry) { fix(nested, entry); continue; }
      const field = message.field.find((f) => refersTo(f.typeName, message.name, nested.name));
      if (field) at.fields[field.name] = { keyType: entry.fields.key.type, type: entry.fields.value.type, id: field.number };
      delete at.nested[nested.name];
      delete at.options?.map_entry; // protobufjs marks the message holding the map instead of the entry
    }
  };
  for (const file of files) {
    const at = (file.package ? file.package.split('.') : []).reduce((ns, part) => ns.nested[part], json);
    for (const message of file.messageType) fix(message, at.nested[message.name]);
  }
  // The same JSON for Struct, Any… whether the methods come from a .proto file or the server.
  const google = json.nested?.google?.nested?.protobuf?.nested || {};
  for (const types of COMMON) if (Object.keys(types).some((name) => google[name])) Object.assign(google, structuredClone(types));
  return json;
}

// The service's file and everything it imports, as protobufjs JSON. Servers may send the imports along or
// only the file asked for; what's missing is asked for by name. Node servers (@grpc/reflection) send them along
// without saying which file imports which, so everything in the answer counts.
// files: name → { file: FileDescriptorProto, along: [names in the same answer] }, kept between calls on one stream.
async function serviceFiles(ask, service, files = new Map()) {
  const fetch = async (question, what) => {
    const res = await ask(question);
    if (res.error_response) {
      const { error_code: code, error_message: message } = res.error_response;
      throw fail(code === NOT_FOUND ? `The server has no ${what}` : message || `The server didn't describe ${what}`, code);
    }
    const got = (res.file_descriptor_response?.file_descriptor_proto || []).map((b) => descriptor.FileDescriptorProto.decode(b));
    for (const file of got) files.set(file.name, { file, along: got.map((f) => f.name) });
  };
  const [pkg, name] = [service.slice(0, Math.max(0, service.lastIndexOf('.'))), service.slice(service.lastIndexOf('.') + 1)];
  const holds = ({ file: f }) => (f.package || '') === pkg && f.service.some((s) => s.name === name);
  const find = () => [...files.values()].find(holds);
  if (!find()) await fetch({ file_containing_symbol: service }, `service ${service}`);
  const found = find();
  if (!found) throw fail(`The server's description of ${service} doesn't contain it`, NOT_FOUND);
  const wanted = new Set([found.file.name, ...found.along]);
  for (const file of wanted) { // grows while it's walked
    if (!files.has(file)) await fetch({ file_by_filename: file }, `file ${file}, which ${service} needs`);
    if (!files.has(file)) throw fail(`The server didn't send ${file}, which ${service} needs`, NOT_FOUND);
    for (const dep of files.get(file).file.dependency) wanted.add(dep);
  }
  return toJson([...wanted].map((f) => files.get(f).file));
}

module.exports = { withReflection, listServices, serviceFiles };
