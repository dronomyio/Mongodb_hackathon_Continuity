# Research Notes

## Source findings

- ElevenLabs React SDK supports a browser voice conversation using `ConversationProvider` and `useConversation`; browser microphone permission should be requested before beginning a voice session. The SDK exposes connection, message, error, and mode callbacks.
- The browser must never receive the ElevenLabs API key. ElevenLabs recommends a server-created signed URL for authenticated browser sessions. Signed URLs expire after 15 minutes, though sessions started in that window may continue.
- ElevenLabs dynamic variables can personalize an agent’s system prompt, first message, and tool parameters. They can carry a memory brief and session identifiers at conversation start; variables with the `secret__` prefix are intended only for tool headers.
- ElevenLabs client tools may invoke frontend functions. The project can use these client tools to call authenticated backend APIs that query MongoDB and update persistent state during a conversation. The agent tool must be configured as blocking if it must await the result.
- ElevenLabs post-call transcription webhooks can provide the complete conversation transcript, conversation ID, metadata, and analysis summary. Webhook traffic should be validated using the HMAC signature in `elevenlabs-signature` and a shared webhook secret.
- The linked voice-cloning guide describes instant voice cloning for quick short-sample use and professional voice cloning for more accurate long-form training. A cloned or library voice must be selected in the ElevenLabs agent configuration via its voice ID.

## Implementation direction

Build **Continuity**: a voice-first production handoff agent for film and live-event teams. MongoDB holds active continuity threads, commitments, risks, handoff notes, and conversation records. This state is operational: the agent receives an ordered memory brief at session start; client tools can log or resolve items in real time; unresolved critical threads change the agent's opening and prioritization on subsequent sessions. The app will include a short guided "agent configuration" section with the exact prompt and tool schemas that must be copied into the user’s ElevenLabs agent.

## Second-round findings: semantic memory and agent provisioning

Verified while adding long-term memory and code-driven agent setup. Recorded because several of these contradict either intuition or the first page of documentation you land on.

### MongoDB Vector Search

- The index field type for in-database automated embedding is **`autoEmbed`**, with a required `modality: "text"` and a required `model` from `voyage-4-lite | voyage-4 | voyage-4-large | voyage-code-3`. `numDimensions` is optional and defaults to **1024**, constrained to 256/512/1024/2048.
- `autoEmbed`'s `quantization` enum is **different** from the classic `vector` type's: `float | scalar | binary | binaryNoRescore`, and `"none"` is not valid. Recommended pairings are `scalar`→`cosine`, `float`→`dotProduct`, `binary`→`euclidean`.
- Automated embedding is a **Preview** feature; the documentation states it should not be used in production. On Atlas it requires M10+ **with storage auto-scaling enabled**, because generated embeddings are persisted to an internal database on the same cluster and a full disk stalls indexing. Self-managed support is MongoDB 8.2+ Community only, not Enterprise.
- When querying an autoEmbed index, `query` is an **object** with a `text` subfield — `query: { text: "…" }`. The `$vectorSearch` reference page and the self-managed prose both give the object form; one Atlas-tab example shows a bare string, which appears to be a documentation error. `query` and `queryVector` are mutually exclusive.
- `queryVector` format must match the index's `quantization` or the query silently returns **empty results** rather than erroring — a bad failure mode to debug live.
- `createSearchIndex` returns before the build completes. Poll `listSearchIndexes` and gate on **`queryable`**, not `status`: `queryable` can be `true` while `status` is still `BUILDING`, because an existing index keeps serving while a new definition is staged.
- Search-index commands require a deployment running `mongot`. Off-Atlas they throw `Search index commands are only supported with Atlas`; before server 7.1 they silently returned empty results instead.
- The Atlas Embedding and Reranking API is at `https://ai.mongodb.com/v1`, authenticated with `Authorization: Bearer <Voyage model API key>` — not an Atlas Admin API key. `/embeddings` and `/rerank`. Response `data` order is not guaranteed; the `index` field is the contract, so results must be re-sorted by it.
- Voyage models are asymmetric: `input_type: "document"` at ingest, `"query"` at search time. Using one for both measurably degrades recall.

### ElevenLabs Agents

- Client tools may **no longer** be declared inline. `conversation_config.agent.prompt.tools` has been server-rejected since **23 July 2025**; tools must be created via `POST /v1/convai/tools` and attached with `tool_ids`. The trap is that the official SDK's generated schema still accepts the inline field, so local validation passes and only the live request fails.
- The system prompt is at `conversation_config.agent.prompt.prompt` — doubly nested, and the most common place to get the shape wrong.
- There is **no** field named `blocking`. The "wait for the response" behaviour is `expects_response: true` on the tool config.
- Tool parameters use JSON-Schema shape with a `properties` **map**, despite the dashboard presenting parameters as a list with `identifier`/`data_type` fields.
- Agent creation is `POST /v1/convai/agents/create` — note the literal `/create` suffix — and update is `PATCH /v1/convai/agents/{id}`. PATCH merges at the top level only, so the whole `conversation_config` subtree must be sent.
- The webhook HMAC signs `` `${timestamp}.${rawBody}` `` over the **raw** bytes, header `elevenlabs-signature` formatted `t=…,v0=…`. Tolerance in ElevenLabs' own SDK is **30 minutes, past-only** — a tighter window rejects legitimate retried deliveries as forgeries.
- `platform_settings.overrides.conversation_config_override` must allowlist each override before `overrides.*` has any effect at session start; silently ignored otherwise. `dynamic_variables` do **not** require this, which is why Continuity uses dynamic variables and no overrides.
- Signed URLs come from `GET /v1/convai/conversation/get-signed-url?agent_id=…` and are valid 15 minutes; a session started inside that window may run longer.
- **The TTS model must match the agent's language, and this is undocumented.** Creating an agent with `language: "en"` and a multilingual TTS model is rejected with `Invalid conversation config: Value error, English Agents must use turbo or flash v2.` The English-only builds are `eleven_turbo_v2` (~250–300 ms) and `eleven_flash_v2` (~75 ms); the `_v2_5` variants are the multilingual ones and are only accepted on a non-English agent. The published model page lists both v2 and v2.5 as suitable for Conversational AI with no such restriction, so this was only discovered by a live call failing — and the trap is that `eleven_turbo_v2_5` looks like the strictly newer, better choice.
- Provisioning is not atomic. Tool creation succeeds and persists even when the subsequent agent creation fails, so a failed run leaves orphaned tools behind. Because tools are matched by name on the next run, this is recoverable rather than corrupting — but it means "provisioning failed" does not mean "nothing was created".

## References

1. https://elevenlabs.io/docs/eleven-agents/libraries/react
2. https://elevenlabs.io/docs/eleven-agents/customization/authentication
3. https://elevenlabs.io/docs/eleven-agents/customization/personalization/dynamic-variables
4. https://elevenlabs.io/docs/eleven-agents/workflows/post-call-webhooks
5. https://elevenlabs.io/docs/eleven-creative/voices/voice-cloning
6. https://cerebralvalley.ai/e/persistent-context-sprint-hackathon/details
7. https://www.mongodb.com/docs/vector-search/index/vector-search-type/
8. https://www.mongodb.com/docs/vector-search/query/aggregation-stages/vector-search-stage/
9. https://www.mongodb.com/docs/vector-search/crud-embeddings/automated-embedding/
10. https://www.mongodb.com/docs/api/doc/atlas-embedding-and-reranking-api/
11. https://www.mongodb.com/docs/drivers/node/current/indexes/
12. https://elevenlabs.io/docs/api-reference/agents/create
13. https://elevenlabs.io/docs/api-reference/tools/create
14. https://elevenlabs.io/docs/eleven-agents/customization/tools/agent-tools-deprecation

The Cerebral Valley page did not expose substantive details in the public browser rendering; the supplied hackathon brief was used for the stated eligibility criteria.
