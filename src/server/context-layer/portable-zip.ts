import type { PortableBundle } from "../../shared/portability";
import { portableArchiveMaxBytes } from "../../shared/portable-archive";
import { DomainError } from "../core";
import { parseBundle, validateClosure } from "./portable-format";

const limits = {
  maxRecords: 2000,
  metadataBytes: 16777216,
  mediaBytes: 67108864,
};
const paths =
  /^(manifest\.json|records\/(sources|evidence|memory|journal|proposals|lifecycle|processing|policies|aliases)-[0-9]{4}\.ndjson|media\/[0-9a-f-]{36})$/;
function invalid(): never {
  throw new DomainError(
    400,
    "无法读取完整备份，请选择本应用下载的原始 ZIP 文件。",
    "portable_archive_invalid",
  );
}
function limit(): never {
  throw new DomainError(
    413,
    "完整备份超过本次恢复容量，请使用容量范围内的完整包。",
    "portable_archive_limit",
  );
}
const crcTable = Array.from({ length: 256 }, (_, n) => {
  for (let i = 0; i < 8; i++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n >>> 0;
});
function crc(bytes: Uint8Array) {
  let n = 0xffffffff;
  for (const byte of bytes) n = crcTable[(n ^ byte) & 255] ^ (n >>> 8);
  return (n ^ 0xffffffff) >>> 0;
}
/** Canonical ZIP STORE only. No filesystem extraction, decompressor or unbounded allocation. */
export function encodePortableZip(bundle: PortableBundle): Uint8Array {
  const parsed = parseBundle(bundle, limits);
  validateClosure(parsed.records, parsed.files, parsed.manifest);
  const files = [...parsed.files].map(([path, bytes]) => ({
    path,
    bytes,
    name: Buffer.from(path),
    crc: crc(bytes),
  }));
  const localSize = files.reduce(
    (n, f) => n + 30 + f.name.length + f.bytes.byteLength,
    0,
  );
  const centralSize = files.reduce((n, f) => n + 46 + f.name.length, 0);
  const total = localSize + centralSize + 22;
  if (total > portableArchiveMaxBytes) limit();
  const out = Buffer.alloc(total);
  let cursor = 0;
  const offsets: number[] = [];
  for (const f of files) {
    offsets.push(cursor);
    out.writeUInt32LE(0x04034b50, cursor);
    out.writeUInt16LE(20, cursor + 4);
    out.writeUInt16LE(0x800, cursor + 6); // UTF-8, no encryption or descriptor.
    out.writeUInt16LE(0x21, cursor + 12); // 1980-01-01; real export time is in manifest.
    out.writeUInt32LE(f.crc, cursor + 14);
    out.writeUInt32LE(f.bytes.byteLength, cursor + 18);
    out.writeUInt32LE(f.bytes.byteLength, cursor + 22);
    out.writeUInt16LE(f.name.length, cursor + 26);
    out.set(f.name, cursor + 30);
    out.set(f.bytes, cursor + 30 + f.name.length);
    cursor += 30 + f.name.length + f.bytes.byteLength;
  }
  for (const [i, f] of files.entries()) {
    out.writeUInt32LE(0x02014b50, cursor);
    out.writeUInt16LE(20, cursor + 4);
    out.writeUInt16LE(20, cursor + 6);
    out.writeUInt16LE(0x800, cursor + 8);
    out.writeUInt16LE(0x21, cursor + 14);
    out.writeUInt32LE(f.crc, cursor + 16);
    out.writeUInt32LE(f.bytes.byteLength, cursor + 20);
    out.writeUInt32LE(f.bytes.byteLength, cursor + 24);
    out.writeUInt16LE(f.name.length, cursor + 28);
    out.writeUInt32LE(offsets[i], cursor + 42);
    out.set(f.name, cursor + 46);
    cursor += 46 + f.name.length;
  }
  out.writeUInt32LE(0x06054b50, cursor);
  out.writeUInt16LE(files.length, cursor + 8);
  out.writeUInt16LE(files.length, cursor + 10);
  out.writeUInt32LE(centralSize, cursor + 12);
  out.writeUInt32LE(localSize, cursor + 16);
  return out;
}
export function decodePortableZip(input: Uint8Array): PortableBundle {
  if (!(input instanceof Uint8Array) || input.byteLength < 22) invalid();
  if (input.byteLength > portableArchiveMaxBytes) limit();
  const data = Buffer.from(input.buffer, input.byteOffset, input.byteLength),
    end = data.length - 22;
  if (
    data.readUInt32LE(end) !== 0x06054b50 ||
    data.readUInt16LE(end + 4) !== 0 ||
    data.readUInt16LE(end + 6) !== 0 ||
    data.readUInt16LE(end + 20) !== 0
  )
    invalid();
  const count = data.readUInt16LE(end + 10),
    start = data.readUInt32LE(end + 16);
  if (
    count < 1 ||
    count > 257 ||
    count !== data.readUInt16LE(end + 8) ||
    start > end ||
    data.readUInt32LE(end + 12) !== end - start
  )
    invalid();
  let central = start,
    local = 0,
    metadata = 0,
    media = 0;
  const seen = new Set<string>();
  const entries: { path: string; offset: number; size: number }[] = [];
  for (let i = 0; i < count; i++) {
    if (central + 46 > end || data.readUInt32LE(central) !== 0x02014b50)
      invalid();
    const size = data.readUInt32LE(central + 24),
      nameLen = data.readUInt16LE(central + 28);
    if (
      data.readUInt16LE(central + 4) !== 20 ||
      data.readUInt16LE(central + 6) !== 20 ||
      data.readUInt16LE(central + 8) !== 0x800 ||
      data.readUInt16LE(central + 10) !== 0 ||
      data.readUInt32LE(central + 20) !== size ||
      data.readUInt16LE(central + 30) !== 0 ||
      data.readUInt16LE(central + 32) !== 0 ||
      data.readUInt16LE(central + 34) !== 0 ||
      data.readUInt16LE(central + 36) !== 0 ||
      data.readUInt32LE(central + 38) !== 0 ||
      data.readUInt32LE(central + 42) !== local ||
      nameLen < 1 ||
      nameLen > 160 ||
      central + 46 + nameLen > end
    )
      invalid();
    const name = data.subarray(central + 46, central + 46 + nameLen),
      path = name.toString("utf8");
    if (!paths.test(path) || !Buffer.from(path).equals(name) || seen.has(path))
      invalid();
    seen.add(path);
    if (path.startsWith("media/")) media += size;
    else {
      metadata += size;
      if (size > 1048576) limit();
    }
    if (metadata > limits.metadataBytes || media > limits.mediaBytes) limit();
    if (
      local + 30 > start ||
      data.readUInt32LE(local) !== 0x04034b50 ||
      data.readUInt16LE(local + 4) !== 20 ||
      data.readUInt16LE(local + 6) !== 0x800 ||
      data.readUInt16LE(local + 8) !== 0 ||
      data.readUInt32LE(local + 14) !== data.readUInt32LE(central + 16) ||
      data.readUInt32LE(local + 18) !== size ||
      data.readUInt32LE(local + 22) !== size ||
      data.readUInt16LE(local + 26) !== nameLen ||
      data.readUInt16LE(local + 28) !== 0 ||
      data.readUInt16LE(local + 10) !== data.readUInt16LE(central + 12) ||
      data.readUInt16LE(local + 12) !== data.readUInt16LE(central + 14) ||
      local + 30 + nameLen + size > start ||
      !data.subarray(local + 30, local + 30 + nameLen).equals(name)
    )
      invalid();
    const offset = local + 30 + nameLen;
    if (
      crc(data.subarray(offset, offset + size)) !==
      data.readUInt32LE(central + 16)
    )
      invalid();
    entries.push({ path, offset, size });
    local = offset + size;
    central += 46 + nameLen;
  }
  if (central !== end || local !== start) invalid();
  const bundle = {
    files: entries.map((e) => ({
      path: e.path,
      bytes: new Uint8Array(data.subarray(e.offset, e.offset + e.size)),
    })),
  };
  const parsed = parseBundle(bundle, limits);
  validateClosure(parsed.records, parsed.files, parsed.manifest);
  return bundle;
}
