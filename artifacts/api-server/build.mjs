import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build as esbuild } from "esbuild";
import esbuildPluginPino from "esbuild-plugin-pino";
import { rm } from "node:fs/promises";

// esbuild-plugin-pino resolves its dependencies with require
globalThis.require = createRequire(import.meta.url);

const dir = path.dirname(fileURLToPath(import.meta.url));
const outdir = path.resolve(dir, "dist");

await rm(outdir, { recursive: true, force: true });

await esbuild({
  entryPoints: [path.resolve(dir, "src/index.ts"), path.resolve(dir, "src/server.ts")],
  platform: "node",
  bundle: true,
  format: "esm",
  outdir,
  outExtension: { ".js": ".mjs" },
  logLevel: "info",
  sourcemap: "linked",
  // pglite loads its wasm files from its own folder, pg-native is optional
  external: ["@electric-sql/pglite", "pg-native"],
  plugins: [esbuildPluginPino({ transports: ["pino-pretty"] })],
  // express and other CommonJS packages expect require and __dirname
  banner: {
    js: [
      `import { createRequire as __cjsRequire } from "node:module";`,
      `import { fileURLToPath as __cjsPath } from "node:url";`,
      `import { dirname as __cjsDir } from "node:path";`,
      `globalThis.require = __cjsRequire(import.meta.url);`,
      `globalThis.__filename = __cjsPath(import.meta.url);`,
      `globalThis.__dirname = __cjsDir(globalThis.__filename);`,
    ].join("\n"),
  },
});
