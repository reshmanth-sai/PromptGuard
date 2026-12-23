/** Downloads the local attack model (about 300 MB) and checks it is exactly the version PromptGuard was measured with. */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { MODEL, MODEL_DIR } from '../src/model/local-model.js';

if (!MODEL_DIR) throw new Error('PROMPTGUARD_MODEL_DIR is empty, so there is nowhere to save the model.');
const matches = (data: Buffer, sha256: string) => crypto.createHash('sha256').update(data).digest('hex') === sha256;
fs.mkdirSync(MODEL_DIR, { recursive: true });

for (const { name, source, sha256 } of MODEL.files) {
  const target = path.join(MODEL_DIR, name);
  if (fs.existsSync(target) && matches(fs.readFileSync(target), sha256)) {
    console.log(`${name}: already here`);
    continue;
  }
  console.log(`${name}: downloading…`);
  const res = await fetch(`https://huggingface.co/${MODEL.repo}/resolve/${MODEL.revision}/${source}`);
  if (!res.ok) throw new Error(`Could not download ${name}: ${res.status}`);
  const data = Buffer.from(await res.arrayBuffer());
  if (!matches(data, sha256)) throw new Error(`${name} is not the expected file, so it was not saved.`);
  fs.writeFileSync(`${target}.part`, data);
  fs.renameSync(`${target}.part`, target);
}
console.log(`Ready in ${MODEL_DIR}`);
