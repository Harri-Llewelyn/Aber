### From 1.12.0, an AI host can ask the site questions over MCP

Read this if you want an AI assistant outside Aber to answer questions about your site. Nothing
changes until you switch it on.

The i3X server can answer the Model Context Protocol at `https://i3x.<domain>/mcp`, with twelve
read-only tools: what is out there, what it means, what it is reading, what is wrong, what changed
and what is available ([#315](https://github.com/Harri-Llewelyn/Aber/issues/315)). Each tool reads as
the account whose token the host sends, so it answers only what that account may read. It is off by
default. To switch it on, set `i3xService.mcp.enabled: true` in the chart's values and run
`helm upgrade`.

The host sends a machine identity's token, issued on **Access Control › Machine identities**, or
signs a person in through an app an Administrator registered on **Access Control › Apps** and named
in `i3xService.mcp.clientIds`. A dashboard session's token is refused.

The Read-only API client may not read the Audit Trail, so the tool that answers what changed tells
it so. To let an assistant answer what changed, issue its token for a machine identity of its own
that holds `audit_trail:read`.

The i3X server's README says how to connect a host and what each tool answers
([MCP](../../i3x/README.md#mcp)).
