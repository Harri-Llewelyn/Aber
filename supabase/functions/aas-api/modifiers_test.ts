import { ClientMistake } from "./http.ts";
import { stepsTo } from "./idShortPath.ts";
import {
  elementAs,
  elementMetadata,
  elementPaths,
  elementsAs,
  modifierOf,
  pathDepth,
  refuseModifier,
  shellReference,
  submodelAs,
  submodelMetadata,
  submodelPaths,
} from "./modifiers.ts";

// Local rather than an assertion library: a test import would enter deno.lock and the image's graph.
const assert = {
  equal(actual: unknown, expected: unknown, message = "") {
    const [a, e] = [JSON.stringify(actual), JSON.stringify(expected)];
    if (a !== e) throw new Error(`${message ? `${message}: ` : ""}expected ${e}, got ${a}`);
  },
  ok(value: unknown, message: string) {
    if (!value) throw new Error(message);
  },
};

// deno-lint-ignore no-explicit-any
type Anything = any;

const property = (idShort: string | undefined, value: string) => ({
  modelType: "Property",
  ...(idShort ? { idShort } : {}),
  valueType: "xs:string",
  value,
  semanticId: { type: "ExternalReference", keys: [{ type: "GlobalReference", value: `https://example.test/${idShort}` }] },
});

/** A submodel with a Property, a collection holding a list of two items, and a file. */
const SUBMODEL: Anything = {
  modelType: "Submodel",
  id: "https://aber.local/ids/asset/dev000000000000000000001/submodel/Example",
  idShort: "Example",
  submodelElements: [
    property("Serial", "SN-1"),
    {
      modelType: "SubmodelElementCollection",
      idShort: "Axes",
      value: [
        property("Speed", "1.5"),
        { modelType: "SubmodelElementList", idShort: "Limits", typeValueListElement: "Property", value: [property(undefined, "1"), property(undefined, "2")] },
      ],
    },
    { modelType: "File", idShort: "Manual", contentType: "application/pdf", value: "https://example.test/manual.pdf" },
  ],
};

const url = (query = "") => new URL(`http://aas-api.test/submodels/x/$path${query}`);

function refused(run: () => unknown): ClientMistake | null {
  try {
    run();
  } catch (err) {
    return err instanceof ClientMistake ? err : null;
  }
  return null;
}

Deno.test("a modifier is the last segment of a path, and nothing else is one", () => {
  for (const modifier of ["$value", "$metadata", "$reference", "$path"]) {
    assert.equal(modifierOf(`/submodels/abc/${modifier}`), modifier);
  }
  for (const path of ["/submodels", "/submodels/abc", "/shells/$referenceX", "/$metadata/abc", "/submodels/$Path"]) {
    assert.equal(modifierOf(path), null, path);
  }
});

Deno.test("a route answers 404 for a modifier it does not serve, and nothing for one it does", async () => {
  assert.equal(refuseModifier(null, [], "a shell"), null);
  assert.equal(refuseModifier("$reference", ["$reference"], "a shell"), null);
  const answer = refuseModifier("$path", ["$reference"], "a list of shells");
  assert.equal(answer?.status, 404);
  assert.equal((await answer!.json()).messages[0].text, "No $path form of a list of shells is served");
});

// ---- $metadata -----------------------------------------------------------------------------------

Deno.test("$metadata is a submodel without its elements, and an element without its value", () => {
  const metadata: Anything = submodelMetadata(SUBMODEL);
  assert.equal(Object.keys(metadata), ["modelType", "id", "idShort"]);
  assert.equal(elementMetadata(SUBMODEL.submodelElements[0]), {
    modelType: "Property",
    idShort: "Serial",
    valueType: "xs:string",
    semanticId: SUBMODEL.submodelElements[0].semanticId,
  });
  const axes: Anything = elementMetadata(SUBMODEL.submodelElements[1]);
  assert.equal([axes.idShort, "value" in axes], ["Axes", false]);
  assert.equal(elementMetadata(SUBMODEL.submodelElements[2]), { modelType: "File", idShort: "Manual", contentType: "application/pdf" });
});

// ---- $reference ----------------------------------------------------------------------------------

Deno.test("$reference is a ModelReference to the shell, the submodel or the element, a list's item by its index", () => {
  assert.equal(shellReference({ id: "urn:shell" }), { type: "ModelReference", keys: [{ type: "AssetAdministrationShell", value: "urn:shell" }] });
  assert.equal(submodelAs("$reference", SUBMODEL, url()), { type: "ModelReference", keys: [{ type: "Submodel", value: SUBMODEL.id }] });
  const item: Anything = elementAs("$reference", SUBMODEL, stepsTo(SUBMODEL, "Axes.Limits[1]")!, url());
  assert.equal(item.keys, [
    { type: "Submodel", value: SUBMODEL.id },
    { type: "SubmodelElementCollection", value: "Axes" },
    { type: "SubmodelElementList", value: "Limits" },
    { type: "Property", value: "1" },
  ]);
  assert.equal(
    (elementsAs("$reference", SUBMODEL, url()) as Anything[]).map((ref) => ref.keys[1].value),
    ["Serial", "Axes", "Manual"],
  );
});

// ---- $path ---------------------------------------------------------------------------------------

Deno.test("$path lists a submodel's idShortPaths, each before those below it, or its own alone at core", () => {
  assert.equal(submodelPaths(SUBMODEL, pathDepth(url())), ["Serial", "Axes", "Axes.Speed", "Axes.Limits", "Axes.Limits[0]", "Axes.Limits[1]", "Manual"]);
  assert.equal(submodelPaths(SUBMODEL, pathDepth(url("?level=core"))), ["Serial", "Axes", "Manual"]);
  assert.equal(elementsAs("$path", SUBMODEL, url("?level=deep")), submodelPaths(SUBMODEL, Infinity));
});

Deno.test("an element's $path is its own and those below it, written as the specification writes them", () => {
  assert.equal(elementPaths(stepsTo(SUBMODEL, "Axes")!, Infinity), ["Axes", "Axes.Speed", "Axes.Limits", "Axes.Limits[0]", "Axes.Limits[1]"]);
  assert.equal(elementPaths(stepsTo(SUBMODEL, "Axes")!, 1), ["Axes", "Axes.Speed", "Axes.Limits"]);
  assert.equal(elementPaths(stepsTo(SUBMODEL, "Axes.Limits")!, Infinity), ["Axes.Limits", "Axes.Limits[0]", "Axes.Limits[1]"]);
});

Deno.test("$path of an element that holds none, and a level outside deep and core, are the client's mistake", () => {
  assert.ok(refused(() => elementPaths(stepsTo(SUBMODEL, "Serial")!, Infinity)), "a Property's $path was answered");
  assert.ok(refused(() => elementPaths(stepsTo(SUBMODEL, "Axes.Limits[0]")!, Infinity)), "a list item's $path was answered");
  for (const level of ["%23%23%23%23%23", "Deep", ""]) {
    assert.ok(refused(() => pathDepth(url(`?level=${level}`))), `level=${level} was read`);
  }
});

Deno.test("a path's steps name each element it passes through, a list's item by its index", () => {
  assert.equal(stepsTo(SUBMODEL, "Axes.Limits[0]")!.map((step) => step.name), ["Axes", "Limits", "0"]);
  assert.equal(stepsTo(SUBMODEL, "Axes.Limits[2]"), null);
  assert.equal(stepsTo(SUBMODEL, "Serial.Nope"), null);
  assert.equal(stepsTo(SUBMODEL, ""), null);
});
