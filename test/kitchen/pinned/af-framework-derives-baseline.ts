  private derivesReactionBaseline(config: McplServerConfig): boolean {
    return !isWebSocketTransport(config) && !this.declaredReactionBaseline(config);
  }
