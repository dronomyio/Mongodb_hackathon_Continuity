# Domain Context

> **Read this before changing behaviour.** The code in this repository is not hard, but the domain it models is unfamiliar to most engineers, and almost every design decision that looks arbitrary is a response to how film and live-event crews actually work. This document explains the world Continuity operates in. `CODE_TOUR.md` explains the code; `ARCHITECTURE.md` explains the system.

---

## 1. The problem in one scene

It is 6:20 PM on the second night of a shoot. The night unit takes over from the day unit in ten minutes. The outgoing gaffer knows the practical lamp in the kitchen set has to sit at twenty percent for scene fourteen, because the cue was changed after the technical rehearsal that afternoon. She knows it because she was there.

She has four minutes, a radio in one hand, and a cable coil in the other. The incoming gaffer has a call sheet that does not mention the change, because the change happened after the call sheet was printed.

Three things can happen:

1. She remembers to say it, he remembers to hear it, and nothing goes wrong.
2. She says it, he is distracted, and the lamp burns at full in the next take. The shot doesn't match the afternoon's coverage. It is discovered in the edit, weeks later, and either lived with or reshot at real cost.
3. Nobody says it.

Outcome 1 is not a system. It is luck, repeated nightly, by tired people. **Continuity exists to make outcome 1 the default without requiring anyone to sit down at a screen.**

## 2. What "continuity" actually means

In film and television, *continuity* is the discipline of making details match across shots that were photographed at different times — sometimes minutes apart, sometimes weeks. A scene that plays as thirty unbroken seconds may have been assembled from a wide shot on Tuesday and a close-up on Friday.

Anything visible can break continuity:

| Category | Examples of what must match |
|---|---|
| Props | Position, orientation, and state — a mug's handle angle, a notebook open to a specific page, how full a glass is, how far a cigarette has burned |
| Wardrobe | Sleeve roll, belt position, buttons done or undone, degree of dirt or damage, jewellery |
| Hair and makeup | Parting, wetness, sweat, bruises, blood, tear tracks |
| Lighting | Intensity, colour temperature, direction, whether a practical lamp reads on or off |
| Set dressing | What is on the table, whether a door was left open, which chair is pulled out |
| Action and eyeline | Which hand held what, which direction someone looked, screen direction of movement |
| Weather and time of day | Rain wetness on the ground, sun angle, whether it read as dusk |

The person formally responsible is the **script supervisor**, who keeps notes and reference photographs. But the knowledge is distributed: props, wardrobe, hair and makeup, the gaffer's lighting department, and special effects each hold pieces that only they can see.

Live events have the same structure under different names — a run of show, cue sheets, changeovers between acts, load-in and load-out — and the same failure mode: knowledge that lives in one person's head at the moment they hand off.

## 3. The handoff moment

Continuity's entire design is oriented around **handoffs**, not around ongoing documentation. A handoff is any moment where responsibility transfers and context does not travel with it:

- **Shift change** — day unit to night unit, or a crew rotation mid-run.
- **Unit split** — main unit and second unit shooting the same story in different places.
- **Company move** — the production physically relocates; half the context stays behind.
- **Wrap to pickup** — tonight's setup is struck and rebuilt tomorrow, or next week.
- **Turnaround** — the legally mandated rest gap; people literally cannot be asked.
- **Department to department** — props hands a set state to camera, who hands an eyeline to editorial.

Handoffs share three properties that dictate the product:

1. **They are time-boxed and hostile to typing.** Minutes, not half an hour. Hands are full. There is often no screen, or a screen someone is unwilling to look at while walking.
2. **The most important information is the most recently changed.** A change made an hour ago is exactly the one not yet in any document.
3. **The cost of a miss is asymmetric.** Capturing something unnecessary costs seconds. Missing something costs a reshoot, a safety incident, or a blocked setup.

That asymmetry is why the agent should err toward recording. It is also why severity honesty matters so much: if everything is critical, nothing is.

## 4. Why voice, specifically

Voice is not a novelty layer here. It is the only modality that fits the moment described above:

- **Hands and eyes are already committed.** Coiling cable, carrying a flag, watching a monitor.
- **The handoff is already a conversation.** Continuity joins a spoken exchange rather than replacing it with a form.
- **Speech is faster than typing for unstructured detail** — the sleeve roll *and* the belt position *and* who to ask, in one breath.
- **Ambient noise rules out anything requiring precision.** Nobody is reading an ID off a screen at a load-out.

It also imposes hard constraints the code honours: nothing that must be read aloud may contain markdown or identifiers; the agent must lead with the item and follow with the detail, because attention is granted in short windows; and it must never ask two questions at once.

## 5. Why memory, specifically

A voice assistant that only records is a dictation machine. What makes the handoff problem *tractable* is that production problems recur — and the crew has usually solved them before.

Tonight's rain machine needs a dry reset before the reverse. Last night, the rain machine flooded a distro box under the eastern rail, and the fix was to raise the box onto apple boxes and tape a drip loop into the cable run. Those are the same problem. Nobody wrote a runbook, because nobody writes runbooks at 3 AM — but somebody *said* the fix out loud, and it was captured.

This is why the system separates two kinds of memory, and why conflating them is the fastest way to get the architecture wrong:

| | Current state | Long-term memory |
|---|---|---|
| Answers | "What is open right now?" | "Have we seen this before, and what did we do?" |
| Source | Open threads | Resolved threads, resolution notes, past call transcripts |
| Retrieval | Deterministic, ordered by risk | Semantic — the operator's words rarely match the recorded words |
| Failure mode | The session cannot start | The session starts without recall |

Semantic retrieval is not a stylistic choice. An operator says "did the water short anything out?"; the record says "rain machine flooded the eastern cable run and shorted a distro box." No keyword overlaps except a stopword. Keyword search finds nothing. This is the specific reason Vector Search is load-bearing rather than decorative.

## 6. Vocabulary

Terms that appear in the code, the prompts, and the seed data. Engineers reading the codebase cold will hit most of these.

### Production roles and structure

| Term | Meaning |
|---|---|
| **Script supervisor** | Owns continuity notes and reference stills; the formal keeper of matching |
| **Gaffer** | Chief lighting technician; owns lamps, dimmers, and power distribution |
| **Props / props master** | Owns objects handled or seen on camera |
| **Wardrobe supervisor** | Owns costume state and its continuity |
| **SFX / effects** | Practical on-set effects — rain, wind, smoke, breakaways |
| **Unit** | A shooting crew. "Second unit" shoots concurrently, often inserts and action |
| **Call time** | When a person or department is required on set |
| **Turnaround** | Mandated rest between wrap and the next call |

### Shooting vocabulary

| Term | Meaning |
|---|---|
| **Setup** | One camera and lighting configuration. Changing it is expensive; this is the unit of "blocked work" |
| **Take** | One recorded attempt within a setup |
| **Coverage** | The set of angles shot for a scene — wide, singles, reverses, inserts |
| **Reverse** | The opposing angle in a two-person scene. Must match the first side |
| **Insert** | A tight shot of a detail, often shot later — a notorious continuity risk |
| **Pickup** | A shot gathered after the main work, to fix or complete something |
| **Back to one** | Reset everyone and everything to the top of the action |
| **Hero prop** | The specific, camera-facing instance of an object. Duplicates exist and are not interchangeable |
| **Practical** | A light fixture visible in shot that genuinely emits light |
| **Continuity still** | A reference photograph taken so a state can be reproduced later |

### Grip, electric, and staging

| Term | Meaning |
|---|---|
| **Dimmer board** | Console setting lamp intensities; a lamp's level is a settable, recordable number |
| **Distro** | Power distribution box. Water plus distro is a genuine hazard, not just a delay |
| **Apple box** | Standard wooden box used to raise anything, including gear out of water |
| **Drip loop** | A deliberate low point in a cable so water runs off instead of following it into a connector |
| **Gel** | Coloured filter over a lamp, often tagged so a setting can be reproduced |
| **Colour temperature** | Warmth of light in kelvin. 2700K reads warm; a drift between takes shows on camera |
| **Camera-left / camera-right** | Directions from the camera's point of view, not the performer's. Reversing them reverses the frame |

### Continuity concepts

| Term | Meaning |
|---|---|
| **Thread** | *This application's term.* One unresolved continuity obligation, decision, risk, or handoff item |
| **Resolution note** | What was actually done to close a thread. The most valuable artifact in the system |
| **Severity** | How much risk a thread carries for the *next* handoff — see below |
| **Memory brief** | The ordered summary handed to the voice agent when a session starts |

## 7. Severity, honestly

Severity drives the order the agent speaks in, so inflation directly degrades the product. The rule is **consequence for the next handoff**, not how annoying something is.

| Severity | Test | Example |
|---|---|---|
| `critical` | Will derail the next handoff: causes a reshoot, blocks a setup, or creates a safety hazard | A lighting cue change nobody downstream knows about; water near a distro box |
| `high` | Visible on camera or costs real time, but the next setup can proceed | Hero prop position that must match a reverse; a required dry reset |
| `medium` | Should be fixed, can be fixed later without rework | A missing continuity still |
| `low` | Worth recording, no action pending | A note about where a duplicate prop was stored |

Two corollaries the agent's prompt encodes:

- **Safety-adjacent items are critical even when the schedule impact is small.** Continuity is not the reason to be careful about water and power.
- **A thread that is only critical *until* a specific setup is still critical now.** Time-boxing is captured in `dueAt`, not by downgrading severity.

## 8. What makes a resolution note good

Resolution notes are the corpus long-term memory retrieves from. A note that says "fixed" destroys the value of the entire feature. A good note answers four questions in one or two spoken sentences:

1. **What was physically done?** "Raised the distro box onto apple boxes and taped a drip loop into the eastern run."
2. **Where is the state now?** "The practical is locked at 2700K with a gel tag on the base."
3. **What must keep happening?** "Dry reset before every reverse." / "Do not route power under the rail again."
4. **Who would know more?** Carried by the thread's owner rather than repeated in the note.

The seeded demo data is written to this standard on purpose — it is the reference for what the agent should elicit, and it is what makes recall visibly useful rather than merely functional.

## 9. Conventions the data follows

- **Owner format is `Name · Department`** — "Maya · Lighting", "Sonia · Effects". Departments matter more than surnames on a set, and the agent says the department aloud so an unfamiliar name still routes correctly.
- **Deadlines are often relative to a setup, not a clock.** Two fields exist for this reason: `dueAt` holds a sortable timestamp and is only set when an actual time was stated, while `dueContext` holds the deadline as it was spoken — "before the reverse close-up", "before the unit moves back to the kitchen set". The agent speaks `dueContext` when it exists, and must never convert a setup reference into a clock time. Writing this document is what surfaced the gap: before it, that phrasing had nowhere to go and was discarded.
- **A thread is one obligation.** "Reset the rain machine and check the cable run" is two threads if they can be resolved independently, and one if they cannot.
- **Never invent an owner, a time, or a prior decision.** Fabricating an owner sends someone to the wrong person during a handoff. If recall finds nothing, the agent says the record has nothing on it — this is stated explicitly in the system prompt for a reason.

## 10. Users, and what they are doing while using it

| User | Situation | What they need in the first ten seconds |
|---|---|---|
| Outgoing crew member | Walking off, minutes left, hands full | To dump three things and be told they landed |
| Incoming crew member | Arriving cold, needs the risk picture | The critical items in order, then permission to ask |
| Script supervisor | Reconciling the record between setups | To confirm nothing is open that they have not seen |
| Production coordinator | Off set, wants tomorrow's exposure | What is unresolved and who owns it |

Nobody in this table wants to read a dashboard. That is a domain fact, not a design preference, and it is why the browser panel is deliberately subordinate to the conversation.

## 11. Non-goals

Stated explicitly, because each is a plausible-looking feature that would damage the product:

- **Not a scheduling or call-sheet tool.** Those exist, crews already use them, and Continuity's value is precisely the information that arrives *after* the call sheet is printed.
- **Not a transcription archive.** Transcripts are chunked into retrievable memory; nobody will ever read one.
- **Not a compliance or surveillance record.** Threads are operational knowledge, not performance evaluation. Framing them otherwise would stop people speaking freely, which destroys the input.
- **Not an autonomous actor.** It records, retrieves, and resolves state on instruction. It does not decide that something is complete, and it does not contact anyone.
- **Not a dashboard.** See section 10.

## 12. Where the domain shows up in the code

| Domain fact | Where it is encoded |
|---|---|
| Risk order drives what is said first | `severityRank` in `server/types.ts`; the sort in `server/memory.ts` |
| Recurrence is the reason for semantic recall | `recallMemory` in `server/memory-store.ts` |
| Resolution notes are the valuable corpus | `rememberResolution`, and the `resolutionNote` guidance in `scripts/agent-config.ts` |
| Spoken output must not contain markup or identifiers | The VOICE STYLE section of the system prompt |
| Never invent an owner, time, or prior decision | Operating rule 6 and the closing line of the system prompt |
| Handoffs are per-production, and knowledge must not cross | `projectId` as a `filter` field on the vector index |
| Crews solve variants of the same problems | The resolved history in `server/seed.ts` |

## 13. Further reading in this repository

| Document | Answers |
|---|---|
| `CODE_TOUR.md` | How do I read this codebase, and where do I change things? |
| `ARCHITECTURE.md` | How does the system fit together, and how is the agent configured? |
| `MONGODB_AGENT_WORKFLOW.md` | How do the MongoDB Agent Skills and MCP Server fit the development loop? |
| `HACKATHON_GAP_ANALYSIS.md` | What was wrong with the first revision, and why were these changes made? |
| `RESEARCH_NOTES.md` | Which API details were verified, and which contradict the obvious reading of the docs? |
| `skills/` | Domain, voice-writing, and memory-design rules for an AI coding agent working here |
| `AGENTS.md` | Which of those skills applies when, and the conventions to follow |
| `docs/code-explorer.html` | The same material as a clickable architecture, trace, and file explorer |
