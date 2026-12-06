// Two small video-only container writers for frames encoded with WebCodecs:
// MP4 (H.264 in AVCC form) and WebM (VP9 / VP8). Everything is held in memory
// and written as one Blob. Frames must arrive in presentation order (WebCodecs
// encoders are configured without frame reordering).
//
// chunk: { data: Uint8Array, key: boolean }   — one per frame, constant frame rate.

const te = new TextEncoder();

function concat(parts) {
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

// ---------------------------------------------------------------- MP4

const u8 = (...v) => new Uint8Array(v);
const u16 = v => u8((v >> 8) & 255, v & 255);
const u32 = v => u8((v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255);
const str = s => te.encode(s);
const zeros = n => new Uint8Array(n);

function box(type, ...payload) {
  const body = concat(payload);
  return concat([u32(body.length + 8), str(type), body]);
}
const fullBox = (type, version, flags, ...payload) => box(type, u8(version, (flags >> 16) & 255, (flags >> 8) & 255, flags & 255), ...payload);

const MATRIX = concat([u32(0x10000), u32(0), u32(0), u32(0), u32(0x10000), u32(0), u32(0), u32(0), u32(0x40000000)]);

/** H.264 samples (length-prefixed NAL units) + the encoder's AVCDecoderConfigurationRecord, written as an MP4 Blob. */
export function muxMp4({ chunks, description, width, height, fps }) {
  const timescale = fps * 1000, delta = 1000;
  const n = chunks.length, duration = n * delta;
  let dataSize = 0;
  for (const c of chunks) dataSize += c.data.length;
  if (dataSize > 0xfff00000) throw new Error('The video is too large for a single MP4 file.');

  const ftyp = box('ftyp', str('isom'), u32(0x200), str('isom'), str('iso2'), str('avc1'), str('mp41'));

  const avc1 = box('avc1',
    zeros(6), u16(1),                       // reserved, data reference index
    zeros(16),                              // pre-defined / reserved
    u16(width), u16(height),
    u32(0x00480000), u32(0x00480000),       // 72 dpi
    u32(0), u16(1),                         // reserved, frames per sample
    zeros(32),                              // compressor name
    u16(0x0018), u16(0xffff),               // depth, pre-defined
    box('avcC', description));
  const stsd = fullBox('stsd', 0, 0, u32(1), avc1);
  const stts = fullBox('stts', 0, 0, u32(1), u32(n), u32(delta));
  const keys = [];
  chunks.forEach((c, i) => { if (c.key) keys.push(i + 1); });
  const stss = fullBox('stss', 0, 0, u32(keys.length), ...keys.map(u32));
  const stsc = fullBox('stsc', 0, 0, u32(1), u32(1), u32(n), u32(1));     // one chunk holding every sample
  const stsz = fullBox('stsz', 0, 0, u32(0), u32(n), ...chunks.map(c => u32(c.data.length)));
  const moovFor = offset => {
    const stco = fullBox('stco', 0, 0, u32(1), u32(offset));
    const stbl = box('stbl', stsd, stts, stss, stsc, stsz, stco);
    const dinf = box('dinf', fullBox('dref', 0, 0, u32(1), fullBox('url ', 0, 1)));
    const minf = box('minf', fullBox('vmhd', 0, 1, zeros(8)), dinf, stbl);
    const mdhd = fullBox('mdhd', 0, 0, u32(0), u32(0), u32(timescale), u32(duration), u16(0x55c4), u16(0));
    const hdlr = fullBox('hdlr', 0, 0, u32(0), str('vide'), zeros(12), str('VideoHandler\0'));
    const mdia = box('mdia', mdhd, hdlr, minf);
    const tkhd = fullBox('tkhd', 0, 3, u32(0), u32(0), u32(1), u32(0), u32(duration), zeros(8), u16(0), u16(0), u16(0), u16(0), MATRIX, u32(width << 16), u32(height << 16));
    const mvhd = fullBox('mvhd', 0, 0, u32(0), u32(0), u32(timescale), u32(duration), u32(0x10000), u16(0x100), zeros(10), MATRIX, zeros(24), u32(2));
    return box('moov', mvhd, box('trak', tkhd, mdia));
  };
  // moov goes before the media data ("fast start"); its size does not depend on the offset it stores.
  const moov = moovFor(ftyp.length + moovFor(0).length + 8);
  const mdatHead = concat([u32(dataSize + 8), str('mdat')]);
  return new Blob([ftyp, moov, mdatHead, ...chunks.map(c => c.data)], { type: 'video/mp4' });
}

// ---------------------------------------------------------------- WebM

function vint(n) {
  // EBML data size: smallest width that can hold n (the all-ones value is reserved).
  for (let len = 1; len <= 8; len++) {
    if (n < 2 ** (7 * len) - 1) {
      const out = new Uint8Array(len);
      let v = n;
      for (let i = len - 1; i >= 0; i--) { out[i] = v % 256; v = Math.floor(v / 256); }
      out[0] |= 1 << (8 - len);
      return out;
    }
  }
  throw new Error('EBML size too large');
}
function uintBytes(n, fixed = 0) {
  const bytes = [];
  let v = n;
  do { bytes.unshift(v % 256); v = Math.floor(v / 256); } while (v > 0);
  while (bytes.length < fixed) bytes.unshift(0);
  return new Uint8Array(bytes);
}
const idBytes = id => uintBytes(id);
const elem = (id, ...payload) => { const body = concat(payload); return concat([idBytes(id), vint(body.length), body]); };
const eUint = (id, n, fixed = 0) => elem(id, uintBytes(n, fixed));
const eStr = (id, s) => elem(id, te.encode(s));
function eFloat(id, v) {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setFloat64(0, v);
  return elem(id, b);
}

/** VP9 / VP8 frames written as a WebM Blob, with a cue point for every cluster so players can seek. */
export function muxWebm({ chunks, codec, width, height, fps }) {
  const ms = i => Math.round((i * 1000) / fps);
  const header = elem(0x1a45dfa3,
    eUint(0x4286, 1), eUint(0x42f7, 1), eUint(0x42f2, 4), eUint(0x42f3, 8),
    eStr(0x4282, 'webm'), eUint(0x4287, 4), eUint(0x4285, 2));
  const info = elem(0x1549a966,
    eUint(0x2ad7b1, 1000000), eStr(0x4d80, 'Sakura Arena'), eStr(0x5741, 'Sakura Arena'), eFloat(0x4489, ms(chunks.length)));
  const tracks = elem(0x1654ae6b, elem(0xae,
    eUint(0xd7, 1), eUint(0x73c5, 1), eUint(0x9c, 0), eStr(0x22b59c, 'und'),
    eStr(0x86, codec === 'vp8' ? 'V_VP8' : 'V_VP9'), eUint(0x83, 1), eUint(0x23e383, Math.round(1e9 / fps)),
    elem(0xe0, eUint(0xb0, width), eUint(0xba, height))));

  // A new cluster at every key frame.
  const clusters = [];
  let cur = null;
  chunks.forEach((c, i) => {
    const t = ms(i);
    if (!cur || c.key || t - cur.time > 30000) { cur = { time: t, blocks: [] }; clusters.push(cur); }
    const rel = t - cur.time;
    cur.blocks.push(concat([idBytes(0xa3), vint(c.data.length + 4), u8(0x81, (rel >> 8) & 255, rel & 255, c.key ? 0x80 : 0), c.data]));
  });
  const built = clusters.map(cl => ({ time: cl.time, bytes: elem(0x1f43b675, eUint(0xe7, cl.time), ...cl.blocks) }));

  // Cues sit before the clusters; fixed-width numbers keep their size independent of the positions they hold.
  const cuesFor = positions => elem(0x1c53bb6b, ...built.map((cl, i) => elem(0xbb, eUint(0xb3, cl.time, 8), elem(0xb7, eUint(0xf7, 1), eUint(0xf1, positions[i], 8)))));
  const cuesSize = cuesFor(built.map(() => 0)).length;
  const positions = [];
  let pos = info.length + tracks.length + cuesSize;
  for (const cl of built) { positions.push(pos); pos += cl.bytes.length; }
  const cues = cuesFor(positions);

  const segmentSize = pos;
  const sizeField = new Uint8Array(8);
  let v = segmentSize;
  for (let i = 7; i >= 1; i--) { sizeField[i] = v % 256; v = Math.floor(v / 256); }
  sizeField[0] = 0x01;
  return new Blob([header, idBytes(0x18538067), sizeField, info, tracks, cues, ...built.map(b => b.bytes)], { type: 'video/webm' });
}
