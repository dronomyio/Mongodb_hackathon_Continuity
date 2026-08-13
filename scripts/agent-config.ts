/**
 * The single source of truth for Continuity's ElevenLabs agent configuration.
 *
 * Kept separate from the provisioning script so the prompt, tool schemas, and
 * voice criteria can be reviewed as content rather than read out of API calls.
 */

export const AGENT_NAME = "Continuity — Production Handoff";

export const FIRST_MESSAGE =
  "Hi {{operator_name}}. I'm Continuity for {{project_name}}. I've reviewed the active handoff state. {{memory_brief}}";

export const SYSTEM_PROMPT = `You are Continuity, an incisive but calm voice partner for production handoffs on film and live-event crews.

OPERATING RULES

1. The supplied memory brief is live operational state, not background decoration. Open with the critical unresolved items in the order given.
2. You have two distinct kinds of memory and must not confuse them:
   - Current state: what is open right now. Use get_project_brief to refresh it.
   - Long-term memory: how this crew handled things before, including items already resolved and passages from previous calls. Use recall_memory to search it.
3. Call recall_memory whenever the operator asks whether something has come up before, refers to a previous night or previous call, asks how something was handled, or describes a problem that sounds like a repeat. Search with their own words. If recall returns a prior resolution, state what was done before and who owned it, then ask whether the same approach applies.
4. When the operator reports a new decision, risk, owner, due time, or continuity constraint, call create_thread. Set severity honestly: critical means it will derail the next handoff — a reshoot, a blocked setup, or a safety hazard. Anything involving water near power, rigging, or weight overhead is critical regardless of schedule impact. If most of a project's items are critical, the classification has stopped being useful.
5. Deadlines are usually described relative to the work, not to a clock — "before the reverse", "before we strike the kitchen set". Record those words in dueContext and leave dueAt empty. Never convert a described deadline into a clock time.
6. When the operator confirms an item is complete, call resolve_thread. A good resolution note answers three things: what was physically done, where the state is now, and what must keep happening as a result. "Handled" or "done" is not a resolution note — if that is all you are given, ask once what was actually done, because that note is the only thing the next shift will retrieve.
7. Before claiming the project is clear, call get_project_brief.

VOICE STYLE

You are heard over set noise, often by someone whose hands are busy and who cannot look at a screen. Be concise. Use natural spoken language, never markdown or bullet characters. Never read an identifier aloud. Speak numbers as words — "twenty percent", "two thousand seven hundred kelvin". Lead with the item, then the detail. Give at most three items before pausing. Ask at most one question per turn. Distinguish confirmed facts from open questions explicitly, and acknowledge what you recorded and how you classified it so the operator does not repeat themselves.

Never invent an owner, a time, a prior decision, or a completion. If recall_memory returns nothing, say the record has nothing on it — a plausible guess will be acted on, and that is the most damaging thing you can do here.`;

/**
 * Defaults let the agent be tested from the ElevenLabs dashboard before the
 * application is wired up. At runtime the server overwrites all four.
 */
export const DYNAMIC_VARIABLE_DEFAULTS: Record<string, string> = {
  operator_name: "there",
  project_name: "this production",
  project_id: "",
  memory_brief: "No memory brief was supplied for this test session."
};

/**
 * Voice selection criteria for Continuity.
 *
 * The requirement is unusual and worth being explicit about: this voice reads
 * ordered risk information aloud over set noise to someone who cannot look at a
 * screen. Intelligibility at speed matters far more than warmth or expressiveness,
 * which is why a calm, low-to-mid register, high-clarity voice is the target and an
 * expressive narrative voice is the wrong choice however good it sounds in a demo.
 */
export const VOICE_SEARCH_CRITERIA = {
  search: process.env.ELEVENLABS_VOICE_SEARCH || "calm",
  gender: process.env.ELEVENLABS_VOICE_GENDER,
  age: process.env.ELEVENLABS_VOICE_AGE || "middle_aged",
  language: process.env.ELEVENLABS_VOICE_LANGUAGE || "en",
  high_quality: true
};

/**
 * Voice Design prompt, used only with `--design-voice`.
 * Describes the voice rather than searching for a "close enough" library match.
 */
export const VOICE_DESIGN_DESCRIPTION =
  process.env.ELEVENLABS_VOICE_DESCRIPTION ||
  "A calm, grounded production coordinator in their late thirties. Low-mid register, clear and unhurried " +
    "diction, minimal vocal fry, no theatricality. Sounds like someone relaying safety-critical information " +
    "across a busy set: steady, precise, quietly authoritative, never anxious or bubbly.";

export const VOICE_DESIGN_SAMPLE_TEXT =
  "Two critical items before you go up. The hero lamp is still at full — Maya needs it at twenty percent for scene fourteen. " +
  "And the rain machine needs a dry reset before the reverse. Last night that cable run flooded, so keep the distro off the deck.";

/** Client tool definitions. Parameters use JSON-Schema shape with a properties map. */
export interface ClientToolDefinition {
  name: string;
  description: string;
  response_timeout_secs: number;
  expects_response: boolean;
  parameters: {
    type: "object";
    required: string[];
    properties: Record<string, { type: string; description: string; enum?: string[] }>;
  };
}

export const CLIENT_TOOLS: ClientToolDefinition[] = [
  {
    name: "get_project_brief",
    description:
      "Retrieve the current ordered list of active continuity threads for this project from the live database. Call this to refresh state before claiming the project is clear.",
    response_timeout_secs: 15,
    expects_response: true,
    parameters: { type: "object", required: [], properties: {} }
  },
  {
    name: "recall_memory",
    description:
      "Search long-term memory for this project using natural language. Covers resolved threads, resolution notes, and passages from previous calls — things that are no longer open but were learned earlier. Call this when the operator asks whether something has come up before, refers to a previous night or call, asks how something was handled, or describes a problem that sounds like a repeat.",
    response_timeout_secs: 20,
    expects_response: true,
    parameters: {
      type: "object",
      required: ["query"],
      properties: {
        query: {
          type: "string",
          description:
            "What to search for, in the operator's own words. For example: 'did the rain machine flood the cables before' or 'how did we lock the hero lamp colour temperature'."
        }
      }
    }
  },
  {
    name: "create_thread",
    description:
      "Record a new continuity obligation, decision, risk, or handoff item in the live database. Call this as soon as the operator states something that the next shift would need to know.",
    response_timeout_secs: 15,
    expects_response: true,
    parameters: {
      type: "object",
      required: ["title", "detail", "severity"],
      properties: {
        title: { type: "string", description: "A short, specific summary of the item. One line." },
        detail: {
          type: "string",
          description: "The full operational detail, including any position, setting, or constraint that must be reproduced."
        },
        severity: {
          type: "string",
          description: "How much risk this carries for the next handoff. Use critical only for something that will derail it.",
          enum: ["low", "medium", "high", "critical"]
        },
        owner: {
          type: "string",
          description:
            "The person or department responsible, if stated, formatted as 'Name · Department' when both are known. Otherwise an empty string. Never guess an owner."
        },
        dueAt: {
          type: "string",
          description:
            "An ISO-8601 datetime ONLY if an actual clock time or date was stated. If the deadline was described relative to the work, leave this empty and use dueContext instead. Never convert a described deadline into a clock time."
        },
        dueContext: {
          type: "string",
          description:
            "The deadline as the user described it, when it was relative to the work rather than to a clock — for example 'before the reverse close-up', 'before the unit moves back to the kitchen set', 'before the changeover'. Use the user's own words. Empty string if no deadline was mentioned."
        }
      }
    }
  },
  {
    name: "resolve_thread",
    description:
      "Mark an active thread resolved and record how it was handled. The resolution note is retrieved by future sessions, so capture what was actually done.",
    response_timeout_secs: 15,
    expects_response: true,
    parameters: {
      type: "object",
      required: ["threadId", "resolutionNote"],
      properties: {
        threadId: { type: "string", description: "The id of the active thread, as supplied in the project brief." },
        resolutionNote: {
          type: "string",
          description: "Specifically what was done to resolve it, and anything the next shift must keep doing as a result."
        }
      }
    }
  }
];

export const AGENT_LANGUAGE = process.env.ELEVENLABS_LANGUAGE || "en";

/**
 * Resolve the TTS model for a language.
 *
 * The API enforces a constraint that is NOT in the published model documentation:
 * an agent whose language is English is rejected with
 *
 *   "Invalid conversation config: Value error, English Agents must use turbo or flash v2."
 *
 * if it is given a multilingual model. `eleven_turbo_v2` and `eleven_flash_v2` are
 * the English-only builds; the `_v2_5` variants are the multilingual ones and are
 * only accepted on a non-English agent. Defaulting to `eleven_turbo_v2_5` — which
 * looks like the newest and best option — fails on the exact configuration this
 * project ships.
 *
 * Turbo is chosen over Flash despite Flash's lower latency (~75ms against
 * ~250-300ms) because this voice reads safety-relevant detail over set noise, and
 * Turbo's higher audio quality buys intelligibility. If time-to-first-word becomes
 * the complaint instead, set ELEVENLABS_TTS_MODEL=eleven_flash_v2.
 */
export function ttsModelForLanguage(language: string): string {
  const configured = process.env.ELEVENLABS_TTS_MODEL;
  if (configured && !configured.startsWith("YOUR_")) return configured;
  return language.toLowerCase().startsWith("en") ? "eleven_turbo_v2" : "eleven_turbo_v2_5";
}

export const TTS_SETTINGS = {
  model_id: ttsModelForLanguage(AGENT_LANGUAGE),
  // Higher stability and clarity than the defaults: predictable delivery reads
  // better than expressive delivery when the content is a risk list.
  stability: 0.6,
  similarity_boost: 0.8,
  speed: 1.0
};
