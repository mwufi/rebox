import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';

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
