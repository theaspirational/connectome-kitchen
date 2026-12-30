/** Supply chain for the Linux x64 native npm packages. No npm scripts or wrapper are executed. */
import { exactCliVersion } from '../agent-cli-record.js';
import { createHash } from 'node:crypto';
import { CLI_NAMES, CLI_PLATFORM as CODEX_PLATFORM, type CliName, type CliPin, type CliPins, type Declaration, type TemplateDeclaration } from './decl.js';
import { download, systemTransport, type Transport } from './download.js';
import { KitchenError } from './errors.js';
import { isObj } from './recipe.js';
import { parseJson } from './yaml.js';
import { MAC } from '../io/platform.js';

// Vendor native binaries can exceed the generic fetch input limit.
export const CLI_ARCHIVE_LIMIT = 1 << 30;
export const CLI_EXECUTABLE_LIMIT = 1 << 30;
const registry = 'https://registry.npmjs.org/';
const packageName = '@openai/codex';
export { CLI_PLATFORM as CODEX_PLATFORM } from './decl.js';
const nativeVersion = (version: string) => version + '-' + CODEX_PLATFORM;
const tarball = (version: string) => registry + packageName + '/-/codex-' + nativeVersion(version) + '.tgz';
export const CODEX_MEMBER = 'package/vendor/' + (MAC ? 'aarch64-apple-darwin' : 'x86_64-unknown-linux-musl') + '/bin/codex';

export function cliInput(name: CliName, pin: CliPin & { input?: string; url?: string }) {
  return { key: 'agent_clis.' + name, sha256: pin.sha256, input: pin.input ?? name + '-' + CODEX_PLATFORM + '.tgz',
    ...(pin.url ? { url: pin.url } : pin.input ? {} : { url: tarball(pin.version) }) };
}

export function trackingNames(template: { agent_clis?: TemplateDeclaration['agent_clis'] }): CliName[] {
  return CLI_NAMES.filter(name => {
    const pin = template.agent_clis?.[name]?.pin;
    return pin && 'track' in pin;
  });
}
export function frozenPins(template: { agent_clis?: TemplateDeclaration['agent_clis'] }, decl: Declaration): CliPins {
  return Object.fromEntries(trackingNames(template).map(name => {
    const pin = decl.agent_clis?.[name]?.pin;
    if (!pin || 'track' in pin) throw new KitchenError('E_DECL', 'the retained release lacks a frozen CLI pin');
    return [name, { version: pin.version, sha256: pin.sha256 }];
  }));
}

async function bytesOf(url: string, limit: number, transport: Transport) {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of download(url, 'CLI registry metadata', transport)) {
    size += chunk.byteLength;
    if (size > limit) throw new KitchenError('E_FETCH', 'CLI registry metadata exceeds its size limit');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

/** Explicit TOFU only. The normal fetch path gets an exact SHA-256, never a mutable tag. */
export async function resolveLatest(template: { agent_clis?: TemplateDeclaration['agent_clis'] }, transport = systemTransport): Promise<CliPins> {
  const result: CliPins = {};
  for (const name of trackingNames(template)) {
    try {
      const metadata = async (pkg: string, version: string) =>
        parseJson(new TextDecoder('utf-8', { fatal: true }).decode(await bytesOf(registry + pkg + '/' + version, 1 << 20, transport)));
      const tagged = await metadata(packageName, 'latest');
      const version = isObj(tagged) ? tagged.version : null;
      if (!isObj(tagged) || tagged.name !== packageName || typeof version !== 'string' || !exactCliVersion.test(version)) throw new Error();
      const packageVersion = nativeVersion(version);
      const native = await metadata(packageName, packageVersion);
      if (!isObj(native) || native.name !== packageName || native.version !== packageVersion || !isObj(native.dist) ||
          typeof native.dist.integrity !== 'string' || !/^sha512-[A-Za-z0-9+/]{86}==$/u.test(native.dist.integrity)) throw new Error();
      const sha512 = createHash('sha512'), hash = createHash('sha256');
      let size = 0;
      for await (const chunk of download(tarball(version), 'CLI native npm package', transport)) {
        size += chunk.byteLength;
        if (size > CLI_ARCHIVE_LIMIT) throw new Error();
        sha512.update(chunk);
        hash.update(chunk);
      }
      if (size === 0 || 'sha512-' + sha512.digest('base64') !== native.dist.integrity) throw new Error();
      result[name] = { version, sha256: hash.digest('hex') };
    } catch { throw new KitchenError('E_FETCH', name + ': cannot freeze latest; expected a stable Linux x64 native npm package with matching SHA-512 integrity'); }
  }
  return result;
}
