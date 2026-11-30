/** Streaming reader for native npm CLI tarballs, separate from the engine's oracle tar reader. */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';
import { CLI_ARCHIVE_LIMIT, CLI_EXECUTABLE_LIMIT, cliInput, CODEX_MEMBER } from './cli-pins.js';
import type { CliName, CliPin, Declaration } from './decl.js';
import { KitchenError } from './errors.js';
import { openObject } from './inputs.js';

const BLOCK = 512, CHUNK = 1 << 16;
const EXPANDED_LIMIT = 2 ** 31, HEADER_LIMIT = 4096;
const octal = (bytes: Buffer) => {
  const digits = /^ *([0-7]+)[\0 ]*$/u.exec(bytes.toString('latin1'))?.[1];
  if (!digits) throw new Error('invalid tar number');
  return Number.parseInt(digits, 8);
};
const field = (bytes: Buffer) => bytes.toString('latin1').split('\0', 1)[0]!;
const nonzero = (byte: number) => byte !== 0;

/** Read exactly one literal member; never extract archive paths, links or tar extensions. */
async function memberDigest(chunks: AsyncIterable<Buffer>, name: CliName, write: (bytes: Buffer) => void): Promise<string> {
  const header = Buffer.alloc(BLOCK), hash = createHash('sha256'), member = CODEX_MEMBER;
  let total = 0, used = 0, headers = 0, endBlocks = 0, left = 0, padding = 0;
  let found = false, selected = false;
  for await (const chunk of chunks) {
    total += chunk.length;
    if (total > EXPANDED_LIMIT) throw new KitchenError('E_INPUT_DIGEST', name + ': expanded native CLI archive exceeds the size limit');
    for (let at = 0; at < chunk.length;) {
      if (endBlocks === 2) {
        if (chunk.subarray(at).some(nonzero)) throw new Error('data after tar trailer');
        break;
      }
      if (left > 0) {
        const count = Math.min(left, chunk.length - at);
        if (selected) {
          const bytes = chunk.subarray(at, at + count);
          hash.update(bytes);
          write(bytes);
        }
        at += count;
        left -= count;
      } else if (padding > 0) {
        const count = Math.min(padding, chunk.length - at);
        at += count;
        padding -= count;
      } else {
        const count = Math.min(BLOCK - used, chunk.length - at);
        chunk.copy(header, used, at, at + count);
        at += count;
        used += count;
        if (used !== BLOCK) continue;
        used = 0;
        if (!header.some(nonzero)) { endBlocks++; continue; }
        if (endBlocks !== 0 || ++headers > HEADER_LIMIT) throw new Error('invalid tar header count');
        const magic = header.toString('latin1', 257, 265);
        if (magic !== 'ustar\x0000' && magic !== 'ustar  \x00') throw new Error('unsupported tar format');
        let checksum = 0;
        for (let i = 0; i < BLOCK; i++) checksum += i >= 148 && i < 156 ? 32 : header[i]!;
        if (checksum !== octal(header.subarray(148, 156))) throw new Error('invalid tar checksum');
        const prefix = magic === 'ustar\x0000' ? field(header.subarray(345, 500)) : '';
        const filename = (prefix ? prefix + '/' : '') + field(header.subarray(0, 100));
        const type = header[156]!, regular = type === 0 || type === 48;
        // Refuse pax, long-name and sparse extensions instead of interpreting ambiguous paths or sizes.
        if (!regular && (type < 49 || type > 55)) throw new Error('unsupported tar member');
        left = octal(header.subarray(124, 136));
        if (left > EXPANDED_LIMIT || (!regular && left !== 0)) throw new Error('invalid tar size');
        padding = (BLOCK - left % BLOCK) % BLOCK;
        selected = filename === member;
        if (selected) {
          if (found || !regular || left === 0) throw new Error('invalid executable member');
          if (left > CLI_EXECUTABLE_LIMIT) throw new KitchenError('E_INPUT_DIGEST', name + ': pinned executable exceeds the size limit');
          found = true;
        }
      }
    }
  }
  if (!found || endBlocks !== 2 || total % BLOCK !== 0) throw new Error('missing executable or truncated tar');
  return hash.digest('hex');
}

/** Hash the exact compressed stream being parsed. Only authenticated results may be published. */
export async function nativeDigest(decl: Declaration, name: CliName, pin: CliPin & { input?: string; url?: string },
  uid: number, output?: number): Promise<string> {
  let fd: number;
  try { fd = openObject(decl, cliInput(name, pin), uid); }
  catch { throw new KitchenError('E_INPUT_MISSING', name + ': no usable pinned native CLI archive; run fetch'); }
  try {
    const tooLarge = () => new KitchenError('E_INPUT_DIGEST', name + ': native CLI archive exceeds the size limit');
    if (fs.fstatSync(fd).size > CLI_ARCHIVE_LIMIT) throw tooLarge();
    const archive = createHash('sha256');
    async function* compressed() {
      for (let total = 0;;) {
        const bytes = Buffer.allocUnsafe(CHUNK);
        const count = fs.readSync(fd, bytes, 0, bytes.length, total);
        if (count === 0) break;
        total += count;
        if (total > CLI_ARCHIVE_LIMIT) throw tooLarge();
        const chunk = bytes.subarray(0, count);
        archive.update(chunk);
        yield chunk;
      }
    }
    let writeError: unknown;
    const write = (bytes: Buffer) => {
      if (output === undefined) return;
      try {
        for (let at = 0; at < bytes.length;) at += fs.writeSync(output, bytes, at, bytes.length - at);
      } catch (error) { writeError = error; throw error; }
    };
    let digest: string | undefined;
    try {
      await pipeline(compressed(), createGunzip({ chunkSize: CHUNK }), async (chunks: AsyncIterable<Buffer>) => {
        digest = await memberDigest(chunks, name, write);
      });
    } catch (error) {
      if (writeError) throw writeError;
      if (error instanceof KitchenError) throw error;
      throw new KitchenError('E_INPUT_DIGEST', name + ': pinned archive does not contain exactly one usable Linux x64 executable');
    }
    if (archive.digest('hex') !== pin.sha256) throw new KitchenError('E_INPUT_DIGEST', name + ': the native CLI archive changed');
    return digest!;
  } finally { fs.closeSync(fd); }
}
