import resolve from "@rollup/plugin-node-resolve";
import commonjs from "@rollup/plugin-commonjs";
import typescript from "@rollup/plugin-typescript";
import dts from "rollup-plugin-dts";

export default [
  {
    input: "src/index.ts",
    external: ["react", "react/jsx-runtime", "@ops-ai/toggly-signed-defs", "@ops-ai/toggly-client-telemetry", "@ops-ai/toggly-client-telemetry/browser"],
    output: [
      {
        file: "dist/cjs/index.cjs",
        format: "cjs",
        sourcemap: true,
      },
    ],
    plugins: [
      resolve(),
      commonjs(),
      typescript({
        tsconfig: "./tsconfig.json",
        compilerOptions: {
          declaration: false,
          declarationMap: false,
          declarationDir: undefined,
          emitDeclarationOnly: false,
        },
      }),
    ],
  },
  {
    input: "src/index.ts",
    external: ["react", "react/jsx-runtime", "@ops-ai/toggly-signed-defs", "@ops-ai/toggly-client-telemetry", "@ops-ai/toggly-client-telemetry/browser"],
    output: [
      {
        file: "dist/esm/index.js",
        format: "esm",
        sourcemap: true,
      },
    ],
    plugins: [
      resolve(),
      commonjs(),
      typescript({
        tsconfig: "./tsconfig.json",
        compilerOptions: {
          declarationDir: "dist/esm/types",
        },
      }),
    ],
  },
  {
    input: "dist/esm/types/index.d.ts",
    output: [{ file: "dist/index.d.ts", format: "esm" }],
    plugins: [dts()],
  },
];
