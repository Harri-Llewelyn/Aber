/**
 * `GET /shells` and its two filters, as IDTA-01002 defines them: `assetIds`, each a base64url-encoded
 * SpecificAssetId, and `idShort`. A filter is read as Discovery reads a link: a query narrows the
 * devices whose shell may match, more than do and never fewer, and each one's shell is built and kept
 * only if it matches. So the answer is what the shells say. `assetIds` is Discovery's own resolver,
 * over every shell `/shells` lists: a replay lane too, which carries its own `globalAssetId` alone.
 */

import type { BuiltShell } from "../_shared/aas/shell.ts";
import { carriesEvery, devicesThatMayCarryEvery, linksAskedFor, matchingShells } from "./discovery.ts";
import { buildShells, type Client, deviceCursor, devicePage } from "./shells.ts";

/** One character `toIdShort()` writes as `_`, in the database's regex: any but the 62 it keeps. */
const REPLACED = "[^0-9A-Za-z]";

/**
 * The run of names `toIdShort()` writes as `core`: each character it keeps as itself, and each run of k
 * underscores as k characters it replaces, or as few as half of k, since a character outside the
 * Basic Multilingual Plane is two UTF-16 units and so two underscores.
 */
function coreNames(core: string): string {
  return core.replace(/_+/g, (run) => {
    const fewest = Math.ceil(run.length / 2);
    return REPLACED.repeat(fewest) + `${REPLACED}?`.repeat(run.length - fewest);
  });
}

/**
 * The database regex for every device name whose shell may have `idShort`, as `toIdShort(name,
 * "Device")` makes one, or null when no name gives it. It reverses each step: the replaced characters
 * the cut took from either end, the `Id_` put before a name that starts with a digit, the `_` put after
 * a single letter, and the fallback a name with nothing kept takes.
 */
export function namesGiving(idShort: string): string | null {
  if (!/^[A-Za-z][A-Za-z0-9_]+$/.test(idShort)) return null;
  const cores: string[] = [];
  if (idShort.endsWith("_")) {
    if (idShort.length !== 2) return null;
    cores.push(idShort[0]);
  } else {
    cores.push(idShort);
    const after = idShort.slice(3);
    if (idShort.startsWith("Id_") && /^[0-9]/.test(after)) cores.push(after);
  }
  const names = cores.map((core) => `${REPLACED}*${coreNames(core)}${REPLACED}*`);
  if (idShort === "Device") names.push(`${REPLACED}*`);
  return `^(?:${names.join("|")})$`;
}

/** The devices, not archived, whose name may give `idShort`. */
async function devicesThatMayBeNamed(client: Client, idShort: string): Promise<string[]> {
  const pattern = namesGiving(idShort);
  if (pattern === null) return [];
  const { data, error } = await client.from("devices").select("id").eq("is_archived", false)
    .filter("name", "match", pattern);
  if (error) throw new Error(error.message);
  return (data ?? []).map((row: { id: unknown }) => String(row.id));
}

/**
 * One page of `/shells`: every published shell, `limit` at a time, or those that match the filters
 * `url` carries. A filtered page may hold fewer than `limit`, as Discovery's does. A cursor is the
 * page's last device either way.
 */
export async function shellPage(
  client: Client,
  url: URL,
  limit: number,
  rawCursor: string | null,
): Promise<{ shells: BuiltShell[]; nextCursor: string | null }> {
  const links = linksAskedFor(url);
  const idShort = url.searchParams.get("idShort");
  deviceCursor(rawCursor);

  if (links.length === 0 && idShort === null) {
    const { page, nextCursor } = await devicePage(client, limit, rawCursor);
    const built = await buildShells(client, page.map((row: { id: unknown }) => String(row.id)));
    return { shells: built.filter((shell): shell is BuiltShell => shell !== null), nextCursor };
  }

  let candidates: string[] | null = links.length > 0 ? await devicesThatMayCarryEvery(client, links, { lanes: true }) : null;
  if (idShort !== null && (candidates === null || candidates.length > 0)) {
    const named = new Set(await devicesThatMayBeNamed(client, idShort));
    candidates = candidates === null ? [...named] : candidates.filter((id) => named.has(id));
  }
  return matchingShells(
    client,
    candidates ?? [],
    (shell) =>
      (links.length === 0 || carriesEvery(shell, links)) &&
      (idShort === null || shell.shell.idShort === idShort),
    limit,
    rawCursor,
  );
}
