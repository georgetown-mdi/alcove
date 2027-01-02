import {
  type CollectionTag,
  type Document,
  isScalar,
  Schema,
  type Tags,
} from "yaml";

const OMAP = "tag:yaml.org,2002:omap";

// The package exports neither tag, and its YAML 1.1 schema holds both.
const libraryTags = new Schema({ schema: "yaml-1.1" }).tags;
const libraryTag = (name: string): CollectionTag =>
  libraryTags.find((tag) => tag.tag === name) as CollectionTag;
const omap = libraryTag(OMAP);
const pairs = libraryTag("tag:yaml.org,2002:pairs");

/**
 * One parse's `!!omap` tag, which reads an ordered map as the library does and
 * refuses a repeated key by a set of the keys rather than a search of a list.
 *
 * Parse with `customTags`, then call `dropUnused`: the library's YAML 1.2
 * schema has the tag only once a document uses it, and both a written document
 * and a collection read as a key's text depend on the schema's tags.
 */
export function orderedMapTag() {
  let inUse = false;
  const tag: CollectionTag = {
    ...omap,
    resolve: (seq, onError, options) => {
      inUse = true;
      pairs.resolve?.(seq, onError, options);
      const keys = new Set<unknown>();
      for (const item of seq.items) {
        const { key } = item as { key: unknown };
        if (!isScalar(key)) continue;
        if (keys.has(key.value)) onError("repeated key in an ordered map");
        keys.add(key.value);
      }
      return Object.assign(new omap.nodeClass!(), seq);
    },
  };
  return {
    customTags: (tags: Tags): Tags => {
      const others = tags.filter((other) => other !== omap);
      if (others.length < tags.length) inUse = true;
      return [...others, tag];
    },
    dropUnused: ({ schema }: Document.Parsed): void => {
      if (!inUse) schema.tags = schema.tags.filter((other) => other !== tag);
    },
  };
}
