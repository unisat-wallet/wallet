// Registered at the very top of the SW entry, before any import whose module
// graph instantiates wasm. In MV3 a listener added after an await can miss an
// already-dispatched event, so capture onInstalled synchronously and hand it
// off once the app is ready. Uses chrome.* directly to keep this module free of
// any dependency that could pull in wasm.
let pending: chrome.runtime.InstalledDetails | null = null;
let handler: ((details: chrome.runtime.InstalledDetails) => void) | null = null;

chrome.runtime.onInstalled.addListener((details) => {
  if (handler) {
    handler(details);
  } else {
    pending = details;
  }
});

export function onInstallReady(fn: (details: chrome.runtime.InstalledDetails) => void) {
  handler = fn;
  if (pending) {
    fn(pending);
    pending = null;
  }
}
