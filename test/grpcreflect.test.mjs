// gRPC without a .proto file: main/grpcreflect.js and grpcDescribe / grpcCall against local servers with reflection.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const proto = require('../main/protocols.js');
const grpc = require('@grpc/grpc-js');
const protoLoader = require('@grpc/proto-loader');
const descriptor = require('protobufjs/ext/descriptor');

const PETS = `syntax = "proto3";
package pets.v1;
import "shared/owner.proto";
import "google/protobuf/timestamp.proto";
enum Kind { KIND_UNSPECIFIED = 0; DOG = 1; }
message GetPetRequest { string id = 1; optional int32 depth = 2; oneof by { string tag = 3; int64 chip = 4; } }
message Pet { string id = 1; Kind kind = 2; shared.Owner owner = 3; int64 born_at = 4; map<string, string> labels = 5; google.protobuf.Timestamp seen = 6; repeated int32 weights = 7; }
service PetService {
  rpc GetPet (GetPetRequest) returns (Pet);
  rpc ListPets (GetPetRequest) returns (stream Pet);
  rpc Chat (stream Pet) returns (stream Pet);
}
service Admin { rpc Reset (GetPetRequest) returns (Pet); }`;
const OWNER = 'syntax = "proto3"; package shared; message Owner { string full_name = 1; }';

const REFLECTION = (pkg) => `syntax = "proto3"; package ${pkg};
service ServerReflection { rpc ServerReflectionInfo(stream ServerReflectionRequest) returns (stream ServerReflectionResponse); }
message ServerReflectionRequest { string host = 1; oneof message_request { string file_by_filename = 3; string file_containing_symbol = 4; ExtensionRequest file_containing_extension = 5; string all_extension_numbers_of_type = 6; string list_services = 7; } }
message ExtensionRequest { string containing_type = 1; int32 extension_number = 2; }
message ServerReflectionResponse { string valid_host = 1; ServerReflectionRequest original_request = 2; oneof message_response { FileDescriptorResponse file_descriptor_response = 4; ListServiceResponse list_services_response = 6; ErrorResponse error_response = 7; } }
message FileDescriptorResponse { repeated bytes file_descriptor_proto = 1; }
message ListServiceResponse { repeated ServiceResponse service = 1; }
message ServiceResponse { string name = 1; }
message ErrorResponse { int32 error_code = 1; string error_message = 2; }`;

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reflect-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
fs.mkdirSync(path.join(dir, 'shared'));
const write = (name, text) => { fs.writeFileSync(path.join(dir, name), text); return path.join(dir, name); };
write('shared/owner.proto', OWNER);
const petsFile = write('pets.proto', PETS);
const load = (file) => protoLoader.loadSync(file, { keepCase: true, longs: String, enums: String, defaults: true, oneofs: true, includeDirs: [dir] });

// protoc's descriptors for the files above, as a real server holds them.
const DESCRIPTORS = new Map(Object.entries({
  'shared/owner.proto': 'ChJzaGFyZWQvb3duZXIucHJvdG8SBnNoYXJlZCIkCgVPd25lchIbCglmdWxsX25hbWUYASABKAlSCGZ1bGxOYW1lYgZwcm90bzM=',
  'google/protobuf/timestamp.proto': 'Ch9nb29nbGUvcHJvdG9idWYvdGltZXN0YW1wLnByb3RvEg9nb29nbGUucHJvdG9idWYiOwoJVGltZXN0YW1wEhgKB3NlY29uZHMYASABKANSB3NlY29uZHMSFAoFbmFub3MYAiABKAVSBW5hbm9zQoUBChNjb20uZ29vZ2xlLnByb3RvYnVmQg5UaW1lc3RhbXBQcm90b1ABWjJnb29nbGUuZ29sYW5nLm9yZy9wcm90b2J1Zi90eXBlcy9rbm93bi90aW1lc3RhbXBwYvgBAaICA0dQQqoCHkdvb2dsZS5Qcm90b2J1Zi5XZWxsS25vd25UeXBlc2IGcHJvdG8z',
  'pets.proto': 'CgpwZXRzLnByb3RvEgdwZXRzLnYxGhJzaGFyZWQvb3duZXIucHJvdG8aH2dvb2dsZS9wcm90b2J1Zi90aW1lc3RhbXAucHJvdG8idAoNR2V0UGV0UmVxdWVzdBIOCgJpZBgBIAEoCVICaWQSGQoFZGVwdGgYAiABKAVIAVIFZGVwdGiIAQESEgoDdGFnGAMgASgJSABSA3RhZxIUCgRjaGlwGAQgASgDSABSBGNoaXBCBAoCYnlCCAoGX2RlcHRoIq0CCgNQZXQSDgoCaWQYASABKAlSAmlkEiEKBGtpbmQYAiABKA4yDS5wZXRzLnYxLktpbmRSBGtpbmQSIwoFb3duZXIYAyABKAsyDS5zaGFyZWQuT3duZXJSBW93bmVyEhcKB2Jvcm5fYXQYBCABKANSBmJvcm5BdBIwCgZsYWJlbHMYBSADKAsyGC5wZXRzLnYxLlBldC5MYWJlbHNFbnRyeVIGbGFiZWxzEi4KBHNlZW4YBiABKAsyGi5nb29nbGUucHJvdG9idWYuVGltZXN0YW1wUgRzZWVuEhgKB3dlaWdodHMYByADKAVSB3dlaWdodHMaOQoLTGFiZWxzRW50cnkSEAoDa2V5GAEgASgJUgNrZXkSFAoFdmFsdWUYAiABKAlSBXZhbHVlOgI4ASolCgRLaW5kEhQKEEtJTkRfVU5TUEVDSUZJRUQQABIHCgNET0cQATKYAQoKUGV0U2VydmljZRIuCgZHZXRQZXQSFi5wZXRzLnYxLkdldFBldFJlcXVlc3QaDC5wZXRzLnYxLlBldBIyCghMaXN0UGV0cxIWLnBldHMudjEuR2V0UGV0UmVxdWVzdBoMLnBldHMudjEuUGV0MAESJgoEQ2hhdBIMLnBldHMudjEuUGV0GgwucGV0cy52MS5QZXQoATABMjYKBUFkbWluEi0KBVJlc2V0EhYucGV0cy52MS5HZXRQZXRSZXF1ZXN0GgwucGV0cy52MS5QZXRiBnByb3RvMw==',
}).map(([name, b64]) => [name, Buffer.from(b64, 'base64')]));

// The same files as Node's @grpc/reflection sends them: named after the package, no imports listed, relative type names.
const nodeRoot = new (require('protobufjs').Root)();
nodeRoot.resolvePath = (_from, target) => path.join(dir, target);
const NODE_FILES = nodeRoot.loadSync('pets.proto', { keepCase: true }).toDescriptor('proto3').file
  .map((f) => Buffer.from(descriptor.FileDescriptorProto.encode(f).finish()));

// opts: version, withImports (send the imports along), node (answer like @grpc/reflection), listed (service names), token (required metadata), seen (questions asked)
async function serve(t, { version = 'v1', withImports = false, node = false, listed = ['pets.v1.PetService', 'pets.v1.Admin', `grpc.reflection.${version}.ServerReflection`], token = '', seen = [], reflection = true, hang = false } = {}) {
  const server = new grpc.Server();
  const def = load(petsFile);
  const pet = (id, extra) => ({ id, kind: 'DOG', owner: { full_name: 'Ann' }, born_at: '9007199254740993', labels: { a: 'b' }, seen: { seconds: '5' }, weights: [1, 2], ...extra });
  server.addService(def['pets.v1.PetService'], {
    GetPet(call, cb) { cb(null, pet(call.request.id, { labels: { by: call.request.by || '', chip: String(call.request.chip) } })); },
    ListPets(call) { call.write(pet('1')); call.write(pet('2')); call.end(); },
    Chat(call) { call.on('data', (m) => call.write(m)); call.on('end', () => call.end()); },
  });
  const pkg = `grpc.reflection.${version}`;
  if (reflection) server.addService(load(write(`${version}.proto`, REFLECTION(pkg)))[`${pkg}.ServerReflection`], {
    ServerReflectionInfo(call) {
      if (token && call.metadata.get('authorization')[0] !== token) return call.emit('error', { code: grpc.status.UNAUTHENTICATED, details: 'who are you?' });
      call.on('data', (q) => {
        if (hang) return;
        const ask = q.message_request; seen.push(`${ask}:${q[ask]}`);
        const send = (names) => call.write({ file_descriptor_response: { file_descriptor_proto: names.map((n) => DESCRIPTORS.get(n)) } });
        const missing = () => call.write({ error_response: { error_code: 5, error_message: 'not found' } });
        if (ask === 'list_services') call.write({ list_services_response: { service: listed.map((name) => ({ name })) } });
        else if (ask === 'file_containing_symbol') { if (/^pets\.v1\.(PetService|Admin)$/.test(q[ask])) { if (node) call.write({ file_descriptor_response: { file_descriptor_proto: NODE_FILES } }); else send(withImports ? [...DESCRIPTORS.keys()].reverse() : ['pets.proto']); } else missing(); }
        else if (DESCRIPTORS.has(q[ask])) send([q[ask]]); else missing();
      });
      call.on('end', () => call.end());
    },
  });
  const port = await new Promise((r, j) => server.bindAsync('127.0.0.1:0', grpc.ServerCredentials.createInsecure(), (e, p) => (e ? j(e) : r(p))));
  t.after(() => server.forceShutdown());
  return `grpc://127.0.0.1:${port}`;
}

for (const opts of [{ version: 'v1' }, { version: 'v1alpha' }, { version: 'v1', withImports: true }, { version: 'v1', node: true }]) {
  test(`reflection ${opts.version}${opts.node ? ', as a Node server answers' : opts.withImports ? ', imports sent along' : ', imports asked for one by one'}: same description as the .proto file, and calls work`, async (t) => {
    const url = await serve(t, opts);
    const d = await proto.grpcDescribe({ url });
    assert.equal(d.address, url); assert.deepEqual(d.skipped, []);
    assert.deepEqual(d.services.map((s) => s.name), ['pets.v1.Admin', 'pets.v1.PetService']); // not reflection itself
    const fromFile = (await proto.grpcDescribe({ protoFile: petsFile, includeDirs: [dir] })).services;
    for (const s of d.services) assert.deepEqual(s, fromFile.find((x) => x.name === s.name));

    assert.deepEqual(JSON.parse(d.services[1].methods.find((m) => m.name === 'Chat').template), { id: '', kind: 'KIND_UNSPECIFIED', owner: { full_name: '' }, born_at: '0', labels: {}, seen: { seconds: '0', nanos: 0 }, weights: [0] });

    const call = (method, body) => proto.grpcCall({ id: 'r-' + method, url, body: JSON.stringify(body), grpc: { protoFile: '', service: 'pets.v1.PetService', method } });
    let res = await call('GetPet', { id: '7', chip: '12' });
    assert.equal(res.status, 200, res.statusText);
    const pet = JSON.parse(res.body);
    assert.deepEqual([pet.id, pet.kind, pet.owner, pet.born_at, pet.labels, pet.seen.seconds, pet.weights], ['7', 'DOG', { full_name: 'Ann' }, '9007199254740993', { by: 'chip', chip: '12' }, '5', [1, 2]]);
    res = await call('ListPets', {});
    assert.deepEqual(JSON.parse(res.body).map((p) => p.id), ['1', '2']);
    res = await call('Chat', [{ id: 'a' }, { id: 'b' }]);
    assert.deepEqual(JSON.parse(res.body).map((p) => p.id), ['a', 'b']);
  });
}

test('reflection: a send asks only for its own service, and soon after doesn\'t ask again', async (t) => {
  const seen = [], url = await serve(t, { seen });
  const send = () => proto.grpcCall({ id: 'once', url, body: '{}', grpc: { service: 'pets.v1.PetService', method: 'GetPet' } });
  await send(); await send();
  assert.deepEqual(seen, ['file_containing_symbol:pets.v1.PetService', 'file_by_filename:shared/owner.proto', 'file_by_filename:google/protobuf/timestamp.proto']);
  await proto.grpcDescribe({ url }); // Load always asks
  assert.ok(seen.includes('list_services:*'));
});

test('reflection: metadata is sent, and a refusal is reported with its status', async (t) => {
  const url = await serve(t, { token: 'Bearer abc' });
  await assert.rejects(proto.grpcDescribe({ url }), /who are you/);
  const grpcOpts = { service: 'pets.v1.PetService', method: 'GetPet' };
  const refused = await proto.grpcCall({ id: 'no', url, body: '{}', grpc: grpcOpts });
  assert.deepEqual([refused.status, refused.grpcCode], [401, 16]);
  assert.equal((await proto.grpcDescribe({ url, headers: { Authorization: 'Bearer abc' } })).services.length, 2);
  assert.equal((await proto.grpcCall({ id: 'yes', url, headers: { Authorization: 'Bearer abc' }, body: '{}', grpc: grpcOpts })).status, 200);
});

test('reflection: a service the server can\'t describe is left out, the others still load', async (t) => {
  const url = await serve(t, { listed: ['gone.v1.Old', 'pets.v1.PetService'] });
  const d = await proto.grpcDescribe({ url });
  assert.deepEqual(d.services.map((s) => s.name), ['pets.v1.PetService']);
  assert.deepEqual(d.skipped, ['The server has no service gone.v1.Old']);
});

test('reflection: turned off, unknown names, unreachable, timeout and cancel', async (t) => {
  const off = await serve(t, { reflection: false });
  const pick = (service = 'pets.v1.PetService', method = 'GetPet') => ({ service, method });
  await assert.rejects(proto.grpcDescribe({ url: off }), /doesn't offer reflection/);
  await assert.rejects(proto.grpcCall({ id: 'e1', url: off, body: '{}', grpc: pick() }), /doesn't offer reflection/);
  // With a .proto file the same server still works.
  assert.equal((await proto.grpcCall({ id: 'e2', url: off, body: '{}', grpc: { ...pick(), protoFile: petsFile, includeDirs: [dir] } })).status, 200);

  const url = await serve(t);
  await assert.rejects(proto.grpcCall({ id: 'e3', url, body: '{}', grpc: pick('pets.v1.Nope') }), /no service pets\.v1\.Nope/);
  await assert.rejects(proto.grpcCall({ id: 'e4', url, body: '{}', grpc: pick(undefined, 'Nope') }), /Method Nope isn't in/);
  await assert.rejects(proto.grpcCall({ id: 'e5', url, body: '{}', grpc: {} }), /Choose a method first/);
  assert.equal((await proto.grpcCall({ id: 'e6', url: 'grpc://127.0.0.1:1', body: '{}', timeoutMs: 2000, grpc: pick() })).status, 503);

  const slow = await serve(t, { hang: true });
  assert.equal((await proto.grpcCall({ id: 'e7', url: slow, body: '{}', timeoutMs: 200, grpc: pick() })).grpcCode, grpc.status.DEADLINE_EXCEEDED);
  const pending = proto.grpcCall({ id: 'e8', url: slow, body: '{}', grpc: pick() });
  setTimeout(() => proto.grpcCancel({ id: 'e8' }), 100);
  assert.equal((await pending).grpcCode, grpc.status.CANCELLED);
});
