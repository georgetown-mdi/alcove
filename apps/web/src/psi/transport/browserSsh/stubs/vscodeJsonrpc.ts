// The browser bundle's `vscode-jsonrpc`, aliased in by apps/web/vite.config.ts.
// The SSH library uses only the events and cancellation classes below, written
// here so none of the package reaches the bundle: its main entry reads a
// `Buffer` global when it loads and requires Node modules. They behave as
// vscode-jsonrpc 4.0.0's do: docs/spec/DEPENDENCY_PINS.md, Upgrading the
// browser SSH client.

import { whenDiagnostic } from "../../../../utils/diagnostics";

/** A subscription or resource to release. */
export interface Disposable {
  dispose: () => void;
}

/** Builds a {@link Disposable}. */
export const Disposable = {
  /** A disposable that runs `dispose` when disposed. */
  create(dispose: () => void): Disposable {
    return { dispose };
  },
};

/**
 * Subscribes `listener`, called with `thisArgs` as `this`; the returned
 * subscription is also pushed onto `disposables` when given.
 */
export type Event<T> = (
  listener: (event: T) => unknown,
  thisArgs?: unknown,
  disposables?: Array<Disposable>,
) => Disposable;

const disposed: Disposable = Object.freeze({ dispose: () => {} });

/** Events nothing fires. */
export const Event = {
  /** Subscribes nothing. */
  None: Object.freeze((() => disposed) as Event<never>),
};

interface Subscriber<T> {
  listener: (event: T) => unknown;
  thisArgs: unknown;
}

/**
 * An event source. A listener's throw does not stop the others: it is shown
 * in diagnostic mode only, since its text can hold bytes the server sent.
 */
export class Emitter<T> {
  private subscribers: Array<Subscriber<T>> | undefined;
  private subscribe: Event<T> | undefined;

  /** Subscribe to this emitter's events. */
  get event(): Event<T> {
    this.subscribe ??= (listener, thisArgs, disposables) => {
      const subscriber: Subscriber<T> = { listener, thisArgs };
      (this.subscribers ??= []).push(subscriber);
      const subscription: Disposable = {
        dispose: () => {
          subscription.dispose = () => {};
          const index = this.subscribers?.indexOf(subscriber) ?? -1;
          if (index >= 0) this.subscribers!.splice(index, 1);
        },
      };
      if (Array.isArray(disposables)) disposables.push(subscription);
      return subscription;
    };
    return this.subscribe;
  }

  /** Call every listener subscribed when the call starts, in order. */
  fire(event: T): void {
    for (const { listener, thisArgs } of [...(this.subscribers ?? [])]) {
      try {
        listener.call(thisArgs, event);
      } catch (error) {
        whenDiagnostic(() => console.error(error));
      }
    }
  }

  /** Drop every listener. A later subscription starts a new list. */
  dispose(): void {
    this.subscribers = undefined;
  }
}

/** Whether an operation was asked to stop, and an event when it is. */
export interface CancellationToken {
  readonly isCancellationRequested: boolean;
  readonly onCancellationRequested: Event<unknown>;
}

/** The two fixed tokens, and a check for any token. */
export const CancellationToken = {
  /** Never cancelled. */
  None: Object.freeze({
    isCancellationRequested: false,
    onCancellationRequested: Event.None,
  }) as CancellationToken,
  /** Already cancelled; its event never fires. */
  Cancelled: Object.freeze({
    isCancellationRequested: true,
    onCancellationRequested: Event.None,
  }) as CancellationToken,
  /** Whether `value` has a token's shape. */
  is(value: unknown): value is CancellationToken {
    if (typeof value !== "object" || value === null) return false;
    const candidate = value as Partial<CancellationToken>;
    return (
      value === CancellationToken.None ||
      value === CancellationToken.Cancelled ||
      (typeof candidate.isCancellationRequested === "boolean" &&
        !!candidate.onCancellationRequested)
    );
  },
};

// A listener added after cancellation is called on a later turn, not at once.
const alreadyCancelled: Event<unknown> = Object.freeze(
  (
    listener: (event: unknown) => unknown,
    thisArgs?: unknown,
    disposables?: Array<Disposable>,
  ) => {
    const timer = setTimeout(() => listener.call(thisArgs, undefined), 0);
    const subscription = { dispose: () => clearTimeout(timer) };
    if (Array.isArray(disposables)) disposables.push(subscription);
    return subscription;
  },
);

class MutableToken implements CancellationToken {
  private cancelled = false;
  private emitter: Emitter<unknown> | undefined;

  cancel(): void {
    if (this.cancelled) return;
    this.cancelled = true;
    const emitter = this.emitter;
    this.emitter = undefined;
    emitter?.fire(undefined);
    emitter?.dispose();
  }

  get isCancellationRequested(): boolean {
    return this.cancelled;
  }

  get onCancellationRequested(): Event<unknown> {
    if (this.cancelled) return alreadyCancelled;
    return (this.emitter ??= new Emitter()).event;
  }
}

/** Makes a token and cancels it. */
export class CancellationTokenSource {
  private current: CancellationToken | undefined;

  /** This source's token, made on first use. */
  get token(): CancellationToken {
    return (this.current ??= new MutableToken());
  }

  /** Cancel the token, firing its event once. */
  cancel(): void {
    if (this.current === undefined) this.current = CancellationToken.Cancelled;
    else if (this.current instanceof MutableToken) this.current.cancel();
  }

  /** Cancels the token, as vscode-jsonrpc 4.0.0's does. */
  dispose(): void {
    this.cancel();
  }
}
