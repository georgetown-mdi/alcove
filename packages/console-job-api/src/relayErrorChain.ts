/**
 * The field a relayed terminal `error` event holds its rendered cause chain in,
 * link by link, beside the flat `message` the CLI emitted on fd 3. The relay
 * derives it: the server splits the rendered chain into links and escapes each at
 * the budget the renderer gave it (`validateAndSanitizeEvent` in
 * the console's `cliDriver`), and the console seat rebuilds the chain from the links
 * (`errorMessageOf` in the web app's `serverJobExchangeDriver`).
 *
 * A terminal the job manager synthesizes for a run that emitted none composes its
 * own links (`diagnosedTerminal` in the console's `consoleRelayRewrite`), and composes
 * them RAW: text crossing fd 3 is escaped at the relay as defense in depth and
 * again at the seat, while text the console raises itself takes the seat's pass
 * alone, which is the single escape its own bytes are due
 * (docs/spec/DISPLAY_ESCAPE.md, Display sanitization escape format).
 */
export const ERROR_MESSAGE_CHAIN_FIELD = "messageChain";

/**
 * The field a relayed terminal `error` event holds the CLI's next step in,
 * apart from the report {@link ERROR_MESSAGE_CHAIN_FIELD} then holds. The relay
 * derives it from the event's `nextStep` (`validateAndSanitizeEvent` in
 * the console's `cliDriver`), and a terminal the console rewrites or synthesizes holds
 * none.
 */
export const ERROR_NEXT_STEP_FIELD = "nextStep";

/**
 * The field a relayed terminal `error` event holds {@link ERROR_NEXT_STEP_FIELD}
 * in parts, each saying whether this party chose its bytes, so the page shows
 * its own paths as typed. The relay derives it from the event's `nextStepSpans`,
 * and leaves it out where no part is this party's own.
 */
export const ERROR_NEXT_STEP_SPANS_FIELD = "nextStepSpans";

/**
 * The field a relayed terminal `error` event holds the CLI's steps about the
 * network's proxy in, as a list of lines (docs/spec/CLI_EVENTS.md, the `error`
 * event). The page shows them beneath its own remedy, which takes the place of
 * {@link ERROR_NEXT_STEP_FIELD}. A terminal the console rewrites or synthesizes
 * holds none.
 */
export const ERROR_PROXY_STEPS_FIELD = "proxySteps";
