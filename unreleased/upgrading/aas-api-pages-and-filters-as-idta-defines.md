### From 1.11.0, aas-api pages every list by `limit`, filters `/shells`, and writes one element's `$value` as an object

Read this if a client reads `aas-api`'s lists, or one element with `/$value`. Nothing on the site has to
be changed, and exported files do not change.

From 1.11.0, `aas-api` answers these as IDTA-01002 defines them:

- **`/submodels` counts submodels.** In 1.10.0, `limit` counted devices, and a page held every
  submodel of each. A page now holds `limit` submodels. Its cursor names the next submodel by its
  device and its place there, so a cursor from 1.10.0 is refused with `400`. Start the walk again
  from the first page.
- **A shell's submodel references and a submodel's elements are paged.** In 1.10.0 one page held
  them all. A page now holds `limit` of them, 20 unless asked, with a cursor to the next. **A client
  that read one page** follows `paging_metadata.cursor` until it is gone. `limit=100`, the most a page
  holds, reads a list of up to 100 in one page.
- **`/shells` reads `idShort` and `assetIds`.** In 1.10.0 it ignored both and listed every shell. It
  now keeps the shells that match. An `assetIds` that is not a base64url-encoded SpecificAssetId is
  refused with `400`.
- **`level` and `extent` are checked.** A value other than `deep` or `core`, or `withBlobValue` or
  `withoutBlobValue`, is refused with `400` on the submodel routes. The answer to either valid value
  is as before.
- **One element's `$value` is an object under its idShort.** In 1.10.0,
  `/submodel-elements/SerialNumber/$value` answered the bare value, such as `"SN-0001"`. It now
  answers `{"SerialNumber": "SN-0001"}`. **A client that read the bare value** reads it under the
  element's idShort. An item of a list, reached by `[n]`, has no idShort, so it answers as before.

See [Connecting an AAS client](../../supabase/README.md#connecting-an-aas-client).
