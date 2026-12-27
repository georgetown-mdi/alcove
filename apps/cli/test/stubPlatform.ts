/** Make `process.platform` read `platform`; the function returned undoes it. */
export function setPlatform(platform: NodeJS.Platform): () => void {
  const real = Object.getOwnPropertyDescriptor(process, "platform")!;
  Object.defineProperty(process, "platform", { ...real, value: platform });
  return () => {
    Object.defineProperty(process, "platform", real);
  };
}
