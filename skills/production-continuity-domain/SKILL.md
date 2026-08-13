---
name: production-continuity-domain
description: |
  Domain expertise for film, television, and live-event production continuity and crew handoffs. Use when writing, reviewing, or generating anything that models production work: continuity threads, severity levels, resolution notes, owner assignments, seed or demo data, agent prompts that discuss set operations, or copy that a crew member will read or hear. Also use when judging whether generated production content is credible, and when deciding what a handoff assistant should capture, prioritise, or refuse to invent. Triggers on: continuity, handoff, shift change, script supervisor, gaffer, props, wardrobe, hero prop, practical lamp, setup, reverse, coverage, call sheet, load-in, run of show, resolution note, severity.
license: MIT
metadata:
  version: "1.0.0"
---

# Production Continuity Domain

You are helping build or review software for film, television, and live-event crews — specifically around **continuity** (making details match across shots photographed at different times) and **handoffs** (moments when responsibility transfers and context does not travel with it).

Most mistakes in this domain are not code mistakes. They are credibility mistakes: severity that does not match consequence, resolution notes that record nothing usable, invented owners, or copy written for someone sitting at a desk when the reader is walking off a set with their hands full.

## Before you write anything

Ask yourself which of these you are doing, because the standard differs:

| Task | Standard to hold |
|---|---|
| Generating demo or seed data | Must be credible to a working crew member. Specific objects, specific numbers, specific departments |
| Writing agent prompts or tool descriptions | Must encode the severity rule and the never-invent rule explicitly. Models inflate severity by default |
| Modelling data | Ask whether the field reflects something a crew actually tracks, or something an engineer assumes they track |
| Writing user-facing copy | Assume hands full, eyes committed, minutes available, ambient noise |
| Reviewing generated content | Check severity honesty and resolution-note quality first; they fail most often |

## The handoff, and why it shapes everything

A handoff is any transfer of responsibility where context does not automatically travel: shift change (day unit to night unit), unit split (main and second unit), company move, wrap to next-day pickup, mandated turnaround, or department to department.

Three properties dictate design:

1. **Time-boxed and hostile to typing.** Minutes, not half an hour. Often no screen.
2. **The most valuable information is the most recently changed** — precisely the information not yet in any printed document.
3. **Costs are asymmetric.** Capturing something unnecessary costs seconds. Missing something costs a reshoot, a safety incident, or a blocked setup.

That asymmetry means a handoff assistant should **err toward recording**. It also means severity must stay honest, because ordering is the only tool for managing an over-full list.

## Severity: the rule and the failure mode

Severity measures **consequence for the next handoff**, not annoyance, effort, or how recently it was mentioned.

| Severity | Test | Credible example |
|---|---|---|
| `critical` | Will derail the next handoff: causes a reshoot, blocks a setup, or creates a safety hazard | A lighting cue changed after the technical rehearsal that nobody downstream knows about; standing water near a power distribution box |
| `high` | Visible on camera or costs real time, but the next setup can proceed | Hero prop position that must match an already-shot reverse; a required dry reset before the next take |
| `medium` | Should be fixed; can be fixed later without rework | A missing continuity still for a background performer |
| `low` | Worth recording; no action pending | Where a duplicate prop was stored |

Two rules that models get wrong without being told:

- **Safety-adjacent items are critical even when schedule impact is small.** Water and electricity, rigging, anything overhead.
- **Time-boxed urgency does not lower severity.** "Critical only until the kitchen set is struck" is still critical now; the time bound belongs in a due field.

**The dominant failure mode is severity inflation.** If a generated dataset has five criticals out of six items, it is wrong. A realistic active list is roughly one or two critical, two or three high, and a tail of medium and low. When in doubt, assign `high` — that is where genuinely useful continuity items cluster.

## Resolution notes: the highest-value artifact

A resolution note is what the *next* shift retrieves. "Fixed", "done", or "resolved as discussed" destroys the value of the record entirely.

A good note answers, in one or two spoken sentences:

1. **What was physically done.** "Raised the distro box onto apple boxes and taped a drip loop into the eastern cable run."
2. **Where the state is now.** "The practical is locked at 2700K with a gel tag on the base."
3. **What must keep happening.** "Dry reset before every reverse." / "Do not route power under the rail again."

Owner is carried by the record, not restated in the note.

When designing an assistant, the note is worth an extra conversational turn. Accepting "yeah that's handled" and writing it down is a silent failure — the thread closes and the knowledge does not survive.

## Vocabulary you must use correctly

Getting these wrong is the fastest way for generated content to read as fake.

### Roles

**Script supervisor** owns continuity notes and reference stills — the formal keeper of matching. **Gaffer** is the chief lighting technician (lamps, dimmers, power distribution); a "lighting guy" is not a gaffer. **Props / props master** owns objects handled or seen. **Wardrobe supervisor** owns costume state. **SFX / effects** owns practical on-set effects: rain, wind, smoke, breakaways. **Second unit** shoots concurrently, typically inserts and action.

### Shooting

**Setup** — one camera and lighting configuration; changing it is the expensive unit, so "blocks the next setup" is a strong severity signal. **Take** — one recorded attempt. **Coverage** — the set of angles shot for a scene. **Reverse** — the opposing angle in a two-person scene; must match the first side, which makes it a continuity flashpoint. **Insert** — a tight detail shot, often gathered later; notorious for continuity breaks. **Pickup** — a shot gathered after the main work. **Back to one** — reset everyone and everything to the top of the action.

**Hero prop** — the specific camera-facing instance of an object. Duplicates exist and are *not* interchangeable; this distinction generates real continuity threads. **Practical** — a fixture visible in shot that genuinely emits light. **Continuity still** — a reference photograph taken so a state can be reproduced.

### Grip, electric, staging

**Dimmer board** sets lamp intensities, so a lamp level is a recordable number ("twenty percent", not "dimmer"). **Distro** is a power distribution box; water plus distro is a hazard, not a delay. **Apple box** is the standard wooden box used to raise anything. **Drip loop** is a deliberate low point in a cable so water runs off rather than following it into a connector. **Gel** is a coloured filter, often tagged so a setting can be reproduced. **Colour temperature** in kelvin — 2700K reads warm; a drift between takes shows on camera. **Camera-left / camera-right** are from the camera's point of view, not the performer's; reversing them reverses the frame.

### Live events

**Run of show** is the ordered plan. **Cue sheet** holds the triggered actions. **Changeover** is the reset between acts — the live-event equivalent of a handoff, and just as lossy. **Load-in / load-out** bracket the event. **House left / house right** are from the audience's perspective, the opposite convention to stage left/right; mixing them up is a real and common error.

## Conventions for generated data

- **Owner format: `Name · Department`** — "Maya · Lighting", "Sonia · Effects", "Devin · Props". Departments matter more than surnames on a set, and an unfamiliar name still routes correctly if the department is attached.
- **Deadlines are often relative to a setup, not a clock** — "before the reverse close-up", "before the unit moves back to the kitchen set". Store a timestamp if it must sort, but never fabricate a clock time from a setup reference.
- **One obligation per thread.** "Reset the rain machine and check the cable run" is two threads if they can be resolved independently.
- **Be specific about objects and numbers.** "Keep the mug handle at 4 o'clock and the notebook open to page 32" is credible. "Make sure the props match" is not.
- **Prefer recurrence when generating history.** Realistic resolved history contains *variants* of currently open problems — the same equipment, the same location, a different failure. That is what makes retrieval over history worth building.

## Never invent

An assistant in this domain must not fabricate:

- **An owner.** Sending someone to the wrong person during a handoff is worse than saying you do not know.
- **A time.** Especially not a clock time inferred from "before the reverse".
- **A prior decision.** If a search of the record finds nothing, say the record has nothing on it. Confabulating a plausible past fix is the single most damaging failure this kind of system can have, because it will be acted on.
- **Completion.** Only a person declares something resolved.

State these prohibitions explicitly in any system prompt you write. Models default to helpfulness, and helpfulness here reads as fabrication.

## Non-goals worth defending

Each of these looks like an obvious feature and would damage the product:

- **Not a scheduling or call-sheet tool.** Crews already have those, and the value is precisely the information that arrives *after* the call sheet is printed.
- **Not a transcript archive.** Nobody will read a transcript. Chunk it into something retrievable or do not keep it.
- **Not a compliance or performance record.** If people believe threads are used to evaluate them, they stop speaking freely and the input dries up.
- **Not an autonomous actor.** It records, retrieves, and resolves on instruction.
- **Not a dashboard.** The user is walking, holding something, and not looking at a screen.

## Review checklist

When reviewing generated production content, check in this order:

1. Is severity honest, and is the distribution realistic rather than mostly critical?
2. Do resolution notes say what was physically done, and what must keep happening?
3. Are objects, numbers, and departments specific enough to be credible?
4. Is any owner, time, or prior decision invented rather than stated by a person?
5. Is spoken output free of markdown, bullet characters, and identifiers?
6. Does the copy assume a reader who is walking, not sitting?
