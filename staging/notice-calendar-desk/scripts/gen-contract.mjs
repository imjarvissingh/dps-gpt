// node scripts/gen-contract.mjs  -> rewrites contracts/ops-api.schema.json
import { writeFileSync } from 'node:fs';
import { contract } from '../lib/ops/contract.mjs';
writeFileSync(new URL('../contracts/ops-api.schema.json', import.meta.url), JSON.stringify(contract,null,2)+'\n');
