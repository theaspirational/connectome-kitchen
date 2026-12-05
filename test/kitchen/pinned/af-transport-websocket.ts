export function isWebSocketTransport(config: McplServerConfig): boolean {
  try {
    return resolveServerBinding(config).transport === 'websocket';
  } catch {
    return false;
  }
}
