import parser from "@babel/eslint-parser";
import oracles from "@tanstack/eslint-plugin-oracles";

// The oracle rules only need syntax. Babel parses it independently of
// the workspace's TypeScript 7 compiler.
export default [
  {
    files: ["**/*.ts"],
    languageOptions: {
      parser,
      parserOptions: {
        requireConfigFile: false,
        babelOptions: {
          babelrc: false,
          configFile: false,
          parserOpts: { plugins: ["typescript"] },
        },
      },
    },
  },
  oracles.configs.recommended,
  {
    ...oracles.configs.production,
    files: [...oracles.configs.production.files, "apps/api/src/**/*.ts"],
  },
];
