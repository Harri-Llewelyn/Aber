/**
 * The ValueOnly serialisation ($value): IDTA-01002's form that strips the metamodel down to the
 * values, so reading a serial number is `body.SerialNumber`. Its rules are IDTA-01001's: a collection
 * is an object by idShort, a list an array in its own order, a ReferenceElement its Reference, and a
 * Property its value in the JSON kind of its valueType.
 */

/**
 * IDTA-01001's ValueOnly table: the valueTypes written as a JSON boolean or number. Every other
 * valueType, xs:string and the dates among them, is written as the string the Property holds.
 * `integer` reads a whole number only; `number` a decimal or a double's form.
 */
const JSON_KIND: Readonly<Record<string, "boolean" | "integer" | "number">> = {
  "xs:boolean": "boolean",
  "xs:decimal": "number",
  "xs:double": "number",
  "xs:float": "number",
  "xs:integer": "integer",
  "xs:long": "integer",
  "xs:int": "integer",
  "xs:short": "integer",
  "xs:byte": "integer",
  "xs:nonNegativeInteger": "integer",
  "xs:positiveInteger": "integer",
  "xs:unsignedLong": "integer",
  "xs:unsignedInt": "integer",
  "xs:unsignedShort": "integer",
  "xs:unsignedByte": "integer",
  "xs:nonPositiveInteger": "integer",
  "xs:negativeInteger": "integer",
};

const XSD_INTEGER = /^[+-]?\d+$/;
const XSD_NUMBER = /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/;

/**
 * A Property's held string as its valueType's JSON kind. A value that does not parse as its type
 * stays the string, as does INF or NaN, which JSON cannot write, and a whole number past 2^53, which
 * a JSON number would round.
 */
function typedValue(valueType: unknown, held: string): unknown {
  const kind = JSON_KIND[String(valueType)];
  if (kind === "boolean") {
    if (held === "true" || held === "1") return true;
    if (held === "false" || held === "0") return false;
    return held;
  }
  if ((kind === "integer" && XSD_INTEGER.test(held)) || (kind === "number" && XSD_NUMBER.test(held))) {
    const number = Number(held);
    if (!Number.isFinite(number)) return held;
    return XSD_INTEGER.test(held) && !Number.isSafeInteger(number) ? held : number;
  }
  return held;
}

// deno-lint-ignore no-explicit-any
export function valueOnly(element: any): unknown {
  switch (element?.modelType) {
    case "Property":
      // `value` is absent, not null, for an unpublished metric -- see the rule in shell.ts. Null is
      // the honest ValueOnly rendering of that: the element exists and has no value.
      return element.value === undefined || element.value === null ? null : typedValue(element.valueType, element.value);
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

/**
 * One element on its own, as an element route answers it: `{ "<idShort>": form }`, so the answer is
 * a JSON object whatever the element. A list's item has no idShort, so it is its form alone.
 */
// deno-lint-ignore no-explicit-any
export function elementValueOnly(element: any): unknown {
  return typeof element?.idShort === "string" && element.idShort !== ""
    ? { [element.idShort]: valueOnly(element) }
    : valueOnly(element);
}

// deno-lint-ignore no-explicit-any
export function submodelValueOnly(submodel: any): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const element of submodel?.submodelElements ?? []) out[element.idShort] = valueOnly(element);
  return out;
}
