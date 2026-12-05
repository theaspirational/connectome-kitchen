  private declaredReactionBaseline(
    config: import('./mcpl/types.js').McplServerConfig,
  ): { value: string; source: 'env' | 'inherited' } | undefined {
    // A token as discord-mcpl's parser keeps one: `parseSuppressionEnvTokens`
    // trims each comma-separated token and keeps it when
    // `normalizeReactionEmoji` (discord-mcpl `src/filters.ts`) leaves
    // something, after it strips U+FE0F, trims, and strips one leading and one
    // trailing colon. The same steps in the same order, so the two can be
    // compared when either changes.
    const isToken = (token: string): boolean =>
      token.trim().replace(/\uFE0F/g, '').trim().replace(/^:|:$/g, '') !== '';
    const valueIn = (env: NodeJS.ProcessEnv | undefined): string | undefined => {
      let raw: unknown;
      if (process.platform !== 'win32') raw = env?.DISCORD_SUPPRESSED_REACTIONS_BASELINE;
      else {
        const key = Object.keys(env ?? {}).sort()
          .find((name) => name.toUpperCase() === 'DISCORD_SUPPRESSED_REACTIONS_BASELINE');
        raw = key === undefined ? undefined : env?.[key];
      }
      if (raw === undefined || raw === null) return undefined;
      const value = String(raw);
      return value.split(',').some(isToken) ? value : undefined;
    };
    const declared = valueIn(config.env);
    if (declared !== undefined) return { value: declared, source: 'env' };
    // Only true inherits, as in buildChildEnv: a value that reached here
    // unchecked keeps the protective default.
    const inherited = config.inheritEnv === true ? valueIn(process.env) : undefined;
    return inherited !== undefined ? { value: inherited, source: 'inherited' } : undefined;
  }
