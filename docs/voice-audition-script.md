# Voice Audition Script

> **Doing this entirely in ElevenLabs?** Skip to the [steps](#steps-all-in-elevenlabs) — `npm run voice:design` uses the compressed version of this script automatically and needs no copying and pasting. The script below is here so you know what is being tested and can judge the results.

Text for auditioning or generating a voice for Continuity. Written to exercise the things this agent actually says, not to sound pleasant in the abstract — a voice that reads a novel well often reads a risk list badly.

## What this script is testing

| Passage | What it stresses |
|---|---|
| The opener | Whether the first three words are intelligible cold, with no context |
| Numbers | "twenty percent", "two thousand seven hundred kelvin", "four o'clock" — spoken forms, not digits |
| Proper nouns and departments | "Maya · Lighting", "distro box", "the eastern rail" — set vocabulary a smooth voice tends to swallow |
| The recall passage | Longer sentences delivered without drifting into narration |
| The question | Whether it lands as a genuine question rather than a flourish |
| Severity contrast | Whether "critical" and "resolved" are audibly different in weight |

## The script

Read or generate this as one continuous take, roughly 45 seconds.

> Hi Alex. I'm Continuity for Glasshouse, Night Two. I've reviewed the active handoff state.
>
> Two critical items before you go up. The hero lamp is still at full — Maya in lighting needs it at twenty percent for scene fourteen, before the unit moves back to the kitchen set. And the rain machine needs a dry reset before the reverse close-up. Sonia owns that one.
>
> On the rain machine — the record has something. Last night it flooded the eastern cable run and shorted a distro box during balcony coverage. The fix was to raise the distro onto apple boxes and tape a drip loop into the run, and not to route power under the rail again. Does the same approach apply tonight?
>
> One more thing, and this one's confirmed rather than open. The hero mug sits camera-left of the notebook, handle at four o'clock, notebook open to page thirty-two. The practical is locked at two thousand seven hundred kelvin with a gel tag on the base.
>
> That's everything critical. What changed on your end?

## What to listen for

Play it back once at full attention, then once while doing something else with your hands — the second pass is the real test, because that is the actual listening condition.

- **Does "twenty percent" survive?** Numbers are where clarity fails first.
- **Is "distro" intelligible**, or does it blur into "district"?
- **Does the voice stay level through the recall passage**, or does it start performing? Performance is the failure mode here.
- **Do "critical" and "confirmed" land differently** without the voice getting theatrical about it?
- **Is the pace something you could interrupt?** A voice that sounds impressive uninterrupted is often one you can't cut into.

## Shorter variant

For a quick A/B between candidates, ~12 seconds:

> Two critical items before you go up. The hero lamp is still at full — Maya needs it at twenty percent for scene fourteen. And the rain machine needs a dry reset before the reverse; last night that cable run flooded, so keep the distro off the deck.

## Steps: all in ElevenLabs

No third-party audio, no cloning, no rights question. The output is a real `voice_id` in your workspace.

### 1. Generate candidates

```bash
npm run voice:design
```

Sends the Continuity brief and the compressed audition text to Voice Design v3, then writes every returned candidate to `voice-previews/candidate-N.mp3` and prints the list. `voice-previews/` is git-ignored.

### 2. Listen

```bash
open voice-previews/          # macOS
```

Twice each — once at full attention, once with your hands busy. The second pass is the real listening condition for this product, and it is where the difference between candidates actually shows up.

### 3. Keep one

```bash
npm run voice:design -- --pick=2
```

Promotes that candidate into a saved voice and prints its `voice_id`. The rejected candidates are reported to the API as auditioned-but-not-selected, which is what the documented create payload expects.

### 4. Apply it

```bash
echo 'ELEVENLABS_VOICE_ID=<the voice_id>' >> .env
npm run agent:provision
```

Provisioning then pins the agent to that voice instead of searching the library.

### Not what you wanted?

```bash
npm run voice:design -- --description="A calm woman in her forties, low register, dry and precise, no warmth affect."
```

Re-run with a different brief; 20–1000 characters. The default lives in `scripts/agent-config.ts` as `VOICE_DESIGN_DESCRIPTION`, and editing it there makes the choice part of the repository rather than a shell-history artifact.

### The one-shot alternative

```bash
npm run agent:provision -- --design-voice
```

Designs a voice and keeps the first preview without asking. Fine when you don't care to choose; you just never hear the alternatives.

## Reference: what the target voice is

Calm, grounded, late thirties. Low-to-mid register. Clear, unhurried diction. Minimal vocal fry, no theatricality. Sounds like someone relaying safety-critical information across a busy set: steady, precise, quietly authoritative, never anxious or bubbly.

This is the same description used by `npm run agent:provision -- --design-voice`, and it lives in `scripts/agent-config.ts` under `VOICE_DESIGN_DESCRIPTION`.
