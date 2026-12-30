/** Everything this origin keeps in the browser, with the page's URL. */
export async function keptInBrowser(): Promise<string> {
  const kept: Array<unknown> = [
    location.href,
    document.cookie,
    { ...localStorage },
    { ...sessionStorage },
  ];
  const settled = <T>(request: IDBRequest<T>) =>
    new Promise<T>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error("no result"));
    });
  for (const { name } of await indexedDB.databases()) {
    if (name === undefined) continue;
    const database = await settled(indexedDB.open(name));
    for (const store of database.objectStoreNames)
      kept.push(
        await settled(database.transaction(store).objectStore(store).getAll()),
      );
    database.close();
  }
  return JSON.stringify(kept, (_, value: unknown) =>
    value instanceof Uint8Array ? new TextDecoder().decode(value) : value,
  );
}
