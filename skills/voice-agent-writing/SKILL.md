---
name: voice-agent-writing
description: |
  Write and review prompts, tool descriptions, and spoken copy for real-time voice agents — especially agents heard in noisy, hands-busy environments rather than read on a screen. Use when authoring or editing a voice agent's system prompt or first message, writing tool names, descriptions, and parameter schemas that a model must choose between mid-conversation, converting text-first copy into speakable copy, designing confirmation and disambiguation turns, or debugging why a voice agent fails to call a tool, talks too long, or reads identifiers aloud. Triggers on: voice agent, conversational agent, ElevenLabs, system prompt, first message, tool description, client tool, TTS, spoken output, barge-in, interruption, latency, dynamic variables.
license: MIT
metadata:
  version: "1.0.0"
---

# Writing for Voice Agents

Voice agents fail differently from chat agents. A chat agent that writes a slightly long answer is mildly annoying; a voice agent that does it is unusable, because the listener cannot skim. A chat agent that formats a list with bullets is helpful; a voice agent does it by reading "asterisk" aloud, or by pausing in a way that sounds broken.

The two things you actually control are **the prompt** and **the tool descriptions**. Almost every behavioural complaint about a voice agent traces back to one of them.

## Establish the listening situation first

Before writing a word, answer these. The answers change every subsequent decision.

| Question | Why it matters |
|---|---|
| Are the listener's hands and eyes free? | If not: no identifiers, no spelling, no "as you can see" |
| Is there ambient noise? | Noise means shorter sentences, front-loaded meaning, and no near-homophone confirmations |
| Is a screen available as a fallback? | If yes, the agent can defer detail to it. If no, the agent must be complete in speech |
| Can the listener be interrupted, or are they mid-task? | Determines whether the agent may ask clarifying questions or must batch |
| What happens if the agent mishears? | Cheap to redo, or destructive? Drives how much confirmation is warranted |

If the environment is hostile — noisy, hands full, minutes available — optimise for **information per second in the first sentence** and accept that some detail will need to be asked for.

## Structuring a system prompt

A working structure, in this order:

1. **Identity and register** in one or two sentences. Not a personality essay; a register instruction the TTS and LLM can both act on.
2. **What the supplied context *is*.** Models treat injected context as background unless told it is live state. Say so explicitly.
3. **Numbered operating rules.** One behaviour each. Models follow numbered rules far more reliably than prose.
4. **Tool-calling triggers in the user's words.** See below — this is the highest-leverage section.
5. **A voice style block.** Explicit prohibitions on markup, length rules, and how to handle uncertainty.
6. **Anti-fabrication rules last.** Recency helps, and this is what you least want ignored.

### Make tool triggers phrase-level

The most common cause of "the agent never calls my tool" is a description that says what the tool *is* rather than when to reach for it. Models need recognisable surface forms.

Weak:

```
recall_memory — Searches long-term memory.
```

Strong:

```
recall_memory — Search long-term memory for this project using natural language.
Covers resolved items, resolution notes, and passages from previous calls — things
that are no longer open but were learned earlier. Call this when the user asks
whether something has come up before, refers to a previous night or previous call,
asks how something was handled, or describes a problem that sounds like a repeat.
```

The pattern: **what it covers**, then **when to call it**, expressed as things a person actually says. Repeat the triggers in the system prompt too; duplication between prompt and tool description is not redundant, it is reinforcement across two different attention paths.

### Teach the boundaries between similar tools

If two tools could plausibly answer the same request, the model will pick inconsistently. Name the distinction in both descriptions and in the prompt. When a system has both a "current state" and a "historical search" tool, say plainly that one answers *what is open now* and the other answers *what did we do before*, and give an example of a question that belongs to each.

### Write parameter descriptions for the model, not for a form

Parameter descriptions are prompt text. Use them to prevent bad values:

```
severity — How much risk this carries for the next handoff. Use critical only
           for something that will derail it.
dueAt    — An ISO-8601 datetime if a deadline was stated, otherwise an empty string.
query    — What to search for, in the user's own words.
```

That last one matters more than it looks. Without it, models paraphrase the question into keywords before searching — which is exactly wrong for semantic retrieval, where the user's phrasing is the signal.

## Rules for anything spoken aloud

- **No markdown. No bullet characters. No numbered-list syntax.** State it as a prohibition; TTS reads punctuation it does not recognise.
- **Never read identifiers aloud.** No IDs, no hashes, no URLs. If the listener needs to refer to something, use its human name and let the agent resolve the identifier internally.
- **Lead with the item, then the detail.** Attention is granted in short windows. "The hero lamp is still at full — Maya needs it at twenty percent for scene fourteen" beats "For scene fourteen, according to the note from Maya in lighting, the hero lamp…"
- **Numbers as spoken.** "Twenty percent", "two thousand seven hundred kelvin", "four o'clock". Not "20%" or "2700K".
- **One question per turn.** Two questions in one breath reliably get one answer, and you will not know which.
- **Distinguish confirmed from open, explicitly.** In text a reader infers hedging from formatting. In speech, say "that's confirmed" or "that's still open".
- **Say when the record is empty.** "The record has nothing on that" is a real answer. Silence sounds like a malfunction, and a plausible guess is worse than both.
- **Cap enumeration at three.** Beyond three items in a row, listeners lose the first. Give three and offer the rest.

## Confirmation and disambiguation

Confirmation costs a turn, so spend it where a mistake is expensive:

- **Destructive or state-closing actions** (resolving, deleting, sending) deserve a confirmation that restates the *target*, not just the verb: "Closing the rain machine reset — is that the one?"
- **Selection among similar items** should be disambiguated by the most distinguishing attribute, not by position. "The lighting one or the props one?" works. "The first or the second?" does not, because the listener has lost the order.
- **Free-text capture does not need confirmation**, but it does need a receipt: "Got it, logged as high." Without a receipt the speaker repeats themselves.
- **Never confirm by spelling or by identifier.** If the only way to disambiguate is an ID, the model needs a better tool, not a worse turn.

## Latency and turn-taking

- **Bound anything injected at session start.** Long dynamic-variable payloads delay the first word, which is the most damaging place to add latency. Truncate deliberately and put the most important content first.
- **Tools that must be awaited must be marked as such.** In the ElevenLabs API this is `expects_response: true` — there is no field named `blocking`. An un-awaited tool means the agent speaks before it has the answer, and then contradicts itself.
- **Set timeouts you can actually meet.** A tool that occasionally takes twelve seconds needs either a higher timeout or pre-tool speech, because silence reads as a dropped call.
- **Consider a holding phrase for slow tools.** One short clause before the call — but only if the tool is genuinely slow, since a filler on a fast tool sounds affected.
- **Expect barge-in.** People interrupt voice agents constantly, mid-sentence. Do not write prompts that depend on a long uninterrupted turn to establish context; front-load instead.

## Choosing a voice

Match the voice to the content's function, not to brand aspiration:

- **Operational or safety-critical content** wants calm, low-to-mid register, high clarity, minimal expressiveness. Raise stability above default: predictable delivery beats expressive delivery when the content is a risk list.
- **Narrative or marketing content** wants the opposite, and it is the wrong default here — an expressive voice that sounds excellent reading a script becomes tiring and less intelligible reading a list of obligations.
- **Filter by language, gender, age, and quality** rather than auditioning at random, and prefer high-quality voices when available.
- **Design a voice from a description** when nothing in the library fits, rather than settling for "close enough".
- **Cloning requires consent.** Never automate cloning of a real person's voice in a script; get permission explicitly and out of band.

## Debugging guide

| Symptom | Most likely cause |
|---|---|
| Agent never calls a tool | Description says what the tool is, not when to call it. Add phrase-level triggers to both the description and the prompt |
| Agent calls the wrong one of two similar tools | The boundary between them is not stated. Name the distinction with an example question for each |
| Agent speaks before the tool result arrives | The tool is not marked as awaited (`expects_response`) |
| Agent reads punctuation or "asterisk" aloud | Markdown leaked into the prompt or into a tool's returned text. Prohibit it and check tool return values too |
| Agent is too verbose | The prompt describes a persona instead of setting length rules. Add a concrete cap and a lead-with-the-item rule |
| Agent invents plausible history | No explicit instruction to report an empty result. Add it, and put it last in the prompt |
| Agent asks the same thing twice | No receipt after capture. Acknowledge what was recorded and how it was classified |
| Long silence before the first word | Oversized injected context at session start |
| Agent paraphrases the user's question into keywords before searching | The query parameter's description does not say "in the user's own words" |

## Review checklist

1. Do all tool descriptions contain trigger phrases in the user's words?
2. Is the boundary between similar tools stated in both descriptions?
3. Does the prompt prohibit markdown, bullets, and identifiers in spoken output?
4. Is there a rule about what to say when a lookup returns nothing?
5. Is enumeration capped, and does the agent lead with the item?
6. Is exactly one question asked per turn?
7. Do state-closing actions restate their target before acting?
8. Are awaited tools marked as awaited, with realistic timeouts?
9. Is injected session-start context bounded, most-important-first?
10. Do anti-fabrication rules appear, and appear late in the prompt?
