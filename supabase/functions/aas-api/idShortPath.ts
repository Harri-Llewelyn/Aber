/**
 * Walk an idShortPath in IDTA-01002's form: a dot into a collection and `[n]` into a list, as in
 * `I3X.EndpointMetadata.security[0]` or `ListOfLists[2][0]`. A list's items have no idShort, so an
 * item is reached by its index only. A step into anything else, a Property's child or an item past
 * a list's end among them, finds nothing: aas-api answers 404, a client mistake, not a server fault.
 */

const STEP = /^([^[\]]+)((?:\[\d+\])*)$/;

// deno-lint-ignore no-explicit-any
export function elementAt(submodel: any, idShortPath: string): any | null {
  // deno-lint-ignore no-explicit-any
  let pool: any[] = submodel?.submodelElements ?? [];
  // deno-lint-ignore no-explicit-any
  let found: any = null;

  for (const segment of idShortPath.split(".").filter(Boolean)) {
    const step = STEP.exec(segment);
    if (!step) return null;
    found = pool.find((e) => e?.idShort === step[1]) ?? null;
    for (const index of step[2].matchAll(/\[(\d+)\]/g)) {
      if (found?.modelType !== "SubmodelElementList") return null;
      found = found.value?.[Number(index[1])] ?? null;
    }
    if (!found) return null;
    pool = found.modelType === "SubmodelElementCollection" ? (found.value ?? []) : [];
  }
  return found;
}
