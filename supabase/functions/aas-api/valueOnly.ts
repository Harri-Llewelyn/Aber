/**
 * The ValueOnly serialisation ($value): IDTA-01002's form that strips the metamodel down to the
 * values, so reading a serial number is `body.SerialNumber`. Its rules are IDTA-01001's: a collection
 * is an object by idShort, a list an array in its own order, and a ReferenceElement its Reference.
 */

// deno-lint-ignore no-explicit-any
export function valueOnly(element: any): unknown {
  switch (element?.modelType) {
    case "Property":
      // `value` is absent, not null, for an unpublished metric -- see the rule in shell.ts. Null is
      // the honest ValueOnly rendering of that: the element exists and has no value.
      return element.value ?? null;
    case "MultiLanguageProperty":
      // One object for each language, such as { "en": "…" }, as the specification writes one.
      return (element.value ?? []).map((held: { language: string; text: string }) => ({ [held.language]: held.text }));
    case "File":
      return { contentType: element.contentType, value: element.value };
    case "SubmodelElementCollection": {
      const out: Record<string, unknown> = {};
      for (const child of element.value ?? []) out[child.idShort] = valueOnly(child);
      return out;
    }
    case "SubmodelElementList":
      // Index n is item n's form. An item's idShort is not written, so a list of lists is an array
      // of arrays, an empty one included.
      return (element.value ?? []).map(valueOnly);
    case "ReferenceElement":
      // Its Reference as the metamodel writes one: `{ type, keys }`.
      return element.value ?? null;
    default:
      return element?.value ?? null;
  }
}

// deno-lint-ignore no-explicit-any
export function submodelValueOnly(submodel: any): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const element of submodel?.submodelElements ?? []) out[element.idShort] = valueOnly(element);
  return out;
}
