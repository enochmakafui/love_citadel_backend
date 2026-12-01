import javascript from '@eslint/js';
import typescript from 'typescript-eslint';

export default typescript.config(
  {
    ignores: ['dist', 'coverage', 'node_modules', 'src/generated'],
  },
  javascript.configs.recommended,
  typescript.configs.strictTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      // `as const` stays allowed; every other assertion must be justified with an eslint-disable comment.
      '@typescript-eslint/consistent-type-assertions': ['error', { assertionStyle: 'never' }],
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/prefer-nullish-coalescing': 'error',
      '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
      'no-console': 'error',
    },
  },
  {
    files: ['eslint.config.js'],
    extends: [typescript.configs.disableTypeChecked],
  },
);
