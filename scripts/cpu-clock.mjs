// Preload that makes a harness time with this process's CPU time in place of
// wall time, which a busy machine inflates by the wait for a core.
//
// Usage: node --import ./scripts/cpu-clock.mjs scripts/ab-<name>.mjs ...
performance.now = () => {
  const { user, system } = process.cpuUsage()
  return (user + system) / 1000
}
