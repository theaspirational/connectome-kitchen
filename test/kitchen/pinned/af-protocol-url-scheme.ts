function urlScheme(config: BindingFields): string {
  let parsed: URL;
  try {
    parsed = new URL(config.url!);
  } catch {
    // Not echoed: a url that doesn't parse can't be redacted.
    throw new Error(`MCP server "${config.id}": invalid url (it isn't shown, since it may carry a credential)`);
  }
  return parsed.protocol;
}
