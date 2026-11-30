/**
 * What every aas-api route answers with: IDTA-01002's error shape, its list envelope, its page size
 * and its base64url identifiers. index.ts routes the shells and submodels, conceptDescriptions.ts the
 * ConceptDescriptions, registry.ts the shell descriptors and discovery.ts the asset links, each
 * through these, so a client meets one shape on every route.
 */

import { corsHeaders } from "../_shared/cors.ts";

const jsonHeaders = { ...corsHeaders, "Content-Type": "application/json" };

export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: jsonHeaders });

/**
 * The specification's error shape: a conformant client parses `messages[]`, not a bare `{error:
 * "..."}`.
 */
export const problem = (status: number, text: string, code = String(status), correlationId?: string) =>
  json({
    messages: [{
      messageType: "Error",
      text,
      code,
      ...(correlationId ? { correlationId } : {}),
      timestamp: new Date().toISOString(),
    }],
  }, status);

/**
 * A request the client got wrong, found below the router. Its answer is a 400 built here, from the
 * fixed sentence the thrower wrote, which the handler returns as it is.
 */
export class ClientMistake extends Error {
  readonly answer: Response;
  constructor(sentence: string) {
    super(sentence);
    this.answer = problem(400, sentence, "400");
  }
}

// Identifiers

/**
 * base64url, as IDTA-01002 requires for every Identifier in a path: `/` in plain base64 would split
 * one identifier across two segments. Padding is accepted whether or not the caller sent it.
 */
export function b64urlDecode(value: string): string | null {
  try {
    const padded = value.replace(/-/g, "+").replace(/_/g, "/") +
      "=".repeat((4 - (value.length % 4)) % 4);
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  } catch {
    return null;
  }
}

/** A path segment's identifier, or null where it is not percent- or base64url-decodable. */
export function identifierIn(segment: string): string | null {
  try {
    return b64urlDecode(decodeURIComponent(segment));
  } catch {
    return null;
  }
}

/** The inverse of b64urlDecode(), unpadded, as the specification shows an identifier. */
export function b64urlEncode(value: string): string {
  let binary = "";
  for (const byte of new TextEncoder().encode(value)) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

// Pagination. The specification's cursor is opaque to the client, so each list says what its own
// names: a device for the shells and shell descriptors, a device and a place in it for the
// submodels, and the page's last id or idShort for the ConceptDescriptions and the lists one shell
// or submodel holds.

const DEFAULT_LIMIT = 20;
/** Each device on a page costs up to ten queries and one shell construction. That is the reason. */
const MAX_LIMIT = 100;

export function pageSize(url: URL): number | Response {
  const raw = url.searchParams.get("limit");
  if (raw === null) return DEFAULT_LIMIT;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) {
    return problem(400, "limit must be a positive integer", "400");
  }
  return Math.min(n, MAX_LIMIT);
}

/** `{ paging_metadata, result }`, with the cursor omitted rather than nulled on the last page. */
export function paged(result: unknown[], cursor: string | null) {
  return {
    paging_metadata: cursor ? { cursor } : {},
    result,
  };
}

/**
 * One page of a list built whole, in its own order, after the item whose key the cursor names. The
 * cursor is the page's last key, base64url-encoded, and is null on the last page. A cursor that
 * names no item answers null, for the caller to refuse in its own words.
 */
export function pageAfter<T>(
  items: T[],
  limit: number,
  cursor: string | null,
  keyOf: (item: T) => string,
): { page: T[]; nextCursor: string | null } | null {
  let start = 0;
  if (cursor !== null) {
    const after = b64urlDecode(cursor);
    const at = after === null ? -1 : items.findIndex((item) => keyOf(item) === after);
    if (at < 0) return null;
    start = at + 1;
  }
  const page = items.slice(start, start + limit);
  const more = start + limit < items.length;
  return { page, nextCursor: more ? b64urlEncode(keyOf(page[page.length - 1])) : null };
}

// Serialization modifiers

/** IDTA-01002's values for `level` and `extent`, the two a submodel route reads. */
const LEVELS = ["deep", "core"];
const EXTENTS = ["withBlobValue", "withoutBlobValue"];

/**
 * Refuse a `level` or `extent` outside the values IDTA-01002 defines. Every answer is the whole
 * element, as `deep` asks, and no submodel holds a Blob, so either extent answers the same.
 */
export function refuseUnknownModifiers(url: URL): void {
  const level = url.searchParams.get("level");
  if (level !== null && !LEVELS.includes(level)) throw new ClientMistake(`level must be one of ${LEVELS.join(", ")}`);
  const extent = url.searchParams.get("extent");
  if (extent !== null && !EXTENTS.includes(extent)) throw new ClientMistake(`extent must be one of ${EXTENTS.join(", ")}`);
}
