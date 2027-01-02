import { expect, test } from "vitest";

import {
  DEFAULT_LINKAGE_RULE_SET,
  getDefaultLinkageTerms,
} from "@alcove/standardization/builtInLinkageTerms";
import {
  STANDARDIZATION_FUNCTION_NAMES,
  fieldSourceColumnTypes,
  matchedFieldColumns,
} from "@alcove/standardization/standardization";
import {
  describeParamFields,
  descriptorFor,
} from "@alcove/standardization/standardizationStepParams";
import {
  disclosedColumnNames,
  inferMetadata,
} from "@alcove/linkage-terms/metadata";
import { decideLinkageTermsVerdict } from "@alcove/standardization/linkageSatisfiability";
import { deriveAcceptedLinkageTerms } from "@alcove/standardization/acceptedLinkageTerms";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultStandardization } from "@alcove/standardization/builtInStandardization";

import {
  buildManagedExchangeRecord,
  composeManagedExchangeFile,
} from "@psi/managed/managedRecordBuild";
import {
  emptiedParamValue,
  isFanOutFunction,
} from "@psi/standardizationAuthoring";
import {
  fieldsRead,
  managedInputHeaderOf,
  managedMetadataOver,
} from "@psi/managed/managedTermsColumns";
import {
  managedFieldLines,
  withManagedFieldChoice,
} from "@psi/managed/managedTermsFieldChoices";
import {
  managedKeysShown,
  managedMatchingEdited,
  managedMatchingOf,
  managedTypesToAdd,
  openManagedMatchingEdit,
  withManagedBuiltInKeys,
  withManagedColumnsFound,
  withManagedFieldStopped,
  withManagedKeyEnabled,
  withManagedKeyMoved,
  withManagedKeysAuthored,
  withManagedTypeAdded,
} from "@psi/managed/managedMatchingEdit";
import { decideManagedTermsChange } from "@psi/managed/managedTermsDecision";

import type {
  LinkageField,
  LinkageKey,
  LinkageKeyElement,
  LinkageTerms,
  TransformStep,
} from "@alcove/linkage-terms/linkageTermsSchema";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import type { ManagedExchangeRecord } from "@psi/managed/managedExchangeRecord";
import type { ManagedInputHeader } from "@psi/managed/managedTermsColumns";
import type { ManagedMatchingEdit } from "@psi/managed/managedMatchingEdit";
import type { Metadata } from "@alcove/linkage-terms/metadata";
import type { SemanticType } from "@alcove/linkage-terms/semanticType";
import type { Standardization } from "@alcove/linkage-terms/standardizationSchema";

const NAMED = ["first_name", "last_name", "dob", "ssn"];
const FILE = [...NAMED, "maiden", "cell", "member", "zip", "notes", "daytime"];
const SEEDS = 150;

/** A repeatable stream of numbers from 0 up to, not including, 1. */
const numbersFrom = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let mixed = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
  return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
};

const linkage = (name: string, type: SemanticType): Metadata[number] => ({
  name,
  type,
  role: "linkage",
  isPayload: false,
});

function renamedTerms(terms: LinkageTerms, names: Map<string, string>) {
  const to = (name: string) => names.get(name) ?? name;
  return {
    ...terms,
    linkageFields: terms.linkageFields.map((field) => ({
      ...field,
      name: to(field.name),
    })),
    linkageKeys: terms.linkageKeys.map((key): LinkageKey => ({
      ...key,
      elements: key.elements.map((element) => ({
        ...element,
        field: to(element.field),
      })),
      ...(key.swap !== undefined && {
        swap: [to(key.swap[0]), to(key.swap[1])] as [string, string],
      }),
    })),
  };
}

/** What a generated document is an example of. */
interface Shape {
  crossType: boolean;
  noColumns: boolean;
  noCleaning: boolean;
  twoOfOneType: boolean;
  unreadLastFour: boolean;
}

/** A stored exchange a run over the file can use, or `undefined`. */
function exchangeFrom(
  seed: number,
):
  | { record: ManagedExchangeRecord; shape: Shape; next: () => number }
  | undefined {
  const next = numbersFrom(seed);
  const chance = (odds: number) => next() < odds;
  const pick = <T>(from: ReadonlyArray<T>): T =>
    from[Math.floor(next() * from.length)];

  const declares = chance(0.75);
  const own: Metadata = [
    ...inferMetadata(NAMED, []),
    ...(chance(0.4) ? [linkage("maiden", "last_name")] : []),
    ...(chance(0.4) ? [linkage("cell", "phone_number")] : []),
    ...(chance(0.3) ? [linkage("member", "common_id")] : []),
    { name: "notes", type: "other", role: "payload", isPayload: true },
    { name: "daytime", type: "other", role: "ignored", isPayload: false },
  ];
  if (declares && chance(0.15)) own[0] = { ...own[0], type: "other" };
  const metadata = declares ? own : undefined;
  const matched = managedMetadataOver(metadata, FILE).filter(
    ({ role }) => role === "linkage",
  );

  let terms: LinkageTerms = deriveAcceptedLinkageTerms(
    getDefaultLinkageTerms("Agency A", inferMetadata(NAMED, [])),
    "Agency B",
  );
  const kept = chance(0.5) ? 0.6 : 1;
  const lastFour = !chance(0.25);
  terms = {
    ...terms,
    linkageKeys: terms.linkageKeys.filter(
      ({ elements }) =>
        chance(kept) &&
        (lastFour || elements.every(({ field }) => field !== "ssn4")),
    ),
  };
  const extra: Array<LinkageField> = [
    ...(chance(0.25)
      ? [{ name: "other_last", type: "last_name" as const }]
      : []),
    ...(chance(0.15) ? [{ name: "phone", type: "phone_number" as const }] : []),
    ...(chance(0.15)
      ? [{ name: "member_id", type: "common_id" as const }]
      : []),
  ];
  terms = {
    ...terms,
    linkageFields: [...terms.linkageFields, ...extra],
    linkageKeys: [
      ...terms.linkageKeys,
      ...extra
        .filter(() => chance(0.7))
        .map(({ name }) => ({
          name: `by ${name}`,
          elements: [{ field: name }, { field: "date_of_birth" }],
        })),
    ],
  };
  if (chance(0.3))
    terms = renamedTerms(
      terms,
      new Map(
        chance(0.3)
          ? [
              ["last_name", "first_name"],
              ["first_name", "last_name"],
            ]
          : [
              ["last_name", "surname"],
              ["ssn4", "last_four"],
            ],
      ),
    );
  if (declares) terms = { ...terms, payload: { send: [{ name: "notes" }] } };

  const builtIn = getDefaultStandardization([...matched], terms);
  const standardization: Standardization | undefined = chance(0.2)
    ? undefined
    : terms.linkageFields.flatMap((field): Standardization => {
        if (chance(0.2)) return [];
        const usual = builtIn.find(({ output }) => output === field.name);
        const readable = matched.filter(({ type }) =>
          fieldSourceColumnTypes(field.type).includes(type),
        );
        return [
          {
            output: field.name,
            input: pick(
              chance(0.2) || readable.length === 0 ? matched : readable,
            ).name,
            steps:
              usual !== undefined && chance(0.5)
                ? usual.steps
                : [{ function: "to_upper_case" }],
          },
        ];
      });
  if (
    terms.linkageKeys.length === 0 ||
    !decideLinkageTermsVerdict(FILE, terms, standardization, metadata)
      .fullySatisfied
  )
    return undefined;
  const typeOf = new Map(matched.map(({ name, type }) => [name, type]));
  const read = fieldsRead(terms);
  return {
    record: buildManagedExchangeRecord({
      label: "Riverbend quarterly",
      exchangeFile: composeManagedExchangeFile({
        connection: { channel: "webrtc", host: "signaling.example.org" },
        linkageTerms: terms,
        ...(metadata !== undefined && { metadata }),
        ...(standardization !== undefined && { standardization }),
      }),
      side: "acceptor",
      sharedSecret: generateSharedSecret(),
    }),
    shape: {
      crossType: (standardization ?? []).some(({ output, input }) => {
        const { type } = terms.linkageFields.find(
          ({ name }) => name === output,
        )!;
        return !fieldSourceColumnTypes(type).includes(typeOf.get(input)!);
      }),
      noColumns: metadata === undefined,
      noCleaning: standardization === undefined,
      twoOfOneType: extra.some(({ type }) => type === "last_name"),
      unreadLastFour: terms.linkageFields.some(
        ({ name, type }) => type === "ssn4" && !read.has(name),
      ),
    },
    next,
  };
}

const storing = (
  record: ManagedExchangeRecord,
  edit: ManagedMatchingEdit,
  header: ManagedInputHeader,
): ExchangeSpec =>
  decideManagedTermsChange(
    record,
    {
      scope: "own",
      before: record.exchangeFile,
      matching: managedMatchingOf(edit, record.exchangeFile.linkageTerms),
      choices: edit.choices,
    },
    header,
  ).exchangeFile;

/** What a run reads each field from, and cleans it with. */
const usedBy = ({ linkageTerms, metadata, standardization }: ExchangeSpec) => {
  const columns = matchedFieldColumns(
    managedMetadataOver(metadata, FILE),
    linkageTerms,
    standardization,
  );
  return new Map(
    [...fieldsRead(linkageTerms)].map((name) => [
      name,
      JSON.stringify([
        columns.get(name),
        standardization?.find(({ output }) => output === name),
      ]),
    ]),
  );
};

/** Every single edit the page offers of `opened`, each with its opposite. */
function editsOf(
  opened: ManagedMatchingEdit,
  { exchangeFile }: ManagedExchangeRecord,
  header: ManagedInputHeader,
  next: () => number,
): Array<{
  name: string;
  edited: ManagedMatchingEdit;
  undone: ManagedMatchingEdit;
  /** The fields the edit names, beside those its keys start to read. */
  fields?: Array<string>;
  /** The field the edit stops matching on. */
  stops?: string;
}> {
  const stored = exchangeFile.linkageTerms;
  const found = (edit: ManagedMatchingEdit) =>
    withManagedColumnsFound(edit, exchangeFile, header);
  const shown = managedKeysShown(opened);
  const at = Math.floor(next() * shown.length);
  const turned = found(withManagedKeyEnabled(opened, at, !shown[at].enabled));
  const last = shown.length - 1;
  const moved = withManagedKeyMoved(opened, Math.min(at, last - 1), 1);
  const added = managedTypesToAdd(opened, stored).map((type) => {
    const edited = found(withManagedTypeAdded(opened, stored, type));
    return {
      name: `add ${type}`,
      edited,
      undone: {
        ...edited,
        keys: edited.keys.map((entry) => ({
          ...entry,
          enabled: stored.linkageKeys.includes(entry.key),
        })),
      },
    };
  });
  const stopped = managedFieldLines(exchangeFile, stored, header)
    .filter(({ conditionOnly }) => !conditionOnly)
    .map(({ field: { name } }) => {
      const edited = withManagedFieldStopped(opened, name);
      return {
        name: `stop ${name}`,
        edited,
        undone: {
          ...edited,
          keys: edited.keys.map((entry, index) => ({
            ...entry,
            enabled: opened.keys[index].enabled,
          })),
        },
        stops: name,
      };
    });
  const authored = withManagedKeysAuthored(
    opened,
    shown.map((entry, index) =>
      index === at
        ? { ...entry, key: { ...entry.key, name: "renamed" } }
        : entry,
    ),
  );
  const lines = managedFieldLines(exchangeFile, stored, header);
  const chosen = lines.flatMap((line) => {
    const to = line.columnChoices.find((column) => column !== line.column);
    if (to === undefined || line.column === undefined) return [];
    const field = line.field.name;
    const choices = [{ field, column: to }];
    return [
      {
        name: `choose ${field}`,
        edited: { ...opened, choices },
        undone: {
          ...opened,
          choices: withManagedFieldChoice(choices, {
            field,
            column: line.column,
          }),
        },
        fields: [field],
      },
    ];
  });
  return [
    { name: "nothing", edited: opened, undone: opened },
    {
      name: "turn a key",
      edited: turned,
      undone: withManagedKeyEnabled(turned, at, shown[at].enabled),
    },
    ...(last > 0
      ? [
          {
            name: "move a key",
            edited: moved,
            undone: withManagedKeyMoved(moved, Math.min(at, last - 1) + 1, -1),
          },
        ]
      : []),
    ...(opened.floor === undefined
      ? []
      : ([95, 99] as const).map((floor) => ({
          name: `floor ${String(floor)}`,
          edited: found({ ...opened, floor }),
          undone: { ...opened, floor: opened.floor },
        }))),
    {
      name: "strategy",
      edited: {
        ...opened,
        linkageStrategy:
          opened.linkageStrategy === "cascade" ? "single-pass" : "cascade",
      },
      undone: opened,
    },
    {
      name: "duplicates",
      edited: { ...opened, deduplicate: !opened.deduplicate },
      undone: opened,
    },
    { name: "rename a key", edited: authored, undone: opened },
    {
      name: "built-in rules",
      edited: found(withManagedBuiltInKeys(opened, stored)),
      undone: opened,
    },
    ...added,
    ...stopped,
    ...chosen,
  ];
}

const MATCHING_PARTS = [
  "linkageFields",
  "linkageKeys",
  "linkageStrategy",
  "deduplicate",
];

test("each edit changes only what it names, and its opposite gives the stored exchange back", () => {
  const seen = new Map<string, number>();
  const count = (name: string) => seen.set(name, (seen.get(name) ?? 0) + 1);
  for (let seed = 0; seed < SEEDS; seed++) {
    const made = exchangeFrom(seed);
    if (made === undefined) continue;
    const { record, shape, next } = made;
    for (const [name, holds] of Object.entries(shape)) if (holds) count(name);
    const header = managedInputHeaderOf(record.exchangeFile, FILE, () => []);
    const opened = openManagedMatchingEdit(record.exchangeFile.linkageTerms);
    // The change is made over the stored document and the columns a run finds.
    const stored = storing(record, opened, header);
    count(opened.floor === undefined ? "authored" : "guided");
    const usedBefore = usedBy(stored);

    for (const { name, edited, undone, fields = [], stops } of editsOf(
      opened,
      record,
      header,
      next,
    )) {
      const about = `seed ${String(seed)}, ${name}`;
      count(name.split(" ")[0]);
      if (
        managedMatchingOf(edited, stored.linkageTerms).linkageKeys.length === 0
      )
        continue;
      const after = storing(record, edited, header);
      expect(JSON.stringify(storing(record, undone, header)), about).toBe(
        JSON.stringify(stored),
      );

      const { linkageTerms, metadata, standardization, ...rest } = after;
      const {
        linkageTerms: termsBefore,
        metadata: metadataBefore,
        standardization: _cleaningBefore,
        ...restBefore
      } = stored;
      expect(rest, about).toEqual(restBefore);
      if (stops !== undefined)
        expect(linkageTerms.linkageKeys, about).toEqual(
          termsBefore.linkageKeys.filter(({ elements }) =>
            elements.every(({ field }) => field !== stops),
          ),
        );
      const changedParts = Object.keys(termsBefore).filter(
        (part) =>
          JSON.stringify(linkageTerms[part as keyof LinkageTerms]) !==
          JSON.stringify(termsBefore[part as keyof LinkageTerms]),
      );
      const names = {
        strategy: ["linkageStrategy"],
        duplicates: ["deduplicate"],
        choose: [],
        nothing: [],
      }[name.split(" ")[0]];
      expect(changedParts, about).toEqual(
        names ?? changedParts.filter((part) => MATCHING_PARTS.includes(part)),
      );
      expect(metadata === undefined, about).toBe(metadataBefore === undefined);
      expect(standardization === undefined, about).toBe(shape.noCleaning);
      expect(disclosedColumnNames(metadata ?? []), about).toEqual(
        disclosedColumnNames(metadataBefore ?? []),
      );

      const usedAfter = usedBy(after);
      for (const [field, used] of usedBefore) {
        if (fields.includes(field) || !usedAfter.has(field)) continue;
        expect(usedAfter.get(field), `${about}, ${field}`).toBe(used);
        expect(
          linkageTerms.linkageFields.find((held) => held.name === field),
        ).toEqual(
          termsBefore.linkageFields.find((held) => held.name === field),
        );
      }
      const columnOf = (used: string | undefined) =>
        JSON.parse(used ?? "[]")[0];
      const columnsNamed = new Set([
        ...edited.choices.flatMap(({ field, column }) => [
          column,
          columnOf(usedBefore.get(field)),
        ]),
        ...[...usedAfter].flatMap(([field, used]) =>
          usedBefore.has(field) ? [] : [columnOf(used)],
        ),
      ]);
      const untouched = (columns: Metadata | undefined) =>
        columns?.filter((column) => !columnsNamed.has(column.name));
      // Without stored columns or cleaning, the edited terms decide which
      // columns beside the fields' own are found.
      if (!(shape.noColumns && shape.noCleaning))
        expect(untouched(metadata), about).toEqual(untouched(metadataBefore));
    }
  }
  for (const [name, least] of Object.entries({
    crossType: 15,
    noColumns: 15,
    noCleaning: 8,
    twoOfOneType: 15,
    unreadLastFour: 15,
    authored: 30,
    guided: 20,
    choose: 70,
    add: 35,
    stop: 100,
  }))
    expect(seen.get(name) ?? 0, name).toBeGreaterThan(least);
}, 120_000);

/** The parameters a step cannot do without. */
const NEEDED: Partial<Record<string, Record<string, unknown>>> = {
  substring: { start: 1, length: 2 },
  pad_left: { length: 5 },
  split_on: { delimiter: "-" },
};

/** What each control of a step writes once set and, where that is not what
 * {@link emptiedParamValue} gives, once unset again. */
const CONTROLS = {
  number: { set: 3, unset: undefined },
  enum: { set: "soundex", unset: "soundex" },
  stringArray: { set: ["9"] },
  boolean: { set: true, unset: false },
  string: { set: "x" },
};

/** A stored exchange whose first key reads `element`, and what the section
 * stores of that key authored as `next`. */
function authoring(element: LinkageKeyElement) {
  const base = getDefaultLinkageTerms("Agency A", inferMetadata(NAMED, []));
  const { exchangeFile, ...record } = buildManagedExchangeRecord({
    label: "Riverbend quarterly",
    exchangeFile: composeManagedExchangeFile({
      connection: { channel: "webrtc", host: "signaling.example.org" },
      linkageTerms: {
        ...base,
        linkageKeys: [
          { name: "written here", elements: [element, { field: "ssn" }] },
          ...base.linkageKeys,
        ],
      },
      metadata: inferMetadata(NAMED, []),
    }),
    side: "inviter",
    sharedSecret: generateSharedSecret(),
  });
  const { linkageTerms } = exchangeFile;
  const opened = openManagedMatchingEdit(linkageTerms);
  const editedTo = (next: LinkageKeyElement) =>
    withManagedKeysAuthored(
      opened,
      opened.keys.map((entry, at) =>
        at === 0
          ? {
              ...entry,
              key: { ...entry.key, elements: [next, { field: "ssn" }] },
            }
          : entry,
      ),
    );
  return {
    stored: exchangeFile,
    opened,
    storing: (edit: ManagedMatchingEdit) =>
      storing(
        { exchangeFile, ...record },
        edit,
        managedInputHeaderOf(exchangeFile, FILE, () => []),
      ),
    editedTo,
    isEdited: (next: LinkageKeyElement) =>
      managedMatchingEdited(editedTo(next), linkageTerms),
  };
}

/** `step` with `param` written as the step editor writes it. */
function withParam(
  { function: name, params }: TransformStep,
  param: string,
  value: unknown,
): TransformStep {
  const { [param]: _, ...others } = params ?? {};
  const next = value === undefined ? others : { ...others, [param]: value };
  return Object.keys(next).length > 0
    ? { function: name, params: next }
    : { function: name };
}

test("each control of the step editor, set and unset, gives the stored exchange back, but for a cleared text the step needs", () => {
  const stays: Array<string> = [];
  let covered = 0;
  for (const name of STANDARDIZATION_FUNCTION_NAMES) {
    const descriptor = descriptorFor(name)!;
    if (descriptor.tier !== "standard" && !isFanOutFunction(name)) continue;
    for (const field of describeParamFields(descriptor)) {
      const { key: param, kind, defaultValue } = field;
      const control = CONTROLS[kind];
      const { set } = control;
      const unset =
        "unset" in control
          ? control.unset
          : emptiedParamValue(descriptor, field, undefined);
      const step = { function: name, params: NEEDED[name] };
      const unstated = withParam(step, param, undefined);
      const about = `${name} ${param}`;
      covered++;

      // A number a step needs is stated in every stored exchange.
      const required = NEEDED[name]?.[param];
      const from =
        required === undefined ? unstated : withParam(step, param, required);
      const element = { field: "last_name", transform: [from] };
      const {
        stored,
        opened,
        storing: store,
        editedTo,
        isEdited,
      } = authoring(element);
      const text = JSON.stringify(stored);
      const to = (value: unknown): LinkageKeyElement => ({
        ...element,
        transform: [withParam(from, param, value)],
      });
      expect(JSON.stringify(store(opened)), about).toBe(text);
      if (kind !== "enum") expect(isEdited(to(set)), about).toBe(true);
      if (required === undefined && !isEdited(to(unset)))
        expect(JSON.stringify(store(editedTo(to(unset)))), about).toBe(text);
      else if (kind === "string") stays.push(about);
      const back = required ?? defaultValue;
      if (back !== undefined)
        expect(JSON.stringify(store(editedTo(to(back)))), about).toBe(text);

      // A stored exchange that states the value keeps stating it.
      if (defaultValue === undefined) continue;
      const stating = authoring(to(defaultValue));
      expect(JSON.stringify(stating.stored), about).not.toBe(text);
      for (const edit of [
        stating.opened,
        stating.editedTo(to(defaultValue)),
        stating.editedTo(to(undefined)),
      ])
        expect(JSON.stringify(stating.storing(edit)), about).toBe(
          JSON.stringify(stating.stored),
        );
    }
  }
  expect(covered).toBe(12);
  expect(stays).toEqual(["split_on delimiter"]);
});

test.each([
  ["coalesce", "default"],
  ["null_if", "value"],
])(
  "a stored %s whose %s is the empty text states it again once another is typed and cleared",
  (name, param) => {
    const descriptor = descriptorFor(name)!;
    const field = describeParamFields(descriptor).find(
      ({ key }) => key === param,
    )!;
    const element = (value: unknown): LinkageKeyElement => ({
      field: "last_name",
      transform: [withParam({ function: name }, param, value)],
    });
    const {
      stored,
      storing: store,
      editedTo,
      isEdited,
    } = authoring(element(""));
    expect(isEdited(element("x"))).toBe(true);
    const cleared = element(emptiedParamValue(descriptor, field, ""));
    expect(JSON.stringify(store(editedTo(cleared)))).toBe(
      JSON.stringify(stored),
    );
  },
);

test("an entry added to a stored null_if's list beside its value, and removed, gives the stored exchange back", () => {
  const descriptor = descriptorFor("null_if")!;
  const element = (values: unknown): LinkageKeyElement => ({
    field: "last_name",
    transform: [
      withParam(
        { function: "null_if", params: { value: "NONE" } },
        "values",
        values,
      ),
    ],
  });
  const { stored, storing: store, editedTo } = authoring(element(undefined));
  const removed = emptiedParamValue(
    descriptor,
    { key: "values", kind: "stringArray" },
    undefined,
  );
  expect(JSON.stringify(store(editedTo(element(removed))))).toBe(
    JSON.stringify(stored),
  );
});

test("a transform added and removed, and an alias typed and cleared, give the stored exchange back", () => {
  const field = "last_name";
  for (const [element, set, unset] of [
    [{ field }, { transform: [{ function: "zip3" }] }, {}],
    [{ field, transform: [] }, { transform: [{ function: "zip3" }] }, {}],
    [{ field }, { name: "again" }, {}],
    [{ field, name: field }, { name: "again" }, {}],
  ] as Array<
    [LinkageKeyElement, Partial<LinkageKeyElement>, Partial<LinkageKeyElement>]
  >) {
    const {
      stored,
      opened,
      storing: store,
      editedTo,
      isEdited,
    } = authoring(element);
    const about = JSON.stringify(element);
    expect(isEdited({ field, ...set }), about).toBe(true);
    for (const edit of [opened, editedTo({ field, ...unset })])
      expect(JSON.stringify(store(edit)), about).toBe(JSON.stringify(stored));
  }
});

test("a key moved and edited to the same effect is stored as it was written, in its new place", () => {
  const { stored, editedTo } = authoring({ field: "last_name", transform: [] });
  const { linkageTerms } = stored;
  const moved = withManagedKeyMoved(editedTo({ field: "last_name" }), 0, 1);
  const [first, second, ...rest] = linkageTerms.linkageKeys;
  expect(managedMatchingOf(moved, linkageTerms).linkageKeys).toEqual([
    second,
    first,
    ...rest,
  ]);
});

test("a line taken away with its last key comes back with the column chosen for it", () => {
  const columns = [...NAMED, "phone", "mobile"];
  const exchangeFile = composeManagedExchangeFile({
    connection: { channel: "webrtc", host: "signaling.example.org" },
    linkageTerms: getDefaultLinkageTerms(
      "Agency A",
      inferMetadata([...NAMED, "phone"], []),
    ),
    metadata: inferMetadata([...NAMED, "phone"], []),
  });
  const { linkageTerms } = exchangeFile;
  const header = { columns };
  const lineOf = (edit: ManagedMatchingEdit) =>
    managedFieldLines(
      exchangeFile,
      { ...linkageTerms, ...managedMatchingOf(edit, linkageTerms) },
      header,
      edit.choices,
    ).find(({ field }) => field.type === "phone_number");
  const chosen: ManagedMatchingEdit = {
    ...openManagedMatchingEdit(linkageTerms),
    choices: [{ field: "phone_number", column: "mobile" }],
  };
  const turned = (enabled: boolean) => (edit: ManagedMatchingEdit) => ({
    ...edit,
    keys: edit.keys.map((entry) =>
      entry.key.elements.some(({ field }) => field === "phone_number")
        ? { ...entry, enabled }
        : entry,
    ),
  });
  const without = turned(false)(chosen);
  expect(lineOf(chosen)?.column).toBe("mobile");
  expect(lineOf(without)).toBeUndefined();
  expect(lineOf(turned(true)(without))).toEqual(lineOf(chosen));
});

test("the built-in fields are each named for their type, as the built-in keys are read", () => {
  for (const { name, type } of DEFAULT_LINKAGE_RULE_SET.linkageFields)
    expect(name).toBe(type);
});
