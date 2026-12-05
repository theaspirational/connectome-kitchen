export function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone }).format(new Date(0));
    return true;
  } catch {
    return false;
  }
}

export function resolveTimeZone(configured?: string): string {
  const candidate = configured?.trim()
    || process.env.AGENT_TIMEZONE?.trim()
    || Intl.DateTimeFormat().resolvedOptions().timeZone
    || 'UTC';
  if (!isValidTimeZone(candidate)) {
    throw new Error(`Invalid IANA time zone: ${JSON.stringify(candidate)}`);
  }
  return candidate;
}
