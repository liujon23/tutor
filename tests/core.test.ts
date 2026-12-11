import { test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { allTopics, loadCurriculum, saveCurriculum, topicById, unitById } from "../core/curriculum.js";
import { validateCurriculum } from "../core/validator.js";
import { countRecallDue, recommendNext, recallCandidates, pickRecallBundle } from "../core/selector.js";
import { DEFAULT_SPACING, offerProbability, seededUnit, stabilityDays } from "../core/spacing.js";
import { parseHistory, nextLessonNumber, condenseEntry } from "../core/history.js";
import { applyProfilePatch, checkProfilePatch } from "../core/profile.js";
import { applySessionPatch, checkPatch } from "../core/patcher.js";
import {
  applyRecallCheck,
  applyRecallGrade,
  checkRecallCheck,
  lastExercised,
} from "../core/recall.js";
import { buildSessionPacket } from "../core/slicer.js";
import { renderUnitFull } from "../core/render.js";
import { buildLaneDoc, renderLaneMarkdown, renderLaneHtml } from "../core/lane-doc.js";
import { loadDigests } from "../core/lesson-digests.js";
import type { Curriculum, DataPaths, Lane, ProfilePatch, SessionPatch } from "../core/types.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

// The starter courses every new data root is seeded from — only used to assert
// that what we ship parses and validates. Everything else runs against the
// frozen fixture below.
const STARTER_DATA = join(ROOT, "examples", "starter-data", "data");
const STARTER: DataPaths = {
  curriculum: join(STARTER_DATA, "curriculum.yaml"),
  profile: join(STARTER_DATA, "profile.md"),
  history: join(STARTER_DATA, "lesson-history.md"),
  projectsDir: join(STARTER_DATA, "projects"),
  unitSummaries: join(STARTER_DATA, "unit-summaries.json"),
  lessonDigests: join(STARTER_DATA, "lesson-digests.json"),
};

// A frozen snapshot of the data — see tests/fixtures/README.md. All behavioural
// assertions (lesson counts, staleness, nextUp, packet contents) are written
// against this exact state; regenerate it only deliberately.
const FIXTURE: DataPaths = {
  curriculum: join(ROOT, "tests", "fixtures", "curriculum.yaml"),
  profile: join(ROOT, "tests", "fixtures", "profile.md"),
  history: join(ROOT, "tests", "fixtures", "lesson-history.md"),
  projectsDir: join(ROOT, "tests", "fixtures", "projects"),
  unitSummaries: join(ROOT, "tests", "fixtures", "unit-summaries.json"),
  lessonDigests: join(ROOT, "tests", "fixtures", "lesson-digests.json"),
};

function scratchCopy(): DataPaths {
  const dir = mkdtempSync(join(tmpdir(), "tutor-test-"));
  cpSync(FIXTURE.curriculum, join(dir, "curriculum.yaml"));
  cpSync(FIXTURE.profile, join(dir, "profile.md"));
  cpSync(FIXTURE.history, join(dir, "lesson-history.md"));
  return {
    curriculum: join(dir, "curriculum.yaml"),
    profile: join(dir, "profile.md"),
    history: join(dir, "lesson-history.md"),
    projectsDir: join(dir, "projects"),
    unitSummaries: join(dir, "unit-summaries.json"),
    lessonDigests: join(dir, "lesson-digests.json"),
  };
}

test("shipped starter curriculum is valid", () => {
  const c = loadCurriculum(STARTER.curriculum);
  assert.deepEqual(validateCurriculum(c), []);
  // Structural, so adding or retiring an example course stays a one-file change.
  assert.ok(c.lanes.length >= 1, "at least one lane");
});

// saveCurriculum re-serializes the whole doc, so the FIRST script write of a
// hand-authored file can reflow formatting once. After that it must be a fixed
// point — otherwise every committed lesson would churn hundreds of unrelated
// lines (quote/wrap noise) on top of its real changes. This locks that in.
test("saveCurriculum is idempotent — no formatting churn after the first write", () => {
  const paths = scratchCopy();
  saveCurriculum(paths.curriculum, loadCurriculum(paths.curriculum));
  const firstWrite = readFileSync(paths.curriculum, "utf8");
  saveCurriculum(paths.curriculum, loadCurriculum(paths.curriculum));
  const secondWrite = readFileSync(paths.curriculum, "utf8");
  assert.equal(secondWrite, firstWrite, "re-saving a saved curriculum must reproduce it byte-for-byte");
});

test("validator catches cross-unit topic edges and cycles", () => {
  const c = loadCurriculum(FIXTURE.curriculum);
  // Cross-unit edge: point an AI-foundations topic at a sequence-models topic.
  const t = c.lanes[0].units[0].coreTopics[0];
  t.prerequisites = ["ai-sequence-models-rnn"];
  let errs = validateCurriculum(c);
  assert.ok(errs.some((e) => e.includes("crosses a unit boundary")), errs.join("; "));

  // Cycle: A → B → A within one unit.
  const c2 = loadCurriculum(FIXTURE.curriculum);
  const u = c2.lanes[0].units[0];
  u.coreTopics[0].prerequisites = [u.coreTopics[1].id];
  u.coreTopics[1].prerequisites = [u.coreTopics[0].id];
  errs = validateCurriculum(c2);
  assert.ok(errs.some((e) => e.includes("cycle")), errs.join("; "));
});

test("selector honors nextUp, then derives", () => {
  const c = loadCurriculum(FIXTURE.curriculum);
  const ai = c.lanes.find((l) => l.id === "ai")!;
  let rec = recommendNext(c, ai);
  assert.equal(rec.kind, "next-up");
  assert.equal(rec.primary?.topicId, "ai-nn-foundations-loss");
  // Clear nextUp → derivation should land on the same topic (first not-started core).
  ai.nextUp = null;
  rec = recommendNext(c, ai);
  assert.equal(rec.kind, "next-core");
  assert.equal(rec.primary?.topicId, "ai-nn-foundations-loss");
});

test("selector honors a unit-level nextUp (new unit, topics not created yet)", () => {
  const c = loadCurriculum(FIXTURE.curriculum);
  const ai = c.lanes.find((l) => l.id === "ai")!;
  ai.nextUp = { unitId: "ai-sequence-models", plan: "Open the sequence-modeling unit." };
  const rec = recommendNext(c, ai);
  assert.equal(rec.kind, "unit-seam");
  assert.equal(rec.primary?.unitId, "ai-sequence-models");
  assert.equal(rec.primary?.topicId, undefined);
  assert.equal(rec.primary?.plan, "Open the sequence-modeling unit.");
  assert.deepEqual(validateCurriculum(c), [], "a unit-level nextUp is valid");
});

test("validator rejects a nextUp with no target or a bad unit", () => {
  const c = loadCurriculum(FIXTURE.curriculum);
  const ai = c.lanes.find((l) => l.id === "ai")!;
  ai.nextUp = { plan: "no target" } as typeof ai.nextUp;
  assert.ok(validateCurriculum(c).some((e) => e.includes("exactly one of")));
  ai.nextUp = { unitId: "does-not-exist", plan: "bad unit" };
  assert.ok(validateCurriculum(c).some((e) => e.includes("nextUp unit")));
});

test("recall candidates respect staleness threshold and ordering", () => {
  const c = loadCurriculum(FIXTURE.curriculum);
  // As of 2026-07-16: activation was touched 2026-06-01 (45 days old — past its
  // streak-0 interval of 14d); backprop was touched 2026-07-10 (6 days old — not
  // due at any interval). Loss is `shaky`, not `comfortable`, so it's never a
  // recall candidate regardless of its lastTouched. Nothing outside the ai lane
  // is touched at all. probabilistic:false makes this a pure threshold check.
  const cands14 = recallCandidates(c, { today: "2026-07-16", probabilistic: false });
  assert.equal(cands14.length, 1);
  assert.equal(cands14[0].topicId, "ai-nn-foundations-activation");
  assert.equal(cands14[0].streak, 0);
  assert.equal(cands14[0].stabilityDays, 14);
  assert.equal(cands14[0].overdueDays, 45 - 14);
  // At a 2-day base both comfortable topics come due, most-overdue first —
  // backprop's streak of 1 widens its interval to 5d (2 · 2.5), and its 6 stale
  // days still clear that.
  const cands2 = recallCandidates(c, {
    today: "2026-07-16",
    probabilistic: false,
    max: 5,
    spacing: { ...DEFAULT_SPACING, baseDays: 2 },
  });
  assert.deepEqual(
    cands2.map((r) => r.topicId),
    ["ai-nn-foundations-activation", "ai-nn-foundations-backprop"]
  );
  assert.equal(cands2[1].streak, 1);
  assert.equal(cands2[1].stabilityDays, 5);
});

test("recall: a grown streak keeps a topic quiet until its widened interval passes", () => {
  const c = loadCurriculum(FIXTURE.curriculum);
  // Give activation a 2-streak: interval 14 · 2.5² = 87.5d. At 45 days stale it
  // is no longer due, even unsampled — a clean recall buys real silence.
  const activation = c.lanes[0].units[0].coreTopics[0];
  activation.recall = { streak: 2, reviews: 2, last: { date: "2026-06-01", result: "clean" } };
  assert.deepEqual(validateCurriculum(c), [], "recall history is valid");
  const cands = recallCandidates(c, { today: "2026-07-16", probabilistic: false });
  assert.ok(!cands.some((r) => r.topicId === activation.id), "inside its widened interval");
  // ...but 90 days out it has cleared the floor again.
  const later = recallCandidates(c, { today: "2026-08-30", probabilistic: false });
  assert.ok(later.some((r) => r.topicId === activation.id), "due again past the widened interval");
});

test("spacing math: exponential growth, capped; probability 0 below floor, ramping above", () => {
  assert.equal(stabilityDays(0), 14);
  assert.equal(stabilityDays(1), 35);
  assert.equal(stabilityDays(2), 87.5);
  assert.equal(stabilityDays(10), 365, "capped at maxDays");
  assert.equal(offerProbability(13, 14), 0, "hard floor");
  const atDue = offerProbability(14, 14);
  assert.ok(Math.abs(atDue - (1 - Math.exp(-1))) < 1e-9, "~63% the day it comes due");
  assert.ok(offerProbability(28, 14) > atDue, "monotonic past the floor");
});

test("recall sampling is seeded — identical within a day, and never offers an undue topic", () => {
  const c = loadCurriculum(FIXTURE.curriculum);
  const draw1 = recallCandidates(c, { today: "2026-07-16" });
  const draw2 = recallCandidates(c, { today: "2026-07-16" });
  assert.deepEqual(draw1, draw2, "same day → same candidates on every call");
  // Whatever the draw includes must be a subset of the unsampled due set.
  const due = new Set(
    recallCandidates(c, { today: "2026-07-16", probabilistic: false }).map((r) => r.topicId)
  );
  for (const r of draw1) assert.ok(due.has(r.topicId), `${r.topicId} offered while not due`);
  // The seed varies by day and by topic.
  assert.notEqual(seededUnit("2026-07-16|a"), seededUnit("2026-07-17|a"));
  assert.notEqual(seededUnit("2026-07-16|a"), seededUnit("2026-07-16|b"));
});

test("recall is lane-paired: a lane filter excludes every other lane", () => {
  const c = loadCurriculum(FIXTURE.curriculum);
  const spacing = { ...DEFAULT_SPACING, baseDays: 2 };
  const ai = recallCandidates(c, { today: "2026-07-16", laneId: "ai", probabilistic: false, spacing });
  assert.ok(ai.length >= 2);
  assert.ok(ai.every((r) => r.laneId === "ai"));
  // No other lane has anything touched, so their recall is empty — not borrowed.
  const sts = recallCandidates(c, { today: "2026-07-16", laneId: "sts", probabilistic: false, spacing });
  assert.deepEqual(sts, []);
});

test("recall bundling: same-unit candidates are linked; the packet names the bundle", () => {
  const c = loadCurriculum(FIXTURE.curriculum);
  const spacing = { ...DEFAULT_SPACING, baseDays: 2 };
  const cands = recallCandidates(c, { today: "2026-07-16", probabilistic: false, spacing });
  const act = cands.find((r) => r.topicId === "ai-nn-foundations-activation")!;
  const bp = cands.find((r) => r.topicId === "ai-nn-foundations-backprop")!;
  assert.deepEqual(act.bundleWith, [bp.topicId]);
  assert.deepEqual(bp.bundleWith, [act.topicId]);
});

test("patcher: recall grades drive the streak; miss demotes unless state overrides", () => {
  // clean → streak grows (backprop starts at 1 in the fixture).
  let paths = scratchCopy();
  const recallPatch = (recall: "clean" | "rusty" | "miss", state?: "comfortable"): SessionPatch => ({
    ...structuredClone(goodPatch),
    curriculum: { topicUpdates: [{ id: "ai-nn-foundations-backprop", recall, ...(state ? { state } : {}) }] },
  });
  applySessionPatch(paths, recallPatch("clean"));
  let bp = loadCurriculum(paths.curriculum).lanes[0].units[0].coreTopics[1];
  assert.deepEqual(bp.recall, {
    streak: 2,
    reviews: 3,
    last: { date: "2026-07-01", result: "clean" },
  });
  assert.equal(bp.state, "comfortable");

  // rusty → the level holds (same interval again), state stays comfortable.
  paths = scratchCopy();
  applySessionPatch(paths, recallPatch("rusty"));
  bp = loadCurriculum(paths.curriculum).lanes[0].units[0].coreTopics[1];
  assert.equal(bp.recall!.streak, 1);
  assert.equal(bp.recall!.reviews, 3);
  assert.equal(bp.state, "comfortable");

  // miss → streak resets AND the topic is demoted to shaky by default...
  paths = scratchCopy();
  applySessionPatch(paths, recallPatch("miss"));
  bp = loadCurriculum(paths.curriculum).lanes[0].units[0].coreTopics[1];
  assert.equal(bp.recall!.streak, 0);
  assert.equal(bp.state, "shaky");

  // ...but an explicit state in the patch wins over the demotion.
  paths = scratchCopy();
  applySessionPatch(paths, recallPatch("miss", "comfortable"));
  bp = loadCurriculum(paths.curriculum).lanes[0].units[0].coreTopics[1];
  assert.equal(bp.state, "comfortable");
});

test("checkPatch rejects a bad recall grade; validator flags malformed recall history", () => {
  const paths = scratchCopy();
  const bad = structuredClone(goodPatch);
  // @ts-expect-error deliberate bad grade
  bad.curriculum!.topicUpdates![0].recall = "perfect";
  assert.ok(checkPatch(paths, bad).some((e) => e.includes("bad recall")));

  const c = loadCurriculum(FIXTURE.curriculum);
  const t = c.lanes[0].units[0].coreTopics[0];
  t.recall = { streak: -1, reviews: 1.5, last: { date: "bad-date", result: "great" as never } };
  const errs = validateCurriculum(c);
  assert.ok(errs.some((e) => e.includes("recall.streak")), errs.join("; "));
  assert.ok(errs.some((e) => e.includes("recall.reviews")), errs.join("; "));
  assert.ok(errs.some((e) => e.includes("recall.last.result")), errs.join("; "));
  assert.ok(errs.some((e) => e.includes("recall.last.date")), errs.join("; "));
});

// --- Standalone recall checks (core/recall.ts) -------------------------------

const bpId = "ai-nn-foundations-backprop";
const actId = "ai-nn-foundations-activation";
/** The fixture's two comfortable ai topics, in file order: [activation, backprop]. */
const aiTopics = (paths: DataPaths) => loadCurriculum(paths.curriculum).lanes[0].units[0].coreTopics;

test("applyRecallGrade: streak rules, and miss demotes unless a state is given", () => {
  const base = () => structuredClone(loadCurriculum(FIXTURE.curriculum).lanes[0].units[0].coreTopics[1]);

  const clean = base();
  applyRecallGrade(clean, "clean", "2026-08-01");
  assert.deepEqual(clean.recall, { streak: 2, reviews: 3, last: { date: "2026-08-01", result: "clean" } });
  assert.equal(clean.state, "comfortable");

  const rusty = base();
  applyRecallGrade(rusty, "rusty", "2026-08-01");
  assert.equal(rusty.recall!.streak, 1, "rusty holds the level rather than resetting it");
  assert.equal(rusty.recall!.reviews, 3);
  assert.equal(rusty.state, "comfortable");

  const miss = base();
  applyRecallGrade(miss, "miss", "2026-08-01");
  assert.equal(miss.recall!.streak, 0);
  assert.equal(miss.state, "shaky", "miss demotes for re-teaching");

  const missOverride = base();
  applyRecallGrade(missOverride, "miss", "2026-08-01", "comfortable");
  assert.equal(missOverride.state, "comfortable", "an explicit state wins over the demotion");
});

test("applyRecallCheck writes recall but never lastTouched, and burns no lesson", () => {
  const paths = scratchCopy();
  const historyBefore = readFileSync(paths.history, "utf8");
  const lessonBefore = nextLessonNumber(paths.history);

  const res = applyRecallCheck(paths, {
    date: "2026-08-01",
    grades: [{ topicId: bpId, result: "clean" }],
  });

  const bp = aiTopics(paths)[1];
  assert.deepEqual(bp.recall, { streak: 2, reviews: 3, last: { date: "2026-08-01", result: "clean" } });
  // The whole point: the topic was recalled, not re-taught. "last taught in
  // Lesson 3" and the transcript the curriculum viewer links from it stay true.
  assert.deepEqual(bp.lastTouched, { date: "2026-07-10", lesson: 3 });

  assert.equal(nextLessonNumber(paths.history), lessonBefore, "no lesson number consumed");
  assert.equal(readFileSync(paths.history, "utf8"), historyBefore, "lesson-history.md untouched");
  assert.equal(res.graded[0].nextInDays, 88, "streak 2 → 14 · 2.5² ≈ 88d");
  assert.match(res.summary.join("\n"), /recall clean \(streak 2/);
});

test("applyRecallCheck grades a whole bundle in one call", () => {
  const paths = scratchCopy();
  applyRecallCheck(paths, {
    date: "2026-08-01",
    grades: [
      { topicId: actId, result: "clean" },
      { topicId: bpId, result: "miss" },
    ],
  });
  const [act, bp] = aiTopics(paths);
  assert.equal(act.recall!.streak, 1);
  assert.equal(act.state, "comfortable", "the clean topic is untouched");
  assert.equal(bp.recall!.streak, 0);
  assert.equal(bp.state, "shaky", "only the missed topic demotes");

  // An explicit state still overrides the demotion here too.
  const paths2 = scratchCopy();
  applyRecallCheck(paths2, {
    date: "2026-08-01",
    grades: [{ topicId: bpId, result: "miss", state: "comfortable" }],
  });
  assert.equal(aiTopics(paths2)[1].state, "comfortable");
});

test("checkRecallCheck rejects bad input, and a rejected check writes nothing", () => {
  const paths = scratchCopy();
  const before = readFileSync(paths.curriculum, "utf8");
  const cases: [string, Parameters<typeof checkRecallCheck>[1], RegExp][] = [
    ["unknown topic", { date: "2026-08-01", grades: [{ topicId: "nope", result: "clean" }] }, /does not exist/],
    ["bad result", { date: "2026-08-01", grades: [{ topicId: bpId, result: "great" as never }] }, /bad result/],
    ["no grades", { date: "2026-08-01", grades: [] }, /at least one topic/],
    [
      "duplicate topic",
      { date: "2026-08-01", grades: [{ topicId: bpId, result: "clean" }, { topicId: bpId, result: "miss" }] },
      /listed twice/,
    ],
    ["bad date", { date: "08/01/2026", grades: [{ topicId: bpId, result: "clean" }] }, /not YYYY-MM-DD/],
    [
      "bad state",
      { date: "2026-08-01", grades: [{ topicId: bpId, result: "clean", state: "great" as never }] },
      /bad state/,
    ],
  ];
  for (const [label, input, pattern] of cases) {
    const errs = checkRecallCheck(paths, input);
    assert.ok(errs.some((e) => pattern.test(e)), `${label}: ${errs.join("; ")}`);
    assert.throws(() => applyRecallCheck(paths, input), /recall check rejected/, label);
  }
  assert.equal(readFileSync(paths.curriculum, "utf8"), before, "nothing written on any rejection");
});

test("pickRecallBundle: most overdue across all lanes, unsampled, with linked siblings", () => {
  const c = loadCurriculum(FIXTURE.curriculum);
  const tight = { ...DEFAULT_SPACING, baseDays: 2 };

  // Default spacing at 2026-07-16: only activation has cleared its interval.
  assert.deepEqual(
    pickRecallBundle(c, { today: "2026-07-16" }).map((r) => r.topicId),
    [actId]
  );

  // At a 2-day base both come due; activation is far more overdue so it leads,
  // and backprop rides along as a same-unit sibling of the head.
  const bundle = pickRecallBundle(c, { today: "2026-07-16", spacing: tight });
  assert.deepEqual(bundle.map((r) => r.topicId), [actId, bpId]);
  assert.deepEqual(bundle[0].bundleWith, [bpId], "bundle is cross-linked for a bridging question");
  assert.deepEqual(bundle[1].bundleWith, [actId]);

  // Unsampled: it agrees with the deterministic due list and never varies.
  const due = recallCandidates(c, { today: "2026-07-16", probabilistic: false, spacing: tight });
  assert.equal(bundle[0].topicId, due[0].topicId);
  assert.deepEqual(pickRecallBundle(c, { today: "2026-07-16", spacing: tight }), bundle);

  // Nothing due → nothing offered. The button's disabled state rides on this.
  assert.deepEqual(pickRecallBundle(c, { today: "2026-06-02" }), []);
});

test("staleness measures from the later of taught-vs-recalled, and only ever the later", () => {
  // A standalone check advances the recall clock without re-stamping lastTouched,
  // so the selector has to read both dates. This is the test that fails if
  // recallCandidates ever reverts to lastTouched alone.
  const paths = scratchCopy();
  applyRecallCheck(paths, { date: "2026-07-16", grades: [{ topicId: bpId, result: "clean" }] });

  const c = loadCurriculum(paths.curriculum);
  const bp = c.lanes[0].units[0].coreTopics[1];
  assert.equal(lastExercised(bp), "2026-07-16");
  assert.equal(bp.lastTouched!.date, "2026-07-10", "still the last lesson that taught it");

  const cand = recallCandidates(c, {
    today: "2026-08-20",
    probabilistic: false,
    spacing: { ...DEFAULT_SPACING, baseDays: 2 },
  }).find((r) => r.topicId === bpId);
  assert.ok(cand, "due again at a 2-day base");
  assert.equal(cand.daysStale, 35, "measured from the recall (2026-07-16), not the lesson (07-10)");
  assert.equal(cand.lastTouched, "2026-07-10");
  assert.equal(cand.lastSeen, "2026-07-16");

  // ...and the reverse case: a recall OLDER than the last lesson doesn't drag the
  // clock backwards. It's a max, not "recall always wins".
  const c2 = loadCurriculum(FIXTURE.curriculum);
  const act = c2.lanes[0].units[0].coreTopics[0];
  act.recall = { streak: 1, reviews: 1, last: { date: "2026-05-01", result: "clean" } };
  assert.equal(lastExercised(act), "2026-06-01", "lastTouched is the later date here");
  const cand2 = recallCandidates(c2, { today: "2026-07-16", probabilistic: false }).find(
    (r) => r.topicId === actId
  );
  assert.equal(cand2!.daysStale, 45, "measured from the lesson, not the older recall");
});

test("a recall check quiets the topics it graded — back-to-back checks can't double-grade", () => {
  const paths = scratchCopy();
  const tight = { ...DEFAULT_SPACING, baseDays: 2 };
  const first = pickRecallBundle(loadCurriculum(paths.curriculum), { today: "2026-07-16", spacing: tight });
  assert.ok(first.length, "something to grade");

  applyRecallCheck(paths, {
    date: "2026-07-16",
    grades: first.map((r) => ({ topicId: r.topicId, result: "clean" as const })),
  });

  const again = pickRecallBundle(loadCurriculum(paths.curriculum), { today: "2026-07-16", spacing: tight });
  assert.deepEqual(again, [], "every graded topic is inside its freshly-earned interval");
});

// --- Recall selection: the claims mutation testing found unverified -----------

/**
 * The fixture with a hand-built due set: every topic reset to inert, then only
 * the named ones made `comfortable` with the given lastTouched. Lets a test
 * construct ties, cut siblings and star topologies the 2-topic fixture can't.
 */
function dueSet(spec: { id: string; date: string; streak?: number }[]): Curriculum {
  const c = loadCurriculum(FIXTURE.curriculum);
  for (const { topic } of allTopics(c)) {
    topic.state = "not-started";
    topic.lastTouched = null;
    delete topic.recall;
  }
  for (const sp of spec) {
    const hit = topicById(c, sp.id);
    assert.ok(hit, `fixture has ${sp.id}`);
    hit.topic.state = "comfortable";
    hit.topic.lastTouched = { date: sp.date, lesson: 1 };
    if (sp.streak) {
      hit.topic.recall = { streak: sp.streak, reviews: sp.streak, last: { date: sp.date, result: "clean" } };
    }
  }
  return c;
}

const TIGHT = { ...DEFAULT_SPACING, baseDays: 2 };

test("pickRecallBundle breaks an exact overdue tie on topic id, not file order", () => {
  // Same date and streak → identical overdueDays. Without the tiebreak the winner
  // is whichever the curriculum happens to list first.
  const spec = [
    { id: "ai-nn-foundations-backprop", date: "2026-06-01" },
    { id: "ai-nn-foundations-activation", date: "2026-06-01" },
  ];
  const c1 = dueSet(spec);
  const first = pickRecallBundle(c1, { today: "2026-07-16", spacing: TIGHT, maxBundle: 1 });

  // Same data, topics swapped within their unit — the pick must not move.
  const c2 = dueSet(spec);
  const core = unitById(c2, "ai-nn-foundations")!.unit.coreTopics;
  const a = core.findIndex((t) => t.id === "ai-nn-foundations-activation");
  const b = core.findIndex((t) => t.id === "ai-nn-foundations-backprop");
  [core[a], core[b]] = [core[b], core[a]];
  const second = pickRecallBundle(c2, { today: "2026-07-16", spacing: TIGHT, maxBundle: 1 });

  assert.equal(first[0].overdueDays, second[0].overdueDays, "the tie is real");
  assert.equal(first[0].topicId, second[0].topicId, "same pick regardless of file order");
  assert.equal(first[0].topicId, "ai-nn-foundations-activation", "lexically smaller id wins");
});

test("pickRecallBundle bundles a clique, never a star", () => {
  // head is bridged to two topics in different units; those two are unrelated to
  // each other. Bundling all three would ask for one question spanning topics
  // with no shared unit, edge or bridge — which cannot be written.
  const c = dueSet([
    { id: "ai-nn-foundations-activation", date: "2026-06-01" }, // head, most overdue
    { id: "ai-sequence-models-rnn", date: "2026-06-05" },
    { id: "ai-attn-mechanism", date: "2026-06-06" },
  ]);
  unitById(c, "ai-nn-foundations")!.unit.bridgeTopics = ["ai-sequence-models-rnn", "ai-attn-mechanism"];

  const bundle = pickRecallBundle(c, { today: "2026-07-16", spacing: TIGHT });
  assert.equal(bundle[0].topicId, "ai-nn-foundations-activation");
  assert.equal(bundle.length, 2, "the third is related to the head but not to the sibling");
  for (const r of bundle) {
    for (const other of bundle) {
      if (r.topicId !== other.topicId) {
        assert.ok(r.bundleWith.includes(other.topicId), `${r.topicId} must link ${other.topicId}`);
      }
    }
  }
});

test("pickRecallBundle drops bundleWith links to siblings it cut", () => {
  // Three same-unit topics all due and all mutually related; maxBundle keeps two.
  // The cut one must not survive in bundleWith — bundleGroups walks that list and
  // would print a topic the packet never listed.
  const c = dueSet([
    { id: "ai-nn-foundations-activation", date: "2026-06-01" },
    { id: "ai-nn-foundations-backprop", date: "2026-06-02" },
    { id: "ai-nn-foundations-loss", date: "2026-06-03" },
  ]);
  const bundle = pickRecallBundle(c, { today: "2026-07-16", spacing: TIGHT, maxBundle: 2 });
  assert.equal(bundle.length, 2);
  const picked = new Set(bundle.map((r) => r.topicId));
  for (const r of bundle) {
    for (const id of r.bundleWith) {
      assert.ok(picked.has(id), `${r.topicId} links ${id}, which was cut from the bundle`);
    }
  }
});

test("pickRecallBundle is unsampled — it offers on days the seeded draw would skip", () => {
  // Barely-overdue topics draw a low offer probability, so the sampled draw is
  // empty on some days. The button's due count is unsampled, so the pick must be
  // too — otherwise a click 409s with "nothing is due".
  const c = dueSet([{ id: "ai-nn-foundations-activation", date: "2026-06-01" }]);
  let skipped: string | null = null;
  for (let d = 3; d <= 14; d++) {
    // Days just past the floor, where offerProbability is low enough to skip.
    const today = `2026-06-${String(d).padStart(2, "0")}`;
    const sampled = recallCandidates(c, { today, spacing: TIGHT });
    const unsampled = recallCandidates(c, { today, spacing: TIGHT, probabilistic: false });
    if (unsampled.length && !sampled.length) {
      skipped = today;
      break;
    }
  }
  assert.ok(skipped, "found a day the seeded draw skips a due topic");
  assert.equal(
    pickRecallBundle(c, { today: skipped, spacing: TIGHT }).length,
    1,
    "the one-click check still offers it"
  );
});

test("pickRecallBundle considers every due topic, not just the default top three", () => {
  // The head's only related sibling is the 4th most overdue. A capped candidate
  // list would cut it before bundling ever sees it, silently shrinking the bundle.
  const c = dueSet([
    { id: "ai-nn-foundations-activation", date: "2026-06-01" }, // head
    { id: "ai-sequence-models-rnn", date: "2026-06-02" },
    { id: "ai-attn-mechanism", date: "2026-06-03" },
    { id: "ai-nn-foundations-backprop", date: "2026-06-04" }, // same unit as head, least overdue
  ]);
  const bundle = pickRecallBundle(c, { today: "2026-07-16", spacing: TIGHT });
  assert.deepEqual(
    bundle.map((r) => r.topicId),
    ["ai-nn-foundations-activation", "ai-nn-foundations-backprop"],
    "the 4th-most-overdue sibling is still reachable"
  );
});

test("countRecallDue matches the unsampled draw without paying for bundling", () => {
  const c = dueSet([
    { id: "ai-nn-foundations-activation", date: "2026-06-01" },
    { id: "ai-nn-foundations-backprop", date: "2026-06-02" },
    { id: "ai-attn-mechanism", date: "2026-06-03" },
  ]);
  assert.equal(countRecallDue(c, { today: "2026-07-16", spacing: TIGHT }), 3);
  assert.equal(countRecallDue(c, { today: "2026-06-02", spacing: TIGHT }), 0, "nothing due yet");

  // The invariant the button rides on, checked on a day the seeded draw WOULD
  // skip something: a sampled count could show 0 (button disabled while topics
  // are overdue) or a number the server then refuses to honor.
  const single = dueSet([{ id: "ai-nn-foundations-activation", date: "2026-06-01" }]);
  let skipped: string | null = null;
  for (let d = 3; d <= 14; d++) {
    const today = `2026-06-${String(d).padStart(2, "0")}`;
    if (
      !recallCandidates(single, { today, spacing: TIGHT }).length &&
      recallCandidates(single, { today, spacing: TIGHT, probabilistic: false }).length
    ) {
      skipped = today;
      break;
    }
  }
  assert.ok(skipped, "found a day the seeded draw skips a due topic");
  assert.equal(countRecallDue(single, { today: skipped, spacing: TIGHT }), 1, "counts unsampled");
  assert.equal(
    pickRecallBundle(single, { today: skipped, spacing: TIGHT }).length,
    1,
    "a positive count always means a pick exists — otherwise the button 409s"
  );
});

test("applyRecallCheck honors an explicit state and the configured spacing", () => {
  const paths = scratchCopy();
  // A clean grade with an explicit state — the one shape where check and apply
  // could drift, since the state write is separate from the grade.
  const res = applyRecallCheck(paths, {
    date: "2026-08-01",
    grades: [{ topicId: bpId, result: "clean", state: "shaky" }],
    spacing: { ...DEFAULT_SPACING, baseDays: 7 },
  });
  const bp = aiTopics(paths)[1];
  assert.equal(bp.state, "shaky", "an explicit state is written even on a clean grade");
  assert.equal(bp.recall!.streak, 2);
  // streak 2 on a 7-day base: 7 · 2.5² = 43.75 → 44. The default curve would say
  // 88, which is not the interval the selector will honor.
  assert.equal(res.graded[0].nextInDays, 44);
});

test("the packet's recall line never contradicts itself", () => {
  const paths = scratchCopy();
  const packetFor = (today: string) =>
    buildSessionPacket(paths, {
      laneId: "ai",
      size: "tight",
      model: "opus",
      historyN: 1,
      today,
      spacing: TIGHT,
    });
  // The packet mentions a topic on several lines (recommendation, lane slice,
  // recall). Scope to the recall section, or we assert against the wrong one.
  const recallLine = (packet: string, name: string) => {
    const start = packet.indexOf("## Recall warm-up candidates");
    assert.ok(start !== -1, "packet has a recall section");
    const section = packet.slice(start, packet.indexOf("\n## ", start + 1));
    return section.split("\n").find((l) => l.startsWith(`- ${name}`)) ?? "";
  };

  // Never quizzed: one date, and no claim about a recall that didn't happen.
  const fresh = recallLine(packetFor("2026-07-16"), "Activation");
  assert.match(fresh, /last touched 2026-06-01/);
  assert.match(fresh, /not yet recalled since it was learned/);
  assert.ok(!fresh.includes("last recalled"), fresh);

  // Graded rusty: the level holds at 1, and the line must say the last recall
  // was rusty rather than implying a clean run — and the dates now diverge, so
  // it must say taught-vs-recalled rather than "touched".
  applyRecallCheck(paths, { date: "2026-08-01", grades: [{ topicId: bpId, result: "rusty" }] });
  const rusty = recallLine(packetFor("2026-08-20"), "Backpropagation");
  assert.match(rusty, /last taught 2026-07-10 · last recalled 2026-08-01/);
  assert.match(rusty, /recall level 1, last recall rusty/);
  assert.ok(
    !rusty.includes("not yet recalled since it was learned"),
    `contradicts its own recall date: ${rusty}`
  );

  // A miss is what reads as "didn't stick".
  applyRecallCheck(paths, { date: "2026-08-21", grades: [{ topicId: bpId, result: "miss", state: "comfortable" }] });
  const missed = recallLine(packetFor("2026-09-30"), "Backpropagation");
  assert.match(missed, /last recall didn't stick \(4 attempts\)/);

  // A clean recall climbs back and says so.
  applyRecallCheck(paths, { date: "2026-10-01", grades: [{ topicId: bpId, result: "clean" }] });
  const clean = recallLine(packetFor("2026-11-30"), "Backpropagation");
  assert.match(clean, /recall level 1, last recall clean/);
});

test("history parses and numbers correctly", () => {
  const { entries } = parseHistory(readFileSync(FIXTURE.history, "utf8"));
  assert.deepEqual(entries.map((e) => e.number), [3, 2, 1]);
  assert.equal(nextLessonNumber(FIXTURE.history), 4);
});

test("condenseEntry keeps header + Lane/Unit/Topic + Performance sketch, drops the rest", () => {
  const { entries } = parseHistory(readFileSync(FIXTURE.history, "utf8"));
  const lesson3 = entries.find((e) => e.number === 3)!;
  const condensed = condenseEntry(lesson3);

  assert.ok(condensed.includes("## Lesson 3 — 2026-07-10"), "header kept");
  assert.ok(condensed.includes("**Lane / Unit / Topic:**"), "Lane/Unit/Topic kept");
  assert.ok(condensed.includes("**Performance sketch:**"), "Performance sketch kept");
  assert.ok(condensed.includes("Strong, as expected for review"), "performance sketch text kept");

  for (const dropped of ["**What happened:**", "**Sources used:**", "**Feedback captured:**", "**Asked about:**"]) {
    assert.ok(!condensed.includes(dropped), `should have dropped: ${dropped}`);
  }
  assert.ok(!condensed.includes("Default lane mix (no override)"), "What happened body text dropped");

  // Falls back to the full body rather than crashing on an unparseable entry.
  const weird = { number: 99, date: "2026-01-01", body: "not a real entry at all" };
  assert.equal(condenseEntry(weird), weird.body);
});

test("confirmed-pattern gate: proposals are surfaced, never written", () => {
  const paths = scratchCopy();
  const res = applyProfilePatch(paths.profile, {
    proposedConfirmedPatterns: ["NEVER-WRITE-ME"],
    workingNotes: { add: ["a harmless test hunch"] },
  });
  const text = readFileSync(paths.profile, "utf8");
  assert.ok(!text.includes("NEVER-WRITE-ME"));
  assert.ok(text.includes("a harmless test hunch"));
  assert.deepEqual(res.proposedConfirmedPatterns, ["NEVER-WRITE-ME"]);
});

const goodPatch: SessionPatch = {
  lesson: {
    date: "2026-07-01",
    laneId: "ai",
    unitId: "ai-nn-foundations",
    topicIds: ["ai-nn-foundations-loss"],
    whatHappened: "Taught loss functions & optimization (test fixture).",
    performanceSketch: "Solid (test fixture).",
    sourcesUsed: "None.",
    feedbackCaptured: "skipped",
    askedAbout: "nothing new",
    title: "A test lesson",
    keyPoints: ["First conclusion.", "Second conclusion.", "Third conclusion."],
    sources: [],
  },
  curriculum: {
    topicUpdates: [{ id: "ai-nn-foundations-loss", state: "comfortable", notes: "Test note." }],
    unitUpdates: [{ id: "ai-nn-foundations", currentTopic: "ai-nn-foundations-embeddings" }],
    laneUpdates: [
      { id: "ai", nextUp: { topicId: "ai-nn-foundations-embeddings", plan: "One-hot → dense (test)." } },
    ],
  },
  profile: { workingNotes: { add: ["test: end-to-end patch worked"] } },
};

test("checkPatch rejects unknown ids and bad states", () => {
  const paths = scratchCopy();
  const bad = structuredClone(goodPatch);
  bad.curriculum!.topicUpdates![0].id = "no-such-topic";
  assert.ok(checkPatch(paths, bad).some((e) => e.includes("no-such-topic")));

  const bad2 = structuredClone(goodPatch);
  // @ts-expect-error deliberate bad state
  bad2.curriculum!.topicUpdates![0].state = "mastered";
  assert.ok(checkPatch(paths, bad2).length > 0);
});

test("checkPatch validates the profile arm; checkProfilePatch agrees on both sides", () => {
  const paths = scratchCopy();

  const badNeedle = structuredClone(goodPatch);
  badNeedle.profile = { workingNotes: { removeContaining: ["NO-SUCH-NEEDLE-DEFINITELY-NOT-PRESENT"] } };
  const errors = checkPatch(paths, badNeedle);
  assert.ok(
    errors.some((e) => e.startsWith("profile:") && e.includes("no bullet containing")),
    errors.join("; ")
  );
  // checkPatch validates without writing.
  assert.equal(readFileSync(paths.profile, "utf8"), readFileSync(FIXTURE.profile, "utf8"));

  // A needle that DOES match a real bullet passes the pure checker.
  const goodNeedle: ProfilePatch = {
    workingNotes: { removeContaining: ["The learner is a CS education researcher and educator"] },
  };
  assert.deepEqual(checkProfilePatch(paths.profile, goodNeedle), []);
});

test("a removal needle matches across a bullet's line wrap and quote styles", () => {
  const paths = scratchCopy();
  // On disk: "…grounded in\n  examples from education…" — the needle crosses the wrap.
  // Lessons 29 and 32 were rejected on exactly this, two and three times over.
  const across: ProfilePatch = { workingNotes: { removeContaining: ["STS lessons click when grounded in examples from education"] } };
  assert.deepEqual(checkProfilePatch(paths.profile, across), []);
  applyProfilePatch(paths.profile, across);
  const after = readFileSync(paths.profile, "utf8");
  assert.ok(!after.includes("CS education researcher"), "the whole wrapped bullet goes");
  assert.ok(!after.includes("examples from education already familiar"), "including its continuation line");
  assert.ok(after.includes("The learner reads for argument"), "its neighbours stay");

  // Curly quotes in the needle match straight ones on disk, and the reverse.
  const curly: ProfilePatch = { workingNotes: { removeContaining: ["one step past what’s been said"] } };
  assert.deepEqual(checkProfilePatch(paths.profile, curly), []);
});

test("a needle that misses lists the section's bullets; an empty one is refused", () => {
  const paths = scratchCopy();
  const [miss] = checkProfilePatch(paths.profile, { workingNotes: { removeContaining: ["no such phrase"] } });
  assert.match(miss, /no bullet containing 'no such phrase'/);
  assert.match(miss, /Its bullets begin: "The learner is a CS education researcher/);
  assert.match(miss, /"Preference guess: check-questions/);
  const [empty] = checkProfilePatch(paths.profile, { workingNotes: { removeContaining: ["  "] } });
  assert.match(empty, /empty removeContaining/);
});

const THEMED_NOTES = [
  "**What makes teaching work**",
  "- Build on the learner's earlier arguments.",
  "- When they get stuck, the cause is usually a missing fact; supply it rather than",
  "  test it.",
  "",
  "**Lanes**",
  "- STS: ground it in their academic life.",
  "",
  "**Tooling**",
  "",
];

/** The fixture profile with its Working notes replaced by a themed section. */
function themedProfile(): DataPaths {
  const paths = scratchCopy();
  const lines = readFileSync(paths.profile, "utf8").split("\n");
  const start = lines.findIndex((l) => l.startsWith("## Working notes"));
  const end = lines.findIndex((l, i) => i > start && l.startsWith("## "));
  lines.splice(start + 1, end - start - 1, ...THEMED_NOTES);
  writeFileSync(paths.profile, lines.join("\n"), "utf8");
  return paths;
}

test("a note added under a theme lands after that theme's last bullet", () => {
  const paths = themedProfile();
  applyProfilePatch(paths.profile, {
    workingNotes: {
      add: [
        { under: "What makes teaching work", text: "Give the precise term when they are right but vague." },
        { under: "lanes", text: "Art: say what each image argues." },
        { under: "**Tooling**", text: "Mermaid doesn't render; use prose." },
        "A note with no theme goes at the end.",
      ],
    },
  });
  const notes = readFileSync(paths.profile, "utf8").split("\n");
  const at = (needle: string) => notes.findIndex((l) => l.includes(needle));
  assert.ok(at("test it.") < at("Give the precise term") && at("Give the precise term") < at("**Lanes**"), "after the theme's wrapped last bullet, before the next theme");
  assert.equal(notes[at("Give the precise term") + 1], "", "the blank line before the next theme is kept");
  assert.ok(at("STS: ground it") < at("Art: say what") && at("Art: say what") < at("**Tooling**"), "theme names match without regard to case");
  assert.equal(at("Mermaid doesn't render"), at("**Tooling**") + 1, "an empty theme takes its first bullet straight after its line");
  assert.ok(at("A note with no theme") > at("Mermaid doesn't render") && at("A note with no theme") < at("## Update rules"));
});

test("an unknown theme rejects the patch and names the real ones; an empty note is refused", () => {
  const paths = themedProfile();
  const before = readFileSync(paths.profile, "utf8");
  const [miss] = checkProfilePatch(paths.profile, { workingNotes: { add: [{ under: "Pedagogy", text: "x" }] } });
  assert.match(miss, /no theme 'Pedagogy' in section '## Working notes'/);
  assert.match(miss, /Its themes: "What makes teaching work" \| "Lanes" \| "Tooling"/);
  const p = structuredClone(goodPatch);
  p.profile = { workingNotes: { add: [{ under: "Pedagogy", text: "x" }] } };
  assert.ok(checkPatch(paths, p).some((e) => e.startsWith("profile:") && e.includes("no theme")));
  assert.equal(readFileSync(paths.profile, "utf8"), before, "nothing written");

  const [empty] = checkProfilePatch(paths.profile, { workingNotes: { add: [{ under: "Lanes", text: "  " }] } });
  assert.match(empty, /empty bullet/);

  // A flat section (the starter profile) has no themes to file under, and says so.
  const flat = scratchCopy();
  const [none] = checkProfilePatch(flat.profile, { workingNotes: { add: [{ under: "Lanes", text: "x" }] } });
  assert.match(none, /has no themes — add the note as plain text/);
  assert.deepEqual(checkProfilePatch(flat.profile, { workingNotes: { add: ["plain still works"] } }), []);
});

test("a rejected patch (bad profile needle) leaves lesson-history.md and curriculum untouched — no partial apply", () => {
  const paths = scratchCopy();
  const historyBefore = readFileSync(paths.history, "utf8");
  const curriculumBefore = readFileSync(paths.curriculum, "utf8");

  const bad = structuredClone(goodPatch);
  bad.profile = { workingNotes: { removeContaining: ["NO-SUCH-NEEDLE-DEFINITELY-NOT-PRESENT"] } };

  assert.throws(() => applySessionPatch(paths, bad));
  assert.equal(readFileSync(paths.history, "utf8"), historyBefore, "history file must be unchanged");
  assert.equal(readFileSync(paths.curriculum, "utf8"), curriculumBefore, "curriculum file must be unchanged");
});

test("end-to-end: apply a session patch, curriculum + history + profile all update", () => {
  const paths = scratchCopy();
  const res = applySessionPatch(paths, goodPatch);
  assert.equal(res.lessonNumber, 4);

  const c = loadCurriculum(paths.curriculum);
  assert.deepEqual(validateCurriculum(c), []);
  const loss = c.lanes[0].units[0].coreTopics.find((t) => t.id === "ai-nn-foundations-loss")!;
  assert.equal(loss.state, "comfortable");
  assert.deepEqual(loss.lastTouched, { date: "2026-07-01", lesson: 4 });
  assert.equal(c.lanes[0].units[0].currentTopic, "ai-nn-foundations-embeddings");
  assert.equal(c.lanes[0].nextUp?.topicId, "ai-nn-foundations-embeddings");

  const hist = readFileSync(paths.history, "utf8");
  assert.ok(hist.includes("## Lesson 4 — 2026-07-01"));
  assert.deepEqual(parseHistory(hist).entries.map((e) => e.number), [4, 3, 2, 1]);

  assert.ok(readFileSync(paths.profile, "utf8").includes("end-to-end patch worked"));

  // The key points and sources land in lesson-digests.json under the new number.
  const digest = loadDigests(paths.lessonDigests).lessons["4"];
  assert.deepEqual(digest, { title: goodPatch.lesson.title, keyPoints: goodPatch.lesson.keyPoints, sources: [], origin: "commit" });
});

test("patcher: key points and sources are checked, and a bad patch writes nothing", () => {
  const paths = scratchCopy();
  const bad: SessionPatch = structuredClone(goodPatch);
  bad.lesson.keyPoints = ["Only one."];
  bad.lesson.sources = [{ title: " ", url: "not a link", checked: "yes" as unknown as boolean }];
  const errors = checkPatch(paths, bad);
  assert.ok(errors.includes("lesson.keyPoints must list 3–6 conclusions (got 1)"));
  assert.ok(errors.includes("lesson.sources[0] needs a title"));
  assert.ok(errors.includes("lesson.sources[0].url is not an http(s) link"));
  assert.ok(errors.includes("lesson.sources[0] needs checked: true or false"));
  assert.throws(() => applySessionPatch(paths, bad));
  assert.equal(existsSync(paths.lessonDigests), false);

  const missing = structuredClone(goodPatch) as unknown as { lesson: Record<string, unknown> };
  delete missing.lesson.keyPoints;
  delete missing.lesson.sources;
  const e2 = checkPatch(paths, missing as unknown as SessionPatch);
  assert.ok(e2.some((e) => e.startsWith("lesson.keyPoints is required")));
  assert.ok(e2.some((e) => e.startsWith("lesson.sources is required")));

  const long = structuredClone(goodPatch);
  long.lesson.keyPoints = ["a", "b", "x".repeat(301)];
  assert.ok(checkPatch(paths, long).includes("lesson.keyPoints[2] is over 300 characters: one conclusion per line"));
});

test("patcher: the title is required, one line, at most 80 characters, stored trimmed", () => {
  const paths = scratchCopy();
  const none = structuredClone(goodPatch) as unknown as { lesson: Record<string, unknown> };
  delete none.lesson.title;
  assert.ok(checkPatch(paths, none as unknown as SessionPatch).includes("lesson.title is required: the lesson's main subject in about 8 words"));

  const long = structuredClone(goodPatch);
  long.lesson.title = "x".repeat(81);
  assert.ok(checkPatch(paths, long).includes("lesson.title is over 80 characters: name the subject, not the lesson's arc"));

  const two = structuredClone(goodPatch);
  two.lesson.title = "Outer alignment\nand inner";
  assert.ok(checkPatch(paths, two).includes("lesson.title must be one line"));

  const spaced = structuredClone(goodPatch);
  spaced.lesson.title = "  Outer, inner and deceptive alignment ";
  const res = applySessionPatch(paths, spaced);
  assert.equal(loadDigests(paths.lessonDigests).lessons[String(res.lessonNumber)].title, "Outer, inner and deceptive alignment");
});

test("patcher: sources are stored trimmed, with empty optional fields dropped", () => {
  const paths = scratchCopy();
  const p = structuredClone(goodPatch);
  p.lesson.sources = [
    { title: " Hubinger et al., Risks from Learned Optimization (2019) ", url: "", usedFor: "deceptive alignment", checked: false },
    { title: "Moffatt v. Air Canada (2024)", url: "https://example.org/moffatt", checked: true },
  ];
  const res = applySessionPatch(paths, p);
  assert.deepEqual(loadDigests(paths.lessonDigests).lessons[String(res.lessonNumber)].sources, [
    { title: "Hubinger et al., Risks from Learned Optimization (2019)", usedFor: "deceptive alignment", checked: false },
    { title: "Moffatt v. Air Canada (2024)", url: "https://example.org/moffatt", checked: true },
  ]);
});

// --- completedAt ------------------------------------------------------------
// Machine-written from the lesson date whenever a unit's state crosses into (or
// back out of) a completed state. There is no patch field for it, so these are
// the only tests that pin the behaviour.

/** Apply a patch that drives `ai-nn-foundations` to `state`, on the given paths. */
function patchUnitState(paths: DataPaths, state: "core-complete" | "complete" | "in-progress", date: string) {
  const p = structuredClone(goodPatch);
  p.lesson.date = date;
  p.curriculum!.unitUpdates = [{ id: "ai-nn-foundations", state }];
  delete p.profile;
  applySessionPatch(paths, p);
  return loadCurriculum(paths.curriculum).lanes[0].units[0];
}

test("completedAt: stamped from the lesson date when a unit first completes", () => {
  const paths = scratchCopy();
  assert.equal(loadCurriculum(paths.curriculum).lanes[0].units[0].completedAt, null);
  assert.equal(patchUnitState(paths, "core-complete", "2026-07-01").completedAt, "2026-07-01");
});

test("completedAt: core-complete → complete keeps the FIRST completion date", () => {
  const paths = scratchCopy();
  patchUnitState(paths, "core-complete", "2026-07-01");
  const unit = patchUnitState(paths, "complete", "2026-08-09");
  assert.equal(unit.state, "complete");
  assert.equal(unit.completedAt, "2026-07-01", "a later state bump must not restamp");
});

test("completedAt: reopening a unit clears it, and re-completing re-stamps", () => {
  const paths = scratchCopy();
  patchUnitState(paths, "core-complete", "2026-07-01");
  assert.equal(patchUnitState(paths, "in-progress", "2026-07-05").completedAt, null);
  assert.equal(patchUnitState(paths, "core-complete", "2026-07-09").completedAt, "2026-07-09");
});

test("completedAt: a unitUpdate that doesn't touch state leaves the date alone", () => {
  const paths = scratchCopy();
  patchUnitState(paths, "core-complete", "2026-07-01");
  const p = structuredClone(goodPatch);
  p.lesson.date = "2026-07-11";
  p.curriculum!.unitUpdates = [{ id: "ai-nn-foundations", notes: "just a note" }];
  delete p.profile;
  applySessionPatch(paths, p);
  const unit = loadCurriculum(paths.curriculum).lanes[0].units[0];
  assert.equal(unit.completedAt, "2026-07-01");
  assert.equal(unit.notes, "just a note");
});

test("completedAt survives the YAML round-trip and passes validation", () => {
  const paths = scratchCopy();
  patchUnitState(paths, "core-complete", "2026-07-01");
  const c = loadCurriculum(paths.curriculum);
  assert.deepEqual(validateCurriculum(c), []);
  assert.ok(readFileSync(paths.curriculum, "utf8").includes("completedAt: 2026-07-01"));

  // A malformed date is a validation error, not a silent pass.
  c.lanes[0].units[0].completedAt = "07/01/2026";
  assert.ok(validateCurriculum(c).some((e) => e.includes("completedAt")));
});

test("project arm: checkPatch validates laneId and content", () => {
  const paths = scratchCopy();

  const ok = structuredClone(goodPatch);
  ok.project = { laneId: "ai", content: "# App\n\nSome design." };
  assert.deepEqual(checkPatch(paths, ok), [], "a well-formed project arm passes");

  const badLane = structuredClone(goodPatch);
  badLane.project = { laneId: "no-such-lane", content: "x" };
  assert.ok(checkPatch(paths, badLane).some((e) => e.includes("no-such-lane")));

  const mismatch = structuredClone(goodPatch);
  mismatch.project = { laneId: "sts", content: "x" }; // lesson.laneId is "ai"
  assert.ok(checkPatch(paths, mismatch).some((e) => e.includes("must match lesson.laneId")));

  const empty = structuredClone(goodPatch);
  empty.project = { laneId: "ai", content: "   " };
  assert.ok(checkPatch(paths, empty).some((e) => e.includes("non-empty")));
});

test("project arm: applied whole-file, then injected verbatim into the packet", () => {
  const paths = scratchCopy();
  // No project file yet → packet has no Project section.
  assert.ok(
    !buildSessionPacket(paths, {
      laneId: "ai",
      size: "tight",
      model: "opus",
      historyN: 1,
      spacing: DEFAULT_SPACING,
      today: "2026-07-01",
    }).includes("## Project"),
    "absent project file → no section"
  );

  const doc = "# MyApp\n\n## Problem\n- helps students\n\n## Model\nUse an LLM.";
  const patch = structuredClone(goodPatch);
  patch.project = { laneId: "ai", content: doc };
  applySessionPatch(paths, patch);

  assert.ok(existsSync(join(paths.projectsDir, "ai.md")), "project file written");
  assert.equal(readFileSync(join(paths.projectsDir, "ai.md"), "utf8"), doc, "written whole-file");

  const packet = buildSessionPacket(paths, {
    laneId: "ai",
    size: "tight",
    model: "opus",
    historyN: 1,
    spacing: DEFAULT_SPACING,
    today: "2026-07-01",
  });
  assert.ok(packet.includes("## Project (design artifact"), "packet has the Project section");
  // Verbatim: multi-line markdown structure is preserved (not whitespace-collapsed).
  assert.ok(packet.includes("## Problem\n- helps students"), "project prose injected verbatim");
});

test("session packet builds and contains the essentials", () => {
  const packet = buildSessionPacket(FIXTURE, {
    laneId: "ai",
    size: "standard",
    model: "opus",
    historyN: 2,
    spacing: DEFAULT_SPACING,
    today: "2026-07-16",
  });
  for (const needle of [
    "Session Packet",
    "Loss Functions and Optimization",
    "queued at the last wrap-up",
    "How I learn best",
    "## Lesson 3",
    "Other lanes",
  ]) {
    assert.ok(packet.includes(needle), `packet missing: ${needle}`);
  }
  // Only 2 history entries requested — Lesson 1 must be absent.
  assert.ok(!packet.includes("## Lesson 1"));
});

test("session packet ships the newest history entry in full but condenses older ones", () => {
  const packet = buildSessionPacket(FIXTURE, {
    laneId: "ai",
    size: "standard",
    model: "opus",
    historyN: 2,
    spacing: DEFAULT_SPACING,
    today: "2026-07-16",
  });
  // Newest entry (Lesson 3) is in full — its "What happened" body text is present.
  assert.ok(packet.includes("Default lane mix (no override)"), "newest entry's What happened should be in full");
  // Older included entry (Lesson 2) is condensed — header survives, its
  // "What happened" body text does not.
  assert.ok(packet.includes("## Lesson 2 — 2026-06-15"), "older entry's header should survive condensing");
  assert.ok(
    !packet.includes("Quick tangent into gradient descent intuition"),
    "older entry's What happened should be dropped"
  );
});

test("curated topic assets: normalized, validated, and rendered into the packet", () => {
  // Never edit the real data files — stage the asset on a scratch copy.
  const paths = scratchCopy();
  const c = loadCurriculum(paths.curriculum);
  const unit = c.lanes[0].units[0];
  const t = unit.coreTopics[0];
  assert.deepEqual(t.assets, [], "assets normalized to [] on load");

  t.assets = [
    {
      kind: "image",
      url: "https://upload.wikimedia.org/impression-sunrise.jpg",
      title: "Impression, Sunrise",
      note: "the painting the movement is named after",
    },
    { kind: "link", url: "https://www.gutenberg.org/ebooks/123", title: "Primary text" },
  ];
  assert.deepEqual(validateCurriculum(c), [], "curated assets pass validation");

  const rendered = renderUnitFull(unit);
  assert.ok(rendered.includes("asset [image]: Impression, Sunrise — <https://upload.wikimedia.org/impression-sunrise.jpg> (the painting the movement is named after)"));
  assert.ok(rendered.includes("asset [link]: Primary text — <https://www.gutenberg.org/ebooks/123>"));

  // Round-trips through save/load and shows up in the packet.
  saveCurriculum(paths.curriculum, c);
  const packet = buildSessionPacket(paths, {
    laneId: c.lanes[0].id,
    size: "standard",
    model: "opus",
    historyN: 1,
    spacing: DEFAULT_SPACING,
    today: "2026-07-01",
  });
  assert.ok(packet.includes("asset [image]: Impression, Sunrise"));
});

test("lane-doc export covers every unit and topic and strips the Lane suffix", () => {
  const c = loadCurriculum(FIXTURE.curriculum);
  const sts = c.lanes.find((l) => l.id === "sts")!;

  // "Lane" suffix stripped for the shareable title.
  assert.equal(buildLaneDoc(sts).title, "Science and Technology Studies (STS)");

  const md = renderLaneMarkdown(sts);
  for (const u of sts.units) {
    assert.ok(md.includes(`## ${u.name}`), `unit heading missing: ${u.name}`);
    for (const t of [...u.coreTopics, ...u.optionalTopics]) {
      assert.ok(md.includes(`**${t.name}**`), `topic missing: ${t.name}`);
    }
    if (u.notes) assert.ok(md.includes(u.notes.replace(/\s+/g, " ").trim()), "unit note not verbatim");
  }
  // No internal topic ids leak (e.g. sts-phil-kuhn).
  assert.ok(!/\bsts-[a-z]+-[a-z]/.test(md), "internal ids leaked into markdown");
});

test("lane-doc drops progress and renders notes, links, and emphasis", () => {
  // A synthetic lane so these detail assertions don't depend on frozen-fixture
  // content: it carries state/lastTouched/prereqs (all must be dropped), an
  // authored note with *italic*/**bold**, and a curated link.
  const lane: Lane = {
    id: "demo",
    name: "Demo Lane",
    weight: 10,
    currentUnit: "u1",
    direction: "A *pointed* direction blurb.",
    nextUp: { topicId: "t1", plan: "SECRET-PLAN" },
    units: [
      {
        id: "u1",
        name: "First Unit",
        state: "in-progress",
        currentTopic: "t1",
        prerequisites: [],
        bridgeTopics: [],
        notes: "Unit note kept **verbatim**.",
        coreTopics: [
          {
            id: "t1",
            name: "Core Topic",
            state: "comfortable",
            lastTouched: { date: "2026-07-04", lesson: 4 },
            prerequisites: ["t0"],
            buildsToward: ["t2"],
            notes: "Reads *Laboratory Life* & <b>all</b> the classics.",
            assets: [
              { kind: "link", url: "https://example.org/x", title: "Ref X", note: "handy *scaffold*" },
            ],
          },
        ],
        optionalTopics: [],
      },
    ],
  };

  const md = renderLaneMarkdown(lane);
  const html = renderLaneHtml(lane);

  // Human content survives, verbatim.
  assert.ok(md.includes("# Demo"), "Lane suffix not stripped");
  assert.ok(md.includes("Reads *Laboratory Life* & <b>all</b> the classics."), "note not verbatim in md");
  assert.ok(md.includes("[Ref X](https://example.org/x) — handy *scaffold*"), "link missing in md");

  // Progress/bookkeeping is gone.
  for (const needle of ["SECRET-PLAN", "in-progress", "comfortable", "lastTouched", "2026-07-04", "buildsToward", "t0"]) {
    assert.ok(!md.includes(needle), `progress field leaked into markdown: ${needle}`);
  }

  // HTML renders inline emphasis and escapes literal markup.
  assert.ok(html.includes("<em>Laboratory Life</em>"), "italic not rendered in html");
  assert.ok(html.includes("<strong>verbatim</strong>"), "bold not rendered in html");
  assert.ok(html.includes("&lt;b&gt;all&lt;/b&gt;"), "literal markup not escaped in html");
});

test("lane-doc --clean drops all authored prose but keeps structure and links", () => {
  const c = loadCurriculum(FIXTURE.curriculum);
  const sts = c.lanes.find((l) => l.id === "sts")!;
  const md = renderLaneMarkdown(sts, { notes: false });

  // Structure and links survive.
  for (const u of sts.units) {
    assert.ok(md.includes(`## ${u.name}`), `unit heading missing: ${u.name}`);
    for (const t of [...u.coreTopics, ...u.optionalTopics]) {
      assert.ok(md.includes(`**${t.name}**`), `topic missing: ${t.name}`);
      for (const a of t.assets ?? []) {
        assert.ok(md.includes(`(${a.url})`), `link url dropped: ${a.url}`);
      }
    }
  }

  // No authored prose: direction gone, and every unit/topic/link note gone.
  assert.ok(!md.includes(sts.direction.slice(0, 30)), "direction leaked into clean output");
  for (const u of sts.units) {
    if (u.notes) assert.ok(!md.includes(u.notes.slice(0, 30)), "unit note leaked into clean output");
    for (const t of [...u.coreTopics, ...u.optionalTopics]) {
      if (t.notes) assert.ok(!md.includes(t.notes.slice(0, 30)), `topic note leaked: ${t.name}`);
      for (const a of t.assets ?? []) {
        if (a.note) assert.ok(!md.includes(a.note.slice(0, 30)), "link note leaked into clean output");
      }
    }
  }
});

test("validator flags malformed topic assets", () => {
  const c = loadCurriculum(FIXTURE.curriculum);
  const t = c.lanes[0].units[0].coreTopics[0];
  t.assets = [{ kind: "video" as never, url: "", title: "" }];
  const errs = validateCurriculum(c);
  assert.ok(errs.some((e) => e.includes("asset kind 'video'")), errs.join("; "));
  assert.ok(errs.some((e) => e.includes("missing a url")), errs.join("; "));
  assert.ok(errs.some((e) => e.includes("missing a title")), errs.join("; "));
});

// --- Applied: partial recall credit for using an earlier topic in a lesson ----

test("applied restarts the recall clock but keeps the level and lastTouched", () => {
  const paths = scratchCopy();
  const patch = structuredClone(goodPatch);
  patch.curriculum!.topicUpdates!.push({ id: bpId, applied: true });
  assert.deepEqual(checkPatch(paths, patch), []);
  const res = applySessionPatch(paths, patch);
  assert.ok(
    res.summary.some((l) => l.startsWith(`topic ${bpId}: applied (recall clock restarted at level 1`)),
    res.summary.join("\n")
  );
  assert.ok(!res.summary.some((l) => l.startsWith(`topic ${bpId}:`) && l.includes("touched")));

  const bp = aiTopics(paths)[1];
  assert.equal(bp.lastTouched!.date, "2026-07-10", "applied defaults touched to false");
  assert.deepEqual(bp.recall, {
    streak: 1,
    reviews: 2,
    last: { date: "2026-07-10", result: "clean" },
    applied: "2026-07-01",
  });
  assert.equal(lastExercised(bp), "2026-07-10", "an older applied date never moves the clock back");

  // A later applied mark does move it, and the packet says where the date came from.
  const later = structuredClone(goodPatch);
  later.lesson.date = "2026-08-01";
  later.curriculum!.topicUpdates!.push({ id: bpId, applied: true });
  applySessionPatch(paths, later);
  const bp2 = aiTopics(paths)[1];
  assert.equal(lastExercised(bp2), "2026-08-01");
  assert.equal(bp2.recall!.streak, 1);
  assert.equal(bp2.recall!.reviews, 2);

  const packet = buildSessionPacket(paths, {
    laneId: "ai", size: "tight", model: "opus", historyN: 1, today: "2026-10-01", spacing: TIGHT,
  });
  const start = packet.indexOf("## Recall warm-up candidates");
  const line = packet.slice(start).split("\n").find((l) => l.startsWith("- Backpropagation")) ?? "";
  assert.match(line, /last taught 2026-07-10 · last used in a lesson 2026-08-01/);
});

test("applied with an explicit touched still stamps lastTouched", () => {
  const paths = scratchCopy();
  const patch = structuredClone(goodPatch);
  patch.curriculum!.topicUpdates!.push({ id: bpId, applied: true, touched: true });
  applySessionPatch(paths, patch);
  assert.equal(aiTopics(paths)[1].lastTouched!.date, "2026-07-01");
});

test("checkPatch refuses applied where it isn't partial credit for an earlier topic", () => {
  const paths = scratchCopy();
  const withUpdate = (u: NonNullable<NonNullable<SessionPatch["curriculum"]>["topicUpdates"]>[number]) => {
    const p = structuredClone(goodPatch);
    p.curriculum!.topicUpdates!.push(u);
    return checkPatch(paths, p);
  };
  assert.ok(withUpdate({ id: bpId, applied: true, recall: "clean" }).some((e) => e.includes("applied and recall")));
  assert.ok(withUpdate({ id: bpId, applied: true, state: "shaky" }).some((e) => e.includes("applied with state")));
  // The loss topic is the one this lesson teaches — not yet comfortable before it.
  const loss = structuredClone(goodPatch);
  loss.curriculum!.topicUpdates![0].applied = true;
  assert.ok(checkPatch(paths, loss).some((e) => e.includes("only for a comfortable earlier topic")));
  // @ts-expect-error deliberate bad value
  assert.ok(withUpdate({ id: bpId, applied: "yes" }).some((e) => e.includes("applied must be true or false")));
});

test("validator flags a malformed applied date", () => {
  const c = loadCurriculum(FIXTURE.curriculum);
  c.lanes[0].units[0].coreTopics[1].recall!.applied = "yesterday";
  assert.ok(validateCurriculum(c).some((e) => e.includes("recall.applied")));
});
