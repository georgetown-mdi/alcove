// The script labels owner-turns.mjs gives an owner turn: a template label for
// the fixed phrasings, else a class from the rule list, a correction cue that
// sends the turn to a person, the regex clusters, and the sort of a docket
// ruling against the recommendation in view. Classes: RU ruling, IN
// instruction, QU question, OT other, RE relay, LW lifecycle word, CO
// correction (a person's label only; no rule gives it).

/** Whitespace collapsed to single spaces, trimmed. */
export const one = (s) => (s || "").replace(/\s+/g, " ").trim();

/** The owner says the agent erred, forgot, misread or over-built. */
export const CO_CUE = new RegExp(
  [
    "^(wait|hold on|hang on|whoa|woah|stop|no[,.!]|nope|uh,?|um,?|hmm+,?|ugh|again,|actually,)",
    "\\bwhy (did|didn'?t|would|wouldn'?t|are|aren'?t|is|isn'?t|was|were|do|does|give|the heck|in god)",
    "\\b(i|we) (said|told|asked|already|thought|meant|ruled|decided|never said|didn'?t (say|ask|mean|want))",
    "\\b(didn'?t|don'?t) (we|i) (just|already|decide|rule|say)",
    "\\byou (should(n'?t)? have|forgot|missed|ignored|didn'?t|keep|are supposed|were supposed|made|said that|just)",
    "\\b(that'?s|that is|this is|it'?s) (not|wrong|incorrect|backwards|insane|ridiculous|absurd|too|overkill|confusing|unclear|hard to)",
    "\\bthat (isn'?t|wasn'?t|doesn'?t|is not)",
    "\\bnot what i\\b",
    "\\bmisread|misunderst|misinterp|misremember|mis-?characteri",
    "\\bmak(e|ing) (stuff|things|shit) up\\b",
    "\\bmade up\\b",
    "\\binvent(ed|ing)\\b",
    "\\b(wtf|the hell|the heck|god damn|goddamn|in gods? name|jesus|insane|ridiculous|nonsense|dumb|stupid|bullshit|crap)\\b",
    "\\b(too (long|verbose|much|wordy|dense)|verbose|jargon|wordy|overloaded|info dump|wall of text)\\b",
    "\\b(simpler|shorter|plainer|plain language|simplify)\\b",
    "\\b(over-?built|over-?engineer|over-?kill|machinery|gold-?plat)",
    "\\b(instead of|rather than) (asking|making|handing|giving) me\\b",
    "\\bstandard format\\b|\\bone (decision |item )?per message\\b|\\bdocket (style|format)\\b",
    "\\bdon'?t (ask|make|give|tell|call|say|use|do|add|build|file|start|put|write|need)\\b",
    "\\bnever (ask|do|say|use|call)\\b",
    "\\bwhere (did|does) (that|this|the .{1,30}) come from\\b",
    "\\b(i'?m|i am) (confused|not sure what you|lost)\\b",
    "\\bwhat (do you mean|are you talking about|does that mean)\\b",
    "\\b(forgot|forgotten|lost track)\\b",
    "\\bhave you (completely )?forgotten\\b",
    "\\b(again|still)\\?",
    "\\bshould (have|not|n'?t)\\b",
    "\\bshouldn'?t\\b",
    "\\bi disagree\\b",
    "\\bthat'?s on you\\b",
    "\\bdo better\\b",
    "\\b(absolutely not|god,? no|oh god|furious|obscene|you better|can'?t be right|that can'?t|let'?s be clear|let'?s stop|wasn'?t obvious)\\b",
    "^(eh|oh|neither|waa+it|no no|no memories|seriously|really\\?)\\b",
    "\\bi (recently |just |already )?(objected|mentioned|asked for|only (said|want|meant|asked|had))\\b",
    "\\bi (don'?t|didn'?t) (want|know (where|why|if|that|what)|file|ask|think (that'?s|this is|we need)|see why|understand why)\\b",
    "\\b(i assume you know|you have access to|what kind of questions|are you (not )?(following|supposed)|did the protocol|propose something|grounded in reality|does it really make sense|feels like a lot|did we over-?build|you'?re being|you are being|can'?t i just|you picked)\\b",
    "\\b(incorrect(ly)?|wrong|mistaken|inaccurate|untrue|not true|false claim)\\b",
    "\\b(but|though),? (i|we) (want|need|asked|said)\\b",
    "^you can (use|do) [^.]{0,40}, but\\b",
    ", right\\?",
    "\\bi (really |reallly )?(don'?t|didn'?t) (like|care|feel|write)\\b",
    "\\boff-?script\\b",
    "\\bdo (this|it) right\\b",
    "\\bover ?complicat",
    "\\buseless\\b",
    "\\bmore helpful\\b",
    "\\bstandard (procedure|protocol)\\b",
    "\\bburning tokens\\b",
    "^just (give|make sure|do|tell)\\b",
  ].join("|"),
  "i",
);

// Each table maps "CLASS tag" (tag "-" for none) to its pattern, tried in order.
const TEMPLATES = {
  "LW compact": /^\/compact\b/,
  "OT interrupt": /^\[Request interrupted by user/,
  "RE merge-message": /^Please use the commit (history|messages)/,
  "LW handoff-start": /^Please read and execute @?scratch\/handoffs?\//i,
  "LW session-start": /^Please orchestrate the Alcove backlog/i,
  "LW resume": /^(Please )?read \.claude\/orchestration\/ruleset\.md/i,
  "RE merge":
    /^(PRs? (#?\d+[, and]*)+(merged|failed)|PR #?\d+ (merged|failed))[^?]*$/i,
  "LW clean-up":
    /^(Please )?(clean up|tidy up)[^.?]*(if (applicable|appropriate))?\.?$/i,
  "LW final-items": /^Any final action items\?$/i,
  "RU ack":
    /^(Go|Go ahead|Proceed|OK|Ok|Okay|Yes|Sure|Continue|Please continue|Approved|Yep|Ratified)\.?$/i,
  "OT done": /^Done( successfully)?\.?$/i,
  "RU delegate":
    /^(OK,? )?(Use|proceed (using|with)|go with) your recommendation\.?$/i,
};

const TEMPLATE_MAX_LENGTH = {
  "LW handoff-start": 300,
  "LW resume": 700,
  "RE merge": 200,
};

const RULES = {
  "RE merge":
    /^(i )?(have )?merged\b|^(prs?|#)\s*#?\d{3,5}[\s,#and\d]*(is |are |were |was |have been |has been )?(now )?merged|\bmerged (#|pr ?#?)\d{3,5}|^(#?\d{4}[ ,and]*)+merged/i,
  "RE handoff-result":
    /\b(hand-?off|host step|handoff) (is |was )?(done|complete|completed|finished|ran)|\b(report|result)s? (is |are )?(at|in) .?scratch\/handoffs|^hand-?off done/i,
  "RE board-done":
    /^(done|filed|archived|moved|updated)( it| that)?[.!]? ?(on the board)?\.?$/i,
  "RE ci":
    /^(ci|the ci|checks?) (is |are |has |have )?(green|red|failed|passed|failing)/i,
  "LW docket":
    /^(let'?s |please )?(do|run|start|present|go to|begin|bring me) (the |a )?docket\b|^docket\.?$/i,
  "LW follow-ups":
    /^(let'?s |please )?(do |run |start )?(the )?follow-?ups( pass)?\.?$/i,
  "LW wind-down":
    /^(let'?s |please )?(wind (it )?down|wrap (it )?up|start winding down)\b/i,
  "LW compact-prep":
    /\b(prepare|prep|get ready) (for|to) (a )?compact|\bcompact-prep\b|\bautocompact\b/i,
  "LW resume":
    /^(please )?(resume|continue|carry on|keep going|pick (it |things )?(back )?up)\b[^?]{0,80}$/i,
  "LW close-out":
    /^(that'?s all|that'?s it|we'?re done|all done|good night|thanks?(,| you)?[^?]{0,40})\.?!?$/i,
  "RU delegate":
    /^(ok(ay)?,? |yes,? |sure,? )?(please )?(use|go with|proceed with|take|follow|accept|apply) (your|the) (revised |updated |new |original )?recommendation/i,
  "RU option":
    /^(ok(ay)?,? |yes,? |let'?s (go with |do )?|go with |i'?ll (take|go with) |take |pick )?options? [0-9a-e]\b(?![^.]*\?)/i,
  "RU item": /^(for )?(docket )?item \d+[:,.]/i,
  "RU ack":
    /^(yes|yep|yeah|yup|sure|ok|okay|agreed|approved|ratified|ratify|confirmed|correct|right|fine|good|great|perfect|sounds good|looks good|lgtm|do (it|that|so|both|all)|go( ahead)?|proceed|ship it|merge it|file (it|them|both)|drop (it|them)|leave (it|them)|keep (it|them)|hold (it|them|off)|defer (it|them)|no(,| need| thanks)?)\b[^?]{0,140}$/i,
  "RU fine":
    /^[^?]{0,60}\b(is|are|sounds|seems) (fine|good|ok|okay|great)\.?$/i,
  "OT paste":
    /^(Alcove - |https?:\/\/\S+$|```|\{|\[|\$ |> |at [\w.]+ \(|Error:|\d{1,2}:\d{2})/,
  "OT info": /^(fyi|for (your )?(info|context|reference)|note:|btw|heads up)/i,
  "QU -":
    /\?\s*$|^(what|why|how|when|where|which|who|is|are|does|do|did|can|could|would|should|will|have|has|any) [^.]{0,200}\?/i,
  "IN -":
    /^(please |ok(ay)?,? |so |also,? |and |now,? |let'?s |go ahead and |can you |could you |i'?d like you to |i want you to |i need you to )?(add|make|run|check|create|open|update|remove|delete|fix|investigate|look|file|put|write|start|spawn|send|draft|prepare|review|rebase|close|cancel|revert|change|rename|move|record|note|ask|tell|give|show|list|find|try|test|build|use|set|bring|re-?run|re-?do|pull|push|split|combine|merge|restart|retry|wait|hold|pause|keep|leave|drop|skip|stop)\b|^(i'?d like|i want|we should|we need|let'?s)\b/i,
};

const splitLabel = (label) => {
  const [cls, tag] = label.split(" ");
  return [cls, tag === "-" ? null : tag];
};

/** The template label of a fixed phrasing, `[class, tag]`, or null. */
export function templateLabel(row) {
  if (row.slash === "/compact") return ["LW", "compact"];
  if (row.slash) return ["OT", "slash"];
  const t = one(row.text);
  for (const [label, re] of Object.entries(TEMPLATES)) {
    if (re.test(t) && t.length < (TEMPLATE_MAX_LENGTH[label] ?? Infinity)) {
      return splitLabel(label);
    }
  }
  return null;
}

const PREV_ASKS =
  /recommend|\boption|\byes or no\b|your call|your (decision|ruling)|\bdecide\b|should i\b|want me to|shall i\b|\?\s*$/i;

/**
 * The script label of a turn (`{ text, slash?, prev? }`): `{ cls, tag, rule,
 * cue }`, where `cue` is whether the correction cue fired on a turn no
 * template labels. A turn no rule matches is a ruling when the assistant text
 * before it (`prev`) asks for one, else an instruction.
 */
export function scriptLabel(row) {
  const pre = templateLabel(row);
  if (pre) return { cls: pre[0], tag: pre[1], rule: "template", cue: false };
  const t = one(row.text);
  const cue = CO_CUE.test(t);
  for (const [label, re] of Object.entries(RULES)) {
    if (!re.test(t)) continue;
    const [cls, tag] = splitLabel(label);
    return { cls, tag, rule: label, cue };
  }
  const cls = PREV_ASKS.test(one(row.prev).slice(-400)) ? "RU" : "IN";
  return { cls, tag: null, rule: `none ${cls}`, cue };
}

/** The regex clusters, each counted over every owner turn of a window. */
export const CLUSTERS = {
  simplicity:
    /\b(simplif\w*|simpler|shorter|plain(er)? (language|text|and clear)|too (long|verbose|wordy|dense)|way too long|verbiage|verbose|wordy|tl;?dr|essay-length|just what (they|the user|users?) needs? to know|only what the user needs)\b/i,
  heldBack:
    /\b(avoid(ing)? work|holding back|hold(ing)? back work|pausing too|cheap(ing)? out|afraid of work|nobody (has )?asked|no one asked|on cost\b|keep working|stop holding|more work|harder option|effort alone|just the effort|lazy)\b/i,
  restatement:
    /\b(ignore my rulings?|what i ruled|less worried about .{0,20}rul|best (user )?experience|good ux|what'?s best|best from a (security|compliance)|better design\b|what users? (actually )?need|from the user'?s (perspective|point of view)|rule is being misapplied|outranks?)\b/i,
};

const HEDGED = /\bbut\b|\bhowever\b/i;
const TOOK_PHRASE =
  /^(ok(ay)?,? |yes,? |sure,? |then )?(we can |you can )?(use|go with|take|proceed with) (your|the) (latest |updated |original )?recommendation(s)?\b/i;

/**
 * A docket ruling sorted against the recommendation in the assistant text
 * before it: `took-phrase` (a "use your recommendation" reply), `took-option`
 * (the option the text recommends), `revised` (a revised recommendation),
 * `differed-option` (another option), or `unsorted`.
 */
export function sortRuling(row) {
  const t = one(row.text);
  const p = one(row.prev).slice(-700);
  if (/revised recommendation/i.test(t)) return "revised";
  if (TOOK_PHRASE.test(t) && !HEDGED.test(t)) return "took-phrase";
  if (/^(your )?recommendation (is|sounds) fine\.?$/i.test(t)) {
    return "took-phrase";
  }
  const rec = recommendedOption(p);
  const pick = pickedOption(t);
  if (rec && pick && !HEDGED.test(t)) {
    return rec === pick ? "took-option" : "differed-option";
  }
  return "unsorted";
}

// A token that names an option: a capital letter A to E or a digit, standing
// alone. An English article or a list number is not one.
const TOKEN = String.raw`\(?([A-E]|[0-9])\)?(?![\w'])`;
const RECOMMEND = new RegExp(
  String.raw`\b[Rr]ecommend(?:ation|s|ed)?\b[:*\s]*(?:is\s+)?(?:[Oo]ption\s+)?${TOKEN}`,
  "g",
);
const OPTION_MENTION = new RegExp(String.raw`\b[Oo]ption\s+${TOKEN}`, "g");
const PICK_LEAD =
  /^(?:(?:ok(?:ay)?|yes|oh,? then|then),? )?(?:let'?s (?:go with |do )?|go with |use )?/i;
const PICK_OPTION = /^option\s+\(?([0-9]|[A-Ea-e])\)?(?![\w'])/i;
const PICK_BARE =
  /^\(?([A-E])\)?(?:\.|,|:|\s+is fine\.?$|$)|^\(?([0-9])\)?(?:\.?$|,|:|\s+is fine\.?$)/;

/**
 * The option `prev` recommends, upper case, or null: the last
 * `Recommendation: X` or `recommend X` (with or without the word option),
 * else the one option the text names as `option X`.
 */
function recommendedOption(prev) {
  const recs = [...prev.matchAll(RECOMMEND)];
  if (recs.length) return recs.at(-1)[1].toUpperCase();
  const named = new Set(
    [...prev.matchAll(OPTION_MENTION)].map((m) => m[1].toUpperCase()),
  );
  return named.size === 1 ? [...named][0] : null;
}

/**
 * The option a reply picks, upper case, or null: `B`, `Option 2, ...`. A
 * reply that asks a question picks nothing.
 */
function pickedOption(text) {
  if (text.includes("?")) return null;
  const t = text.replace(PICK_LEAD, "");
  const m = PICK_OPTION.exec(t) ?? PICK_BARE.exec(t);
  return m ? (m[1] ?? m[2]).toUpperCase() : null;
}
