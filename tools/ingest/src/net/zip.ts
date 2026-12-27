import { crc32, inflateRawSync } from 'node:zlib';

const END_RECORD = Buffer.from([0x50, 0x4b, 0x05, 0x06]);
const STORED = 0;
const DEFLATED = 8;

/**
 * Reads a ZIP archive that holds exactly one file. `maxBytes` caps the unpacked
 * size, so a small hostile archive cannot fill memory.
 */
export function unzipSingleFile(archive: Buffer, maxBytes: number): Buffer {
  const end = archive.lastIndexOf(END_RECORD);
  if (end < 0 || end + 22 > archive.length)
    throw new Error('Not a ZIP archive');
  const files = archive.readUInt16LE(end + 10);
  if (files !== 1) throw new Error(`Expected 1 file in the ZIP, got ${files}`);

  const entry = archive.readUInt32LE(end + 16);
  if (entry + 46 > end || archive.readUInt32LE(entry) !== 0x02014b50)
    throw new Error('Invalid ZIP directory');
  const method = archive.readUInt16LE(entry + 10);
  const expectedCrc = archive.readUInt32LE(entry + 16);
  const packedSize = archive.readUInt32LE(entry + 20);
  const local = archive.readUInt32LE(entry + 42);
  if (
    local + 30 > entry ||
    archive.readUInt32LE(local) !== 0x04034b50 ||
    archive.readUInt16LE(local + 8) !== method
  )
    throw new Error('Invalid ZIP local header');
  const start =
    local +
    30 +
    archive.readUInt16LE(local + 26) +
    archive.readUInt16LE(local + 28);
  if (start + packedSize > entry) throw new Error('Truncated ZIP entry');
  const packed = archive.subarray(start, start + packedSize);

  if (method !== STORED && method !== DEFLATED)
    throw new Error(`Unsupported ZIP compression method ${method}`);
  const body =
    method === DEFLATED
      ? inflateRawSync(packed, { maxOutputLength: maxBytes })
      : packed;
  if (body.length > maxBytes) throw new Error('ZIP entry exceeds size limit');
  if (body.length !== archive.readUInt32LE(entry + 24))
    throw new Error('ZIP size mismatch');
  if (crc32(body) !== expectedCrc) throw new Error('ZIP checksum mismatch');
  return body;
}
