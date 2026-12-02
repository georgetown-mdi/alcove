/// <reference types="@vitest/browser-playwright/context" />
/// <reference types="vite/client" />

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";

import { createElement } from "react";

import "@mantine/core/styles.css";

import {
  computeCertificateFingerprint,
  parseSigningIdentity,
  serializeSigningIdentity,
} from "@alcove/core";
import {
  signReceiptContent,
  verifyReceiptSignature,
} from "@alcove/core/testing";

import {
  SIGNING_IDENTITY_STORE_NAME,
  openManagedExchangeDatabase,
} from "@psi/managed/managedExchangeStore";
import {
  deleteSigningIdentity,
  getSigningIdentity,
  listSigningIdentities,
  loadSigningIdentityFile,
} from "@psi/signingIdentityStore";
import { SigningIdentities } from "@components/SigningIdentities";

import certVectorsRaw from "../../../../packages/core/test/vectors/signing-cert-vectors.json?raw";
import receiptVectorsRaw from "../../../../packages/core/test/vectors/signed-receipt-vectors.json?raw";

import { createAppMount, flushPendingUpdates } from "./renderApp";
import { captureDownloads } from "./captureDownloads";

import type { ReceiptContent } from "@alcove/core/testing";
import type { SigningIdentity } from "@alcove/core";

/**
 * The signing-identity store in Chromium's IndexedDB, where the private key
 * is kept by structured clone, and the list that shows it. The identity files
 * loaded here are the checked-in vectors, written outside this build.
 */

const certVectors = (
  JSON.parse(certVectorsRaw) as {
    vectors: Array<{ identityFile: SigningIdentity }>;
  }
).vectors;
const receiptVector = (
  JSON.parse(receiptVectorsRaw) as {
    vectors: Array<{ content: ReceiptContent }>;
  }
).vectors[0];

/** The value stored under `fingerprint`, read on its own connection. */
async function rawStored(fingerprint: string): Promise<unknown> {
  const db = await openManagedExchangeDatabase();
  try {
    return await new Promise<unknown>((resolve, reject) => {
      const read = db
        .transaction(SIGNING_IDENTITY_STORE_NAME, "readonly")
        .objectStore(SIGNING_IDENTITY_STORE_NAME)
        .get(fingerprint);
      read.onsuccess = () => resolve(read.result);
      read.onerror = () => reject(read.error);
    });
  } finally {
    db.close();
  }
}

async function clearIdentities(): Promise<void> {
  for (const entry of await listSigningIdentities())
    await deleteSigningIdentity(
      entry.kind === "usable" ? entry.identity.fingerprint : entry.storedUnder,
    );
}

const app = createAppMount();

beforeEach(async () => {
  await clearIdentities();
});

afterEach(async () => {
  await flushPendingUpdates();
  app.unmount();
  await clearIdentities();
});

describe("the identity in IndexedDB", () => {
  test("a loaded command-line identity file signs a receipt that verifies after a read back, and its key refuses export", async () => {
    const file = serializeSigningIdentity(certVectors[1].identityFile);
    const { identity } = await loadSigningIdentityFile(file);

    const stored = (await rawStored(identity.fingerprint)) as {
      privateKey: CryptoKey;
    };
    expect(stored.privateKey).toBeInstanceOf(CryptoKey);
    expect(stored.privateKey.extractable).toBe(false);
    for (const format of ["pkcs8", "jwk"] as const)
      await expect(
        crypto.subtle.exportKey(format, stored.privateKey),
      ).rejects.toMatchObject({ name: "InvalidAccessError" });

    const read = await getSigningIdentity(identity.fingerprint);
    expect(read?.fingerprint).toBe(
      await computeCertificateFingerprint(
        certVectors[1].identityFile.certificate,
      ),
    );
    const signature = await signReceiptContent(
      read!.handle,
      receiptVector.content,
      "responder",
    );
    expect(
      await verifyReceiptSignature(
        certVectors[1].identityFile.certificate,
        receiptVector.content,
        signature,
        "responder",
      ),
    ).toBe(true);
  });

  test("a file whose private key is not its certificate's is refused at load", async () => {
    const [b, a] = certVectors;
    await expect(
      loadSigningIdentityFile(
        serializeSigningIdentity({
          ...a.identityFile,
          privateKey: b.identityFile.privateKey,
        }),
      ),
    ).rejects.toThrow(/damaged or does not match its certificate/);
    expect(await listSigningIdentities()).toEqual([]);
  });
});

describe("the list", () => {
  test("makes an identity, offers its file once, shows its name and fingerprint, and deletes it", async () => {
    app.render(createElement(SigningIdentities));
    await expect
      .element(page.getByText("This browser holds no signing identities."))
      .toBeInTheDocument();

    await userEvent.fill(
      page.getByRole("textbox", { name: "Name or agency" }),
      "County Health Dept",
    );
    await userEvent.click(
      page.getByRole("button", { name: "Make a new identity" }),
    );
    await expect
      .element(page.getByText('Made "County Health Dept"'))
      .toBeInTheDocument();

    const [entry] = await listSigningIdentities();
    expect(entry.kind).toBe("usable");
    const fingerprint =
      entry.kind === "usable" ? entry.identity.fingerprint : "";
    await expect.element(page.getByText(fingerprint)).toBeInTheDocument();
    await expect
      .element(
        page.getByRole("button", {
          name: "Copy the fingerprint of County Health Dept",
        }),
      )
      .toBeInTheDocument();

    const downloads = captureDownloads();
    try {
      await userEvent.click(
        page.getByRole("button", { name: "Save to a file" }),
      );
      await downloads.settled();
    } finally {
      downloads.restore();
    }
    expect(downloads.captured).toHaveLength(1);
    expect(downloads.captured[0].fileName).toBe("alcove-signing-identity.json");
    const written = await parseSigningIdentity(
      JSON.parse(downloads.captured[0].text),
    );
    expect(await computeCertificateFingerprint(written.certificate)).toBe(
      fingerprint,
    );

    await userEvent.click(page.getByRole("button", { name: "Done" }));
    expect(
      page.getByRole("button", { name: "Save to a file" }).query(),
    ).toBeNull();

    await userEvent.click(page.getByRole("button", { name: "Delete" }));
    await userEvent.click(
      page.getByRole("dialog").getByRole("button", { name: "Delete" }),
    );
    await expect
      .element(page.getByText("This browser holds no signing identities."))
      .toBeInTheDocument();
    expect(await rawStored(fingerprint)).toBeUndefined();
  });

  test("loads an identity file and refuses a mismatched one with what to do", async () => {
    app.render(createElement(SigningIdentities));
    await expect
      .element(
        page.getByRole("button", { name: "Load an identity from a file" }),
      )
      .toBeEnabled();
    const input = () =>
      page.elementLocator(
        document.querySelector('input[type="file"]') as HTMLElement,
      );
    const [b, a] = certVectors;

    await userEvent.upload(
      input(),
      new File(
        [
          serializeSigningIdentity({
            ...a.identityFile,
            privateKey: b.identityFile.privateKey,
          }),
        ],
        "alcove-signing-identity.json",
      ),
    );
    await expect
      .element(
        page
          .getByRole("alert")
          .getByText(
            "This file's private key is damaged or does not match its " +
              "certificate. Choose the identity file the key was made with, " +
              "or make a new identity.",
          ),
      )
      .toBeInTheDocument();

    const identityFile = new File(
      [serializeSigningIdentity(a.identityFile)],
      "alcove-signing-identity.json",
    );
    await userEvent.upload(input(), identityFile);
    await expect
      .element(
        page.getByText(`Loaded "${a.identityFile.certificate.identity}".`),
      )
      .toBeInTheDocument();
    await expect
      .element(
        page.getByText(
          await computeCertificateFingerprint(a.identityFile.certificate),
        ),
      )
      .toBeInTheDocument();

    // A file picker fires no change for the file its input already holds, so
    // the input is cleared after each load for the same file to load again.
    expect(
      (document.querySelector('input[type="file"]') as HTMLInputElement).value,
    ).toBe("");
    await userEvent.upload(input(), identityFile);
    await expect
      .element(
        page.getByText(
          `"${a.identityFile.certificate.identity}" is already in this browser.`,
        ),
      )
      .toBeInTheDocument();
  });
});
