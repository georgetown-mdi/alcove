/**
 * What a screen reader is given to announce politely from here on: the text of
 * each `role="status"` region at every change made inside it. A region added
 * to the page together with its text changes nothing inside itself, so its text
 * is not heard, as screen readers often leave it unannounced.
 */
export function listenForStatus(): {
  /** The texts heard so far, oldest first. */
  heard: () => Array<string>;
  stop: () => void;
} {
  const texts: Array<string> = [];
  const record = (changes: ReadonlyArray<MutationRecord>) => {
    const regions = new Set<Element>();
    for (const { target } of changes) {
      const element = target instanceof Element ? target : target.parentElement;
      const region = element?.closest('[role="status"]');
      if (region?.isConnected === true) regions.add(region);
    }
    for (const { textContent } of regions)
      if (textContent !== "") texts.push(textContent);
  };
  const observer = new MutationObserver(record);
  observer.observe(document.body, {
    childList: true,
    characterData: true,
    subtree: true,
  });
  return {
    heard: () => {
      record(observer.takeRecords());
      return [...texts];
    },
    stop: () => observer.disconnect(),
  };
}
