import path from "node:path";

import type { Argv, Arguments } from "yargs";

import { TERMS_UPDATE_OUTPUT_VERSION } from "@alcove/cli-contract";
import type { TermsUpdateOutput } from "@alcove/cli-contract";

import {
  encodeTermsUpdate,
  termsUpdateFor,
} from "@alcove/exchange-file/termsUpdate";
import { assertTermsRunnable } from "@alcove/exchange/exchange";
import { partnerTermsApplyCommands } from "@alcove/failure-causes/partnerCommands";
import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { shownPath } from "@alcove/party-files/commandLine";

import {
  DEFAULT_CONFIG_PATH,
  persistStatedPayloadSend,
  replacedPayloadSendWarning,
  TERMS_UPDATE_PAYLOAD_SEND_ANCHOR_REFUSAL,
} from "../config";
import { exchangeKeyStore } from "../config/exchangeConfig";
import { cleanedAsAnotherTypeWarning } from "../configuredCleaning";
import { keyStoreWords } from "../keyStoreWords";
import {
  addLoggingOptions,
  configFileFlag,
  keyFileFlag,
  UNCHANGED_KEY_FILE_DESCRIPTION,
} from "../optionDefinitions";
import { declarePositionals } from "../util/positionals";
import { partnerCommandBlock } from "../partnerCommandLines";
import { resolveTermsUpdateIdentity } from "../partyIdentity";
import { ownTermsRefusedWarning } from "../refusedRuns";
import {
  readPartnershipTermsSource,
  readStoredPartnershipKey,
  saveTermsUpdateFile,
} from "../termsUpdateFiles";
import { runOrExit } from "../util/exit";
import { singleValue } from "../util/flags";
import { configureLogging, logLevelFlag } from "../util/logging";

export function builder(cmd: Argv): Argv {
  return addLoggingOptions(
    declarePositionals(cmd, { command: "terms update", usage: "" })
      .usage(
        "Usage: $0 terms update [options]\n\n" +
          "Make a terms update from this party's configuration: its linkage\n" +
          "terms and the columns it discloses, authenticated under the shared\n" +
          "secret in the key file. The update is saved to a new file,\n" +
          "terms-update-<time>.txt, beside the configuration. It is also printed\n" +
          "where the output goes to a file or a program.\n" +
          "The key file and the connection block are not changed.\n" +
          "Your partner applies the update.\n" +
          partnerCommandBlock(partnerTermsApplyCommands("@<file>")),
      )
      .option("config-file", {
        type: "string",
        describe: `this partnership's configuration, with the linkage terms to send (default: ${DEFAULT_CONFIG_PATH})`,
      })
      .option("key-file", {
        type: "string",
        describe: UNCHANGED_KEY_FILE_DESCRIPTION,
      })
      .option("json", {
        type: "boolean",
        default: false,
        describe:
          "print the update and the name of the file it was saved to as one " +
          "JSON line on stdout, instead of the update alone",
      }),
  );
}

/**
 * Save `update` beside the configuration at `configPath` and return the
 * file's path, or undefined, with a warning, where it could not be saved:
 * the update is still printed, so the partner can be sent that instead.
 */
function saveUpdateFileOrWarn(
  configPath: string,
  update: string,
  log: { warn: (message: string) => void },
): string | undefined {
  try {
    return saveTermsUpdateFile(configPath, update, new Date());
  } catch (err) {
    log.warn(
      `The terms update was not saved to a file: ${sanitizeErrorForDisplay(err)}. ` +
        "Send your partner the update text instead.",
    );
    return undefined;
  }
}

/** Where the update went and how the partner applies it on each of the
 * command line, the console and the web app. `printed` is whether stdout holds
 * the update. */
function partnerRouteLines(
  savedPath: string | undefined,
  printed: boolean,
): string {
  const elsewhere =
    `in the web app by ${printed ? "pasting the update" : "opening the file"} ` +
    "on their exchange's page, or on the command line. ";
  if (savedPath === undefined)
    return (
      "Your partner saves the update printed on stdout to a file and " +
      "applies it in the console by choosing that file or pasting the " +
      `update, ${elsewhere}` +
      `${partnerCommandBlock(partnerTermsApplyCommands("@<file>"))}\n`
    );
  const shownFile = shownPath(savedPath);
  return (
    (printed
      ? `The update was saved to ${shownFile}. Send that file, or the update ` +
        "printed on stdout, unchanged. "
      : "") +
    "Your partner applies it in the console " +
    "by choosing the file in the folder that holds their alcove.yaml, " +
    elsewhere +
    partnerCommandBlock(
      partnerTermsApplyCommands(`@${path.basename(savedPath)}`),
    ) +
    "\n"
  );
}

export async function handler(argv: Arguments): Promise<void> {
  let closeLogging: (() => void) | undefined;
  try {
    await runOrExit("terms-update", async () => {
      const { log, close } = configureLogging({
        logLevel: logLevelFlag(argv),
        logFile: singleValue(argv, "log-file") as string | undefined,
        name: "terms-update",
      });
      closeLogging = close;
      const configPath = configFileFlag(argv);
      const keyPath = keyFileFlag(argv);

      const source = readPartnershipTermsSource(configPath);
      const terms = source.linkageTerms;
      resolveTermsUpdateIdentity(terms.identity, configPath);
      assertTermsRunnable(terms, source);
      const keyStore = exchangeKeyStore({
        configFile: configPath,
        keyFile: keyPath,
      });
      const { sharedSecret } = await readStoredPartnershipKey(keyStore);

      // Without metadata the columns are known only from the input file, which
      // this command does not read, and the partner fills its receive list at
      // the first exchange.
      const composed = termsUpdateFor(terms, source.metadata);
      const statedTerms = composed.linkageTerms;
      const update = await encodeTermsUpdate(composed, sharedSecret);

      // Before the update is printed, so a failed write never follows
      // sending it.
      let wroteUnsetPayloadSend = false;
      if (statedTerms !== terms && statedTerms.payload?.send !== undefined) {
        persistStatedPayloadSend(
          configPath,
          statedTerms.payload.send,
          TERMS_UPDATE_PAYLOAD_SEND_ANCHOR_REFUSAL,
        );
        if (terms.payload?.send !== undefined)
          log.warn(replacedPayloadSendWarning(configPath, "terms update"));
        else wroteUnsetPayloadSend = true;
      }

      const savedPath = saveUpdateFileOrWarn(configPath, update, log);
      const savedName =
        savedPath === undefined ? undefined : path.basename(savedPath);

      const shownConfig = shownPath(configPath);
      const json = argv["json"] === true;
      const printed =
        json || savedPath === undefined || process.stdout.isTTY !== true;
      if (printed) {
        log.info(
          "Send this terms update to your partner. It holds your linkage " +
            "terms and the names of the columns you disclose, and no secret:",
        );
        const output: TermsUpdateOutput = {
          version: TERMS_UPDATE_OUTPUT_VERSION,
          update,
          ...(savedName !== undefined ? { updateFile: savedName } : {}),
        };
        console.log(json ? JSON.stringify(output) : update);
      } else {
        console.log(`Terms update saved to ${shownPath(savedPath)}`);
        log.info(
          "Send this file to your partner unchanged. It holds your linkage " +
            "terms and the names of the columns you disclose, and no secret.",
        );
      }
      const refused = ownTermsRefusedWarning(
        terms,
        `the terms update was made from the configuration at ${shownConfig}`,
      );
      log.info(
        partnerRouteLines(savedPath, printed) +
          (refused === undefined
            ? "Until they have applied it, an exchange between you shows " +
              "them where your terms and theirs differ and asks them to " +
              "accept yours, or stops where no one is at a terminal to " +
              "answer. "
            : "") +
          `The ${keyStoreWords(keyStore.kind).noun} and the connection block in ${shownConfig} were not changed.`,
      );
      if (wroteUnsetPayloadSend)
        log.warn(
          `linkage_terms.payload.send in ${shownConfig} was not set, so it was ` +
            "written with the columns your metadata discloses.",
        );
      const cleanedAsAnotherType = cleanedAsAnotherTypeWarning(
        source.standardization,
        terms,
        shownConfig,
      );
      if (cleanedAsAnotherType !== undefined) log.warn(cleanedAsAnotherType);
      if (refused !== undefined) log.warn(refused);
    });
  } finally {
    closeLogging?.();
  }
}
