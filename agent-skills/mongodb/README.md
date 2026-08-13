# Official MongoDB Agent Skills

This directory vendors the official **MongoDB Agent Skills** from [`mongodb/agent-skills`](https://github.com/mongodb/agent-skills), under its Apache-2.0 license (included as [`LICENSE`](LICENSE)). It is included so a coding agent working on Continuity has the relevant MongoDB guidance in the same repository as the application.

## Included skills and their Continuity use

| Skill | Use in Continuity |
|---|---|
| `mongodb-mcp-setup` | Configures a secure, read-only-by-default MongoDB MCP Server for live database inspection. |
| `mongodb-connection` | Guides robust Node.js MongoDB connection handling, pooling, timeouts, and diagnosis. |
| `mongodb-schema-design` | Reviews the `projects`, `continuity_threads`, and `conversations` document models as the product grows. |
| `mongodb-natural-language-querying` | Helps translate product analytics questions into safe queries and aggregations. |
| `mongodb-query-optimizer` | Assesses indexes and query plans as handoff data grows. |
| `mongodb-search-and-ai` | Guides a future semantic-memory layer without confusing it with the current operational-state memory. |
| `mongodb-atlas-stream-processing` | Supports a future event stream for multi-operator handoffs, if such scale is needed. |

## Installation into a coding agent

For coding agents that support the Agent Skills directory, install from the official source:

```bash
npx skills add mongodb/agent-skills
```

Alternatively, point the agent at this vendored `agent-skills/mongodb/` directory according to that agent’s own configuration model. Do not copy this directory into production application containers; the skills are a development-time asset, not a browser/runtime dependency.

## Related MCP configuration

The MCP client templates are in [`../../mcp/`](../../mcp/). The `mongodb-mcp.json.example` template runs the official MCP Server in `--readOnly` mode and accepts a connection string only through `MDB_MCP_CONNECTION_STRING`. Never commit an actual connection string to an MCP configuration file.

## Upstream sources

- [MongoDB Agent Skills documentation](https://www.mongodb.com/docs/agent-skills/)
- [MongoDB Agent Skills repository](https://github.com/mongodb/agent-skills)
- [MongoDB MCP Server guide](https://www.mongodb.com/docs/mcp-server/get-started/)
