/// <reference types="@vitest/browser-playwright/context" />
/// <reference types="vite/client" />

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import { createElement, useState } from "react";

import "@mantine/core/styles.css";

import {
  checkReceiptSignatures,
  signReceiptBlock,
  signReceiptContent,
  verifyReceiptSignature,
} from "@alcove/core/records/signedReceipt";
import {
  computeCertificateFingerprint,
  generateSigningIdentity,
  isDualCertificate,
  parseSigningIdentity,
  serializeSigningIdentity,
} from "@alcove/core/records/signingIdentity";

import {
  MAX_SIGNING_IDENTITY_FILE_BYTES,
  OVERSIZE_IDENTITY_FILE_MESSAGE,
  SigningIdentityRefusedError,
  UNUSABLE_STORED_IDENTITY_MESSAGE,
  UPGRADE_MISSING_MESSAGE,
  UPGRADE_NOTE,
  createSigningIdentity,
  deleteSigningIdentity,
  fingerprintStart,
  getSigningIdentity,
  hasMlDsa87Key,
  listSigningIdentities,
  loadSigningIdentityFile,
  upgradeSigningIdentity,
} from "@psi/signingIdentityStore";
import {
  SIGNING_IDENTITY_STORE_NAME,
  openManagedExchangeDatabase,
} from "@psi/managed/managedExchangeStore";
import { ImportSigningIdentityQuestion } from "@recurring/ImportSigningIdentityQuestion";
import { SignedReceiptCard } from "@exchange/SignedReceiptCard";
import { SigningIdentities } from "@components/SigningIdentities";
import { parseCertificateDocument } from "@exchange/verifyReceiptModel";

import certVectorsRaw from "../../../../packages/core/test/vectors/signing-cert-vectors.json?raw";
import receiptVectorsRaw from "../../../../packages/core/test/vectors/signed-receipt-vectors.json?raw";

import { createAppMount, flushPendingUpdates } from "./renderApp";
import { alertStatus } from "./alertStatus";
import { captureDownloads } from "./captureDownloads";
import { clickSettled } from "./collapsePanels";

import type { BrowserSigningChoice } from "@psi/browserSigning";
import type { BrowserSigningIdentity } from "@psi/signingIdentityStore";
import type { ReceiptContent } from "@alcove/core/records/signedReceipt";
import type { SigningIdentity } from "@alcove/core/records/signingIdentity";

// What the next upgrade waits for, and the error it fails with instead of
// running, before it delegates to the real upgradeSigningIdentity.
const upgradeGate = vi.hoisted(() => ({
  hold: undefined as Promise<void> | undefined,
  fail: undefined as Error | undefined,
}));
vi.mock("@psi/signingIdentityStore", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    upgradeSigningIdentity: async (fingerprint: string) => {
      await upgradeGate.hold;
      if (upgradeGate.fail !== undefined) throw upgradeGate.fail;
      return await (
        actual.upgradeSigningIdentity as (f: string) => Promise<unknown>
      )(fingerprint);
    },
  };
});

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

/** The held identity whose succession statement names `predecessor`. */
async function getSuccessorOf(
  predecessor: string,
): Promise<BrowserSigningIdentity> {
  for (const entry of await listSigningIdentities())
    if (
      entry.kind === "usable" &&
      entry.identity.predecessorFingerprint === predecessor
    )
      return entry.identity;
  throw new Error("no identity succeeds the predecessor");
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
    page.getByRole("button", { name: "Make a new identity" }),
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
  upgradeGate.hold = undefined;
  upgradeGate.fail = undefined;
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
    expect(hasMlDsa87Key(made.identity)).toBe(true);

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
      .element(page.getByText("This browser holds no signing identities."))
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
        page.getByText("Find the file in your browser", { exact: false }),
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
      page.getByRole("heading", { name: "Signing identities" }).element(),
    );

    await userEvent.click(page.getByRole("button", { name: "Delete" }));
    await userEvent.click(
      page.getByRole("dialog").getByRole("button", { name: "Delete" }),
    );
    await expect
      .element(page.getByText("This browser holds no signing identities."))
      .toBeInTheDocument();
    expect(await rawStored(fingerprint)).toBeUndefined();
  });

  test("saves an identity's certificate, with no private key, as the Verify page reads it", async () => {
    app.render(createElement(SigningIdentities));
    await makeIdentity("County Health Dept");
    const fingerprint = await fingerprintNamed("County Health Dept");

    const downloads = captureDownloads();
    try {
      await userEvent.click(
        page.getByRole("button", {
          name: "Save certificate of County Health Dept",
        }),
      );
      await downloads.settled();
    } finally {
      downloads.restore();
    }
    expect(downloads.captured).toHaveLength(1);
    const [saved] = downloads.captured;
    expect(saved.fileName).toBe("alcove-certificate-County-Health-Dept.json");
    expect(Object.keys(JSON.parse(saved.text) as object)).not.toContain(
      "privateKey",
    );
    expect(saved.text).not.toMatch(/"d"\s*:/);
    const parsed = await parseCertificateDocument(saved.text);
    expect(parsed.kind).toBe("ok");
    if (parsed.kind === "ok") expect(parsed.fingerprint).toBe(fingerprint);
  });

  test("a loaded identity's saved certificate, from the list and from the signing card, carries no key material", async () => {
    const [, a] = certVectors;
    const secret = a.identityFile.privateKey.d;
    expect(typeof secret).toBe("string");
    const smuggled = {
      ...a.identityFile,
      certificate: {
        ...a.identityFile.certificate,
        privateKey: a.identityFile.privateKey,
        publicKey: { ...a.identityFile.certificate.publicKey, d: secret },
        extra: secret,
      },
    };
    const name = a.identityFile.certificate.identity;
    const saveName = `Save certificate of ${name}`;

    const assertWritten = (saved: { text: string }) => {
      const written = JSON.parse(saved.text) as Record<string, unknown>;
      expect(Object.keys(written).sort()).toEqual([
        "algorithm",
        "identity",
        "publicKey",
        "signature",
        "version",
      ]);
      expect(
        Object.keys(written.publicKey as Record<string, unknown>).sort(),
      ).toEqual(["crv", "kty", "x", "y"]);
      expect(saved.text).not.toContain(secret);
    };
    const saveFrom = async () => {
      const downloads = captureDownloads();
      try {
        await clickSettled(page.getByRole("button", { name: saveName }));
        await downloads.settled();
      } finally {
        downloads.restore();
      }
      expect(downloads.captured).toHaveLength(1);
      return downloads.captured[0];
    };
    const upload = () =>
      userEvent.upload(
        fileInput(),
        new File([JSON.stringify(smuggled)], "alcove-signing-identity.json"),
      );

    app.render(createElement(SigningIdentities));
    await expect
      .element(
        page.getByRole("button", { name: "Load an identity from a file" }),
      )
      .toBeEnabled();
    await upload();
    await expect
      .element(page.getByText(`Loaded "${name}".`))
      .toBeInTheDocument();
    assertWritten(await saveFrom());

    await clearIdentities();
    function Card() {
      const [choice, setChoice] = useState<BrowserSigningChoice>({
        kind: "on",
        identity: undefined,
      });
      return createElement(SignedReceiptCard, {
        choice,
        partyName: name,
        onChoice: setChoice,
      });
    }
    app.render(createElement(Card));
    await clickSettled(page.getByRole("button", { name: /^Signed receipt/ }));
    await expect
      .element(
        page.getByRole("button", { name: "Load an identity from a file" }),
      )
      .toBeEnabled();
    await upload();
    await expect
      .element(page.getByRole("button", { name: saveName }))
      .toBeInTheDocument();
    assertWritten(await saveFrom());
  });

  test("loads an identity file and refuses a mismatched one with what to do", async () => {
    app.render(createElement(SigningIdentities));
    await expect
      .element(
        page.getByRole("button", { name: "Load an identity from a file" }),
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
      page.getByRole("button", { name: "Make a new identity" }),
    );
    await expect.element(nameField).toHaveAttribute("aria-invalid", "true");
    await expect
      .element(page.getByText("Enter a name for the identity."))
      .toBeInTheDocument();
    expect(document.activeElement).toBe(nameField.element());
    expect(page.getByText("The identity was not added").query()).toBeNull();
    await expect.element(saveControl).toBeInTheDocument();

    await userEvent.upload(
      fileInput(),
      new File(["x".repeat(MAX_SIGNING_IDENTITY_FILE_BYTES + 1)], "large.json"),
    );
    await expect
      .element(
        page.getByRole("alert").getByText(OVERSIZE_IDENTITY_FILE_MESSAGE),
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
          .getByRole("alert")
          .getByText("This file is not a signing identity file.", {
            exact: false,
          }),
      )
      .toBeInTheDocument();
    await expect
      .element(page.getByText('Made "County Health Dept"'))
      .toBeInTheDocument();
    expect((await saveOffered()).fingerprint).toBe(first);

    await makeIdentity("Lakeside Clinic");
    expect(page.getByText('Made "County Health Dept"').query()).toBeNull();
    expect(page.getByText("The identity was not added").query()).toBeNull();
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
      page.getByRole("heading", { name: "Signing identities" }).element(),
    );
  });

  test("a name the field refuses clears once it is edited", async () => {
    app.render(createElement(SigningIdentities));
    const nameField = page.getByRole("textbox", { name: "Name or agency" });
    await userEvent.click(
      page.getByRole("button", { name: "Make a new identity" }),
    );
    await expect.element(nameField).toHaveAttribute("aria-invalid", "true");
    await userEvent.fill(nameField, "County Health Dept");
    await expect.element(nameField).not.toHaveAttribute("aria-invalid", "true");
    expect(page.getByText("Enter a name for the identity.").query()).toBeNull();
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
          page
            .getByRole("list", { name: "Signing identities" })
            .getByRole("status"),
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
          page
            .getByRole("list", { name: "Signing identities" })
            .getByRole("status"),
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
          .getByText("Delete this identity? It cannot be undone here."),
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

  test("a v1 identity shows the upgrade note, and its upgrade offers a dual identity's file with a succession and keeps the old identity", async () => {
    const { identity: old } = await loadSigningIdentityFile(
      serializeSigningIdentity(
        await generateSigningIdentity("County Health Dept", { format: "v1" }),
      ),
    );
    app.render(createElement(SigningIdentities));
    await expect.element(page.getByText(UPGRADE_NOTE)).toBeInTheDocument();

    await userEvent.click(
      page.getByRole("button", { name: "Upgrade County Health Dept" }),
    );
    const dialog = page.getByRole("dialog");
    await expect
      .element(dialog.getByText("It has a new fingerprint.", { exact: false }))
      .toBeInTheDocument();
    await userEvent.click(dialog.getByRole("button", { name: "Upgrade" }));
    await expect
      .element(page.getByText('Upgraded "County Health Dept"'))
      .toBeInTheDocument();
    await expect
      .element(page.getByText("No saved exchange signs with it yet."))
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
    const written = await parseSigningIdentity(
      JSON.parse(downloads.captured[0].text),
    );
    expect(isDualCertificate(written.certificate)).toBe(true);
    expect(
      await computeCertificateFingerprint(written.succession!.certificate),
    ).toBe(old.fingerprint);

    const listing = await listSigningIdentities();
    expect(listing.map((entry) => entry.kind)).toEqual(["usable", "usable"]);
    await expect.element(page.getByText(UPGRADE_NOTE)).not.toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: "Upgrade County Health Dept" }))
      .not.toBeInTheDocument();
    expect((await getSigningIdentity(old.fingerprint))?.fingerprint).toBe(
      old.fingerprint,
    );
  });

  test("an upgrade shows the successor's fingerprint, and the list marks the replaced identity and names each control by the start of its fingerprint", async () => {
    const { identity: old } = await loadSigningIdentityFile(
      serializeSigningIdentity(
        await generateSigningIdentity("County Health Dept", { format: "v1" }),
      ),
    );
    app.render(createElement(SigningIdentities));
    await userEvent.click(
      page.getByRole("button", { name: "Upgrade County Health Dept" }),
    );
    await userEvent.click(
      page.getByRole("dialog").getByRole("button", { name: "Upgrade" }),
    );
    await expect
      .element(page.getByText('Upgraded "County Health Dept"'))
      .toBeInTheDocument();
    const successor = await getSuccessorOf(old.fingerprint);

    await expect
      .element(
        page
          .getByRole("status", { name: 'Upgraded "County Health Dept"' })
          .getByText(successor.fingerprint, { exact: true }),
      )
      .toBeInTheDocument();
    await expect
      .element(
        page.getByText(
          `Replaced by the upgraded identity whose fingerprint starts with ${fingerprintStart(successor.fingerprint)}`,
        ),
      )
      .toBeInTheDocument();
    expect(
      page.getByText("Replaced by the upgraded identity").elements(),
    ).toHaveLength(1);

    for (const identity of [old, successor]) {
      const start = `(${fingerprintStart(identity.fingerprint)})`;
      for (const action of [
        "Copy fingerprint of",
        "Save certificate of",
        "Delete",
      ])
        await expect
          .element(
            page.getByRole("button", {
              name: `${action} County Health Dept ${start}`,
            }),
          )
          .toBeInTheDocument();
    }
  });

  test("the replaced identity's delete confirmation no longer says partners refuse it, and the successor's still does", async () => {
    const { identity: old } = await loadSigningIdentityFile(
      serializeSigningIdentity(
        await generateSigningIdentity("County Health Dept", { format: "v1" }),
      ),
    );
    const { identity: successor } = await upgradeSigningIdentity(
      old.fingerprint,
    );
    app.render(createElement(SigningIdentities));
    const dialog = page.getByRole("dialog");

    await userEvent.click(
      page.getByRole("button", {
        name: `Delete County Health Dept (${fingerprintStart(old.fingerprint)})`,
      }),
    );
    await expect
      .element(
        dialog.getByText(
          `Delete "County Health Dept" (${fingerprintStart(old.fingerprint)})?`,
          { exact: false },
        ),
      )
      .toBeInTheDocument();
    await expect
      .element(
        dialog.getByText(
          `The upgraded identity whose fingerprint starts with ${fingerprintStart(successor.fingerprint)} stays in this browser. An exchange that still signs with this identity, saved or from an invitation you already sent, cannot sign once it is deleted. If you saved its file, you can load it again.`,
          { exact: true },
        ),
      )
      .toBeInTheDocument();
    expect(dialog.getByText("refuses it", { exact: false }).query()).toBeNull();
    await userEvent.click(dialog.getByRole("button", { name: "Cancel" }));

    await userEvent.click(
      page.getByRole("button", {
        name: `Delete County Health Dept (${fingerprintStart(successor.fingerprint)})`,
      }),
    );
    await expect
      .element(dialog.getByText("refuses it", { exact: false }))
      .toBeInTheDocument();
  });

  test("the mark is absent once the successor is deleted, and the upgrade is offered again", async () => {
    const { identity: old } = await loadSigningIdentityFile(
      serializeSigningIdentity(
        await generateSigningIdentity("County Health Dept", { format: "v1" }),
      ),
    );
    const { identity: successor } = await upgradeSigningIdentity(
      old.fingerprint,
    );
    app.render(createElement(SigningIdentities));
    await expect
      .element(
        page.getByText("Replaced by the upgraded identity", { exact: false }),
      )
      .toBeInTheDocument();

    await userEvent.click(
      page.getByRole("button", {
        name: `Delete County Health Dept (${fingerprintStart(successor.fingerprint)})`,
      }),
    );
    await userEvent.click(
      page.getByRole("dialog").getByRole("button", { name: "Delete" }),
    );

    await expect
      .element(page.getByRole("button", { name: "Upgrade County Health Dept" }))
      .toBeInTheDocument();
    expect(
      page
        .getByText("Replaced by the upgraded identity", { exact: false })
        .query(),
    ).toBeNull();
  });

  test("every identity choice marks the replaced identity and keeps it selectable, and not once its successor is gone", async () => {
    const { identity: old } = await loadSigningIdentityFile(
      serializeSigningIdentity(
        await generateSigningIdentity("County Health Dept", { format: "v1" }),
      ),
    );
    const { identity: successor } = await upgradeSigningIdentity(
      old.fingerprint,
    );
    const oldStart = fingerprintStart(old.fingerprint);
    const successorStart = fingerprintStart(successor.fingerprint);

    const chosen: Array<BrowserSigningChoice> = [];
    app.render(
      createElement(SignedReceiptCard, {
        choice: { kind: "on", identity: undefined },
        partyName: "County Health Dept",
        onChoice: (choice: BrowserSigningChoice) => chosen.push(choice),
      }),
    );
    await userEvent.click(
      page.getByRole("button", { name: /^Signed receipt/ }),
    );
    const select = page.getByRole("combobox", { name: "Sign as" });
    await expect
      .element(
        select.getByRole("option", {
          name: `County Health Dept (${oldStart}) (replaced)`,
        }),
      )
      .toBeInTheDocument();
    await expect
      .element(
        select.getByRole("option", {
          name: `County Health Dept (${successorStart})`,
          exact: true,
        }),
      )
      .toBeInTheDocument();
    await userEvent.selectOptions(select, old.fingerprint);
    expect(chosen.at(-1)).toMatchObject({
      kind: "on",
      identity: { fingerprint: old.fingerprint },
    });

    app.unmount();
    app.render(
      createElement(ImportSigningIdentityQuestion, {
        partyName: "County Health Dept",
        identityFile: undefined,
        onChoose: () => undefined,
        onCancel: () => undefined,
      }),
    );
    await expect
      .element(
        page.getByRole("button", {
          name: `Use the identity ${oldStart} (replaced)`,
        }),
      )
      .toBeInTheDocument();
    await expect
      .element(
        page.getByRole("button", {
          name: `Use the identity ${successorStart}`,
          exact: true,
        }),
      )
      .toBeInTheDocument();

    await deleteSigningIdentity(successor.fingerprint);
    app.unmount();
    app.render(
      createElement(ImportSigningIdentityQuestion, {
        partyName: "County Health Dept",
        identityFile: undefined,
        onChoose: () => undefined,
        onCancel: () => undefined,
      }),
    );
    await expect
      .element(
        page.getByRole("button", {
          name: `Use the identity ${oldStart}`,
          exact: true,
        }),
      )
      .toBeInTheDocument();
    expect(page.getByText("(replaced)", { exact: false }).query()).toBeNull();
  });

  test("while an upgrade runs, the dialog cannot be closed and make and load are withheld, and a failure is shown in the dialog", async () => {
    await loadSigningIdentityFile(
      serializeSigningIdentity(
        await generateSigningIdentity("County Health Dept", { format: "v1" }),
      ),
    );
    let release = (): void => undefined;
    upgradeGate.hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    upgradeGate.fail = new SigningIdentityRefusedError(UPGRADE_MISSING_MESSAGE);
    app.render(createElement(SigningIdentities));
    await userEvent.click(
      page.getByRole("button", { name: "Upgrade County Health Dept" }),
    );
    const dialog = page.getByRole("dialog");
    await userEvent.click(dialog.getByRole("button", { name: "Upgrade" }));

    await expect
      .element(dialog.getByRole("button", { name: "Cancel" }))
      .toBeDisabled();
    await expect
      .element(page.getByRole("button", { name: "Make a new identity" }))
      .toBeDisabled();
    await expect
      .element(
        page.getByRole("button", { name: "Load an identity from a file" }),
      )
      .toBeDisabled();
    await userEvent.keyboard("{Escape}");
    await expect.element(dialog).toBeInTheDocument();

    release();
    await expect
      .element(dialog.getByText(UPGRADE_MISSING_MESSAGE))
      .toBeInTheDocument();
    await expect
      .element(dialog.getByRole("button", { name: "Cancel" }))
      .toBeEnabled();
    await expect
      .element(page.getByRole("button", { name: "Make a new identity" }))
      .toBeEnabled();
    await expect
      .element(
        page.getByRole("button", { name: "Load an identity from a file" }),
      )
      .toBeEnabled();
  });
});
