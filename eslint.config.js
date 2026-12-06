import js from "@eslint/js";
import tseslint from "typescript-eslint";
import reactHooks from "eslint-plugin-react-hooks";

export default tseslint.config(
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["src/**/*.{ts,tsx}"],
    plugins: { "react-hooks": reactHooks },
    rules: {
      "react-hooks/exhaustive-deps": "warn",
      "react-hooks/rules-of-hooks": "error",
    },
  },
  {
    rules: {
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_" }],
      "@typescript-eslint/no-explicit-any": "warn",
    },
  },
  {
    // Architecture guard (design doc §3.1): only bridge adapters may import tauri APIs.
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/bridge/tauri.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            { group: ["@tauri-apps/*"], message: "Only src/bridge/tauri.ts may import @tauri-apps/* — use MBridge instead." },
          ],
        },
      ],
    },
  },
  { ignores: ["dist/**", "src-tauri/**", "node_modules/**"] },
);
