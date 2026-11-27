import { buildInterfacesDescription, INTERFACES_TEMPLATE_ID, type TemplateElement } from "../_shared/aas/shell.ts";
import { submodelValueOnly, valueOnly } from "./valueOnly.ts";

// Local rather than an assertion library: a test import would enter deno.lock and the image's graph.
const assert = {
  equal(actual: unknown, expected: unknown, message = "") {
    const [a, e] = [JSON.stringify(actual), JSON.stringify(expected)];
    if (a !== e) throw new Error(`${message ? `${message}: ` : ""}expected ${e}, got ${a}`);
  },
};

// deno-lint-ignore no-explicit-any
type Anything = any;

const property = (idShort: string | undefined, value: string) => ({ modelType: "Property", idShort, valueType: "xs:string", value });
const list = (idShort: string | undefined, typeValueListElement: string, value: unknown[]) => ({
  modelType: "SubmodelElementList",
  idShort,
  typeValueListElement,
  value,
});

Deno.test("a list of Properties is the array of their values, in the list's order", () => {
  // IDTA-01001's own example: a list's items carry no idShort in the form.
  const authors = list("Authors", "Property", [property(undefined, "Martha"), property(undefined, "Jonathan"), property(undefined, "Clark")]);
  assert.equal(valueOnly(authors), ["Martha", "Jonathan", "Clark"]);
  assert.equal(valueOnly(list("Nobody", "Property", [])), []);
});

Deno.test("a list of lists is an array of arrays, an empty one included", () => {
  const listOfLists = list("ListOfLists", "SubmodelElementList", [
    list(undefined, "Property", [property(undefined, "A")]),
    list(undefined, "Property", []),
    list(undefined, "Property", [property(undefined, "B"), property(undefined, "C")]),
  ]);
  assert.equal(valueOnly(listOfLists), [["A"], [], ["B", "C"]]);
});

Deno.test("a list of collections is an array of objects, and a list in a collection is an array under its idShort", () => {
  const classification = (system: string, id: string) => ({
    modelType: "SubmodelElementCollection",
    value: [property("ProductClassificationSystem", system), property("ProductClassId", id)],
  });
  const classifications = list("ProductClassifications", "SubmodelElementCollection", [
    classification("ECLASS", "27-01-88-77"),
    classification("IEC CDD", "0112/2///61987#ABA827"),
  ]);
  const submodel = {
    modelType: "Submodel",
    submodelElements: [{ modelType: "SubmodelElementCollection", idShort: "General", value: [classifications] }],
  };
  assert.equal(submodelValueOnly(submodel), {
    General: {
      ProductClassifications: [
        { ProductClassificationSystem: "ECLASS", ProductClassId: "27-01-88-77" },
        { ProductClassificationSystem: "IEC CDD", ProductClassId: "0112/2///61987#ABA827" },
      ],
    },
  });
});

Deno.test("a ReferenceElement is its Reference", () => {
  const reference = { type: "ExternalReference", keys: [{ type: "GlobalReference", value: "0173-1#02-BAA120#008" }] };
  assert.equal(valueOnly({ modelType: "ReferenceElement", idShort: "MaxRotationSpeedReference", value: reference }), reference);
});

const COLUMNS = [
  "path", "parent_path", "ordinal", "id_short", "model_type", "value_type", "semantic_id", "semantic_id_type",
  "supplemental_semantic_ids", "cardinality", "definition", "example_value",
] as const;

/** The Asset Interfaces Description's rows, read from the block 0320 seeds them with, as interfaces_description_test.ts reads them. */
function seededRows(): TemplateElement[] {
  const sql = Deno.readTextFileSync(new URL(
    "../../migrations/0320_an_idta_template_is_seeded_with_its_nested_elements.sql",
    import.meta.url,
  ));
  const block = sql.slice(sql.indexOf(`SELECT '${INTERFACES_TEMPLATE_ID}'`));
  const token = /ARRAY\[([^\]]*)\]::text\[\]|'((?:[^']|'')*)'|NULL|\d+/g;
  const text = (value: string) => value.replaceAll("''", "'");
  return block.slice(0, block.indexOf("\n  ) AS e (")).split("\n").filter((line) => line.startsWith("('"))
    .map((line) => {
      const values = [...line.matchAll(token)].map((m) =>
        m[1] !== undefined
          ? [...m[1].matchAll(/'((?:[^']|'')*)'/g)].map((s) => text(s[1]))
          : m[2] !== undefined
          ? text(m[2])
          : m[0] === "NULL"
          ? null
          : Number(m[0])
      );
      const row = Object.fromEntries(COLUMNS.map((column, i) => [column, values[i]]));
      return { ...row, template_id: INTERFACES_TEMPLATE_ID } as unknown as TemplateElement;
    });
}

/** The element at a dotted idShort path, as aas-api walks one. */
function at(node: Anything, path: string): Anything {
  let found: Anything = node;
  for (const idShort of path.split(".")) {
    found = (found.submodelElements ?? found.value ?? []).find((e: Anything) => e.idShort === idShort);
    if (!found) throw new Error(`no element at ${path} (stopped at ${idShort})`);
  }
  return found;
}

Deno.test("the Asset Interfaces Description's security lists are arrays of model references, with no metamodel left", () => {
  const id = "https://aber.local/ids/asset/dev0123456789abcdef01234/submodel/AssetInterfacesDescription";
  const aid = buildInterfacesDescription(
    id,
    { id: "d1", sparkplug_id: "dev0123456789abcdef01234", name: "Press 1" },
    [{ name: "PART_COUNT", datatype: 4 }],
    { elements: seededRows(), i3x: { origin: "https://i3x.plant.example" }, uns: { broker: "mqtts://mqtt.plant.example:8883", topic: "uns/Press 1" } },
  )!;
  const served: Anything = submodelValueOnly(aid);
  for (const [idShort, scheme] of [["I3X", "bearer_sc"], ["UnifiedNamespace", "basic_sc"]]) {
    const reference = {
      type: "ModelReference",
      keys: [
        { type: "Submodel", value: id },
        ...[idShort, "EndpointMetadata", "securityDefinitions", scheme].map((value) => ({ type: "SubmodelElementCollection", value })),
      ],
    };
    assert.equal(served[idShort].EndpointMetadata.security, [reference], idShort);
    assert.equal(served[idShort].InteractionMetadata.properties.PART_COUNT.forms.security, [reference], idShort);
    // The one element's form, as /submodel-elements/{idShortPath}/$value answers it.
    assert.equal(valueOnly(at(aid, `${idShort}.EndpointMetadata.security`)), [reference], idShort);
  }
  assert.equal(JSON.stringify(served).includes("modelType"), false, "a metamodel key is left in the form");
});
