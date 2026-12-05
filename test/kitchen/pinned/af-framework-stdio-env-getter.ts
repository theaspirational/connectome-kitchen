    let connectionConfig = config;
    if (!isWebSocketTransport(config)) {
      const declared = this.declaredReactionBaseline(config);
      if (declared) {
        console.error(
          `[mcpl] ${config.id}: DISCORD_SUPPRESSED_REACTIONS_BASELINE ${declared.source === 'env' ? 'from its env' : 'inherited from the host'} ` +
            `replaces the framework's protective default`,
        );
      }
      // Only a stdio server's configuration is copied, and its launch notes
      // nothing. A dialing configuration stays the object the framework
      // records the server's text with, since each dial notes what it sent
      // against the object it read (noteDialSent).
      connectionConfig = { ...config };
      Object.defineProperty(connectionConfig, 'env', {
        enumerable: true,
        configurable: true,
        get: () => ({
          ...config.env,
          DISCORD_SUPPRESSED_REACTIONS_BASELINE: declared?.value ?? this.getPlacedReactionBaseline().join(','),
        }),
      });
    }
