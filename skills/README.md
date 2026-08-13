# Project Skills

Three skills for an AI coding assistant working in this repository. `AGENTS.md` says when each applies; this file explains what they are and how to install them elsewhere.

| Skill | Covers |
|---|---|
| `production-continuity-domain` | Film, television, and live-event continuity and handoffs: vocabulary, severity honesty, what a good resolution note contains, owner conventions, and what an assistant must never invent |
| `voice-agent-writing` | Prompts, tool descriptions, and spoken copy for real-time voice agents in noisy, hands-busy environments, plus a debugging guide for common voice-agent failures |
| `agent-memory-design` | Designing persistent agent memory on MongoDB: the current-state/long-term split, what deserves to be a memory, two-stage retrieval, and this codebase's memory invariants |

These are distinct from `agent-skills/mongodb/`, which holds the official MongoDB Agent Skills (Apache-2.0) and is the authority on index and query syntax.

## Using them in this repository

Most coding assistants that support skills discover them from the project directory automatically. If yours does not, point it at `skills/` explicitly, or paste the relevant `SKILL.md` into context before starting work. `AGENTS.md` is the entry point and names the trigger conditions for each.

## Installing them elsewhere

Each skill is a directory containing a `SKILL.md` with YAML frontmatter. To use one outside this project, copy the directory into wherever your assistant reads skills from, or zip it as a `.skill` package:

```bash
cd skills/production-continuity-domain && zip -r ../../production-continuity-domain.skill . && cd -
```

## Scope

`production-continuity-domain` and `voice-agent-writing` are general — they apply to any production-adjacent or voice-agent project, not only this one. `agent-memory-design` is general in its first half and specific in its last section, which lists the invariants of this codebase's memory model; that section is the part to drop if you reuse the skill elsewhere.
