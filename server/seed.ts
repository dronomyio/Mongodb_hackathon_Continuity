import "dotenv/config";
import { getDb, closeDb } from "./db.js";
import { SEVERITY_RANK, type ContinuityThreadDocument, type MemoryKind, type ProjectDocument } from "./types.js";
import { upsertMemoryUnits, threadMemoryText } from "./memory-store.js";

export async function seedDemoData(): Promise<void> {
  const db = await getDb();
  const projects = db.collection<ProjectDocument>("projects");
  const existing = await projects.findOne({ name: "Glasshouse — Night Two" });
  if (existing?._id) return;

  const now = new Date();
  const project: ProjectDocument = {
    name: "Glasshouse — Night Two",
    location: "East Warehouse / Stage B",
    dateLabel: "Tonight · 6:30 PM handoff",
    createdAt: now,
    updatedAt: now
  };
  const projectResult = await projects.insertOne(project);
  const projectId = projectResult.insertedId;

  type SeedThread = Omit<ContinuityThreadDocument, "projectId" | "severityRank" | "createdAt" | "updatedAt" | "status"> & {
    status?: ContinuityThreadDocument["status"];
    ageHours?: number;
  };

  const seeds: SeedThread[] = [
    {
      title: "Hero lamp must be dimmed to 20% for Scene 14",
      detail:
        "The lighting cue was changed after the technical rehearsal. Confirm the dimmer profile before the unit moves back to the kitchen set.",
      severity: "critical",
      owner: "Maya · Lighting",
      dueAt: new Date(now.getTime() + 90 * 60 * 1000),
      dueContext: "before the unit moves back to the kitchen set"
    },
    {
      title: "Hero mug position is camera-left of the notebook",
      detail: "Keep the mug handle at 4 o’clock and the notebook open to page 32 for all return shots.",
      severity: "high",
      owner: "Devin · Props"
    },
    {
      title: "Rain machine reset after balcony coverage",
      detail: "A dry reset is required before the reverse close-up. Protect the cable run under the eastern rail.",
      severity: "high",
      owner: "Sonia · Effects",
      dueContext: "before the reverse close-up"
    },
    {
      title: "Wardrobe continuity photo needed for background performer 3",
      detail: "The original reference is missing the sleeve roll and belt position.",
      severity: "medium",
      owner: "Priya · Wardrobe"
    },
    // Resolved history from the previous night. These are invisible to the active
    // brief by design, and are exactly what semantic recall exists to surface:
    // the crew has already solved variants of tonight's problems.
    {
      title: "Rain machine flooded the eastern cable run",
      detail:
        "During Night One the rain machine overflowed and shorted a distro box under the eastern rail during balcony coverage.",
      severity: "critical",
      owner: "Sonia · Effects",
      status: "resolved",
      resolvedAt: new Date(now.getTime() - 20 * 60 * 60 * 1000),
      resolutionNote:
        "Raised the distro box onto apple boxes, taped a drip loop into the eastern cable run, and agreed to run a dry reset before every reverse. Do not route power under the rail again.",
      ageHours: 26
    },
    {
      title: "Hero lamp colour temperature drifted between takes",
      detail: "The practical lamp read noticeably warmer on the second unit than on the A-camera coverage.",
      severity: "high",
      owner: "Maya · Lighting",
      status: "resolved",
      resolvedAt: new Date(now.getTime() - 18 * 60 * 60 * 1000),
      resolutionNote:
        "Locked the practical to 2700K with a gel tag on the base and photographed the dimmer board. Check the gel tag before any relight of the kitchen set.",
      ageHours: 24
    },
    {
      title: "Page 32 notebook prop was swapped mid-scene",
      detail: "Two notebook copies existed and the second had different handwriting on the visible page.",
      severity: "medium",
      owner: "Devin · Props",
      status: "resolved",
      resolvedAt: new Date(now.getTime() - 16 * 60 * 60 * 1000),
      resolutionNote:
        "Marked the hero notebook with a green dot inside the back cover and retired the duplicate to the truck. Always confirm the green dot before a return shot.",
      ageHours: 22
    }
  ];

  const threads: ContinuityThreadDocument[] = seeds.map((seed) => {
    const createdAt = new Date(now.getTime() - (seed.ageHours ?? 0) * 60 * 60 * 1000);
    const { ageHours: _ageHours, status, ...rest } = seed;
    return {
      ...rest,
      projectId,
      severityRank: SEVERITY_RANK[seed.severity],
      status: status ?? "active",
      createdAt,
      updatedAt: seed.resolvedAt ?? createdAt
    };
  });

  const insertResult = await db.collection<ContinuityThreadDocument>("continuity_threads").insertMany(threads);

  // Index the seeded history into long-term memory so a fresh clone has something
  // for semantic recall to find on the very first voice session.
  const units = threads.flatMap((thread, index) => {
    const id = insertResult.insertedIds[index]!;
    const base = {
      projectId,
      sourceId: id,
      severity: thread.severity,
      owner: thread.owner,
      status: thread.status,
      occurredAt: thread.createdAt
    };
    const entries: Array<typeof base & { kind: MemoryKind; sourceKey: string; text: string }> = [
      { ...base, kind: "thread", sourceKey: `thread:${id.toHexString()}`, text: threadMemoryText(thread) }
    ];
    if (thread.resolutionNote) {
      entries.push({
        ...base,
        kind: "resolution",
        sourceKey: `resolution:${id.toHexString()}`,
        text: `Resolved — ${thread.title}. Resolution: ${thread.resolutionNote}`,
        occurredAt: thread.resolvedAt ?? thread.createdAt
      });
    }
    return entries;
  });

  await upsertMemoryUnits(units);
}

if (process.argv[1]?.endsWith("seed.ts") || process.argv[1]?.endsWith("seed.js")) {
  seedDemoData()
    .then(() => {
      console.log("Demo project seeded.");
      return closeDb();
    })
    .catch(async (error) => {
      console.error(error);
      await closeDb();
      process.exitCode = 1;
    });
}
