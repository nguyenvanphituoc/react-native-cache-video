/** A small stand-in for React's hooks (the repo has no renderer): state kept by
 * call order, effects with deps and cleanups, unmount. A test file puts it in
 * place with `jest.mock('react', () => require('../__mock__/mini-react').mockReact())`. */
type Slot = any;

const runtime: { current: any } = { current: undefined };

export function mockReact() {
  const slot = () => {
    const c = runtime.current;
    return [c, c.index++] as const;
  };
  return {
    ...jest.requireActual('react'),
    useState: (initial: any) => {
      const [c, i] = slot();
      c.slots[i] ??= {
        value: typeof initial === 'function' ? initial() : initial,
      };
      return [
        c.slots[i].value,
        (value: unknown) => {
          if (c.slots[i].value !== value) {
            c.slots[i].value = value;
            queueMicrotask(c.render);
          }
        },
      ];
    },
    useRef: (initial: unknown) => {
      const [c, i] = slot();
      c.slots[i] ??= { current: initial };
      return c.slots[i];
    },
    useCallback: (fn: unknown) => fn,
    useMemo: (make: () => unknown) => make(),
    useEffect: (effect: () => any, deps?: unknown[]) => {
      const [c, i] = slot();
      const before: Slot = c.slots[i];
      if (
        !before ||
        !deps ||
        deps.some((d, k) => !Object.is(d, before.deps[k]))
      ) {
        c.pending.push({ i, effect, deps });
      }
    },
    useContext: () => runtime.current.context,
  };
}

export function mount(
  component: (props: any) => any,
  props = {},
  context?: any
) {
  const c: any = { slots: [], index: 0, pending: [], props, context };
  c.render = () => {
    if (c.gone) {
      return;
    }
    c.index = 0;
    const outer = runtime.current;
    runtime.current = c;
    c.out = component(c.props);
    const pending = c.pending.splice(0);
    // as React: every cleanup of the commit runs before its first effect
    pending.forEach(({ i }: any) => c.slots[i]?.cleanup?.());
    pending.forEach(({ i, effect, deps }: any) => {
      const cleanup = effect();
      c.slots[i] = {
        deps,
        cleanup: typeof cleanup === 'function' ? cleanup : undefined,
      };
    });
    runtime.current = outer;
  };
  c.update = (next: unknown) => {
    c.props = next;
    c.render();
  };
  c.unmount = () => {
    c.gone = true;
    c.slots.forEach((s: Slot) => s?.cleanup?.());
  };
  c.render();
  return c;
}
