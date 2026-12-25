import firebaseRulesPlugin from '@firebase/eslint-plugin-security-rules';

export default [
  {
    ignores: ['dist/**/*', 'node_modules/**/*', 'shared/**/*', 'sadhana-japa/**/*', 'disciple-course/**/*', 'src/**/*', 'server.js', 'vite.config.js'],
  },
  firebaseRulesPlugin.configs['flat/recommended'],
];
