// Hook phân giải module cho kiểm thử bằng node:test: "@/x" -> src/x.ts, và thêm ".js" cho import con của package CJS (next/server)
import { existsSync, statSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

export async function resolve(specifier, context, next) {
  if (specifier.startsWith("@/")) {
    const base = path.join(ROOT, "src", specifier.slice(2));
    const file = [`${base}.ts`, `${base}.tsx`, base, path.join(base, "index.ts")]
      .find((p) => existsSync(p) && statSync(p).isFile());
    if (file) return next(pathToFileURL(file).href, context);
  }
  try {
    return await next(specifier, context);
  } catch (err) {
    const bareSubpath = !/^(\.|\/|node:|file:)/.test(specifier) && specifier.includes("/");
    if (bareSubpath) return next(`${specifier}.js`, context);
    throw err;
  }
}
