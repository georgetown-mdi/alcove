/// <reference types="@vitest/browser-playwright/context" />
/// <reference types="vite/client" />

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import { createElement } from "react";

import "@mantine/core/styles.css";

import {
  checkReceiptSignatures,
  signReceiptBlock,
  signReceiptContent,
  verifyReceiptSignature,
} from "@alcove/records/signedReceipt";
import {
  computeCertificateFingerprint,
  isDualCertificate,
  parseSigningIdentity,
  serializeSigningIdentity,
} from "@alcove/signing/signingIdentity";

import {
  MAX_SIGNING_IDENTITY_FILE_BYTES,
  OVERSIZE_IDENTITY_FILE_MESSAGE,
  UNUSABLE_STORED_IDENTITY_MESSAGE,
  createSigningIdentity,
  deleteSigningIdentity,
  fingerprintStart,
  getSigningIdentity,
  listSigningIdentities,
  loadSigningIdentityFile,
} from "@psi/signingIdentityStore";
import {
  SIGNING_IDENTITY_STORE_NAME,
  openManagedExchangeDatabase,
} from "@psi/managed/managedExchangeStore";
import { AFTER_FILE_DIALOG_MS } from "@components/useDeferredAnnouncement";
import { SigningIdentities } from "@components/SigningIdentities";

import certVectorsRaw from "../../../../packages/testkit/vectors/signing-cert-vectors.json?raw";
import receiptVectorsRaw from "../../../../packages/testkit/vectors/signed-receipt-vectors.json?raw";

import { createAppMount, flushPendingUpdates } from "./renderApp";
import { alertStatus } from "./alertStatus";
import { captureDownloads } from "./captureDownloads";
import { listenForStatus } from "./spokenStatus";

import type * as SigningIdentityStore from "@psi/signingIdentityStore";
import type { ReceiptContent } from "@alcove/records/signedReceipt";
import type { SigningIdentity } from "@alcove/signing/signingIdentity";

/**
 * The signing-identity store in Chromium's IndexedDB, where the private key
 * is kept by structured clone, and the list that shows it. The identity files
 * loaded here are the checked-in vectors, written outside this build.
 */

/** Set by a test to hold the list's next reads until it is released. */
let holdListing: Promise<void> | undefined;

vi.mock("@psi/signingIdentityStore", async (importOriginal) => {
  const store = await importOriginal<typeof SigningIdentityStore>();
  return {
    ...store,
    listSigningIdentities: async () => {
      await holdListing;
      return store.listSigningIdentities();
    },
  };
});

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

/** Store `value` under `storedUnder` as is, on its own connection. */
async function putRaw(storedUnder: string, value: unknown): Promise<void> {
  const db = await openManagedExchangeDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(
        SIGNING_IDENTITY_STORE_NAME,
        "readwrite",
      );
      transaction
        .objectStore(SIGNING_IDENTITY_STORE_NAME)
        .put(value, storedUnder);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
    });
  } finally {
    db.close();
  }
}

/** The fingerprint of the stored identity named `name`. */
async function fingerprintNamed(name: string): Promise<string> {
  for (const entry of await listSigningIdentities())
    if (entry.kind === "usable" && entry.identity.name === name)
      return entry.identity.fingerprint;
  throw new Error(`no identity named ${name} is stored`);
}

/** Make an identity named `name` through the section and wait for its offer. */
async function makeIdentity(name: string): Promise<void> {
  await userEvent.fill(
    page.getByRole("textbox", { name: "Name or agency" }),
    name,
  );
  await userEvent.click(
    page.getByRole("button", { name: "Make a new signing key" }),
  );
  await expect.element(page.getByText(`Made "${name}"`)).toBeInTheDocument();
}

/**
 * The copy control of the stored identity named `name`, by the exact start of
 * its fingerprint: the start is base64url, so a character class such as `\w`
 * misses one holding `-`.
 */
async function copyControlOf(name: string) {
  const start = fingerprintStart(await fingerprintNamed(name));
  return page.getByRole("button", {
    name: `Copy fingerprint of ${name} (${start})`,
    exact: true,
  });
}

/** Press the offer's save control and read back the file it wrote. */
async function saveOffered(): Promise<{
  fileName: string;
  fingerprint: string;
}> {
  const downloads = captureDownloads();
  try {
    await userEvent.click(
      page.getByRole("button", { name: /^Save (to a file|again)$/ }),
    );
    await downloads.settled();
  } finally {
    downloads.restore();
  }
  expect(downloads.captured).toHaveLength(1);
  const written = await parseSigningIdentity(
    JSON.parse(downloads.captured[0].text),
  );
  return {
    fileName: downloads.captured[0].fileName,
    fingerprint: await computeCertificateFingerprint(written.certificate),
  };
}

/** The section's file input. */
function fileInput() {
  return page.elementLocator(
    document.querySelector('input[type="file"]') as HTMLElement,
  );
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
  holdListing = undefined;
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

  test("an identity made in Chromium is dual, both keys kept not extractable, and signs a receipt that verifies after a read back", async () => {
    const made = await createSigningIdentity("County Health Dept");
    made.file.discard();
    expect(isDualCertificate(made.identity.handle.certificate)).toBe(true);

    const stored = (await rawStored(made.identity.fingerprint)) as {
      privateKey: CryptoKey;
      mlDsaPrivateKey: CryptoKey;
    };
    for (const key of [stored.privateKey, stored.mlDsaPrivateKey]) {
      expect(key).toBeInstanceOf(CryptoKey);
      expect(key.extractable).toBe(false);
      await expect(crypto.subtle.exportKey("jwk", key)).rejects.toMatchObject({
        name: "InvalidAccessError",
      });
    }
    expect(stored.mlDsaPrivateKey.algorithm.name).toBe("ML-DSA-87");

    const read = await getSigningIdentity(made.identity.fingerprint);
    const block = await signReceiptBlock(
      read!.handle,
      receiptVector.content,
      "responder",
    );
    expect(block.mlDsaSignature).toBeDefined();
    expect(
      await checkReceiptSignatures(block, receiptVector.content, "responder"),
    ).toBe("verified");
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
      .element(page.getByText("This browser holds no signing keys."))
      .toBeInTheDocument();

    await makeIdentity("County Health Dept");
    expect(
      alertStatus(page.getByText('Made "County Health Dept"').element()),
    ).toBe("info");

    const [entry] = await listSigningIdentities();
    expect(entry.kind).toBe("usable");
    const fingerprint =
      entry.kind === "usable" ? entry.identity.fingerprint : "";
    await expect.element(page.getByText(fingerprint)).toBeInTheDocument();
    await expect
      .element(
        page.getByRole("button", {
          name: "Copy fingerprint of County Health Dept",
        }),
      )
      .toBeInTheDocument();
    await expect
      .element(page.getByRole("textbox", { name: "Name or agency" }))
      .toHaveValue("");

    const written = await saveOffered();
    expect(written.fileName).toBe(
      "alcove-signing-identity-County-Health-Dept.json",
    );
    expect(written.fingerprint).toBe(fingerprint);
    expect(
      alertStatus(page.getByText('Made "County Health Dept"').element()),
    ).toBe("success");
    await expect
      .element(
        page.getByText(
          "The download was started. Check that the file reached your " +
            "downloads folder before you choose Done. Keep it private: " +
            "anyone with it can sign as you.",
          { exact: true },
        ),
      )
      .toBeInTheDocument();
    await expect
      .element(
        page.getByText('to exactly "County Health Dept".', { exact: false }),
      )
      .toBeInTheDocument();

    await userEvent.click(page.getByRole("button", { name: "Done" }));
    expect(page.getByRole("button", { name: "Save again" }).query()).toBeNull();
    expect(document.activeElement).toBe(
      page.getByRole("heading", { name: "Signing keys" }).element(),
    );

    await userEvent.click(page.getByRole("button", { name: "Delete" }));
    await userEvent.click(
      page.getByRole("dialog").getByRole("button", { name: "Delete" }),
    );
    await expect
      .element(page.getByText("This browser holds no signing keys."))
      .toBeInTheDocument();
    expect(await rawStored(fingerprint)).toBeUndefined();
  });

  test("a row says a key signs with ECDSA P-256 alone, and says nothing of a dual key", async () => {
    const [, ecdsaOnly] = certVectors;
    await loadSigningIdentityFile(
      serializeSigningIdentity(ecdsaOnly.identityFile),
    );
    const dual = await createSigningIdentity("County Health Dept");
    dual.file.discard();
    expect(isDualCertificate(ecdsaOnly.identityFile.certificate)).toBe(false);
    expect(isDualCertificate(dual.identity.handle.certificate)).toBe(true);

    app.render(createElement(SigningIdentities));
    const row = (fingerprint: string) =>
      page
        .getByRole("listitem")
        .filter({ has: page.getByText(fingerprint, { exact: true }) });
    const line = "Signs with ECDSA P-256 alone.";
    await expect
      .element(
        row(
          await computeCertificateFingerprint(
            ecdsaOnly.identityFile.certificate,
          ),
        ).getByText(line, { exact: true }),
      )
      .toBeInTheDocument();
    const dualRow = row(dual.identity.fingerprint);
    await expect.element(dualRow).toBeInTheDocument();
    expect(dualRow.getByText(line).query()).toBeNull();
  });

  test("loads an identity file and refuses a mismatched one with what to do", async () => {
    app.render(createElement(SigningIdentities));
    await expect
      .element(
        page.getByRole("button", { name: "Load a signing key from a file" }),
      )
      .toBeEnabled();
    const input = fileInput;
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
        page.getByRole("status").filter({
          hasText:
            "The signing key was not added. This file's private key is " +
            "damaged or does not match its certificate. Choose the signing " +
            "key file the key was made with, or make a new key.",
        }),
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

  test("a refused make or load keeps the offer of the identity made before it, and only a make that succeeds or Done ends it", async () => {
    app.render(createElement(SigningIdentities));
    await makeIdentity("County Health Dept");
    const first = await fingerprintNamed("County Health Dept");
    const nameField = page.getByRole("textbox", { name: "Name or agency" });
    const saveControl = page.getByRole("button", { name: "Save to a file" });
    await expect
      .element(page.getByRole("button", { name: "Done without saving" }))
      .toBeInTheDocument();

    await userEvent.click(
      page.getByRole("button", { name: "Make a new signing key" }),
    );
    await expect.element(nameField).toHaveAttribute("aria-invalid", "true");
    await expect
      .element(page.getByText("Enter a name for the signing key."))
      .toBeInTheDocument();
    expect(document.activeElement).toBe(nameField.element());
    expect(page.getByText("The signing key was not added").query()).toBeNull();
    await expect.element(saveControl).toBeInTheDocument();

    await userEvent.upload(
      fileInput(),
      new File(["x".repeat(MAX_SIGNING_IDENTITY_FILE_BYTES + 1)], "large.json"),
    );
    await expect
      .element(
        page
          .getByRole("status")
          .filter({ hasText: OVERSIZE_IDENTITY_FILE_MESSAGE }),
      )
      .toBeInTheDocument();
    await expect.element(saveControl).toBeInTheDocument();

    await userEvent.upload(
      fileInput(),
      new File(["{ not json"], "damaged.json"),
    );
    await expect
      .element(
        page
          .getByRole("status")
          .filter({ hasText: "This file is not a signing key file." }),
      )
      .toBeInTheDocument();
    await expect
      .element(page.getByText('Made "County Health Dept"'))
      .toBeInTheDocument();
    expect((await saveOffered()).fingerprint).toBe(first);

    await makeIdentity("Lakeside Clinic");
    expect(page.getByText('Made "County Health Dept"').query()).toBeNull();
    expect(page.getByText("The signing key was not added").query()).toBeNull();
    expect((await saveOffered()).fingerprint).toBe(
      await fingerprintNamed("Lakeside Clinic"),
    );

    await makeIdentity("Riverbend Hospital");
    await userEvent.click(
      page.getByRole("button", { name: "Done without saving" }),
    );
    expect(page.getByText('Made "Riverbend Hospital"').query()).toBeNull();
    expect(saveControl.query()).toBeNull();
    expect(document.activeElement).toBe(
      page.getByRole("heading", { name: "Signing keys" }).element(),
    );
  });

  test("a delete whose reload is slow gives the focus to the heading", async () => {
    const { identity } = await loadSigningIdentityFile(
      serializeSigningIdentity(certVectors[1].identityFile),
    );
    app.render(createElement("main", null, createElement(SigningIdentities)));
    await userEvent.click(page.getByRole("button", { name: /^Delete/ }));

    let release = () => {};
    holdListing = new Promise<void>((resolve) => {
      release = resolve;
    });
    await userEvent.click(
      page.getByRole("dialog").getByRole("button", { name: "Delete" }),
    );
    await vi.waitFor(async () =>
      expect(await rawStored(identity.fingerprint)).toBeUndefined(),
    );
    await flushPendingUpdates();
    release();

    await expect
      .element(page.getByText("This browser holds no signing keys."))
      .toBeInTheDocument();
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    await flushPendingUpdates();
    expect(document.activeElement).toBe(
      page.getByRole("heading", { name: "Signing keys" }).element(),
    );
  });

  test("a name the field refuses clears once it is edited", async () => {
    app.render(createElement(SigningIdentities));
    const nameField = page.getByRole("textbox", { name: "Name or agency" });
    await userEvent.click(
      page.getByRole("button", { name: "Make a new signing key" }),
    );
    await expect.element(nameField).toHaveAttribute("aria-invalid", "true");
    await userEvent.fill(nameField, "County Health Dept");
    await expect.element(nameField).not.toHaveAttribute("aria-invalid", "true");
    expect(
      page.getByText("Enter a name for the signing key.").query(),
    ).toBeNull();
  });

  test("one region says once that a key was made, saved, and loaded, and the focus stays on the button", async () => {
    app.render(createElement("main", null, createElement(SigningIdentities)));
    await expect
      .element(page.getByText("This browser holds no signing keys."))
      .toBeInTheDocument();
    const region = page.getByRole("status").element();
    const status = listenForStatus();
    /** What is said from here until `text` is, and nothing after it. */
    async function saidUpTo(
      text: string,
      act: () => Promise<void>,
    ): Promise<Array<string>> {
      const before = status.heard().length;
      await act();
      await expect.poll(() => status.heard().slice(before)).toContain(text);
      await flushPendingUpdates();
      expect(region.isConnected).toBe(true);
      return status.heard().slice(before);
    }
    const madeText = (name: string) =>
      `The signing key "${name}" was made. To use it outside this browser, save it to a file. You can only do this now.`;
    const savedText = (name: string) =>
      `The download of the signing key "${name}" was started. Check that it reached your downloads folder, and keep the file private.`;
    const makeButton = page.getByRole("button", {
      name: "Make a new signing key",
    });

    // Two keys of one name in a row, the first offer still open.
    for (let made = 0; made < 2; made++) {
      const text = madeText("County Health Dept");
      expect(
        await saidUpTo(text, async () => {
          await makeIdentity("County Health Dept");
          await expect
            .poll(async () => (await listSigningIdentities()).length)
            .toBe(made + 1);
          await expect
            .element(makeButton)
            .toHaveAccessibleName("Make a new signing key");
        }),
      ).toEqual([text]);
      await expect.element(makeButton).toHaveFocus();
    }

    // Each save is said, the second in the words of the first.
    for (let saved = 0; saved < 2; saved++) {
      const text = savedText("County Health Dept");
      expect(
        await saidUpTo(text, async () => {
          await saveOffered();
        }),
      ).toEqual([text]);
      await expect
        .element(page.getByRole("button", { name: "Save again" }))
        .toHaveFocus();
    }

    await userEvent.click(page.getByRole("button", { name: "Done" }));
    await expect
      .element(page.getByRole("heading", { name: "Signing keys" }))
      .toHaveFocus();
    expect(region.textContent).toBe("");

    const [, a] = certVectors;
    const loadedText = 'Loaded "Bureau of B, Office of Linkage".';
    const chosenAt = performance.now();
    expect(
      await saidUpTo(loadedText, () =>
        userEvent.upload(
          fileInput(),
          new File([serializeSigningIdentity(a.identityFile)], "identity.json"),
        ),
      ),
    ).toEqual([loadedText]);
    expect(performance.now() - chosenAt).toBeGreaterThanOrEqual(
      AFTER_FILE_DIALOG_MS,
    );
    status.stop();
  });

  test("copying a fingerprint is announced", async () => {
    const writeText = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockResolvedValue(undefined);
    try {
      app.render(createElement(SigningIdentities));
      await makeIdentity("County Health Dept");
      await userEvent.click(await copyControlOf("County Health Dept"));
      await expect
        .element(
          page.getByRole("list", { name: "Signing keys" }).getByRole("status"),
        )
        .toHaveTextContent("Copied");
    } finally {
      writeText.mockRestore();
    }
  });

  test("a copy the browser refuses is not announced", async () => {
    const writeText = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockRejectedValue(new Error("clipboard write refused"));
    try {
      app.render(createElement(SigningIdentities));
      await makeIdentity("County Health Dept");
      await userEvent.click(await copyControlOf("County Health Dept"));
      await vi.waitFor(() => expect(writeText).toHaveBeenCalled());
      await flushPendingUpdates();
      await expect
        .element(
          page.getByRole("list", { name: "Signing keys" }).getByRole("status"),
        )
        .toBeEmptyDOMElement();
    } finally {
      writeText.mockRestore();
    }
  });

  test("an unusable entry shows the key it is stored under, and a load that replaces it reports the load", async () => {
    const [, a] = certVectors;
    const fingerprint = await computeCertificateFingerprint(
      a.identityFile.certificate,
    );
    await putRaw(fingerprint, {
      certificate: a.identityFile.certificate,
      privateKey: "not a key",
    });
    app.render(createElement(SigningIdentities));
    await expect
      .element(page.getByText(UNUSABLE_STORED_IDENTITY_MESSAGE))
      .toBeInTheDocument();
    await expect.element(page.getByText(fingerprint)).toBeInTheDocument();

    await userEvent.click(page.getByRole("button", { name: "Delete" }));
    await expect
      .element(
        page
          .getByRole("dialog")
          .getByText("Delete this key? It cannot be undone here."),
      )
      .toBeInTheDocument();
    await userEvent.click(
      page.getByRole("dialog").getByRole("button", { name: "Cancel" }),
    );

    await userEvent.upload(
      fileInput(),
      new File(
        [serializeSigningIdentity(a.identityFile)],
        "alcove-signing-identity.json",
      ),
    );
    await expect
      .element(
        page.getByText(`Loaded "${a.identityFile.certificate.identity}".`),
      )
      .toBeInTheDocument();
    // The section reports the load before its list read back from the store
    // settles, so the unusable entry's row stays until that read lands.
    await expect
      .element(page.getByText(UNUSABLE_STORED_IDENTITY_MESSAGE))
      .not.toBeInTheDocument();
  });

  test("two keys of one name are told apart by the start of each fingerprint, and a delete says to note it first", async () => {
    const [first, second] = [
      (await createSigningIdentity("County Health Dept")).identity.fingerprint,
      (await createSigningIdentity("County Health Dept")).identity.fingerprint,
    ];
    app.render(createElement(SigningIdentities));
    for (const fingerprint of [first, second])
      for (const action of ["Copy fingerprint of", "Delete"])
        await expect
          .element(
            page.getByRole("button", {
              name: `${action} County Health Dept (${fingerprintStart(fingerprint)})`,
              exact: true,
            }),
          )
          .toBeInTheDocument();

    await userEvent.click(
      page.getByRole("button", {
        name: `Delete County Health Dept (${fingerprintStart(first)})`,
        exact: true,
      }),
    );
    await expect
      .element(
        page
          .getByRole("dialog")
          .getByText(
            "Note its fingerprint first: receipts it signed verify only with it.",
            { exact: false },
          ),
      )
      .toBeInTheDocument();
  });
});
