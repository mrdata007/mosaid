// Small HTTP helpers shared by the routes.

/** `Authorization: Bearer <token>` -> token, else null. */
export function bearerToken(header: unknown): string | null {
  if (typeof header !== 'string') return null;
  const m = /^Bearer ([A-Za-z0-9._~+/=-]{1,256})$/.exec(header);
  return m?.[1] ?? null;
}
