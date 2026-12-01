/**
 * `GET /serialization` (IDTA-01002's GenerateSerializationByIds): one Environment of the shells and
 * submodels a client names. Each named shell comes with its Environment as `aas-export` builds it,
 * its submodels and their ConceptDescriptions, from the same buildEnvironment(); each named submodel
 * alone, with its shell's ConceptDescriptions. JSON only: `aas-export` writes the `.aasx` package.
 */

import type { BuiltShell } from "../_shared/aas/shell.ts";
import { ClientMistake, identifierIn, json, problem } from "./http.ts";
import { assetOf, type Client, shellById, shellFor } from "./shells.ts";

const ROUTE = "/serialization";

/** Ids one request may name, shells and submodels together: each costs a shell's construction. */
const MAX_IDS = 100;

// deno-lint-ignore no-explicit-any
type Anything = any;

/** The identifiers a repeated query parameter names, each base64url-decoded. */
function identifiersIn(url: URL, name: string): string[] {
  return url.searchParams.getAll(name).map((encoded) => {
    const identifier = identifierIn(encoded);
    if (!identifier) throw new ClientMistake(`${name} must each be base64url-encoded`);
    return identifier;
  });
}

/** `includeConceptDescriptions`: true unless it says false, in any case. Anything else is the client's mistake. */
function includesConceptDescriptions(url: URL): boolean {
  const raw = url.searchParams.get("includeConceptDescriptions")?.toLowerCase() ?? null;
  if (raw === null || raw === "true") return true;
  if (raw === "false") return false;
  throw new ClientMistake("includeConceptDescriptions must be true or false");
}

/** Add each item not already in `into`, by its id, in order. */
function addEach(into: Anything[], items: Anything[]) {
  for (const item of items) if (!into.some((held) => held.id === item.id)) into.push(item);
}

/**
 * The answer to `/serialization`, or null when `path` is not it. A shell or submodel the caller cannot
 * read, or that nobody publishes, is a 404 naming it. No id at all is an empty Environment.
 */
export async function serializationRoute(client: Client, path: string, url: URL): Promise<Response | null> {
  if (path !== ROUTE) return null;
  const shellIds = identifiersIn(url, "aasIds");
  const submodelIds = identifiersIn(url, "submodelIds");
  const concepts = includesConceptDescriptions(url);
  if (shellIds.length + submodelIds.length > MAX_IDS) {
    throw new ClientMistake(`name at most ${MAX_IDS} aasIds and submodelIds together`);
  }

  const shells: Anything[] = [];
  const submodels: Anything[] = [];
  const conceptDescriptions: Anything[] = [];
  const take = (built: BuiltShell) => addEach(conceptDescriptions, (built.environment.conceptDescriptions as Anything[]) ?? []);

  for (const identifier of shellIds) {
    const built = await shellById(client, identifier);
    if (!built) return problem(404, `No shell with identifier '${identifier}'`, "404");
    addEach(shells, [built.shell]);
    addEach(submodels, built.submodels);
    take(built);
  }
  for (const identifier of submodelIds) {
    const sparkplugId = assetOf(identifier);
    const built = sparkplugId ? await shellFor(client, sparkplugId) : null;
    const submodel = built?.submodels.find((s) => s.id === identifier);
    if (!built || !submodel) return problem(404, `No submodel with identifier '${identifier}'`, "404");
    addEach(submodels, [submodel]);
    take(built);
  }

  // A list the metamodel writes with at least one item is left out when there is none.
  return json({
    ...(shells.length ? { assetAdministrationShells: shells } : {}),
    ...(submodels.length ? { submodels } : {}),
    ...(concepts && conceptDescriptions.length ? { conceptDescriptions } : {}),
  });
}
