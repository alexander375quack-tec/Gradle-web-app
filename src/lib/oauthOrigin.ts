export function isTrustedOAuthOrigin(origin: string): boolean {
  if (!origin) return false;
  return origin === window.location.origin;
}
