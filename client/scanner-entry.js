// Wird per esbuild zu public/vendor/scanner.js gebündelt. Das WASM liegt selbst gehostet unter /vendor (kein CDN, wegen CSP und Datenschutz).
import { BarcodeDetector, setZXingModuleOverrides } from "barcode-detector/ponyfill";
setZXingModuleOverrides({ locateFile: (path, prefix) => (path.endsWith(".wasm") ? "/vendor/zxing_reader.wasm" : prefix + path) });
export { BarcodeDetector };
