import {
  createComponent,
  createContext,
  createEffect,
  createMemo,
  createSignal,
  getOwner,
  isDisposed,
  isHydrating,
  onCleanup,
  onSettled,
  Show,
  untrack,
  useContext,
  type Element,
} from 'solid-js';
import { bindClient, createHooks, type TogglySession } from './bindings.js';
import { createClient, type TogglyOptions, type TogglyEntityContext } from './client.js';
import type { TogglySnapshot } from './snapshot.js';
export * from './client.js';
export type { TogglySnapshot } from './snapshot.js';
export type { FeatureUsageScope } from '@ops-ai/toggly-client-telemetry';
export type Toggly = TogglySession;

/** Seed the signal synchronously for SSR. Only the browser settles and starts I/O. */
export function createToggly(
  options: TogglyOptions = {},
  initialSnapshot?: TogglySnapshot,
): Toggly {
  const owner = getOwner();
  if (!owner) throw new Error('createToggly must run inside a Solid owner');
  let disposed = false;
  let mounted = false;
  let unsubscribe = () => {};
  let client: ReturnType<typeof createClient> | undefined;
  // Register before construction so a synchronous diagnostic can dispose the owner.
  onCleanup(() => {
    disposed = true;
    unsubscribe();
    client?.dispose();
  });
  const created = createClient(options, initialSnapshot);
  client = created;
  if (disposed) {
    created.dispose();
    return bindClient(created, created.state, created.flags, () => {});
  }
  // A browser-only first render must not mount a negated branch before the
  // initial fetch starts. Hydration must reproduce the server's first render.
  const waiting = Boolean(
    options.appKey && !initialSnapshot && typeof window !== 'undefined' && !isHydrating(),
  );
  const [state, setState] = createSignal({ ...created.state(), loading: waiting });
  unsubscribe = created.subscribe((next) => setState(next));
  onSettled(() => {
    if (disposed) return;
    mounted = true;
    void created.refresh();
    if (!disposed) created.start();
  });
  const flags = createMemo(() => state().definitions);
  return bindClient(created, state, flags, (snapshot) => {
    if (disposed) return;
    created.hydrate(snapshot);
    if (mounted && !disposed) void created.refresh();
  });
}

const Context = createContext<Toggly | null>(null);

export function TogglyProvider(
  props: Readonly<{ config?: TogglyOptions; snapshot?: TogglySnapshot; children?: Element }>,
): Element {
  const owner = getOwner();
  let previous = untrack(() => props.snapshot);
  const toggly = createToggly(props.config, previous);
  if (owner && isDisposed(owner)) return null;
  createEffect(
    () => props.snapshot,
    (next) => {
      if (next && next !== previous) {
        previous = next;
        toggly.hydrate(next);
      }
    },
  );
  return createComponent(Context, {
    value: toggly,
    get children() {
      return props.children;
    },
  });
}

export function useToggly(): Toggly {
  const toggly = useContext(Context);
  if (!toggly) throw new Error('useToggly requires TogglyProvider');
  return toggly;
}

export const { useFeatureFlag, useFeatureFlags, useVariant } = createHooks(useToggly);

export interface FeatureProps {
  feature: string | readonly string[];
  requirement?: 'all' | 'any';
  negate?: boolean;
  entity?: TogglyEntityContext;
  loading?: Element;
  children?: Element;
}

/** Let Solid own each branch and defer reading children until the gate opens. */
export function Feature(props: Readonly<FeatureProps>): Element {
  const toggly = useToggly();
  return Show({
    get when() {
      return !toggly.loading();
    },
    get fallback() {
      return props.loading;
    },
    get children() {
      return Show({
        get when() {
          return toggly.evaluate(
            typeof props.feature === 'string' ? [props.feature] : props.feature,
            props.requirement,
            props.negate,
            props.entity,
          );
        },
        get children() {
          return props.children;
        },
      });
    },
  });
}
