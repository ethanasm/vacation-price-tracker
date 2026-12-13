const expoConfig = require('eslint-config-expo/flat');

module.exports = [
  ...expoConfig,
  {
    // Metro doesn't tree-shake, so the lucide barrel ships every icon
    // (~1.4 MB of JS). lib/icons.ts deep-imports the ones the app uses.
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: 'lucide-react-native',
              message: "Import icons from '@/lib/icons' (add new ones there); the barrel bundles every lucide icon.",
            },
          ],
          // `lucide-react-native/icons` is a second full barrel, and stray
          // per-icon deep imports skip the component-test icon stub.
          patterns: [
            {
              group: ['lucide-react-native/*'],
              message: "Import icons from '@/lib/icons' (add new ones there).",
            },
          ],
        },
      ],
    },
  },
  {
    files: ['lib/icons.ts'],
    rules: { 'no-restricted-imports': 'off' },
  },
  {
    ignores: ['dist-web/*', 'coverage/*', '.expo/*'],
  },
];
