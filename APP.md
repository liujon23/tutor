# The app — using and running it

What a lesson in the app looks like, what it records, and how the server is
configured and kept safe. Lessons run from any device (PC, phone, tablet) on
your own Claude subscription, with all bookkeeping done by the deterministic
core.

- **Installing it, auth, and reaching it from your phone:** [SETUP.md](SETUP.md).
- **Restarting after a change:** [DEVELOPING.md](DEVELOPING.md).
- **How the code fits together:** [ARCHITECTURE.md](ARCHITECTURE.md).

## Daily flow

Open the app → the select screen shows each lane's queued topic and carried plan
(zero tokens spent until you commit). Pick lane or a specific topic, size
(tight/standard/deep), model (Opus default; Sonnet toggle — picking "tight"
preselects Sonnet, still freely switchable) — or "Discuss it instead" to move
selection into the chat. The session packet carries recall warm-up candidates paired
to that track, scheduled by mastery: a comfortable topic comes due 14 days after it was
last touched (`TUTOR_STALE_DAYS`), and each cleanly-recalled warm-up multiplies that
interval by 2.5 (`TUTOR_RECALL_GROWTH`, capped at a year) — so a topic you keep nailing
goes quiet for months. A rusty recall holds the interval where it was rather than
starting over; only a miss resets it. A topic you use correctly in a later lesson,
without the tutor re-teaching it, is marked *applied*: its recall clock restarts but
its level doesn't rise. The tutor runs the warm-up by default (at least one question,
all the candidates on standard and deep sessions) unless you'd rather dive in. Those are the defaults; `core/spacing.ts` owns the curve and
every number in it. Past its interval a topic is *sampled* (seeded per day, so a
refresh doesn't reshuffle) rather than offered outright, which adds variety near the due
date. (It has little effect on a large backlog — see
[Known limitations](#known-limitations-not-by-design--worth-revisiting).)

**A finished course** (every unit done and `finishedAt` recorded; see
`core/lane-status.ts`) shows "✓ Finished <date>" on its lane card and in the
Curriculum screen, never comes up as Today's pick (its weight is spread over the
running lanes), and stays in recall at twice the usual interval, still capped at a
year. It can still be picked by hand for a review lesson. Extending it in
course-setup reopens it with no other edit.

**The capstone** is how a course ends. Once every unit is done, the lane card reads
"Next: Capstone" and starting a plain lesson there (no topic override, not "discuss it
instead") runs it: the tutor finds a recent real case that several units bear on (or a
flagged invented one), then walks 3–5 questions through it, one unit each, whatever
the session size. It nudges toward anything an answer skipped before grading, treats
a cut-off spoken answer as unfinished, and works every touched/shaky topic in on
purpose; a topic still missing after a nudge is graded rusty, never miss. Committing it
stamps `finishedAt` (server-side, from the session's frozen `capstone` param — never a
patch field). Extending a finished course and finishing it again earns a fresh one.
The rules live in `CAPSTONE_MACHINERY` (`server/prompt.ts`).

**Quick recall** is the same machinery without the lesson. A "Quick recall" button below
the start row runs a one-question check: no selection at all — the server draws the most
overdue topic across every lane, plus any topics genuinely linked to it, and the tutor
asks one cold-retrieval question, gives feedback, asks whether you have questions on the
same topics, and only once you're done grades and records it. It takes
a minute, so an overdue backlog can be worked down without sitting a full lesson. A
caption under the button shows how many topics are due, and the button greys out
("Nothing due today") when the backlog is clear. Unlike a lesson this draw is
*unsampled* — a click is the ask, so it gives you the most overdue topic rather than a
varied one. When you're done, "Back to start" closes the check.

A recall check writes only the grade. It consumes no lesson number and appends nothing to
`lesson-history.md`, and no transcript is archived under `transcripts/` — the
conversation lives only in the session's scratch file under `.app/`, which is gitignored
and swept after a day. What it does write is durable: the topic's recall streak in
`curriculum.yaml`, its own `Recall check —` git commit, and a line in
`transcripts/recall.jsonl` carrying the tutor's one-sentence justification per grade (the
audit trail that stands in for the missing transcript). Recall checks deliberately do
**not** re-stamp `lastTouched`, which stays the honest "last taught in Lesson N" the
Curriculum screen links a transcript from; staleness reads whichever of the two dates is
later. Their token cost is in
`recall.jsonl` rather than `usage.jsonl` — the Stats screen is lesson-keyed and doesn't
show it yet.

The lesson is a streaming chat with rendered math and code — plus
embedded images (fetched through the server's validating proxy and cached under
`.app/assets/`), mermaid diagrams (rendered when a message finalizes), and photo
attachments: the + button sends a downscaled photo (handwritten work, textbook
pages) for the tutor to read. Web search/fetch is on by default so the tutor
verifies sources instead of citing from memory (`TUTOR_WEB_TOOLS=0` to disable).
At commit time, embedded and inbound images are copied to
`transcripts/assets/lesson-NNN/` and ride the same git commit as the transcript.

The app shows an "update available" toast whenever the server is running a
newer build than the one the page loaded with; tapping it reloads onto the new one.

### Curriculum viewer and transcripts

**Curriculum** in the header opens a track as a whole. Pick a lane and its units
lay out as a flowchart, arranged from their `prerequisites` — so a branching lane
reads as a branching graph rather than a list. Solid arrows are prerequisites;
dashed ones are `bridgeTopics`, the softer "leans on this" links, which can point
either forward or back. Each block carries its state, when it was completed, how
many core topics are comfortable, and a short summary of what the unit covers.
Below ~640px the graph becomes one column and the arrows turn into "after: …"
labels, since a DAG at phone width is unreadable.

Tapping a block expands it in place: core topics with their state and when each
was last touched, optional topics in a dimmer group, cross-lane connections, and
every lesson taught in that unit, by its title (the topic names, for a lesson
not yet given one). Tapping a lesson opens its **transcript**. A
topic's last-touched lesson is a link too, which matters when a topic was last
exercised as a recall warm-up inside *another* lane's lesson.

**By date** (the switch at the top) lists every lesson, newest first, across all
lanes, by title, with a lane filter and a search box; a lesson with key points
shows the first one under its title. Search matches every word you type in a
lesson's title or in a single message, each at the start of a word, and shows up
to three matching messages per lesson; tapping one opens the transcript at that message with the
words marked. Back returns to the list as you left it.

The transcript reader opens with the lesson's date, its **title** (a short name
for what the lesson was mainly about, written by the tutor at commit; the warm-up
recall is left out), lane and unit, then its
**key points**: the 3–6 conclusions the tutor recorded at commit. A lesson
without them shows the history's "What happened" there instead. Three sections
you can open follow: **Sources** (the sources the tutor listed at commit, each
with what it supported, a "not checked" tag when it was named from memory rather
than looked up, and a way to the message that gave its link; for a lesson
without that list, every link the tutor gave plus what the lesson history names;
"Copy all" copies them), **How it went** ("What happened" when key points took
its place, the performance sketch, what you asked for, your ratings, feedback
noted) and **Details** (size, model, cost, timings). The conversation follows as bubbles, rendered with math, code and the
lesson's artwork; each tutor message has a Copy button for its markdown. Previous
and next go by lesson number across all lanes.

Two things render as plain text rather than links, on purpose: lessons from before
the transcript archive existed (they show "no transcript archived"), and a unit
summary whose unit has since been restructured (marked "outdated" until you re-run
`npm run unit-summaries`).

This whole screen is read-only and spends no tokens. The summaries are the one
generated ingredient, and they're written ahead of time by an explicit CLI — see
`unit-summaries` in CLI.md.

### Per-message feedback

Long-press (phone) or right-click (PC) any tutor message to rate it: strong/normal
thumbs up or down (⏫ 👍 👎 ⏬), always with a short written explanation. The control
is hidden until you invoke it, and not rating a message means nothing — the tutor is
told to read no signal into silence, ever.

Ratings are siloed from the tutor until the lesson ends, with one exception: a
**double thumbs-down** immediately posts a visible flag under the message and the
tutor course-corrects on its next turn (it won't cut off a reply mid-stream). Rated
messages carry a small badge; tap the message again (same gesture) to change or
remove a rating, up until the lesson commits.

At wrap-up the tutor receives everything at once, distills each rating into a
one-line context + takeaway, and commits those to **`transcripts/feedback.jsonl`**
(one line per rating, with lesson metadata) — the raw ratings themselves stay in the
ephemeral session file. The commit is refused until every rating is covered, so
feedback can't be silently dropped even if you end the lesson by just typing "let's
stop here". Archived transcripts mark only double-thumbs-down flags (so the tutor's
visible course-corrections still make sense when re-read); other ratings leave no
trace there. Over time the tutor turns recurring feedback into "Preference guess:"
bullets in your profile's Working notes — promoted into "How I learn best" only
through the usual Approve/Reject gate — and the post-lesson questioning gets lighter
as the per-message signal does the work.

"End lesson" asks the
tutor to recap and wrap up; it then validates and applies the session patch through
the same core patcher as the CLI and git-commits it. Proposed confirmed-pattern
changes show up in the wrap-up panel with Approve/Reject buttons — nothing touches
"How I learn best" without your explicit yes. Approving there folds the change into
the lesson's own commit (`git commit --amend`), keeping one lesson to one commit; if
that commit has already been pushed, the approval takes a commit of its own rather
than rewriting published history.

Abandoning a lesson (or letting it idle for 7 days) writes nothing back — no
partial entries. The In-progress card shows when it expires.

### Drive mode

A two-way spoken lesson for the car: the tutor's replies are read aloud, you
answer out loud, and it carries on hands-free. It's a mode of the same lesson,
not a separate one — toggle it on for the drive and off at your desk, and it's
the same conversation, committed the same way.

- **iPhone Safari only**, over the tailnet HTTPS URL. Chrome and Firefox on iOS
  can't do speech recognition, and the page needs a secure origin.
- **Turning it on:** set **Listen** to "on — drive mode" on the select screen
  (remembered per device) before Start, so the tutor's opening is spoken too;
  or tap the headphones button beside "+" in a lesson already open.
- **The screen is one big button** whose meaning follows the state word:
  SPEAKING → skip, LISTENING → done, THINKING → hear how long it's been,
  PAUSED → resume. **↺ Again** replays the tutor's last turn (even one sent
  before drive mode was on); **✕ Exit drive mode** goes back to text. There's no
  End here — finish the lesson from the text screen.
- **Answering:** start talking after the listening tone. Pauses to think are
  fine — nothing is sent until you've said something and then gone quiet for 4s
  (7s if you stopped mid-sentence), or after ~3 minutes at your next pause. Tap
  to send at once.
- **To hear the last turn again,** say "repeat that" (or "say that again", "what
  did you say?") after the listening tone: it replays, like ↺ Again, without
  asking the tutor. While the tutor is talking the mic is off, so use the button.
  Asking for part of it ("repeat the question") goes to the tutor as an answer.
- **Transcription:** a small model tidies up what it heard before the tutor
  sees it; the raw recognition is kept alongside.
- **If the phone locks or a call comes in,** drive mode pauses; one tap resumes.
  A reload reopens the lesson in drive mode, paused.
- **If Safari blocks the mic** (MIC BLOCKED), tap **Reload**: Safari only asks
  again on a fresh page, and the lesson comes back in drive mode, paused.
- **Phone speaker is best.** On Bluetooth the car switches to phone-call audio
  whenever the mic is open — unavoidable from a web page.
- The **debug strip** at the bottom (for use while parked) holds the voice
  (Samantha by default), speed, tones and a **pre-drive check** worth running before the first drive on a
  new build.

Everything drive mode does is logged to `.app/diag/<session>.jsonl` in the data
root. How it works, what the phone was measured to do, and the decisions behind
it: [docs/drive-mode.md](docs/drive-mode.md).

## Usage tracking

Every lesson records what it cost to run. As each turn completes, the server
captures the SDK's per-turn usage — input/output/cache tokens, the equivalent
dollar cost, turn duration, the model used, which tools fired (web search/fetch,
commit), and whether a photo was attached — and rolls it up at commit time. It
lands in three places, all from one source:

- **The wrap-up panel** shows a "This lesson used" summary: total tokens (with
  the in/out/cache split), the equivalent cost, wall-clock duration, and a
  feature line (turns, web searches, photos, model split).
- **The committed transcript header** carries a one-line `Usage:` digest, so
  `git grep Usage: transcripts/` gives a quick history.
- **`transcripts/usage.jsonl`** — an append-only ledger, one JSON line per
  lesson, holding both the roll-up *and* every per-turn record with its tags.
  This is the substrate for the long game: average time per lesson, cost trends,
  and which features (a chatty web-search habit, image-heavy lessons, Opus vs.
  Sonnet) are the expensive ones and worth optimizing.

> **On the dollar figures:** on a Claude subscription you are **not** billed per
> token — the cost is the SDK's *computed equivalent* at API rates. It's a
> yardstick for comparing lessons and features, not money leaving your account.
> The real limit is the subscription's shared rate-limit window (the app
> still banners when you approach it). Tokens are the ground truth; the `$` is a
> convenience.

> **On the elapsed time:** wall-clock is a *rough* proxy for effort, not a
> reliable usage metric — it counts any stretch you stepped away or changed
> focus mid-lesson, so a lesson can read as "long" without using any more of the
> subscription. Still worth knowing; just don't treat it as spend.

One gap: the final wrap-up turn commits *before* its own result message
arrives, so the wrap-up panel and the transcript header don't count it — and it
is the costliest turn of a lesson (the model writing the whole patch; 18% of
cost across Lessons 29–50). The ledger does count it: when the result arrives
the server appends a follow-up line for that lesson, which the report folds in.
That line isn't part of the lesson's own git commit; it rides in the next one.
Ledger lines written before this (through Lesson 50) lack the wrap-up turn.

### The analysis report

```
npm run usage-report            # readable text report
npm run usage-report -- --json  # the raw analysis object, for piping
```

Reads the whole ledger and prints: overall totals and per-lesson averages; a
by-lesson timeline; breakdowns **by lane, by size, and by model**; and a
**by-feature** table that contrasts turns which used web search / web fetch /
photos against those that didn't — the read on which features are the expensive
ones (attribution by association, since the SDK bills per turn, not per tool).

The same analysis is also in the app itself, as the **Stats** screen (reachable
from a small "Stats" link in the select screen's header) — `GET /api/report`
(`server/report.ts`) adds a packet-size trend (first-turn cache tokens per
lesson, to see whether the packet is growing) and per-lane curriculum progress
and feedback totals on top of the same `analyzeUsage()` used by the CLI.

## Env knobs

| Variable | Default | Meaning |
|---|---|---|
| `CLAUDE_CODE_OAUTH_TOKEN` | — | subscription auth (preferred) |
| `TUTOR_DATA_DIR` | `my-data/` | where data/, transcripts/, .app/ live; move it with `npm run init-data` (see SETUP.md) |
| `ANTHROPIC_API_KEY` | — | metered fallback |
| `TUTOR_PORT` / `TUTOR_HOST` | `4321` / `127.0.0.1` | bind address |
| `TUTOR_STALE_DAYS` | `14` | recall interval at streak 0 (base of the spacing curve) |
| `TUTOR_RECALL_GROWTH` | `2.5` | recall interval multiplier per clean recall |
| `TUTOR_WEB_TOOLS` | on | `0` disables the WebSearch/WebFetch tools (kill switch) |
| `TUTOR_GIT_PUSH` | off | `1` pushes after every lesson commit (non-blocking, best-effort) |
| `TUTOR_LOG_LEVEL` | `info` | Fastify log level |
| `TUTOR_ALLOWED_HOSTS` | — | extra comma-separated Host headers to accept (see below) |
| `TUTOR_ALLOW_PUBLIC` | off | `1` downgrades the startup exposure check to a warning |

### Off-site durability (`TUTOR_GIT_PUSH=1`)

Every lesson commit fires a background `git push` — the commit never waits on it or
fails because of it; push failures are only logged. Prerequisites on the host PC: a
configured remote on the data repo and non-interactive auth (an SSH
key or a credential helper — the push must not prompt). Both the app and the CLI
scripts funnel through the same commit helper, so both get pushed. One exception: a
lesson commit that leaves proposed confirmed patterns waiting for your approval holds
its push until you approve or reject them, so an approval can fold into the lesson's
own commit instead of adding a second one. If you never answer, the next commit's
push carries it.

## Reachability (the actual security model)

There is **no login on any endpoint**. Whoever can reach port 4321 can read every
transcript and your profile, start lessons on your subscription, and cause git
commits. That's a deliberate trade for a single-user app, and it means the whole
security model is *who can reach the port*. Three things enforce it:

1. **Loopback bind.** The server listens on `127.0.0.1`. `tailscale serve` is what
   makes it reachable from your phone, and only to your own devices.
2. **Startup exposure check** (`server/exposure.ts`). If a Tailscale **Funnel** —
   the public internet, one word away from `serve` — is fronting our port, the
   server refuses to start. A non-loopback `TUTOR_HOST` prints a loud warning.
   (Funnel is also gated at the tailnet level: unless it has been enabled for the
   node in the Tailscale admin console, `tailscale funnel` refuses to do anything.
   That's a second lock on the same door — worth leaving unopened.)
   Set `TUTOR_ALLOW_PUBLIC=1` if you really mean it. The check fails open: no
   tailscale binary, a timeout, or changed output is treated as "nothing found",
   because a security check that bricks the app on an unrelated failure is worse
   than the risk it covers.
3. **Host-header allowlist.** Requests are only served for `127.0.0.1`,
   `localhost`, and this machine's tailnet name (auto-detected at boot; the log
   line `hosts: …` shows the final list). This is what stops DNS rebinding, where
   a page you visit resolves its own hostname to `127.0.0.1` and thereby becomes
   same-origin with this server. Add names with `TUTOR_ALLOWED_HOSTS=a.lan,b.lan`
   if you front the app with something else.

If you ever do want this reachable by someone other than you, add real
authentication first — the checks above are guardrails against a slip, not a
substitute for a login.

## Boundaries (by design)

- The lesson model has **no file tools** — its only write path is the
  `commit_session` tool, which runs the same `checkPatch`/`applySessionPatch` as the
  CLI. Rejected patches are returned to the model to fix; nothing is written on error.
- **Outbound URLs are gated** (`core/url-guard.ts`). Web tools mean third-party text
  reaches model context, and `WebFetch` is the one tool that can carry that context
  back out in a URL — your profile sits verbatim in the system prompt. Rather than a
  domain allowlist (which would break looking things up mid-lesson), WebFetch is
  gated on URL *shape*: any domain is fine, but long query strings, oversized
  parameters, and request-capture hosts like `webhook.site` are refused, with the
  reason handed back to the model. `WebSearch` is not gated. This narrows the
  channel rather than sealing it — a patient attacker could still drip data out a
  few dozen bytes per fetch, but every fetch is a visible tool-use event.
- **The asset proxy validates every redirect hop** (`server/assets.ts`) and resolves
  each hostname through DNS, so a public name pointing at a private address is
  refused. It does not serve SVG: SVG is an executable document, and these bytes come
  back from our own origin. Residual, accepted: Node's `fetch` won't let us pin the
  resolved address into the connection, so a TOCTOU rebind between check and request
  stays theoretically possible.
- **course-setup stays in Claude Code**; the app is lesson-only.
- No visitor mode on the live server — your token never serves anyone else. (The
  public demo is a static replay with no server and no token at all.)
- Rate limits: lessons share your subscription's rate window with your other Claude use. The
  app shows a gentle banner if a lesson hits the limit, with a one-tap switch to
  Sonnet.
- The CLI scripts (CLI.md) remain the offline/manual escape hatch — the app and the
  CLI write through the identical core.

## Known limitations (not by design — worth revisiting)

- **Recall sampling is close to inert on a backlog.** `recallCandidates`
  (`core/selector.ts`) ranks eligible topics by how overdue they are and cuts to
  three, and anything deep in a backlog draws an offer probability above 0.9 — so
  the sampling almost never changes the outcome and the same most-overdue few keep
  surfacing until they're actually recalled. Measured on the real curriculum: 14
  eligible topics in the AI lane, only 5 distinct ones offered across 14 days. The
  probabilistic variety works as intended near a topic's due date, where the
  probability is ~0.63; it just doesn't survive a backlog. The likely fix is to
  sample *weighted* by overdue-ness instead of hard-sorting, so a less-overdue topic
  can occasionally beat a more-overdue one.
- **A topic can be mentioned indefinitely without ever being recalled.**
  `TopicUpdate.touched` defaults true, so any `topicUpdates` entry re-stamps
  `lastTouched` and pushes the next warm-up out by a full interval — even with no
  `recall` grade attached. The contract now asks the tutor to mark real, unaided use
  as `applied` (which restarts the clock without re-stamping `lastTouched`) and to
  leave passing mentions out of `topicUpdates`, but nothing in code enforces that
  distinction: the tutor's judgment is what keeps a mention from counting.
