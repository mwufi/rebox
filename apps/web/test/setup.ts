import { cleanup, configure } from '@testing-library/react';
import { afterEach } from 'vitest';

// The first test that opens a page also waits for its code, which takes most of the usual second
// on an idle machine and more on a busy one. Below the 5 seconds a test has.
configure({ asyncUtilTimeout: 4000 });

afterEach(() => {
  cleanup();
  try {
    sessionStorage.clear();
    localStorage.clear();
  } catch {
    // ignore
  }
});

// jsdom has no layout: scrolling does nothing.
Element.prototype.scrollIntoView = () => {};
window.scrollTo = () => {};

// jsdom 26 has no PointerEvent, which checkboxes dispatch.
window.PointerEvent ??= class extends MouseEvent {} as unknown as typeof PointerEvent;
