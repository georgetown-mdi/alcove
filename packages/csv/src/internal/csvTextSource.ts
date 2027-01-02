import Papa from "papaparse";

import type { LocalFile } from "papaparse";

import { InternalConsistencyError } from "@alcove/errors/errors";

import {
  SPREADSHEET_SIGNATURE_BYTES,
  SpreadsheetFileError,
  hasSpreadsheetSignature,
} from "../spreadsheetFile.ts";

/**
 * The Node `Readable` members a CSV source is read through, duck-typed so
 * `@alcove/csv` needs no `node:stream` import (which would pull it into the
 * web bundle).
 */
type NodeByteSource = {
  on: (event: string, listener: (arg: never) => void) => unknown;
  removeListener?: (event: string, listener: (arg: never) => void) => unknown;
  pause?: () => unknown;
  resume?: () => unknown;
};

/** A `Blob` (a browser `File`) read through its web byte stream. */
type BlobByteSource = {
  stream: () => ReadableStream<Uint8Array>;
};

type Listener = (arg?: unknown) => void;

interface TextSourceDriver {
  start: (sink: DecodedCSVTextSource) => void;
  pause: () => void;
  resume: () => void;
  release: () => void;
}

/** What ends a row: an LF, alone or after a CR, or in a file of bare CRs a CR. */
export type CSVRowEnd = "\n" | "\r";

/**
 * The most characters read to find what ends a file's rows. It is the length
 * PapaParse's own guess looks at.
 */
export const ROW_END_SEARCH_CHARACTERS = 1024 * 1024;

/**
 * What ends the rows of the CSV that starts with `text`: an LF where one
 * appears outside a quoted cell in the first {@link ROW_END_SEARCH_CHARACTERS},
 * and PapaParse's guess where none does. `undefined` while `text` is too short
 * to tell; `complete` says no more follows. `delimiters` are the characters
 * that may separate cells. The answer depends on the file alone, never on how
 * it is split into chunks.
 */
export function csvRowEnd(
  text: string,
  delimiters: string,
  complete: boolean,
): CSVRowEnd | undefined {
  const searched = text.slice(0, ROW_END_SEARCH_CHARACTERS);
  const beforeCell = `\r\n${delimiters}`;
  for (let at = 0; at < searched.length; at++) {
    if (searched[at] === "\n") return "\n";
    if (searched[at] !== '"') continue;
    if (at > 0 && !beforeCell.includes(searched[at - 1])) continue;
    at = quotedCellEnd(searched, at);
  }
  if (!complete && text.length < ROW_END_SEARCH_CHARACTERS) return undefined;
  const guess = Papa.parse(searched, { delimiter: ",", preview: 1 }).meta
    .linebreak;
  return guess === "\r" ? "\r" : "\n";
}

/** The index of the quote that closes the cell opened at `start`, or the length
 * of `text` where none does. */
function quotedCellEnd(text: string, start: number): number {
  let quote = text.indexOf('"', start + 1);
  while (quote !== -1 && text[quote + 1] === '"')
    quote = text.indexOf('"', quote + 2);
  return quote === -1 ? text.length : quote;
}

/**
 * Placed after a CR that belongs to a value where the row reader could take it
 * for half of a CRLF: before a quote, and at the end of the file. A lone
 * surrogate, which never follows a CR in text decoded from UTF-8, so
 * {@link withoutCRMarks} removes the marks and nothing else.
 */
const CR_MARK = "\udc00";

/** `cell` as the file holds it, without the marks the text source placed. */
export function withoutCRMarks(cell: string): string {
  return cell.replaceAll(`\r${CR_MARK}`, "\r");
}

/**
 * The length of `text` without the white space after its last row end.
 * PapaParse reports a fault where a chunk ends between a closing quote and the
 * white space, a CR included, that may follow it.
 */
function lengthBeforeTrailingSpace(text: string, rowEnd: CSVRowEnd): number {
  let end = text.length;
  while (end > 0 && text[end - 1] !== rowEnd && text[end - 1].trim() === "")
    end--;
  return end;
}

/**
 * A CSV source decoded to text as one UTF-8 stream, in the `Readable` shape
 * PapaParse drives with its stream reader (`readable`, `read`, `on`, `pause`,
 * `resume`, `removeListener`), plus {@link open} to start reading and
 * {@link release} to stop.
 *
 * PapaParse decodes each chunk of a byte source on its own -- a Node `Buffer`
 * with `toString`, a `File` slice with `FileReader.readAsText` -- so a
 * multi-byte character split across two chunks becomes two U+FFFD. One
 * `TextDecoder` in streaming mode holds the partial character over to the next
 * chunk instead. Decoding is non-fatal: an invalid byte becomes U+FFFD, as it
 * did under PapaParse's own decode.
 *
 * The leading text is held back until {@link csvRowEnd} can tell what ends a
 * row, because a parse is given one line ending for the whole file.
 *
 * A source whose first bytes are a spreadsheet's or a zip file's fails with
 * {@link SpreadsheetFileError} before any text of it is delivered.
 */
export class DecodedCSVTextSource {
  private readonly driver: TextSourceDriver;
  private readonly delimiters: string;

  /** Read by PapaParse to select its stream reader. */
  readonly readable = true;
  private readonly listeners = new Map<string, Set<Listener>>();
  private readonly decoder = new TextDecoder("utf-8");
  /** The text not delivered yet: the start of the file until its row end is
   * known, then the white space at the end of the last chunk. */
  private held = "";
  private rowEnd: CSVRowEnd | undefined;
  private onOpen: ((rowEnd: CSVRowEnd, leading: string) => void) | undefined;
  private marked = false;
  /** The first bytes, until there are enough to tell a spreadsheet by. */
  private head: Array<number> | undefined = [];
  private released = false;

  constructor(driver: TextSourceDriver, delimiters: string) {
    this.driver = driver;
    this.delimiters = delimiters;
  }

  /** Whether any text delivered holds a mark {@link withoutCRMarks} removes. */
  get hasCRMarks(): boolean {
    return this.marked;
  }

  /**
   * Start the read. `onOpen` is called once, with what ends a row and the text
   * read so far, before any text is delivered: it registers the `data`, `end`
   * and `error` listeners. A failure before it goes to an `error` listener
   * registered earlier.
   */
  open(onOpen: (rowEnd: CSVRowEnd, leading: string) => void): void {
    this.onOpen = onOpen;
    this.driver.start(this);
  }

  /** Part of the `Readable` shape PapaParse checks for; data arrives by event. */
  read(): null {
    return null;
  }

  /** Register `listener`. */
  on(event: string, listener: Listener): this {
    let set = this.listeners.get(event);
    if (set === undefined) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(listener);
    return this;
  }

  /** Remove a listener {@link on} registered. */
  removeListener(event: string, listener: Listener): this {
    this.listeners.get(event)?.delete(listener);
    return this;
  }

  /** Stop delivering chunks until {@link resume}. */
  pause(): void {
    this.driver.pause();
  }

  /** Resume delivery after {@link pause}. */
  resume(): void {
    this.driver.resume();
  }

  /** Stop reading the underlying source; no event is delivered after this. */
  release(): void {
    if (this.released) return;
    this.released = true;
    this.driver.release();
  }

  /** Driver callback: one chunk of the source. */
  pushChunk(chunk: Uint8Array | string): void {
    if (this.released) return;
    if (this.head !== undefined && typeof chunk !== "string") {
      this.head.push(
        ...chunk.subarray(0, SPREADSHEET_SIGNATURE_BYTES - this.head.length),
      );
      if (hasSpreadsheetSignature(this.head)) {
        this.fail(new SpreadsheetFileError());
        this.release();
        return;
      }
      if (this.head.length >= SPREADSHEET_SIGNATURE_BYTES)
        this.head = undefined;
    }
    this.deliver(
      typeof chunk === "string"
        ? chunk
        : this.decoder.decode(chunk, { stream: true }),
      false,
    );
  }

  /** Driver callback: the source ended. */
  end(): void {
    if (this.released) return;
    this.deliver(this.decoder.decode(), true);
    this.emit("end");
  }

  /** Driver callback: the source failed. */
  fail(error: unknown): void {
    if (this.released) return;
    this.emit("error", error);
  }

  private deliver(added: string, last: boolean): void {
    let text = this.held + added;
    if (this.rowEnd === undefined) {
      this.rowEnd = csvRowEnd(text, this.delimiters, last);
      if (this.rowEnd === undefined) {
        this.held = text;
        return;
      }
      this.onOpen?.(this.rowEnd, text);
    }
    const end = last
      ? text.length
      : lengthBeforeTrailingSpace(text, this.rowEnd);
    this.held = text.slice(end);
    text = text.slice(0, end);
    if (this.rowEnd === "\n") text = this.withCRMarks(text, last);
    if (text !== "") this.emit("data", text);
  }

  private withCRMarks(text: string, last: boolean): string {
    let marked = text.includes('\r"')
      ? text.replaceAll('\r"', `\r${CR_MARK}"`)
      : text;
    if (last && marked.endsWith("\r")) marked += CR_MARK;
    if (marked !== text) this.marked = true;
    return marked;
  }

  private emit(event: string, arg?: unknown): void {
    if (this.released) return;
    const set = this.listeners.get(event);
    if (set === undefined) return;
    for (const listener of [...set]) listener(arg);
  }
}

function isNodeByteSource(file: unknown): file is NodeByteSource {
  return typeof (file as Partial<NodeByteSource>).on === "function";
}

function isBlobByteSource(file: unknown): file is BlobByteSource {
  return typeof (file as Partial<BlobByteSource>).stream === "function";
}

function nodeDriver(source: NodeByteSource) {
  let detach = (): void => undefined;
  return {
    start(sink: DecodedCSVTextSource): void {
      const onData = (chunk: Uint8Array | string): void =>
        sink.pushChunk(chunk);
      const onEnd = (): void => sink.end();
      const onError = (error: unknown): void => sink.fail(error);
      source.on("data", onData);
      source.on("end", onEnd);
      // The error listener stays attached after release, so a late source
      // error is not an unhandled `error` event.
      source.on("error", onError);
      detach = () => {
        source.removeListener?.("data", onData);
        source.removeListener?.("end", onEnd);
      };
    },
    pause: (): void => void source.pause?.(),
    resume: (): void => void source.resume?.(),
    release: (): void => detach(),
  };
}

function blobDriver(source: BlobByteSource) {
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let released = false;
  let paused = false;
  let pendingStep: (() => void) | undefined;
  return {
    start(sink: DecodedCSVTextSource): void {
      const activeReader = source.stream().getReader();
      reader = activeReader;
      const step = (): void => {
        if (released) return;
        if (paused) {
          pendingStep = step;
          return;
        }
        activeReader
          .read()
          .then(({ done, value }) => {
            if (released) return;
            if (done) {
              sink.end();
              return;
            }
            sink.pushChunk(value);
            step();
          })
          .catch((error: unknown) => sink.fail(error));
      };
      step();
    },
    pause: (): void => {
      paused = true;
    },
    resume: (): void => {
      paused = false;
      const next = pendingStep;
      pendingStep = undefined;
      next?.();
    },
    release: (): void => {
      released = true;
      reader?.cancel().catch(() => undefined);
    },
  };
}

/**
 * Wrap a CSV source in a {@link DecodedCSVTextSource}: a Node stream (the CLI's
 * file or stdin, the console server's opened input) or a `Blob` (the web app's
 * `File`). `delimiters` are the characters that may separate its cells.
 */
export function decodedCSVTextSource(
  file: LocalFile,
  delimiters: string,
): DecodedCSVTextSource {
  if (isNodeByteSource(file))
    return new DecodedCSVTextSource(nodeDriver(file), delimiters);
  if (isBlobByteSource(file))
    return new DecodedCSVTextSource(blobDriver(file), delimiters);
  throw new InternalConsistencyError("CSV source is not a stream or a File");
}
