### From 1.11.0, aas-api's `$value` writes a Property by its type, and a path can name a list's item

Read this if something reads `aas-api` with `/$value`, the ValueOnly form. Nothing on the site has to be
changed, and exported files do not change.

From 1.11.0, a Property in the ValueOnly form is its value in the JSON kind of its `valueType`, as
IDTA-01001's table gives it:

| `valueType` | In 1.10.0 | From 1.11.0 |
| :--- | :--- | :--- |
| `xs:boolean` | `"true"` | `true` |
| A number type, such as `xs:int`, `xs:long` or `xs:double` | `"42"` | `42` |
| Any other type, such as `xs:string`, `xs:date` or `xs:anyURI` | `"42"` | `"42"`, as before |

A value that does not parse as its type is still a string. So is a whole number larger than 2^53, because
a JSON number would round it. A Property with no value is still `null`.

So the Asset Interfaces Description's `observable` reads `true`, and a telemetry metric's number reads as a
number. **A client that compared a value to a string,** such as `observable == "true"`, compares it to the
JSON value instead. A request without `/$value` answers as before: every value there is a string, as the
metamodel requires.

An idShortPath can also name an item of a list, as `name[n]`, counted from 0. So
`I3X.EndpointMetadata.security[0]` is the first item of that `security` list. In 1.10.0 it answered `404`.
An index past the end of a list answers `404`.
