#!/usr/bin/env node
// Adds .js extensions to extensionless relative imports in compiled output.
// Run after `pnpm assemble` to make the package work in native Node.js ESM.
import { readFileSync, writeFileSync, readdirSync, statSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const libSrc = join(__dirname, '..', 'lib', 'src');

let total = 0;

function fixDir(dir) {
  for (const entry of readdirSync(dir)) {
    const fullPath = join(dir, entry);
    const stat = statSync(fullPath);
    if (stat.isDirectory()) {
      fixDir(fullPath);
    } else if (entry.endsWith('.js') && !entry.endsWith('.min.js')) {
      const original = readFileSync(fullPath, 'utf8');
      const fixed = original.replace(/from "(\.[^"]+?)"/g, (match, p) => {
        if (/\.(js|json|ts|cjs|mjs)$/.test(p)) return match;
        return `from "${p}.js"`;
      });
      if (fixed !== original) {
        writeFileSync(fullPath, fixed);
        const count = (original.match(/from "(\.[^"]+?)"/g) || [])
          .filter(m => !/\.(js|json|ts|cjs|mjs)"$/.test(m)).length;
        total += count;
        console.log(`Fixed ${count}: ${fullPath.replace(libSrc + '/', '')}`);
      }
    }
  }
}

if (!statSync(libSrc, { throwIfNoEntry: false })) {
  console.log('lib/src not found — run pnpm assemble first');
  process.exit(1);
}

fixDir(libSrc);
console.log(`\nTotal: ${total} extensionless imports fixed`);
