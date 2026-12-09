import { FlatCompat } from '@eslint/eslintrc';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const compat = new FlatCompat({
  baseDirectory: __dirname,
});

const MODULES = [
  'iam',
  'core',
  'catalog',
  'crm',
  'booking',
  'sales',
  'finance',
  'commission',
  'inventory',
  'messaging',
  'audit',
];

const boundaryRules = MODULES.map((currentModule) => {
  const otherModules = MODULES.filter((m) => m !== currentModule);
  return {
    files: [`src/modules/${currentModule}/**/*.{ts,tsx}`],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: otherModules.map((other) => ({
            group: [
              `@/modules/${other}/*`,
              `@/modules/${other}/**`,
              `../${other}/*`,
              `../${other}/**`,
              `../../${other}/*`,
              `../../${other}/**`,
            ],
            message: `Modular monolith boundary violation (ADR-001): module "${currentModule}" must only import the public contract of "${other}" via "@/modules/${other}".`,
          })),
        },
      ],
    },
  };
});

const eslintConfig = [
  {
    ignores: ['.next/**', 'node_modules/**', 'coverage/**', 'next-env.d.ts'],
  },
  ...compat.extends('next/core-web-vitals', 'next/typescript'),
  {
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/consistent-type-imports': [
        'error',
        { prefer: 'type-imports', fixStyle: 'inline-type-imports' },
      ],
      'no-console': ['warn', { allow: ['info', 'warn', 'error'] }],
    },
  },
  ...boundaryRules,
];

export default eslintConfig;
