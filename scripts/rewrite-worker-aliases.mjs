import fs from "node:fs";
import path from "node:path";

const distRoot = path.resolve(process.cwd(), "dist-worker");

function walk(dir) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...walk(full));
    else if (entry.name.endsWith(".js")) files.push(full);
  }
  return files;
}

let replacedFiles = 0;
for (const file of walk(distRoot)) {
  const content = fs.readFileSync(file, "utf8");
  if (!content.includes("@/")) continue;

  const updated = content.replace(
    /require\((["'])@\/([^"']+)\1\)/g,
    (_m, quote, target) => {
      const targetAbs = path.join(distRoot, target);
      let rel = path.relative(path.dirname(file), targetAbs).replace(/\\/g, "/");
      if (!rel.startsWith(".")) rel = `./${rel}`;
      return `require(${quote}${rel}${quote})`;
    },
  );

  if (updated !== content) {
    fs.writeFileSync(file, updated, "utf8");
    replacedFiles += 1;
  }
}

console.log(`[worker-aliases] rewrote @/ imports in ${replacedFiles} files`);
