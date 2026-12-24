import tls from 'node:tls';
import https from 'node:https';
import { KitchenError } from './errors.js';
import { MAC } from '../io/platform.js';

export const INPUT_LIMIT = 1 << 30;
export interface Download {
  status: number;
  headers: Pick<Headers, 'get'>;
  body: AsyncIterable<Uint8Array> | null;
  cancel(): Promise<void>;
}
/** Only supplied by an in-process harness, never by argv, environment, or the declaration. */
export type Transport = (url: URL) => Promise<Download>;

const DOWNLOAD_TIMEOUTS = { connectMs: 15_000, idleMs: 120_000 };

/** Separate deadline for DNS/TCP/TLS, then a socket inactivity limit (headers and body). No total cap. */
export function httpsTransport(timeouts = DOWNLOAD_TIMEOUTS, ca?: Buffer): Transport {
  return url => new Promise((resolve, reject) => {
    const request = https.get(url, { agent: false, ...(ca === undefined ? {} : { ca }) }, response => {
      resolve({
        status: response.statusCode!,
        headers: { get: key => response.headers[key.toLowerCase()]?.toString() ?? null },
        body: response,
        async cancel() { response.destroy(); },
      });
    });
    const connect = setTimeout(() => request.destroy(new Error('HTTPS connection timed out')), timeouts.connectMs);
    request.once('socket', socket => socket.once('secureConnect', () => {
      clearTimeout(connect);
      request.setTimeout(timeouts.idleMs, () => request.destroy(new Error('HTTPS response stalled')));
    }));
    request.once('error', reject);
    request.once('close', () => clearTimeout(connect));
  });
}

let configured = false;
const systemHTTPS = httpsTransport();
export const systemTransport: Transport = url => {
  // Called after resetEnvironment, so even OpenSSL's system-root overrides aren't inherited.
  if (!configured) {
    // On macOS 'system' names only what the keychains add or trust explicitly, not Apple's own roots.
    tls.setDefaultCACertificates([...(MAC ? tls.getCACertificates('bundled') : []), ...tls.getCACertificates('system')]);
    configured = true;
  }
  return systemHTTPS(url);
};

export async function* download(url: string, input: string, transport: Transport): AsyncGenerator<Uint8Array> {
  let target = new URL(url);
  let response: Download | undefined;
  const fail = (why: string) => new KitchenError('E_FETCH', input + ': ' + why);
  try {
    for (let redirects = 0;; redirects++) {
      if (target.protocol !== 'https:' || target.username || target.password) throw fail('redirect must use https without credentials');
      response = await transport(target);
      if (![301, 302, 303, 307, 308].includes(response.status)) break;
      const location = response.headers.get('location');
      if (!location || redirects === 5) throw fail('too many redirects or no redirect location');
      target = new URL(location, target);
      await response.cancel();
      response = undefined;
    }
    if (response.status !== 200 || !response.body) throw fail('HTTPS did not return an input body');
    if (Number(response.headers.get('content-length')) > INPUT_LIMIT) throw fail('download exceeds 1 GiB');
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.byteLength;
      if (size > INPUT_LIMIT) throw fail('download exceeds 1 GiB');
      yield chunk;
    }
  } catch (error) {
    if (error instanceof KitchenError) throw error;
    const cause = error as NodeJS.ErrnoException;
    const tlsRefused = /^(?:ERR_TLS_|CERT_|DEPTH_ZERO_|UNABLE_TO_|SELF_SIGNED_)/u
      .test(cause?.code ?? (cause?.cause as NodeJS.ErrnoException | undefined)?.code ?? '');
    throw fail(tlsRefused ? 'TLS peer verification failed' : 'could not download the HTTPS input');
  } finally {
    try { await response?.cancel(); } catch { /* do not mask a download refusal */ }
  }
}
