// Baut den Barcode-Scanner: public/vendor/scanner.js (gebündelt) und public/vendor/zxing_reader.wasm (kopiert).
import { build } from "esbuild";
import { copyFileSync, mkdirSync } from "node:fs";
mkdirSync("public/vendor", { recursive: true });
await build({ entryPoints: ["client/scanner-entry.js"], bundle: true, format: "esm", minify: true, target: "es2022", outfile: "public/vendor/scanner.js", legalComments: "none" });
copyFileSync("node_modules/zxing-wasm/dist/reader/zxing_reader.wasm", "public/vendor/zxing_reader.wasm");
console.log("vendor gebaut");
