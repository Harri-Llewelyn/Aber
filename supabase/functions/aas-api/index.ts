/**
 * aas-api: the IDTA-01002 (AAS Part 2) REST surface over live database state, for an ERP, PLM or
 * MES that wants one submodel now and again in ten minutes rather than a whole file. No
 * service-role key: it authenticates the caller and queries as them, so RLS applies. Every relation
 * a shell is read from admits every signed-in caller, so every caller sees the same shells.
 * `aas-export` holds that key, which is why these are two functions with separate environments.
 * The mapping is shared with the exporter (`../_shared/aas/shell.ts`). Identifiers are derived
 * (`${BASE_IRI}${sparkplug_id}/submodel/...`), so an identifier is parsed back to a `sparkplug_id`
 * rather than looked up; changing AAS_BASE_IRI changes every identifier this deployment has
 * published. A schema's submodel ids carry the lineage's name, not the version's, and a submodel is
 * found by its exact id only. The ConceptDescriptions the shells reference are served from each
 * shell's Environment (conceptDescriptions.ts), the Registry's descriptors are projected from the
 * shells (registry.ts), and Discovery matches asset links against them (discovery.ts).
 * Not served: writes (the dashboard is the authoring interface, with its own audit
 * trail), inlined telemetry values (`LinkedSegment` points at the historian) and `.aasx`
 * (aas-export).
 */

import { createClient } from "@supabase/supabase-js";
import type { BuiltShell } from "../_shared/aas/shell.ts";
import { checkCaller } from "../_shared/callerCheck.ts";
import { corsHeaders } from "../_shared/cors.ts";
import { gatewayKey } from "../_shared/gatewayKey.ts";
import { logFailure, REQUEST_ID_HEADER, requestIdOf, SERVER_FAILURE } from "../_shared/failure.ts";
import { conceptDescriptionRoute } from "./conceptDescriptions.ts";
import { discoveryRoute } from "./discovery.ts";
import { ClientMistake, identifierIn, json, paged, pageAfter, pageSize, problem, refuseUnknownModifiers } from "./http.ts";
import { stepsTo } from "./idShortPath.ts";
import { elementAs, elementsAs, type Modifier, modifierOf, refuseModifier, shellReference, submodelAs } from "./modifiers.ts";
import { registryRoute } from "./registry.ts";
import { serializationRoute } from "./serialization.ts";
import { shellPage } from "./shellSearch.ts";
import { assetOf, devicePage, shellById, shellFor, submodelPage } from "./shells.ts";
import { elementValueOnly, submodelValueOnly } from "./valueOnly.ts";

const SERVICE_NAME = "aas-api";

// Routing

/** Strip whichever prefix the gateway left on, exactly as fplus-directory does. */
function routePath(url: URL): string {
  let path = url.pathname;
  if (path.startsWith(`/${SERVICE_NAME}`)) path = path.slice(SERVICE_NAME.length + 1);
  if (path.startsWith("/functions/v1")) path = path.slice("/functions/v1".length);
  return path.replace(/\/+$/, "") || "/";
}

/**
 * The Submodel with exactly this id in a built shell, or null. Both submodel routes read through it,
 * so an id the shell does not carry, a previous version's among them, is a 404 on each.
 */
function submodelIn(built: BuiltShell, identifier: string) {
  return built.submodels.find((s) => s.id === identifier) ?? null;
}

export default async function handler(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  const url = new URL(req.url);
  const path = routePath(url);

  // GET /description, the service's own profile declaration. Unauthenticated by specification, so a
  // client can find out what it is talking to before it holds a credential; it reports profiles and
  // nothing about the fleet.
  if (path === "/description") {
    return json({
      profiles: [
        // SSP-002 is the READ-ONLY service specification profile in each case. Advertising the
        // full SSP-001 would promise the write routes this deliberately does not serve. The
        // ConceptDescription Repository and Discovery have no read-only profile (each one's only
        // profile is SSP-001, with writes), so their GET routes are served and no profile is
        // declared for them.
        "https://admin-shell.io/aas/API/3/0/AssetAdministrationShellRepositoryServiceSpecification/SSP-002",
        "https://admin-shell.io/aas/API/3/0/SubmodelRepositoryServiceSpecification/SSP-002",
        "https://admin-shell.io/aas/API/3/0/AssetAdministrationShellRegistryServiceSpecification/SSP-002",
      ],
    });
  }

  if (req.method !== "GET") {
    // 405 rather than 404: the path may well exist, and a client that gets 404 for a POST will
    // retry the URL rather than stop writing.
    return problem(
      405,
      "This AAS service is read-only; only GET is served. Asset data is written in the dashboard, which keeps its Audit Trail.",
      "405",
    );
  }

  // Everything below is authenticated. Fail closed.
  const authHeader = req.headers.get("Authorization");
  if (!authHeader) {
    return problem(401, "Missing Authorization header", "401");
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const anonKey = gatewayKey();

  // As the caller. Every read below runs under the caller's RLS policies, which is what keeps this
  // from becoming a way around them.
  const supabase = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: authHeader } },
  });

  try {
    // A person's token or a machine identity's; a token the check could not judge is a 500 below.
    const caller = await checkCaller(supabase);
    if (!caller.accepted) {
      if (caller.refused) return problem(401, "Invalid user token", "401");
      throw new Error(`the caller's token could not be checked: ${caller.reason}`);
    }

    const limitOrError = pageSize(url);
    if (limitOrError instanceof Response) return limitOrError;
    const limit = limitOrError;
    const cursor = url.searchParams.get("cursor");
    const modifier = modifierOf(path);
    const wantsValue = modifier === "$value";
    const bare = modifier ? path.slice(0, -(modifier.length + 1)) : path;

    // GET /shells: every shell this deployment publishes, or those its idShort and assetIds name.
    if (bare === "/shells") {
      const refused = refuseModifier(modifier, ["$value", "$reference"], "a list of shells");
      if (refused) return refused;
      const { shells, nextCursor } = await shellPage(supabase, url, limit, cursor);
      return json(paged(shells.map((built) => modifier === "$reference" ? shellReference(built.shell) : built.shell), nextCursor));
    }

    // GET /submodels: every submodel, across every shell, `limit` of them a page.
    if (bare === "/submodels") {
      const refused = refuseModifier(modifier, ["$value", "$metadata", "$reference"], "a list of submodels");
      if (refused) return refused;
      refuseUnknownModifiers(url);
      const { page, nextCursor } = await submodelPage(supabase, limit, cursor);
      return json(paged(
        wantsValue ? page.map(submodelValueOnly) : modifier ? page.map((s) => submodelAs(modifier, s, url)) : page,
        nextCursor,
      ));
    }

    // /shells/{aasIdentifier}...
    if (bare.startsWith("/shells/")) {
      const rest = bare.slice("/shells/".length);
      const [encodedId, ...tail] = rest.split("/");

      const identifier = identifierIn(encodedId);
      if (!identifier) {
        return problem(400, "aasIdentifier must be base64url-encoded", "400");
      }

      const built = await shellById(supabase, identifier);
      if (!built) return problem(404, `No shell with identifier '${identifier}'`, "404");

      if (tail.length === 0) {
        const refused = refuseModifier(modifier, ["$value", "$reference"], "a shell");
        return refused ?? json(modifier === "$reference" ? shellReference(built.shell) : built.shell);
      }

      if (tail[0] === "asset-information" && tail.length === 1) {
        const refused = refuseModifier(modifier, ["$value"], "asset information");
        if (refused) return refused;
        return json(built.shell.assetInformation);
      }

      // Paged by the submodels' ids, as the Registry pages a shell's submodel descriptors.
      if (tail[0] === "submodel-refs" && tail.length === 1) {
        const refused = refuseModifier(modifier, ["$value"], "a list of submodel references");
        if (refused) return refused;
        // deno-lint-ignore no-explicit-any
        const found = pageAfter(built.shell.submodels as any[], limit, cursor, (ref) => String(ref.keys?.[0]?.value));
        if (!found) throw new ClientMistake("cursor must be one a previous page of submodel references returned");
        return json(paged(found.page, found.nextCursor));
      }

      // GET /shells/{aasId}/submodels/{submodelId}[/...]: the same submodel routes reached through
      // the shell. The submodel must belong to this shell, which is checked here and then handed
      // on.
      if (tail[0] === "submodels" && tail.length >= 2) {
        const subIdentifier = identifierIn(tail[1]);
        if (!subIdentifier) {
          return problem(400, "submodelIdentifier must be base64url-encoded", "400");
        }
        const submodel = submodelIn(built, subIdentifier);
        if (!submodel) {
          return problem(404, `Shell '${identifier}' has no submodel '${subIdentifier}'`, "404");
        }
        return submodelResponse(submodel, tail.slice(2), modifier, url, limit, cursor);
      }

      return problem(404, `Not found: ${path}`, "404");
    }

    // /submodels/{submodelIdentifier}...
    if (bare.startsWith("/submodels/")) {
      const rest = bare.slice("/submodels/".length);
      const [encodedId, ...tail] = rest.split("/");

      const identifier = identifierIn(encodedId);
      if (!identifier) {
        return problem(400, "submodelIdentifier must be base64url-encoded", "400");
      }

      const sparkplugId = assetOf(identifier);
      if (!sparkplugId) return problem(404, `No submodel with identifier '${identifier}'`, "404");

      const built = await shellFor(supabase, sparkplugId);
      const submodel = built ? submodelIn(built, identifier) : null;
      if (!submodel) return problem(404, `No submodel with identifier '${identifier}'`, "404");

      return submodelResponse(submodel, tail, modifier, url, limit, cursor);
    }

    // GET /shell-descriptors[/...]: the Registry, a descriptor of each shell /shells serves.
    const registered = await registryRoute(supabase, path, url, limit, cursor);
    if (registered) return registered;

    // GET /lookup/shells[/{aasIdentifier}]: Discovery, from asset links to shell ids and back.
    const discovered = await discoveryRoute(supabase, path, url, limit, cursor);
    if (discovered) return discovered;

    // GET /serialization: one Environment of the shells and submodels named.
    const serialized = await serializationRoute(supabase, path, url);
    if (serialized) return serialized;

    // GET /concept-descriptions[/{cdIdentifier}]: the ConceptDescriptions the shells reference.
    const described = await conceptDescriptionRoute(supabase, path, limit, cursor, devicePage);
    if (described) return described;

    // GET /: the specification defines no route index, so this answers 404 and names the routes in
    // the body, so somebody who found this URL in a config file knows what to ask for next.
    if (bare === "/") {
      return json({
        messages: [{
          messageType: "Error",
          text: "No resource at the repository root. See `served`, or GET /description.",
          code: "404",
          timestamp: new Date().toISOString(),
        }],
        served: [
          "/description",
          "/shells",
          "/shells/{aasIdentifier}",
          "/shells/{aasIdentifier}/asset-information",
          "/shells/{aasIdentifier}/submodel-refs",
          "/shells/{aasIdentifier}/submodels/{submodelIdentifier}",
          "/submodels",
          "/submodels/{submodelIdentifier}",
          "/submodels/{submodelIdentifier}/submodel-elements",
          "/submodels/{submodelIdentifier}/submodel-elements/{idShortPath}",
          "/concept-descriptions",
          "/concept-descriptions/{cdIdentifier}",
          "/shell-descriptors",
          "/shell-descriptors/{aasIdentifier}",
          "/shell-descriptors/{aasIdentifier}/submodel-descriptors",
          "/shell-descriptors/{aasIdentifier}/submodel-descriptors/{submodelIdentifier}",
          "/lookup/shells",
          "/lookup/shells/{aasIdentifier}",
          "/serialization",
        ],
        note: "Identifiers are base64url-encoded. Append /$value, /$metadata, /$reference or /$path for those forms.",
      }, 404);
    }

    return problem(404, `Not found: ${path}`, "404");
  } catch (err) {
    if (err instanceof ClientMistake) return err.answer;
    // The specification's shape, with the request id as the message's correlationId and in the
    // header; the error itself goes to the log under that id.
    const requestId = requestIdOf(req);
    logFailure(SERVICE_NAME, requestId, err);
    const failed = problem(500, SERVER_FAILURE, "500", requestId);
    failed.headers.set(REQUEST_ID_HEADER, requestId);
    failed.headers.set("Access-Control-Expose-Headers", REQUEST_ID_HEADER);
    return failed;
  }
}

/**
 * The submodel routes below `/submodels/{id}`, shared by both ways of reaching them. `tail` is
 * whatever followed the identifier: nothing, `submodel-elements`, or
 * `submodel-elements/{idShortPath}`. `modifier` is the form asked for, read from `url`'s `level` for
 * `$path`. `limit` and `cursor` page the elements.
 */
function submodelResponse(
  submodel: Record<string, unknown>,
  tail: string[],
  modifier: Modifier | null,
  url: URL,
  limit: number,
  cursor: string | null,
): Response {
  const wantsValue = modifier === "$value";
  refuseUnknownModifiers(url);
  if (tail.length === 0) {
    return json(wantsValue ? submodelValueOnly(submodel) : modifier ? submodelAs(modifier, submodel, url) : submodel);
  }

  if (tail[0] !== "submodel-elements") {
    return problem(404, `Not found: ${tail.join("/")}`, "404");
  }

  const elements = (submodel.submodelElements as unknown[]) ?? [];

  // Paged by idShort, which no two of a submodel's elements share.
  if (tail.length === 1) {
    if (modifier === "$path") {
      const paths = pageAfter(elementsAs(modifier, submodel, url) as string[], limit, cursor, (path) => path);
      if (!paths) throw new ClientMistake("cursor must be one a previous page of paths returned");
      return json(paged(paths.page, paths.nextCursor));
    }
    // deno-lint-ignore no-explicit-any
    const found = pageAfter(elements as any[], limit, cursor, (element) => String(element.idShort));
    if (!found) throw new ClientMistake("cursor must be one a previous page of submodel elements returned");
    const page = wantsValue
      ? found.page.map(elementValueOnly)
      : modifier ? elementsAs(modifier, { ...submodel, submodelElements: found.page }, url) : found.page;
    return json(paged(page, found.nextCursor));
  }

  // The remainder is an idShortPath. Rejoined with "." so a client may send the dotted form or a
  // slash-separated path.
  const idShortPath = tail.slice(1).map(decodeURIComponent).join(".");
  const steps = stepsTo(submodel, idShortPath);
  if (!steps) {
    return problem(404, `Submodel has no element at '${idShortPath}'`, "404");
  }
  const element = steps[steps.length - 1].element;

  return json(wantsValue ? elementValueOnly(element) : modifier ? elementAs(modifier, submodel, steps, url) : element);
}

Deno.serve(handler);
