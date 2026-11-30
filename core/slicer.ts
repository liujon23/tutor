import type { Curriculum, DataPaths, Lane, PacketOptions, Topic } from "./types.js";
import { laneById, topicById, unitById } from "./curriculum.js";
import { loadCurriculum } from "./curriculum.js";
import { condenseEntry, lastN } from "./history.js";
import { readProfile } from "./profile.js";
import { readProjectDoc } from "./project.js";
import { isLaneFinished, looseEnds } from "./lane-status.js";
import { renderLaneOneLiner, renderUnitFull, renderUnitOneLiner } from "./render.js";
import {
  recallCandidates,
  recommendNext,
  type RecallCandidate,
  type Recommendation,
} from "./selector.js";

/**
 * Build the session packet: everything the tutor needs for one lesson,
 * and nothing else. This is the whole point of the deterministic core — no more loading
 * three full documents to teach one topic.
 */
export function buildSessionPacket(paths: DataPaths, opts: PacketOptions): string {
  const c = loadCurriculum(paths.curriculum);
  const profile = readProfile(paths.profile);
  const history = lastN(paths.history, opts.historyN);

  const lane = opts.laneId ? laneById(c, opts.laneId) : pickDefaultLane(c);
  if (!lane) throw new Error(`lane '${opts.laneId}' not found`);

  const rec = recommendNext(c, lane);
  // Recall is paired to the track: an AI lesson never warms up on art topics.
  const recall = recallCandidates(c, { today: opts.today, laneId: lane.id, spacing: opts.spacing });

  const sections: string[] = [];

  sections.push(`# Session Packet — ${opts.today}`);
  sections.push(
    [
      `## Today's parameters`,
      `- lane: ${lane.name} (${lane.id})${opts.laneId ? " — the learner's explicit choice" : " — default (highest-weight active lane)"}`,
      `- session size: ${opts.size}`,
      `- model: ${opts.model}`,
      `- history depth: last ${opts.historyN} lesson(s)`,
    ].join("\n")
  );

  sections.push(renderRecommendation(c, rec));

  // A capstone session gets the whole course laid out, plus its loose ends.
  if (opts.capstone) sections.push(renderCapstone(lane));

  sections.push(renderRecall(recall));

  sections.push(`## Learner profile (verbatim — honor confirmed patterns and preferences)\n\n${profile.trim()}`);

  const laneSlice = [
    `## Curriculum — active lane slice`,
    `**${lane.name}** (~${lane.weight}%)`,
    `Direction: ${lane.direction.replace(/\s+/g, " ").trim()}`,
    lane.nextUp
      ? `Next up (queued): ${lane.nextUp.topicId ?? `unit ${lane.nextUp.unitId}`} — ${lane.nextUp.plan}`
      : `Next up: (not queued)`,
    ``,
    renderCurrentUnit(c, lane),
    ``,
    `**Other units in this lane (one-liners)**`,
    ...lane.units.filter((u) => u.id !== lane.currentUnit).map((u) => renderUnitOneLiner(u)),
    ``,
    `**Other lanes (context only — per-session override is the learner's call)**`,
    ...c.lanes.filter((l) => l.id !== lane.id).map((l) => renderLaneOneLiner(c, l)),
  ].join("\n");
  sections.push(laneSlice);

  // Project artifact (only lanes that have one): injected verbatim so the design
  // prose keeps its formatting — unlike curriculum notes, this is not collapsed.
  const projectDoc = readProjectDoc(paths.projectsDir, lane.id);
  if (projectDoc && projectDoc.trim()) {
    sections.push(
      `## Project (design artifact — the spec the learner is building across this lane; evolve it, don't grade it)\n\n` +
        projectDoc.trim()
    );
  }

  sections.push(
    `## Recent lesson history (newest first — latest in full, older entries condensed to their ` +
      `performance sketch; last ${history.length})\n\n` +
      (history.length
        ? history.map((e, i) => (i === 0 ? e.body : condenseEntry(e))).join("\n\n")
        : "(no lessons yet)")
  );

  return sections.join("\n\n---\n\n") + "\n";
}

function renderRecall(recall: RecallCandidate[]): string {
  const head = `## Recall warm-up candidates (cold retrieval — run by default; the learner can skip)`;
  if (!recall.length) {
    return (
      head +
      `\n(none due in this lane today — recall is paired to the track, and each clean ` +
      `recall pushes the next one further out)`
    );
  }
  const lines = recall.map((r) => {
    // A zero level alone can't tell "never quizzed" from "quizzed and it didn't
    // stick" — printing the latter as the former contradicts the recall date on
    // the same line. And since rusty now holds the level, a nonzero level isn't
    // "N clean in a row": say what the last recall actually was.
    const mastery = !r.reviews
      ? `not yet recalled since it was learned`
      : r.streak
        ? `recall level ${r.streak}, last recall ${r.lastResult ?? "clean"}`
        : `last recall didn't stick (${r.reviews} attempt${r.reviews === 1 ? "" : "s"})`;
    // lastSeen diverges from lastTouched only after a standalone recall check or
    // an applied mark; saying "last touched" then counting days from the other
    // date would lie.
    const when =
      r.lastSeen === r.lastTouched
        ? `last touched ${r.lastTouched} (${r.daysStale} days ago)`
        : `last taught ${r.lastTouched} · last ${r.lastSeenApplied ? "used in a lesson" : "recalled"} ` +
          `${r.lastSeen} (${r.daysStale} days ago)`;
    return (
      `- ${r.name} (${r.topicId}) — ${r.laneId}/${r.unitId}, ${when} · ${mastery} · ` +
      `interval ${Math.round(r.stabilityDays)}d, ${r.overdueDays}d overdue`
    );
  });
  for (const group of bundleGroups(recall)) {
    lines.push(
      `**Bundle:** ${group.join(" + ")} — these are linked, so ask ONE question that can't be ` +
        `answered without all of them, rather than one question each.`
    );
  }
  return head + "\n" + lines.join("\n");
}

/** Connected components of the bundle graph, as topic-id groups of 2+. */
function bundleGroups(recall: RecallCandidate[]): string[][] {
  const byId = new Map(recall.map((r) => [r.topicId, r]));
  const seen = new Set<string>();
  const groups: string[][] = [];
  for (const r of recall) {
    if (seen.has(r.topicId)) continue;
    const group: string[] = [];
    const stack = [r.topicId];
    while (stack.length) {
      const id = stack.pop()!;
      if (seen.has(id)) continue;
      seen.add(id);
      group.push(id);
      for (const n of byId.get(id)?.bundleWith ?? []) if (!seen.has(n)) stack.push(n);
    }
    if (group.length > 1) groups.push(group);
  }
  return groups;
}

function pickDefaultLane(c: Curriculum): Lane | undefined {
  // Default = highest-weight lane that hasn't finished. The tutor/UI may still
  // surface others; the interest mix itself is the learner's deliberate setting,
  // enforced socially not mechanically. Finished courses are only ever an
  // explicit choice — if every course has finished, fall back to the heaviest.
  const byWeight = [...c.lanes].sort((a, b) => b.weight - a.weight);
  return byWeight.find((l) => !isLaneFinished(l)) ?? byWeight[0];
}

function renderCurrentUnit(c: Curriculum, lane: Lane): string {
  const cur = lane.currentUnit ? unitById(c, lane.currentUnit)?.unit : undefined;
  if (!cur) return "(no current unit)";
  return renderUnitFull(cur);
}

/**
 * The capstone's map of the course: every unit with its topics and their states,
 * and the topics never settled (touched/shaky) that the arc must work in. How to
 * run it lives in the CAPSTONE machinery (server/prompt.ts), not here.
 */
function renderCapstone(lane: Lane): string {
  const lines = [
    `## Capstone — closing out ${lane.name}`,
    `This session is the course's closing capstone, not a normal lesson: follow the CAPSTONE section ` +
      `of your instructions. It runs 3–5 questions whatever the session size above says.`,
    ``,
    `**The course, unit by unit** (state · core / optional topics with their states)`,
  ];
  for (const u of lane.units) {
    const topics = (ts: Topic[]) => ts.map((t) => `${t.name} (${t.id}) [${t.state}]`).join("; ") || "—";
    lines.push(`- ${u.name} (${u.id}) [${u.state}]`);
    lines.push(`  core: ${topics(u.coreTopics)}`);
    if (u.optionalTopics.length) lines.push(`  optional: ${topics(u.optionalTopics)}`);
  }
  const loose = looseEnds(lane);
  lines.push(``, `**Loose ends — taught but never settled; work each into the arc on purpose:**`);
  if (loose.length) {
    for (const { unit, topic } of loose) lines.push(`- ${topic.name} (${topic.id}) [${topic.state}] — unit ${unit.id}`);
  } else {
    lines.push(`(none — every taught topic is comfortable)`);
  }
  return lines.join("\n");
}

function renderRecommendation(c: Curriculum, rec: Recommendation): string {
  const lines: string[] = [`## Recommendation (deterministic — the learner can override freely)`];
  if (rec.note) lines.push(`_${rec.note}_`);
  if (rec.primary) {
    const label = rec.primary.topicId
      ? describeTopic(c, rec.primary.topicId)
      : rec.primary.unitId
        ? `unit ${rec.primary.unitId}`
        : "the closing capstone";
    lines.push(`**Primary:** ${label} — ${rec.primary.reason}`);
    if (rec.primary.plan) lines.push(`**Carried plan:** ${rec.primary.plan}`);
    if (rec.primary.topicId) lines.push(prereqReadiness(c, rec.primary.topicId));
  }
  if (rec.alternatives.length) {
    lines.push(`**Alternatives:**`);
    for (const a of rec.alternatives) {
      lines.push(`- ${a.topicId ? describeTopic(c, a.topicId) : `unit ${a.unitId}`} — ${a.reason}`);
    }
  }
  if (!rec.primary && !rec.alternatives.length && rec.kind !== "finished") {
    lines.push(`(nothing derivable — check lane pointers)`);
  }
  return lines.join("\n");
}

function describeTopic(c: Curriculum, id: string): string {
  const hit = topicById(c, id);
  return hit ? `${hit.topic.name} (${id})` : id;
}

function prereqReadiness(c: Curriculum, topicId: string): string {
  const hit = topicById(c, topicId);
  if (!hit) return "";
  const rows = hit.topic.prerequisites.map((p) => {
    const ph = topicById(c, p);
    return `- ${ph ? ph.topic.name : p} (${p}): ${ph ? ph.topic.state : "?"}${
      ph?.topic.lastTouched ? `, last touched ${ph.topic.lastTouched.date}` : ""
    }`;
  });
  return (
    `**Prerequisite readiness (topic-level):**\n` +
    (rows.length ? rows.join("\n") : "- (none)") +
    `\n_Cross-cutting prerequisites live in the profile's Broader prerequisites section._`
  );
}
