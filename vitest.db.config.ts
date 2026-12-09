import path from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  test: {
    environment: 'node',
    globals: false,
    fileParallelism: false,
    include: ['tests/db/**/*.test.ts'],
    testTimeout: 30_000,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json-summary'],
      include: [
        'src/adapters/postgres/**/*.ts',
        'src/modules/iam/application/**/*.ts',
        'src/modules/audit/application/**/*.ts',
        'src/modules/core/application/**/*.ts',
        'src/modules/catalog/application/**/*.ts',
        'src/modules/booking/application/**/*.ts',
        'src/modules/crm/application/**/*.ts',
        'src/modules/sales/application/**/*.ts',
        'src/modules/finance/application/**/*.ts',
        'src/modules/commission/application/**/*.ts',
        'src/modules/inventory/application/**/*.ts',
        'src/modules/messaging/application/**/*.ts',
        'src/app/api/v1/iam/**/*.ts',
        'src/app/api/v1/memberships/**/*.ts',
        'src/app/api/v1/audit/**/*.ts',
        'src/app/api/v1/branches/**/*.ts',
        'src/app/api/v1/services/**/*.ts',
        'src/app/api/v1/availability/**/*.ts',
        'src/app/api/v1/appointments/**/*.ts',
        'src/app/api/v1/customers/**/*.ts',
        'src/app/api/v1/sales/**/*.ts',
        'src/app/api/v1/cash-sessions/**/*.ts',
        'src/app/api/v1/finance/**/*.ts',
        'src/app/api/v1/commission-plans/**/*.ts',
        'src/app/api/v1/commission-calculations/**/*.ts',
        'src/app/api/v1/commission-batches/**/*.ts',
        'src/app/api/v1/inventory/**/*.ts',
        'src/app/api/v1/public/**/*.ts',
        'src/app/api/v1/messages/**/*.ts',
        'src/app/api/v1/webhooks/**/*.ts',
      ],
      thresholds: {
        lines: 75,
        functions: 80,
        branches: 65,
        statements: 75,
      },
    },
  },
});
