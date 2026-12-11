// Shared types for the learning-tutor deterministic core.
// These mirror the document contract in .claude/skills/references/document-formats.md.

export type TopicState = "not-started" | "touched" | "comfortable" | "shaky";
export type UnitState = "not-started" | "in-progress" | "core-complete" | "complete";

export const TOPIC_STATES: TopicState[] = ["not-started", "touched", "comfortable", "shaky"];
export const UNIT_STATES: UnitState[] = ["not-started", "in-progress", "core-complete", "complete"];

export interface LastTouched {
  date: string; // YYYY-MM-DD
  lesson: number;
}

export type TopicAssetKind = "image" | "text" | "link";
export const TOPIC_ASSET_KINDS: TopicAssetKind[] = ["image", "text", "link"];

/**
 * A curated material for future lessons on this topic. `image` URLs must be
 * public-domain sources (the app embeds and caches them); `text`/`link` are
 * navigational and may point anywhere. Curated by course-setup editing the
 * YAML directly — there is no patch surface for assets.
 */
export interface TopicAsset {
  kind: TopicAssetKind;
  url: string;
  title: string;
  note?: string;
}

/** How a spaced-recall warm-up went. Graded fairly — this literally sets how
 *  long until the topic is asked about again. */
export type RecallResult = "clean" | "rusty" | "miss";
export const RECALL_RESULTS: RecallResult[] = ["clean", "rusty", "miss"];

/**
 * Per-topic recall history — the memory the flat "stale for 14 days" rule never had.
 * `streak` drives the interval (see core/spacing.ts); `reviews` is for stats.
 * Absent on topics never quizzed; read it via `getRecall()`, never directly.
 */
export interface RecallHistory {
  /** The recall level: +1 per clean recall, unchanged by rusty, reset to 0 by a
   *  miss. Named `streak` for history; it is no longer strictly consecutive. */
  streak: number;
  reviews: number; // total recall attempts
  last?: { date: string; result: RecallResult };
  /** YYYY-MM-DD the learner last used this topic, unaided, inside a later lesson
   *  without it being re-taught (`TopicUpdate.applied`). Restarts the recall clock
   *  but is not a recall: it changes neither `streak` nor `reviews`. */
  applied?: string;
}

export interface Topic {
  id: string;
  name: string;
  state: TopicState;
  lastTouched: LastTouched | null;
  prerequisites: string[]; // topic ids, same unit only
  buildsToward: string[]; // topic ids, same unit only
  notes: string;
  assets?: TopicAsset[]; // normalized to [] on load
  recall?: RecallHistory; // omitted until the topic's first recall warm-up
}

export interface Unit {
  id: string;
  name: string;
  state: UnitState;
  currentTopic: string | null;
  prerequisites: string[]; // unit ids
  bridgeTopics: string[]; // topic ids in OTHER units (suggestions, not dependencies)
  notes: string;
  coreTopics: Topic[];
  optionalTopics: Topic[];
  /**
   * YYYY-MM-DD the unit FIRST reached core-complete/complete. Machine-written by
   * the patcher from the lesson date — like a topic's `lastTouched`, there is no
   * patch surface for it, so the model can never set it. Cleared if the unit is
   * ever reopened, so it re-stamps on the next completion. Normalized to null on
   * load.
   */
  completedAt?: string | null;
}

export interface NextUp {
  // Exactly one target. `topicId` queues a concrete topic; `unitId` queues a
  // new unit whose topics aren't created yet (topic setup is course-setup's
  // job) — so a wrap-up at a unit boundary needn't anchor to a stale topic.
  topicId?: string;
  unitId?: string;
  plan: string; // one-line plan carried over from the previous wrap-up
}

export interface Lane {
  id: string;
  name: string;
  weight: number; // rough % of the learner's attention
  currentUnit: string | null;
  direction: string;
  nextUp: NextUp | null;
  units: Unit[];
  /**
   * YYYY-MM-DD the course ended. Machine-written when the closing capstone
   * commits; course-setup may also set it by hand. Optional and NOT normalized on
   * load, so lanes that never ended don't grow a `finishedAt: null` line. Read it
   * through `laneFinishedAt()` (core/lane-status.ts), never directly: a reopened
   * lane keeps its old date here, and only that function knows it no longer counts.
   */
  finishedAt?: string | null;
}

export interface Curriculum {
  lanes: Lane[];
}

// ---------------------------------------------------------------------------
// Session patch — the structured diff the tutor emits at wrap-up.
// ---------------------------------------------------------------------------

export interface LessonRecord {
  date: string; // YYYY-MM-DD
  laneId: string;
  unitId: string;
  topicIds: string[]; // curriculum topic ids this lesson touched
  topicsFreeform?: string; // optional label when the lesson strayed off-graph
  whatHappened: string;
  performanceSketch: string;
  sourcesUsed: string;
  feedbackCaptured: string;
  askedAbout: string;
  /** The lesson's name in the list of lessons: its main subject, about 8 words. */
  title: string;
  /** 3–6 conclusions the lesson reached, each stated as the claim itself. */
  keyPoints: string[];
  /** Every work the lesson drew on; [] when none were named. */
  sources: LessonSource[];
}

export interface LessonSource {
  /** As a citation would name it: author, title, year when known. */
  title: string;
  /** Only when the lesson actually gave this link. */
  url?: string;
  /** A few words on what it supported in this lesson. */
  usedFor?: string;
  /** True only when this lesson looked the source up; false when named from memory. */
  checked: boolean;
}

export interface TopicUpdate {
  id: string;
  state?: TopicState;
  notes?: string;
  touched?: boolean; // default true → lastTouched set from the lesson date/number
  /** Set on topics that got a recall warm-up this lesson. Drives the streak, and
   *  hence the next interval; `miss` also demotes to `shaky` unless `state` says
   *  otherwise. Omit on topics that were taught rather than recalled. */
  recall?: RecallResult;
  /** The lesson leaned on this earlier, comfortable topic and the learner used it
   *  correctly without it being re-taught. Restarts the recall clock without
   *  raising the recall level (partial credit: weaker evidence than a cold recall).
   *  Implies `touched: false` unless `touched` is set. Not with `recall`. */
  applied?: boolean;
}

export interface UnitUpdate {
  id: string;
  state?: UnitState;
  currentTopic?: string | null;
  notes?: string;
}

export interface LaneUpdate {
  id: string;
  currentUnit?: string;
  direction?: string;
  nextUp?: NextUp | null; // null clears it
}

export interface NewTopicSpec {
  unitId: string;
  group: "core" | "optional";
  topic: {
    id: string;
    name: string;
    state?: TopicState;
    prerequisites?: string[];
    buildsToward?: string[];
    notes?: string;
  };
}

export interface NewUnitSpec {
  laneId: string;
  unit: {
    id: string;
    name: string;
    state?: UnitState;
    prerequisites?: string[];
    bridgeTopics?: string[];
    notes?: string;
  };
}

/**
 * A bullet to add: plain text goes at the end of the section; `{ under, text }`
 * goes under that bold theme line (`**Lanes**`), after the theme's last bullet.
 * A section grouped by theme stays grouped only if its additions name one.
 */
export type BulletAdd = string | { under: string; text: string };

export interface BulletEdits {
  add?: BulletAdd[];
  removeContaining?: string[];
}

export interface ProfilePatch {
  workingNotes?: BulletEdits;
  broaderPrerequisites?: BulletEdits;
  settledQuestions?: BulletEdits;
  /**
   * Proposed changes to CONFIRMED PATTERNS. NEVER applied by the patcher —
   * printed loudly for the learner to approve. You propose, they dispose.
   */
  proposedConfirmedPatterns?: string[];
  /**
   * Only include when the learner has explicitly agreed in-conversation. The patcher
   * applies these to the profile's confirmed-patterns section ("How I learn best").
   */
  approvedConfirmedPatterns?: BulletEdits;
}

/**
 * Whole-file replacement of a lane's project artifact (`data/projects/<laneId>.md`).
 * The design doc a project-bearing lane accretes across lessons — read into the
 * packet verbatim, rewritten in full at wrap-up (like a topic's `notes` or a lane's
 * `direction`, this is a replace, not a merge). Absent on lanes without a project.
 */
export interface ProjectUpdate {
  laneId: string;
  content: string; // full markdown; replaces data/projects/<laneId>.md
}

export interface SessionPatch {
  lesson: LessonRecord;
  curriculum?: {
    topicUpdates?: TopicUpdate[];
    unitUpdates?: UnitUpdate[];
    laneUpdates?: LaneUpdate[];
    newTopics?: NewTopicSpec[];
    newUnits?: NewUnitSpec[];
  };
  profile?: ProfilePatch;
  project?: ProjectUpdate;
}

// ---------------------------------------------------------------------------
// Session packet options
// ---------------------------------------------------------------------------

export type SessionSize = "tight" | "standard" | "deep";

/** Spaced-recall tuning. Defaults and the curve itself live in core/spacing.ts. */
export interface SpacingConfig {
  baseDays: number; // interval at streak 0 — the old flat staleness threshold
  growth: number; // multiplier per clean recall
  maxDays: number; // interval ceiling
}

export interface PacketOptions {
  laneId?: string; // omit → use the recommendation across lanes
  size: SessionSize;
  model: string; // "opus" | "sonnet" — echoed into the packet, enforced by the caller
  historyN: number; // how many recent lesson-history entries to include
  today: string; // YYYY-MM-DD
  spacing: SpacingConfig; // recall interval growth
  /** The session is the lane's closing capstone: add the course map and loose ends. */
  capstone?: boolean;
}

export interface DataPaths {
  curriculum: string;
  profile: string;
  history: string;
  projectsDir: string; // dir of per-lane project docs: <projectsDir>/<laneId>.md
  unitSummaries: string; // generated per-unit blurbs (see core/unit-summaries.ts)
  lessonDigests: string; // key points + sources per lesson (see core/lesson-digests.ts)
}
