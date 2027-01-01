/** Every value this origin has at rest in the browser -- IndexedDB, local and
 * session storage, caches and cookies -- as one text a test can search for a
 * value that must not be stored. Blobs and buffers are read as text. A folder
 * in the origin's private file system is left out: it stands for a folder of
 * the operator's. */
export async function storedText(): Promise<string> {
  const parts = [
    document.cookie,
    ...[localStorage, sessionStorage].flatMap((storage) =>
      Object.entries(storage).flat().map(String),
    ),
  ];
  for (const { name } of await indexedDB.databases())
    if (name !== undefined) parts.push(...(await databaseText(name)));
  for (const name of await caches.keys()) {
    const cache = await caches.open(name);
    for (const request of await cache.keys())
      parts.push(
        request.url,
        (await (await cache.match(request))?.text()) ?? "",
      );
  }
  return parts.join("\n");
}

function answered<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("read failed"));
  });
}

async function databaseText(name: string): Promise<Array<string>> {
  const db = await answered(indexedDB.open(name));
  try {
    const stores = [...db.objectStoreNames];
    if (stores.length === 0) return [];
    const transaction = db.transaction(stores, "readonly");
    const values = await Promise.all(
      stores.flatMap((store) => [
        answered(transaction.objectStore(store).getAllKeys()),
        answered(transaction.objectStore(store).getAll()),
      ]),
    );
    return [await valueText(values)];
  } finally {
    db.close();
  }
}

async function valueText(value: unknown): Promise<string> {
  if (value instanceof Blob) return value.text();
  if (value instanceof ArrayBuffer || ArrayBuffer.isView(value))
    return new TextDecoder().decode(value);
  if (value instanceof Map || value instanceof Set)
    return valueText([...value]);
  if (Array.isArray(value))
    return (await Promise.all(value.map(valueText))).join("\n");
  if (typeof value === "object" && value !== null)
    return valueText(Object.entries(value));
  return String(value);
}
