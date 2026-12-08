# Documentation for contributors

This folder is for people who work on Aber's code. It holds the design documents, the API
specifications, the testing and release guides, and the security model.

To install Aber or use it, start in [`help/`](../help/README.md) instead. It holds the install
guide, the tutorial, the glossary and the dashboard's help.

[`index.yaml`](index.yaml) names every document here and in `help/`, what it covers, and whether
it is current or a historical record. It is for a tool that retrieves passages to answer a
question, such as an assistant.

The [architecture overview](architecture.md#repository-map) lists every folder in the repository
and what each covers. Each component's own README sits beside its code. The
overview also says [how Aber identifies things](architecture.md#how-aber-identifies-things): the key and
the public ids of each kind.

The [gateway lifecycle](gateway-lifecycle.md) says what each step of a gateway's life leaves behind, for each
type: its status, setup tokens, credential record, broker account, forge repository and Audit Trail rows.

The [automations reference](automations.md) is the format of the file a person writes or uploads to
raise an alert: its keys, what the database does with it, and what happens when a device goes.

The [device schemas reference](device-schemas.md) is the format of the file a person exports from the
Schemas page or uploads to it: its keys, and how an upload becomes a new draft version.

The [derived metrics reference](derived-metrics.md) is the format of the file a person exports from the
Metrics page's Derived tab or uploads to it: its keys, and why a description is all an upload can change.
