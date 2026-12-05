  getPlacedReactionBaseline(): readonly string[] {
    let retained: string[];
    try {
      retained = this.discordAwarenessOutbox?.batches().map((batch) => batch.emoji) ?? [];
    } catch (error) {
      throw new DiscordAwarenessAccountingError('reaction-baseline ledger read', error);
    }
    // Discord events carry the custom emoji's name and ID separately. Full
    // marker forms belong in add/remove calls, but suppression matches their
    // stable ID (including after a rename), rather than the composite token.
    const suppressionToken = (emoji: string): string => {
      const custom = /^(?:<a?:\w+:(\d{17,20})>|(?:a:)?\w+:(\d{17,20}))$/.exec(emoji.trim());
      return custom?.[1] ?? custom?.[2] ?? emoji;
    };
    return [...new Set([
      ...REFUSAL_REACTION_BASELINE,
      DEFAULT_DISCORD_AWARENESS_EMOJI,
      this.discordAwarenessEmoji,
      ...retained,
    ].map(suppressionToken))].filter((emoji) => emoji.length > 0);
  }
