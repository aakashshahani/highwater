import { defineConfig } from 'vitest/config';

// One fork, no parallel files: Dawn holds one GPU device per process.
export default defineConfig({
  test: { testTimeout: 120_000, pool: 'forks', fileParallelism: false },
});
