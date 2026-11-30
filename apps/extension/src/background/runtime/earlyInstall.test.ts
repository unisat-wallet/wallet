import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Regression test for unisat-wallet/wallet#27:
// the MV3 service worker registers its `runtime.onInstalled` listener inside a
// module graph that can first await a `.wasm` instantiation. Chrome dispatches
// `onInstalled` once; if the listener is added after that await, the event is
// dropped and the onboarding tab never opens.
//
// The fix registers the listener synchronously at import time in
// `./earlyInstall` (imported as the very first line of the SW entry) and
// buffers the event until the app is ready. These tests assert that ordering:
// an event dispatched while the app is still booting must still reach the
// handler once `initInstallEvent()` runs. On the pre-fix code the buffered
// replay does not exist, so the install-event test fails there.

type InstalledDetails = chrome.runtime.InstalledDetails;

function createMockChrome() {
  let listener: ((details: InstalledDetails) => void) | null = null;
  const added: Array<(details: InstalledDetails) => void> = [];
  const chromeMock = {
    runtime: {
      // Mirror chrome.runtime.OnInstalledReason (a string enum in @types/chrome)
      // so the test code can use the same enum values as production code.
      OnInstalledReason: {
        INSTALL: 'install',
        UPDATE: 'update',
        CHROME_UPDATE: 'chrome_update',
        SHARED_MODULE_UPDATE: 'shared_module_update'
      },
      onInstalled: {
        addListener(fn: (details: InstalledDetails) => void) {
          listener = fn;
          added.push(fn);
        }
      }
    },
    __dispatch(details: InstalledDetails) {
      listener?.(details);
    },
    __addedCount() {
      return added.length;
    }
  };
  return chromeMock;
}

describe('earlyInstall (issue #27)', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('registers the onInstalled listener synchronously at import time', async () => {
    const chromeMock = createMockChrome();
    vi.stubGlobal('chrome', chromeMock);

    // Importing the module must register the listener as a side effect of
    // module evaluation, before any await in the rest of the entry graph.
    await import('./earlyInstall');

    expect(chromeMock.__addedCount()).toBe(1);
  });

  it('buffers an event fired before the handler is ready and replays it', async () => {
    const chromeMock = createMockChrome();
    vi.stubGlobal('chrome', chromeMock);

    const { onInstallReady } = await import('./earlyInstall');

    // Chrome dispatches onInstalled while the entry is still awaiting wasm.
    chromeMock.__dispatch({ reason: chrome.runtime.OnInstalledReason.INSTALL });

    // The app finishes booting later and attaches its handler.
    const handler = vi.fn();
    onInstallReady(handler);

    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledWith({ reason: 'install' });
  });

  it('delivers events dispatched after the handler is ready immediately', async () => {
    const chromeMock = createMockChrome();
    vi.stubGlobal('chrome', chromeMock);

    const { onInstallReady } = await import('./earlyInstall');
    const handler = vi.fn();
    onInstallReady(handler);

    chromeMock.__dispatch({ reason: chrome.runtime.OnInstalledReason.UPDATE });
    chromeMock.__dispatch({ reason: chrome.runtime.OnInstalledReason.INSTALL });

    expect(handler).toHaveBeenCalledTimes(2);
    expect(handler).toHaveBeenNthCalledWith(1, { reason: 'update' });
    expect(handler).toHaveBeenNthCalledWith(2, { reason: 'install' });
  });

  it('replays a buffered event exactly once', async () => {
    const chromeMock = createMockChrome();
    vi.stubGlobal('chrome', chromeMock);

    const { onInstallReady } = await import('./earlyInstall');
    chromeMock.__dispatch({ reason: chrome.runtime.OnInstalledReason.INSTALL });

    const first = vi.fn();
    onInstallReady(first);
    expect(first).toHaveBeenCalledTimes(1);

    // A later registration must not see the already-drained event again.
    const second = vi.fn();
    onInstallReady(second);
    expect(second).not.toHaveBeenCalled();
  });
});

describe('initInstallEvent (issue #27)', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('opens the onboarding tab for an install event fired before boot finished', async () => {
    const chromeMock = createMockChrome();
    vi.stubGlobal('chrome', chromeMock);

    // The SW entry imports earlyInstall first, before any wasm-bearing import.
    await import('./earlyInstall');

    // Simulate the rest of boot awaiting wasm while Chrome dispatches.
    await new Promise((resolve) => setTimeout(resolve, 0));
    chromeMock.__dispatch({ reason: chrome.runtime.OnInstalledReason.INSTALL });

    const openExtensionInTab = vi.fn().mockResolvedValue(undefined);
    vi.doMock('@/ui/web/tabs', () => ({ openExtensionInTab }));
    vi.doMock('../init/restore', () => ({ isAppStateRestored: () => true }));

    const { initInstallEvent } = await import('./install');
    initInstallEvent();

    expect(openExtensionInTab).toHaveBeenCalledTimes(1);
    expect(openExtensionInTab).toHaveBeenCalledWith('index.html', {});
  });

  it('ignores non-install reasons', async () => {
    const chromeMock = createMockChrome();
    vi.stubGlobal('chrome', chromeMock);

    await import('./earlyInstall');
    chromeMock.__dispatch({ reason: chrome.runtime.OnInstalledReason.UPDATE });

    const openExtensionInTab = vi.fn().mockResolvedValue(undefined);
    vi.doMock('@/ui/web/tabs', () => ({ openExtensionInTab }));
    vi.doMock('../init/restore', () => ({ isAppStateRestored: () => true }));

    const { initInstallEvent } = await import('./install');
    initInstallEvent();

    expect(openExtensionInTab).not.toHaveBeenCalled();
  });
});
