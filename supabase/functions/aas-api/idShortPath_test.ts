import { collection, property } from "../_shared/aas/shell.ts";
import { elementAt } from "./idShortPath.ts";

// Local rather than an assertion library: a test import would enter deno.lock and the image's graph.
const assert = {
  equal(actual: unknown, expected: unknown, message = "") {
    const [a, e] = [JSON.stringify(actual), JSON.stringify(expected)];
    if (a !== e) throw new Error(`${message ? `${message}: ` : ""}expected ${e}, got ${a}`);
  },
};

const list = (idShort: string | undefined, typeValueListElement: string, value: unknown[]) => ({
  modelType: "SubmodelElementList",
  idShort,
  typeValueListElement,
  value,
});
const reference = (scheme: string) => ({
  modelType: "ReferenceElement",
  value: { type: "ModelReference", keys: [{ type: "SubmodelElementCollection", value: scheme }] },
});
const item = (idShort: string | undefined, value: unknown[]) => ({ modelType: "SubmodelElementCollection", idShort, value });

// The Asset Interfaces Description's shape, a list of references in a collection, beside a list of
// collections and a list of lists.
const submodel = {
  modelType: "Submodel",
  submodelElements: [
    item("I3X", [
      property("title", "xs:string", "i3X"),
      item("EndpointMetadata", [list("security", "ReferenceElement", [reference("bearer_sc"), reference("other_sc")])]),
    ]),
    list("ProductClassifications", "SubmodelElementCollection", [
      item(undefined, [property("ProductClassId", "xs:string", "27-01-88-77")]),
      item(undefined, [property("ProductClassId", "xs:string", "0112/2///61987#ABA827")]),
    ]),
    list("ListOfLists", "SubmodelElementList", [
      list(undefined, "Property", [property("A", "xs:string", "A")]),
      list(undefined, "Property", []),
    ]),
  ],
};

Deno.test("name[n] is item n of a list, at any depth", () => {
  assert.equal(elementAt(submodel, "I3X.EndpointMetadata.security[0]"), reference("bearer_sc"));
  assert.equal(elementAt(submodel, "I3X.EndpointMetadata.security[1]"), reference("other_sc"));
  assert.equal(elementAt(submodel, "ProductClassifications[1]")?.value[0].value, "0112/2///61987#ABA827");
});

Deno.test("a dot after an item steps into the item, and a second index into a list of lists", () => {
  assert.equal(elementAt(submodel, "ProductClassifications[0].ProductClassId")?.value, "27-01-88-77");
  assert.equal(elementAt(submodel, "ListOfLists[0][0]")?.value, "A");
  assert.equal(elementAt(submodel, "ListOfLists[1]")?.value, []);
});

Deno.test("an index past the end, into a collection or into a Property finds nothing", () => {
  for (
    const path of [
      "I3X.EndpointMetadata.security[2]",
      "ListOfLists[1][0]",
      "I3X.EndpointMetadata[0]",
      "I3X.title[0]",
      "ProductClassifications[0].Nope",
      "ListOfLists[0].A",
    ]
  ) {
    assert.equal(elementAt(submodel, path), null, path);
  }
});

Deno.test("a list's item has no idShort to be found by, and a malformed index is no step", () => {
  for (
    const path of [
      "ProductClassifications.ProductClassId",
      "I3X.EndpointMetadata.security[]",
      "I3X.EndpointMetadata.security[-1]",
      "I3X.EndpointMetadata.security[0",
      "I3X.EndpointMetadata.security[a]",
      "I3X.EndpointMetadata.[0]",
      "[0]",
    ]
  ) {
    assert.equal(elementAt(submodel, path), null, path);
  }
  assert.equal(elementAt(submodel, "I3X.EndpointMetadata.security")?.modelType, "SubmodelElementList");
});

Deno.test("a path of collections reads as it always has, a stray dot included", () => {
  const metrics = { submodelElements: [collection("Metrics", [property("Systems_TEMPERATURE", "xs:double", 21.5)])] };
  assert.equal(elementAt(metrics, "Metrics.Systems_TEMPERATURE")?.value, "21.5");
  assert.equal(elementAt(metrics, "Metrics.Systems_TEMPERATURE.")?.value, "21.5");
  assert.equal(elementAt(metrics, "Metrics.Nope"), null);
  assert.equal(elementAt(metrics, "Metrics.Systems_TEMPERATURE.Nope"), null);
});
