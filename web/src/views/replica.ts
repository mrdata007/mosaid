// Build flag VITE_REPLICA=1 (plan W-D4): stubs (elements drawn to match the reference but not backed by
// an op) are shown only in replica builds, for the diff. The pilot build hides them. A stub never fakes data.
export function showStubs(): boolean {
  return import.meta.env?.VITE_REPLICA === '1';
}
