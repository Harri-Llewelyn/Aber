### From 1.11.0, aas-api's `$value` writes a list as the array of its items' values

Read this if something reads `aas-api` with `/$value`, the ValueOnly form. Nothing on the site has to be
changed, and exported files do not change.

From 1.11.0, a `SubmodelElementList` in the ValueOnly form is the array of its items' values, in order, as
IDTA-01001 writes one. A `ReferenceElement` is its Reference, an object of `type` and `keys`. In 1.10.0
each item in a list kept its metamodel, as `{"modelType": "ReferenceElement", "value": {...}}`.

The only lists a shell carries are the `security` lists of the Asset Interfaces Description, which 1.10.0
added. So `security` now reads `[{"type": "ModelReference", "keys": [...]}]`. **A client that read
`security[0].value`** reads `security[0]` instead. A request without `/$value` answers as before.
