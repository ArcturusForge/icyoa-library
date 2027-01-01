// Just enough of the zip format: read stored and deflated files, write stored ones.
const TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n >>> 0;
});

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = TABLE[(crc ^ byte) & 255] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

const view = async (blob) => new DataView(await blob.arrayBuffer());

// Stops at the known size, because browsers refuse everything when a few stray bytes follow the data
async function inflate(data, size) {
  const reader = data.stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
  const chunks = [];
  let have = 0;
  try {
    while (have < size) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      have += value.byteLength;
    }
  } catch (error) {
    if (have < size) throw error;
  }
  reader.cancel().catch(() => {});
  return new Blob(chunks);
}

export async function readZip(blob) {
  const tail = await view(blob.slice(Math.max(0, blob.size - 65_557)));
  let end = tail.byteLength - 22;
  while (end >= 0 && tail.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error("This isn't a zip file, or it's damaged");
  let count = tail.getUint16(end + 10, true);
  let size = tail.getUint32(end + 12, true);
  let start = tail.getUint32(end + 16, true);
  if (start === 0xffffffff || size === 0xffffffff || count === 0xffff) {
    // The big version of the format. Some programs use it for small files as well.
    if (end < 20 || tail.getUint32(end - 20, true) !== 0x07064b50) throw new Error("This zip file is damaged");
    const at = Number(tail.getBigUint64(end - 12, true));
    const big = await view(blob.slice(at, at + 56));
    count = Number(big.getBigUint64(32, true));
    size = Number(big.getBigUint64(40, true));
    start = Number(big.getBigUint64(48, true));
  }

  const index = await view(blob.slice(start, start + size));
  const files = new Map();
  for (let at = 0, i = 0; i < count; i++) {
    const flags = index.getUint16(at + 8, true);
    const method = index.getUint16(at + 10, true);
    let packed = index.getUint32(at + 20, true);
    let full = index.getUint32(at + 24, true);
    const nameSize = index.getUint16(at + 28, true);
    let offset = index.getUint32(at + 42, true);
    const name = new TextDecoder().decode(new Uint8Array(index.buffer, at + 46, nameSize)).replaceAll("\\", "/");
    const extras = at + 46 + nameSize;
    for (let e = extras; e + 4 <= extras + index.getUint16(at + 30, true); e += 4 + index.getUint16(e + 2, true)) {
      if (index.getUint16(e, true) !== 1) continue;
      let field = e + 4;
      const next = () => Number(index.getBigUint64((field += 8) - 8, true));
      if (full === 0xffffffff) full = next();
      if (packed === 0xffffffff) packed = next();
      if (offset === 0xffffffff) offset = next();
      break;
    }
    at += 46 + nameSize + index.getUint16(at + 30, true) + index.getUint16(at + 32, true);
    if (name.endsWith("/") || /(^|\/)(__MACOSX|\.DS_Store)/.test(name)) continue;
    files.set(name, async () => {
      if (flags & 1) throw new Error("This zip file has a password");
      const header = await view(blob.slice(offset, offset + 30));
      const from = offset + 30 + header.getUint16(26, true) + header.getUint16(28, true);
      const data = blob.slice(from, from + packed);
      if (method === 0) return data;
      if (method !== 8) throw new Error("This zip file uses an unusual compression");
      return inflate(data, full).catch((error) => {
        throw new Error(`"${name}" in the zip file can't be unpacked (${error.message}, ${packed} of ${full} bytes)`);
      });
    });
  }
  return files;
}

export class ZipWriter {
  parts = [];
  index = [];
  offset = 0;

  async add(name, blob) {
    const path = new TextEncoder().encode(name);
    const crc = crc32(new Uint8Array(await blob.arrayBuffer()));
    const fields = (signature, central) => {
      const head = new DataView(new ArrayBuffer(central ? 46 : 30));
      const at = central ? 2 : 0;
      head.setUint32(0, signature, true);
      head.setUint16(4, 20, true);
      if (central) head.setUint16(6, 20, true);
      head.setUint16(6 + at, 0x800, true); // names are UTF-8
      head.setUint16(12 + at, 0x21, true);
      head.setUint32(14 + at, crc, true);
      head.setUint32(18 + at, blob.size, true);
      head.setUint32(22 + at, blob.size, true);
      head.setUint16(26 + at, path.length, true);
      if (central) head.setUint32(42, this.offset, true);
      return head;
    };
    this.index.push(fields(0x02014b50, true), path);
    this.parts.push(fields(0x04034b50, false), path, blob);
    this.offset += 30 + path.length + blob.size;
    if (this.offset > 0xf0000000) throw new Error("The backup would be too big. Leave the downloads out.");
  }

  finish() {
    const size = this.index.reduce((sum, { byteLength }) => sum + byteLength, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, this.index.length / 2, true);
    end.setUint16(10, this.index.length / 2, true);
    end.setUint32(12, size, true);
    end.setUint32(16, this.offset, true);
    return new Blob([...this.parts, ...this.index, end], { type: "application/zip" });
  }
}
