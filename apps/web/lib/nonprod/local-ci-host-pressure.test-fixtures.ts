/** Synthetic measurements for local-CI request contract tests. */
export function measuredLocalCiHostPressure() {
  return {
    observedAt: new Date().toISOString(),
    totalMemoryBytes: 64 * 1024 ** 3,
    availableMemoryBytes: 24 * 1024 ** 3,
    sustainedCpuPercent: 20,
    diskFreeBytes: 150 * 1024 ** 3,
    dockerHealthy: true,
    convergenceActive: false,
    fencesHealthy: true,
    evidenceIsolationHealthy: true,
  };
}
