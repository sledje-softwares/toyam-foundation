const { defineConfig } = require('eslint/config');
const expo = require('eslint-config-expo/flat');

module.exports = defineConfig([
  expo,
  // eslint-plugin-react's version "detect" calls context.getFilename(), which ESLint 10 removed: name the version.
  { settings: { react: { version: '19.3' } } },
  { ignores: ['dist/*', '.expo/*', 'android/*', 'modules/*/android/*'] },
]);
