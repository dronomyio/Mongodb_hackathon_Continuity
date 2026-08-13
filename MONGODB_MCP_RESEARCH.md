# MongoDB Agent Skills and MCP Server Research

## Verified fit for Continuity

The initial implementation used MongoDB Atlas as the runtime state store but did **not** include the two MongoDB developer enablement resources called out in the hackathon brief: the official MongoDB Agent Skills and MongoDB MCP Server. This revision adds both as first-class development and operations assets.

| Resource | Role in this project | Safety boundary |
|---|---|---|
| MongoDB Agent Skills | Give the coding agent canonical guidance on connection management, schema design, natural-language query generation, query optimization, and Atlas Search/vector design | Development-time guidance; it is not a production dependency or an agent runtime prompt |
| MongoDB MCP Server | Allow an authorized coding agent to inspect schema, collections, indexes, and counts in the live Continuity database while developing or debugging | Starts in read-only mode. It is separate from the public web application and must not be exposed over unauthenticated HTTP |
| MongoDB Node.js driver | Continue to serve the application’s deliberate write path: persist threads, resolve threads, and save verified post-call conversations | Runtime application data access; controlled by the application’s REST API and validation rules |

## Official installation and configuration facts

MongoDB documents that its official Agent Skills can be installed with `npx skills add mongodb/agent-skills`, or manually copied from the official `mongodb/agent-skills` repository. The skills include a MongoDB MCP setup skill, connection guidance, schema design, natural-language querying, query optimization, and Search/AI recommendations.

MongoDB documents the MCP Server as a client-attached service that can use a connection string through `MDB_MCP_CONNECTION_STRING`, or Atlas service-account credentials when Atlas management tools are needed. Its documented configuration starts with `--readOnly`; MongoDB recommends read-only mode unless writes are explicitly required. The MCP Server is normally attached to an MCP-capable coding client over stdio. The official server documentation warns against exposing its HTTP transport without authentication and network controls.

## Project integration decision

Continuity includes the official MongoDB Agent Skills under `agent-skills/mongodb/`, an example MCP client configuration under `mcp/mongodb-mcp.json.example`, and a project-specific `MONGODB_AGENT_WORKFLOW.md`. The example config uses `MDB_MCP_CONNECTION_STRING` and `--readOnly` by default. A deliberate `--readOnly` removal is required before using write tools.

The project’s `MONGODB_URI` remains the runtime application connection string. It is not copied into source control or embedded into an MCP configuration. Users must place their actual MongoDB URI locally in `.env` and then inject it as `MDB_MCP_CONNECTION_STRING` in their own MCP-client configuration.

## Sources

1. MongoDB Agent Skills documentation: https://www.mongodb.com/docs/agent-skills/
2. MongoDB MCP Server getting-started documentation: https://www.mongodb.com/docs/mcp-server/get-started/
3. Official MongoDB Agent Skills repository: https://github.com/mongodb/agent-skills
4. Official MongoDB MCP Server repository: https://github.com/mongodb-js/mongodb-mcp-server
