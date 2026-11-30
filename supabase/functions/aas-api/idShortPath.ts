/**
 * Walk an idShortPath in IDTA-01002's form: a dot into a collection and `[n]` into a list, as in
 * `I3X.EndpointMetadata.security[0]` or `ListOfLists[2][0]`. A list's items have no idShort, so an
 * item is reached by its index only. A step into anything else, a Property's child or an item past
 * a list's end among them, finds nothing: aas-api answers 404, a client mistake, not a server fault.
 */

const STEP = /^([^[\]]+)((?:\[\d+\])*)$/;

/**
 * Each element the path passes through, in order, with the name it was reached by: its idShort, or a
 * list item's index as a string, as a Reference's key names it. Null where the path finds nothing.
 */
// deno-lint-ignore no-explicit-any
export function stepsTo(submodel: any, idShortPath: string): { element: any; name: string }[] | null {
  // deno-lint-ignore no-explicit-any
  let pool: any[] = submodel?.submodelElements ?? [];
  // deno-lint-ignore no-explicit-any
  const steps: { element: any; name: string }[] = [];

  for (const segment of idShortPath.split(".").filter(Boolean)) {
    const step = STEP.exec(segment);
    if (!step) return null;
    let found = pool.find((e) => e?.idShort === step[1]) ?? null;
    if (!found) return null;
    steps.push({ element: found, name: step[1] });
    for (const index of step[2].matchAll(/\[(\d+)\]/g)) {
      if (found?.modelType !== "SubmodelElementList") return null;
      found = found.value?.[Number(index[1])] ?? null;
      if (!found) return null;
      steps.push({ element: found, name: index[1] });
    }
    pool = found.modelType === "SubmodelElementCollection" ? (found.value ?? []) : [];
  }
  return steps.length > 0 ? steps : null;
}

// deno-lint-ignore no-explicit-any
export function elementAt(submodel: any, idShortPath: string): any | null {
  const steps = stepsTo(submodel, idShortPath);
  return steps ? steps[steps.length - 1].element : null;
}
