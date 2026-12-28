// ---------------------------------------------------------------------------
// Voice commands: things the learner says to the app rather than the tutor.
//
// There is one, "repeat that", which does what the Again button does: replay
// the tutor's last turn, locally, with no model call. Sent to the tutor
// instead, the same words cost a turn and ~24s of waiting.
//
// The whole answer has to be the request. "Can you repeat that with a simpler
// example?" and "models repeat what was said" are for the tutor, and so is
// anything asking for only a piece ("repeat the question", "the last part"):
// a replay can't pick the piece out, and the tutor can. When in doubt this
// returns null: a missed command still gets answered, slowly, but a false one
// throws an answer away.
//
// IMPORTANT: this module imports nothing (see web/src/lesson/reconcile.ts for
// why).
// ---------------------------------------------------------------------------

export type VoiceCommand = "again";

const BEFORE =
  "(?:um|uh|er|oh|ah|hmm|hey|ok|okay|wait|sorry|im sorry|excuse me|actually|please|just|" +
  "can you|could you|would you|will you|can we|could we|can i|could i|do you mind|would you mind|" +
  "i (?:didnt|did not|couldnt|could not) (?:quite )?(?:hear|catch) (?:that|it|you|what you said)|i missed (?:that|it))";

const THAT = "(?:that|it|this|yourself|all that|all of that|everything|the whole thing|what (?:you|was|you just|was just) said)";

const REQUEST =
  "(?:" +
  [
    `(?:repeat|repeating|replay)(?: ${THAT})?`,
    `(?:say|saying|read|play|hear) ${THAT} (?:again|back|over|once more|one more time)`,
    "(?:come )?again",
    "(?:one more time|once more)",
    "what (?:did you (?:just )?say|was that|did you just say)",
    "(?:pardon|pardon me|say again)",
    "i (?:didnt|did not|couldnt|could not) (?:quite )?(?:hear|catch) (?:that|it|you|what you said)",
    "i missed (?:that|it)",
  ].join("|") +
  ")";

const AFTER = "(?:again|please|one more time|once more|for me|to me|sorry|thanks|thank you)";

// Said twice (or heard twice: iOS can repeat a final) is still one command.
const AGAIN = new RegExp(`^(?:(?:${BEFORE} )*${REQUEST}(?: ${AFTER})*(?: |$))+$`);

/** Longer than this is an answer, whatever it opens with. */
const MAX_WORDS = 20;

/** The command this whole utterance is, or null if it's meant for the tutor. */
export function voiceCommand(text: string): VoiceCommand | null {
  const t = text
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  if (!t || t.split(" ").length > MAX_WORDS) return null;
  return AGAIN.test(t) ? "again" : null;
}
