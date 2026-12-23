// Copies the simulator into docs/lib as plain JavaScript, so the page runs the same code as the tests.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { join } from 'node:path';
import { loadPolicies } from '../src/privacy.ts';

const root = join(import.meta.dirname, '..'), out = join(root, 'docs', 'lib');
mkdirSync(out, { recursive: true });
for (const name of ['types', 'random', 'consent', 'identity', 'incrementality', 'attribution', 'synth', 'game']) {
  const js = stripTypeScriptTypes(readFileSync(join(root, 'src', `${name}.ts`), 'utf8'))
    .replace(/(from '\.\/\w+)\.ts'/g, "$1.js'")
    .replace(/[ \t]+$/gm, '');
  writeFileSync(join(out, `${name}.js`), `// Generated from src/${name}.ts by npm run site. Do not edit.\n${js}`);
}
writeFileSync(join(out, 'policies.js'), `// Generated from policies/ by npm run site. Do not edit.\nexport const policies = new Map(${JSON.stringify([...loadPolicies()])});\n`);
