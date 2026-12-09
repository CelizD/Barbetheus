import react from '@vitejs/plugin-react';
import path from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  test: {
    environment: 'jsdom',
    globals: false,
    setupFiles: ['./vitest.setup.ts'],
    include: ['src/**/*.test.{ts,tsx}', 'tests/**/*.test.{ts,tsx}'],
    exclude: ['tests/db/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json-summary', 'lcov'],
      include: ['src/**/*.{ts,tsx}'],
      exclude: [
        'src/**/*.test.{ts,tsx}',
        'src/app/layout.tsx',
        'src/types/**',
        'src/adapters/postgres/**',
        'src/modules/iam/application/**',
        'src/modules/audit/application/**',
        'src/modules/core/application/**',
        'src/modules/catalog/application/**',
        'src/modules/booking/application/**',
        'src/modules/crm/application/**',
        'src/modules/sales/application/**',
        'src/modules/finance/application/**',
        'src/modules/commission/application/**',
        'src/modules/inventory/application/**',
        'src/app/api/v1/iam/**',
        'src/app/api/v1/memberships/**',
        'src/app/api/v1/audit/**',
        'src/app/api/v1/branches/**',
        'src/app/api/v1/services/**',
        'src/app/api/v1/availability/**',
        'src/app/api/v1/appointments/**',
        'src/app/api/v1/customers/**',
        'src/app/api/v1/sales/**',
        'src/app/api/v1/cash-sessions/**',
        'src/app/api/v1/finance/**',
        'src/app/api/v1/commission-plans/**',
        'src/app/api/v1/commission-calculations/**',
        'src/app/api/v1/commission-batches/**',
        'src/app/api/v1/inventory/**',
        'src/app/api/v1/public/**',
        'src/app/book/**',
      ],
      thresholds: {
        lines: 80,
        functions: 80,
        branches: 80,
        statements: 80,
      },
    },
  },
});
