import React, { act } from 'react';
import { createRoot } from 'react-dom/client';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Wrap = (child: React.ReactElement) => React.ReactElement;

/**
 * Renders a hook in a real React root (REV-247) so a test can read what it returns and rerender it.
 * `wrap` adds the providers the hook needs (`QueryClientProvider`, `MemoryRouter`). Not a spec file:
 * it only holds the helper the hook specs share.
 */
export function renderHook<P, R>(hook: (props: P) => R, props: P, wrap: Wrap = (child) => child) {
  const result = { current: undefined as unknown as R };
  const Harness: React.FC<{ hookProps: P }> = ({ hookProps }) => {
    result.current = hook(hookProps);
    return null;
  };
  const container = document.createElement('div');
  const root = createRoot(container);
  const render = (next: P) =>
    act(() => root.render(wrap(React.createElement(Harness, { hookProps: next }))));
  render(props);
  return {
    result,
    rerender: (next: P) => render(next),
    unmount: () => act(() => root.unmount()),
  };
}
