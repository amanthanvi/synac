import { crc32, deflateRawSync } from 'node:zlib';

import type { SafeFetchResult } from '../../net/safeFetch.js';

const ORIGIN = 'https://csrc.nist.gov';
export const INDEX_URL = `${ORIGIN}/glossary`;
export const ROBOTS_URL = `${ORIGIN}/robots.txt`;
export const EXPORT_URL = `${ORIGIN}/csrc/media/glossary/glossary-export.zip`;

/** A ZIP archive holding one file named `f`. */
export function zipOf(text: string, method: 0 | 8 = 8): Buffer {
  const body = Buffer.from(text);
  const packed = method === 0 ? body : deflateRawSync(body);
  const local = Buffer.alloc(31);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(method, 8);
  local.writeUInt32LE(crc32(body), 14);
  local.writeUInt32LE(packed.length, 18);
  local.writeUInt32LE(body.length, 22);
  local.writeUInt16LE(1, 26);
  local.write('f', 30);
  const entry = Buffer.alloc(47);
  entry.writeUInt32LE(0x02014b50, 0);
  entry.writeUInt16LE(method, 10);
  entry.writeUInt32LE(crc32(body), 16);
  entry.writeUInt32LE(packed.length, 20);
  entry.writeUInt32LE(body.length, 24);
  entry.writeUInt16LE(1, 28);
  entry.write('f', 46);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(entry.length, 12);
  end.writeUInt32LE(local.length + packed.length, 16);
  return Buffer.concat([local, packed, entry, end]);
}

/** NIST's export, where a term maps to whether it has a definition. */
export function exportZip(terms: Record<string, boolean>): Buffer {
  const parentTerms = Object.entries(terms).map(([slug, defined]) => ({
    term: slug,
    link: `${ORIGIN}/glossary/term/${slug}`,
    definitions: defined ? [{ text: 'Not for publication.' }] : null,
  }));
  return zipOf(`\uFEFF${JSON.stringify({ parentTerms })}`);
}

/** Answers robots.txt and the export; undefined for any other page. */
export function siteFile(
  url: string,
  archive = exportZip({ listed_elsewhere: true }),
): Promise<SafeFetchResult> | undefined {
  const file = {
    url,
    status: 200,
    etag: null,
    lastModified: null,
    sha256: 'e'.repeat(64),
  };
  // A page instead of a policy parses to no rules.
  if (url === ROBOTS_URL)
    return Promise.resolve({
      ...file,
      contentType: 'text/html',
      body: Buffer.from('<html></html>'),
    });
  if (url === EXPORT_URL)
    return Promise.resolve({
      ...file,
      contentType: 'application/x-zip-compressed',
      body: archive,
    });
  return undefined;
}
