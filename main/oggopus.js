'use strict';
// Opus packets as an Ogg file (RFC 3533, RFC 7845), written as they come: what has been written is always a file that plays,
// so nothing more than the last second is lost if the app stops.
const RATE = 48000; // Ogg Opus always counts in 48 kHz samples

const CRC = new Uint32Array(256).map((_x, i) => { let r = i << 24; for (let k = 0; k < 8; k++) r = r & 0x80000000 ? (r << 1) ^ 0x04c11db7 : r << 1; return r >>> 0; });
const crc = (buf) => { let c = 0; for (const b of buf) c = ((c << 8) ^ CRC[((c >>> 24) ^ b) & 0xff]) >>> 0; return c; };

// One page of whole packets. flags: 2 = first page, 4 = last page
function page({ packets, granule, serial, seq, flags = 0 }) {
  const lacing = packets.flatMap((p) => [...Array(Math.floor(p.length / 255)).fill(255), p.length % 255]);
  const head = Buffer.alloc(27 + lacing.length);
  head.write('OggS', 0); head[5] = flags;
  head.writeBigInt64LE(BigInt(granule), 6); head.writeUInt32LE(serial, 14); head.writeUInt32LE(seq, 18);
  head[26] = lacing.length; head.set(lacing, 27);
  const out = Buffer.concat([head, ...packets]);
  out.writeUInt32LE(crc(out), 22);
  return out;
}

// Mono Opus in packets of `samples` each. head() first, then add(packets) as they come, then end(). Each gives bytes to append.
function oggWriter({ serial, preSkip = 312, samples = 960 }) {
  let seq = 0, granule = 0;
  return {
    head() {
      const id = Buffer.alloc(19); id.write('OpusHead'); id[8] = 1; id[9] = 1; id.writeUInt16LE(preSkip, 10); id.writeUInt32LE(RATE, 12);
      const vendor = Buffer.from('API Workbench'), tags = Buffer.alloc(16 + vendor.length); tags.write('OpusTags'); tags.writeUInt32LE(vendor.length, 8); vendor.copy(tags, 12);
      return Buffer.concat([page({ packets: [id], granule: 0, serial, seq: seq++, flags: 2 }), page({ packets: [tags], granule: 0, serial, seq: seq++ })]);
    },
    add(packets) {
      const out = [];
      for (let i = 0; i < packets.length;) { // a page holds up to 255 pieces of 255 bytes
        const some = []; let pieces = 0;
        for (; i < packets.length; i++) { const n = Math.floor(packets[i].length / 255) + 1; if (some.length && pieces + n > 255) break; pieces += n; some.push(packets[i]); }
        granule += some.length * samples;
        out.push(page({ packets: some, granule, serial, seq: seq++ }));
      }
      return Buffer.concat(out);
    },
    end: () => page({ packets: [], granule, serial, seq: seq++, flags: 4 }),
  };
}

// A file's Opus packets, without its two headers. A page that was cut off ends it.
function packetsOf(file) {
  const out = []; let part = [], seen = 0;
  for (let at = 0; at + 27 <= file.length && file.toString('latin1', at, at + 4) === 'OggS';) {
    const n = file[at + 26]; let from = at + 27 + n, start = from;
    if (from > file.length) break;
    for (let i = 0; i < n; i++) {
      const len = file[at + 27 + i]; if (from + len > file.length) return out;
      from += len;
      if (len < 255) { part.push(file.subarray(start, from)); if (seen++ >= 2) out.push(part.length > 1 ? Buffer.concat(part) : part[0]); part = []; start = from; }
    }
    if (start < from) part.push(file.subarray(start, from));
    at = from;
  }
  return out;
}

// The length in seconds, from the last page in the file's tail. preSkip: samples that aren't played.
function secondsOf(tail, preSkip = 312) {
  for (let at = tail.lastIndexOf('OggS'); at >= 0; at = at ? tail.lastIndexOf('OggS', at - 1) : -1) {
    if (at + 27 > tail.length) continue;
    const g = Number(tail.readBigInt64LE(at + 6));
    if (g >= 0) return Math.max(0, (g - preSkip) / RATE);
  }
  return 0;
}

module.exports = { oggWriter, packetsOf, secondsOf, RATE };
