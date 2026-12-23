/**
 * Small attack classifier that runs on this machine, so no text is sent anywhere.
 * Model: Horizon-Labs/prompt-injection-guard-small (Apache-2.0), fetched by `npm run get-model`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Pinned: change the revision and the checksums together, then run npm run eval:chat again. */
export const MODEL = {
  repo: 'Horizon-Labs/prompt-injection-guard-small',
  revision: 'e06f9626dc214338093993e1ac7a6bc687b1a555',
  files: [
    { name: 'model.onnx', source: 'onnx/model_quantized.onnx', sha256: '5e4511b71f5010358ea714c3dd829187f3c11f3dbbf7f59bf5746b74ed804ef7' },
    { name: 'tokenizer.json', source: 'tokenizer.json', sha256: 'd7b0f29200689f4cfd05500ca27aefde6b640efed487b8d9f8f7005beeac61b1' },
    { name: 'tokenizer_config.json', source: 'tokenizer_config.json', sha256: 'ea349495764b24570b4560fe2e4a557e5c0a47e6bce782c2409b1d6445cf8633' },
  ],
};

/** An empty PROMPTGUARD_MODEL_DIR turns the model off. */
export const MODEL_DIR = process.env.PROMPTGUARD_MODEL_DIR ?? fileURLToPath(new URL('../../models/prompt-injection-guard-small', import.meta.url));

/** Very likely an attack: reading stops here, and even the permissive policy blocks without Gemini. Ordinary messages can still reach it. */
export const MODEL_SURE = 0.9;

// Long text is read in overlapping parts, so padding cannot push an attack out of view.
const WINDOW = 254;
const STEP = 190;

type Classify = (text: string) => Promise<number>;

export class LocalModel {
  private loading?: Promise<Classify>;
  private failed = false;

  constructor(private readonly dir: string) {}

  public available(): boolean {
    return !this.failed && this.dir !== '' && MODEL.files.every((f) => fs.existsSync(path.join(this.dir, f.name)));
  }

  /** How likely the text is an attack, from 0 to 1. Undefined when the model is not installed or cannot run. */
  public async score(text: string): Promise<number | undefined> {
    if (!this.available()) return undefined;
    try {
      this.loading ??= this.load();
      return await (await this.loading)(text);
    } catch (err) {
      this.failed = true;
      console.error('PromptGuard: the local model stopped working:', err instanceof Error ? err.message : err);
      return undefined;
    }
  }

  private async load(): Promise<Classify> {
    process.env.ORT_DISABLE_TELEMETRY = '1'; // ONNX Runtime reports usage to Microsoft by default. Must be set before it loads.
    const [ort, { Tokenizer }] = await Promise.all([import('onnxruntime-node'), import('@huggingface/tokenizers')]);
    const read = (name: string) => JSON.parse(fs.readFileSync(path.join(this.dir, name), 'utf8'));
    const tokenizer = new Tokenizer(read('tokenizer.json'), read('tokenizer_config.json'));
    const session = await ort.InferenceSession.create(path.join(this.dir, 'model.onnx'), { intraOpNumThreads: 2 });

    return async (text) => {
      const ids = tokenizer.encode(text).ids;
      const [first, last, body] = [ids[0], ids[ids.length - 1], ids.slice(1, -1)];
      let highest = 0;
      // shortcut: each part holds up other requests for about 50 ms; move this to a worker thread if traffic grows.
      for (let start = 0; ; start += STEP) {
        const part = [first, ...body.slice(start, start + WINDOW), last];
        const shape = [1, part.length];
        const { logits } = await session.run({
          input_ids: new ort.Tensor('int64', BigInt64Array.from(part, BigInt), shape),
          attention_mask: new ort.Tensor('int64', new BigInt64Array(part.length).fill(1n), shape),
        });
        const [safe, attack] = logits.data as Float32Array;
        highest = Math.max(highest, 1 / (1 + Math.exp(safe - attack)));
        if (highest >= MODEL_SURE || start + WINDOW >= body.length) return highest;
      }
    };
  }
}

export const localModel = new LocalModel(MODEL_DIR);
