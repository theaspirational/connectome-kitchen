/**
 * The agent's way to its model is opened right after the model is chosen, before anything else is asked: its key or its token, the address of
 * a Gate, or the sign-in to ChatGPT. What is given stays in memory until the person has seen all their answers and wants the agent made.
 */
import { ChatGptLoginError, finishDeviceLogin, requestDeviceCode, type ChatGptTokens } from './chatgpt-login.js';
import { offersCodexLogin, isGateway, secretValueRules, type AgentRoute } from './decl.js';
import { KitchenError } from './errors.js';
import { askGateway, secretLabel } from './install-answers.js';
import type { KitchenUI } from './prompt.js';
import { activationSecrets, type SecretScrubber } from './secrets.js';

/** Shows the page and the code, and waits for the person there. `open`: brings the page up, where this system can. */
export async function signInToChatGpt(ui: KitchenUI, open?: (url: string) => void): Promise<ChatGptTokens> {
  const stop = new AbortController(), cancel = () => stop.abort();
  const signals = (process.platform === 'win32' ? ['SIGINT'] : ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGTSTP']) as NodeJS.Signals[];
  for (const signal of signals) process.on(signal, cancel);
  try {
    const device = await requestDeviceCode(stop.signal);
    ui.note('Open this page, sign in to ChatGPT there, and type this code:');
    ui.plain('  ' + device.page);
    ui.plain('  ' + device.userCode);
    ui.note('Do it only if you started this yourself, and give the code to nobody. Waiting for you there, for up to 15 minutes.');
    open?.(device.page);
    return await finishDeviceLogin(device, { signal: stop.signal });
  } catch (error) {
    if (!(error instanceof ChatGptLoginError)) throw error;
    if (error.problem === 'cancelled') throw new KitchenError('E_ABORTED', 'the sign-in was cancelled');
    throw new KitchenError('E_SECRETS', 'the sign-in did not finish: ' + error.message + (error.problem === 'refused' ? '. If ChatGPT refused the code, allow device codes for Codex in its security settings, and try again' : ''));
  } finally { for (const signal of signals) process.removeListener(signal, cancel); }
}

/** Where a person gets what is asked for, for one who has none yet. */
const HELP: Readonly<Record<string, string>> = {
  // https://platform.claude.com/docs/en/get-api-key. A key for the whole organization needs a header that the Host does not send.
  ANTHROPIC_API_KEY: 'No key yet? Make one in Claude Console, at https://platform.claude.com/keys/api-keys: Create key, with a workspace as its scope. It is shown there once: copy it, come back here and paste it. ' +
    'It is paid by use, and a Max, Ultra or Team plan can include credits for it (Billing in the settings on claude.ai).',
  OPENAI_API_KEY: 'No key yet? Make one at https://platform.openai.com/api-keys, come back here and paste it. It is paid by use, apart from a ChatGPT subscription.',
  CLAUDE_GATE_TOKEN: 'Whoever runs the Gate gives you a token for this agent.',
  CODEX_GATE_TOKEN: 'Whoever runs the Gate gives you a token for this agent.',
};
export const whyNotSecret = (value: string): string => !value.trim() ? 'Nothing arrived.'
  : Buffer.byteLength(value) < 8 ? 'That is too short to be the real one.'
  : /[^\x21-\x7e]/u.test(value) ? 'There is a space, a line break or another character in it that does not belong there.'
  : 'That cannot be used.';

export class WayIn {
  /** The keys given for the route that was asked about last. */
  keys = new Map<string, string>();
  private tokens?: ChatGptTokens;
  private wanted = false;
  /** `live`: the screen itself, for what is said while the person is waited for; `ui` may hold its lines back (way-back.ts). */
  constructor(private readonly ui: KitchenUI, private readonly live: () => KitchenUI, private readonly scrubber: SecretScrubber, private readonly open?: (url: string) => void,
    private readonly signIn = signInToChatGpt) {}

  /** The sign-in made for the agent as it is to be, where there is one. */
  get signedIn(): ChatGptTokens | undefined { return this.wanted ? this.tokens : undefined; }

  /** `had`: the keys that the agent has. `signed`: it is signed in to ChatGPT already. */
  async ask(route: AgentRoute, had: ReadonlyMap<string, unknown>, signed: boolean): Promise<void> {
    this.keys = new Map(); this.wanted = false;
    if (offersCodexLogin({ agent: route })) { if (!signed) await this.chatGpt(); return; }
    await askKeys(this.ui, this.scrubber, route, route.secrets ?? [], had, this.keys);
  }

  private async chatGpt(): Promise<void> {
    const now = 'Now, with a code in your browser', later = 'At the end, once the agent is built';
    for (;;) {
      const answer = await this.ui.interview!.select('When do you sign in to ChatGPT?', [now, later], now);
      if (answer === later) return;
      if (answer !== now) { this.ui.note('Choose one of the two.'); continue; }
      // Gone through again after a step back: one sign-in is enough.
      if (!this.tokens) {
        const shown = this.live();
        try { this.tokens = await this.signIn(shown, this.open); }
        catch (error) {
          if (!(error instanceof KitchenError) || error.code === 'E_ABORTED') throw error;
          this.ui.note(error.detail[0]!.toUpperCase() + error.detail.slice(1) + '.');
          continue;
        }
        for (const token of Object.values(this.tokens)) if (typeof token === 'string') this.scrubber.register(token);
        shown.success('Signed in to ChatGPT');
      }
      this.wanted = true;
      return;
    }
  }
}

/** Asks for each of `names`, into `keys`: the address first, since it says whose the token is. What the agent has in `had` can stay. */
export async function askKeys(ui: KitchenUI, scrubber: SecretScrubber, route: AgentRoute, names: readonly string[], had: ReadonlyMap<string, unknown>, keys: Map<string, string>): Promise<void> {
  const rules = secretValueRules({ agent: route, connector_secrets: {} }), last = (name: string) => Number(!/_(?:BASE|GATE)_URL$/u.test(name));
  const fits = (name: string, value: unknown): value is string => {
    try { activationSecrets({ values: 'descriptor_required', map: new Map() }, new Map([[name, value]]), [name], scrubber, [], rules); return true; }
    catch (error) { if (error instanceof KitchenError) return false; throw error; }
  };
  let token: string | undefined, at = '';
  for (const name of [...names].sort((a, b) => last(a) - last(b))) {
    if (isGateway(route) && /_(?:BASE|GATE)_URL$/u.test(name)) {
      const given = await askGateway(ui.interview!, ui, name, had);
      keys.set(name, given.address);
      token = given.token;
      // Named, so that a token given for one Gate is not taken over to another after a step back.
      at = ' at ' + new URL(given.address).host;
      continue;
    }
    const before = isGateway(route) ? token : had.get(name), kept = fits(name, before) ? before : undefined;
    if (HELP[name]) ui.note(HELP[name]);
    for (;;) {
      const value = await ui.interview!.password(secretLabel(name) + at, kept === undefined ? undefined : 'the one it has') || kept || '';
      if (fits(name, value)) { keys.set(name, value); break; }
      ui.note(whyNotSecret(value) + ' Paste it again.');
    }
  }
}
