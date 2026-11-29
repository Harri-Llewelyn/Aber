import { property } from "../_shared/aas/shell.ts";
import { submodelValueOnly, valueOnly } from "./valueOnly.ts";

// Local rather than an assertion library: a test import would enter deno.lock and the image's graph.
const assert = {
  equal(actual: unknown, expected: unknown, message = "") {
    const [a, e] = [JSON.stringify(actual), JSON.stringify(expected)];
    if (a !== e) throw new Error(`${message ? `${message}: ` : ""}expected ${e}, got ${a}`);
  },
};

/** A Property as the shell builds one, whose `value` is always the metamodel's string. */
const held = (valueType: string, value: unknown) => valueOnly(property("Value", valueType, value));

Deno.test("an xs:boolean is a JSON boolean, in each of the type's four spellings", () => {
  assert.equal(held("xs:boolean", true), true);
  assert.equal(held("xs:boolean", "true"), true);
  assert.equal(held("xs:boolean", "1"), true);
  assert.equal(held("xs:boolean", false), false);
  assert.equal(held("xs:boolean", "0"), false);
});

Deno.test("each whole-number type is a JSON number", () => {
  for (
    const valueType of [
      "xs:integer", "xs:long", "xs:int", "xs:short", "xs:byte", "xs:unsignedLong", "xs:unsignedInt",
      "xs:unsignedShort", "xs:unsignedByte", "xs:nonNegativeInteger", "xs:positiveInteger",
    ]
  ) {
    assert.equal(held(valueType, 42), 42, valueType);
    assert.equal(held(valueType, "+7"), 7, valueType);
  }
  assert.equal(held("xs:nonPositiveInteger", "-3"), -3);
  assert.equal(held("xs:negativeInteger", -3), -3);
});

Deno.test("a decimal, a double and a float are JSON numbers, an exponent included", () => {
  assert.equal(held("xs:decimal", "12.50"), 12.5);
  assert.equal(held("xs:double", 0.1 + 0.2), 0.1 + 0.2);
  assert.equal(held("xs:double", "-1.5E3"), -1500);
  assert.equal(held("xs:float", ".5"), 0.5);
  assert.equal(held("xs:float", "3."), 3);
});

Deno.test("a value that does not parse as its type stays the string it is", () => {
  assert.equal(held("xs:boolean", "yes"), "yes");
  assert.equal(held("xs:boolean", "TRUE"), "TRUE");
  assert.equal(held("xs:int", "1.5"), "1.5");
  assert.equal(held("xs:int", "42 rpm"), "42 rpm");
  assert.equal(held("xs:int", ""), "");
  assert.equal(held("xs:double", "1,5"), "1,5");
  // XSD's special values, which JSON has no number for.
  assert.equal(held("xs:double", "INF"), "INF");
  assert.equal(held("xs:float", "NaN"), "NaN");
  assert.equal(held("xs:double", "1e999"), "1e999");
});

Deno.test("a whole number past 2^53 stays its string, so no digit is rounded away", () => {
  assert.equal(held("xs:unsignedLong", "18446744073709551615"), "18446744073709551615");
  assert.equal(held("xs:long", "-9223372036854775808"), "-9223372036854775808");
  assert.equal(held("xs:long", String(Number.MAX_SAFE_INTEGER)), Number.MAX_SAFE_INTEGER);
});

Deno.test("a string, a date, a URI and bytes stay strings, though they look like numbers", () => {
  assert.equal(held("xs:string", "42"), "42");
  assert.equal(held("xs:string", "true"), "true");
  assert.equal(held("xs:date", "2026-11-29"), "2026-11-29");
  assert.equal(held("xs:dateTime", "2026-11-29T10:00:00Z"), "2026-11-29T10:00:00Z");
  assert.equal(held("xs:anyURI", "https://plant.example/1"), "https://plant.example/1");
  assert.equal(held("xs:gYear", "2026"), "2026");
  assert.equal(held("xs:base64Binary", "MTIz"), "MTIz");
});

Deno.test("an absent value is null, whatever its type", () => {
  for (const valueType of ["xs:boolean", "xs:int", "xs:double", "xs:string"]) {
    assert.equal(held(valueType, null), null, valueType);
    assert.equal(held(valueType, undefined), null, valueType);
  }
});

Deno.test("a Property in a collection and in a list is typed as one on its own is", () => {
  const submodel = {
    modelType: "Submodel",
    submodelElements: [{
      modelType: "SubmodelElementCollection",
      idShort: "Metrics",
      value: [
        property("PART_COUNT", "xs:long", 42),
        property("RUNNING", "xs:boolean", true),
        property("STATE", "xs:string", "idle"),
        property("TEMPERATURE", "xs:double", null),
        {
          modelType: "SubmodelElementList",
          idShort: "Setpoints",
          value: [property("A", "xs:float", 1.5), property("B", "xs:float", 2)],
        },
      ],
    }],
  };
  assert.equal(submodelValueOnly(submodel), {
    Metrics: { PART_COUNT: 42, RUNNING: true, STATE: "idle", TEMPERATURE: null, Setpoints: [1.5, 2] },
  });
});
