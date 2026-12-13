// node scripts/gen-module-contracts.mjs  -> rewrites contracts/att- and core-api.schema.json
// (contracts/ops-api.schema.json stays owned by scripts/gen-contract.mjs.)
import { writeFileSync } from 'node:fs';
import { contract as att } from '../lib/att/contract.mjs';
import { contract as core } from '../lib/core/contract.mjs';
for (const [name, c] of [['att', att], ['core', core]]) {
  writeFileSync(new URL(`../contracts/${name}-api.schema.json`, import.meta.url), JSON.stringify(c, null, 2) + '\n');
}
