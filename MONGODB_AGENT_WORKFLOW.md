# MongoDB Agent Skills and MCP Workflow

> **Purpose.** Continuity uses MongoDB in three deliberately separate ways: the application writes validated operational state, the MongoDB MCP Server gives an authorized coding agent live inspection tools, and MongoDB Agent Skills supply development-time expertise. This separation keeps a public voice experience from receiving unrestricted database administration capabilities.

## Responsibility boundaries

| Layer | What it does | What it must not do |
|---|---|---|
| Application runtime | Persists projects, continuity threads, resolution notes, and verified post-call transcripts through the Node.js MongoDB driver | Expose the MongoDB URI or database-administration tools to the browser |
| MongoDB MCP Server | Lets a trusted coding agent inspect live schemas, indexes, counts, and query plans while developing or debugging | Run as a public HTTP endpoint or inherit write permissions by default |
| MongoDB Agent Skills | Helps the coding agent choose MongoDB schemas, indexes, aggregation patterns, connection settings, and search approaches | Become a production dependency or substitute for live database access |

The official MongoDB skills include MCP setup, connection guidance, schema design, natural-language querying, query optimization, and search/AI recommendations.[1] The official MCP Server supports database inspection and query tools, and can use a connection string supplied through `MDB_MCP_CONNECTION_STRING`.[2]

## Install and activate the skills

The repository vendors the official skills in [`agent-skills/mongodb/`](agent-skills/mongodb/), including its Apache-2.0 license. For a supported external coding agent, install the upstream skills using:

```bash
npx skills add mongodb/agent-skills
```

Alternatively, configure the coding agent to read the vendored `agent-skills/mongodb/` directory. The official MongoDB documentation describes skills as development assistance that is invoked when MongoDB-related work is requested; they are not shipped to end users.[1]

## Connect a coding agent through the MCP Server

Use [`mcp/mongodb-mcp.json.example`](mcp/mongodb-mcp.json.example) as the starting point for an MCP-capable coding agent. It calls the official server through `npx`, passes the connection string via the `MDB_MCP_CONNECTION_STRING` environment variable, and starts with `--readOnly`. For a Docker-based MCP process, use [`mcp/mongodb-mcp.docker.json.example`](mcp/mongodb-mcp.docker.json.example), which launches MongoDB’s official MCP image as a stdio process and passes the connection string only through the MCP client environment.[2]

```json
{
  "mcpServers": {
    "mongodb-continuity": {
      "command": "npx",
      "args": ["-y", "mongodb-mcp-server@latest", "--readOnly"],
      "env": {
        "MDB_MCP_CONNECTION_STRING": "<your Atlas URI>",
        "MDB_MCP_READ_ONLY": "true"
      }
    }
  }
}
```

> **Credential rule.** Keep the real URI in a local secrets file or the MCP client’s secret store. Do not commit it to this repository, add it to a command-line argument, or expose it to browser code. MongoDB recommends environment variables rather than command-line arguments for connection strings and API credentials.[2]

The MCP Server should remain in read-only mode for the shared or production Continuity database. To make intentional schema changes, use the application migration/change process after peer review. If write tools are temporarily required in a non-production environment, remove `--readOnly` and `MDB_MCP_READ_ONLY` only for that isolated configuration, then restore read-only mode.

## Recommended development loop

| Moment | Agent Skills contribution | MCP Server verification |
|---|---|---|
| Change a document model | Apply the schema-design skill to evaluate embeds, references, validation, and access patterns | Inspect the current collection schema and sample documents before changing code |
| Add a query or aggregation | Apply natural-language-querying guidance to produce an explicit pipeline | Run the aggregation against a safe dataset, then compare the result to the UI/API expectation |
| Address latency | Apply the connection and query-optimizer skills | Inspect existing indexes and run an explain plan before adding an index |
| Add a semantic-memory feature | Apply search-and-AI guidance | Inspect index configuration and test relevant retrieval behavior |
| Tune recall quality | Apply search-and-AI guidance on `numCandidates`, quantization, and pre-filtering | Run the recall pipeline against `memory_units` and compare ANN results to an `exact: true` baseline |
| Debug an incident | Use the connection skill to interpret connection failures | Inspect counts, schema, indexes, and safe query results in read-only mode |

## Continuity-specific MCP prompts

After connecting the MCP Server in read-only mode, give the coding agent a focused request such as:

```text
Use MongoDB MCP in read-only mode to inspect the continuity database. Summarize the schemas of projects, continuity_threads, conversations, and memory_units; list the indexes on each, including search indexes; count active threads by severityRank; report how many memory_units have an embedding field and how many do not; and identify any query/index mismatch in the project brief API. Do not retrieve raw transcript content.
```

This keeps the MCP session aligned with the hackathon theme: a coding agent can reason from the **actual evolving memory system**, while the product’s voice agent continues to use validated application APIs for its runtime actions.

Where the skills found real defects in this codebase — worth recording, because it is the point of installing them:

| Skill | What it found | Fix |
|---|---|---|
| `mongodb-schema-design` (Computed Pattern) | The memory brief wanted threads in risk order, but `severity` sorts lexically — `"critical" < "high" < "low" < "medium"` — so "low" items ranked above "medium" ones | Stored `severityRank` as an integer and indexed on it (`server/types.ts`, `server/memory.ts`) |
| `mongodb-query-optimizer` | `listActiveThreads` fetched every active thread and sorted in JavaScript, which no index can serve | Sort in the database via `thread_risk_order` |
| `mongodb-query-optimizer` | `GET /api/projects` ran one aggregation per project inside a `Promise.all` — N+1 round-trips | Single `$group` pipeline over all projects |
| `mongodb-search-and-ai` | No retrieval layer existed; resolved threads and transcripts were write-only | `memory_units` with a `vectorSearch` index, `filter` fields for pre-filtered tenant isolation, and two-stage recall with reranking |

## Verifying the vector index through MCP

After running `npm run memory:index`, a read-only MCP session can confirm the index is real rather than merely documented:

```text
List the search indexes on the memory_units collection and show the full latestDefinition for memory_vector_index. Confirm the vector field's numDimensions and similarity, and confirm that projectId, kind, and status are declared as filter fields. Then report the index's status and queryable flag.
```

Pre-filtering on `projectId` is a correctness boundary, not only a performance choice: it is what prevents one production's memory from being recalled into another's voice session. Confirming those `filter` declarations exist is worth doing explicitly.

## Atlas administration is intentionally not enabled

A simple connection string grants the MCP Server database-level access. MongoDB Atlas-management tools require separate Atlas service-account credentials; those are not needed for Continuity’s core development loop and are intentionally absent from `.env`.[2] Add them only if the user explicitly needs managed-cluster actions such as inspecting Atlas Performance Advisor or administering Atlas resources, and scope the service account to the least privilege required.

## References

[1] [MongoDB Agent Skills documentation](https://www.mongodb.com/docs/agent-skills/)

[2] [MongoDB MCP Server documentation and official server repository](https://www.mongodb.com/docs/mcp-server/get-started/)
