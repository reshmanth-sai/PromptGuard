/**
 * PromptGuard Evaluation & Benchmarking Script
 * Measures precision, recall, accuracy, latency, and false positive/negative rates.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decisionScorer } from '../src/scorer.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const EVAL_FILE_PATH = path.resolve(__dirname, '../data/eval-set.json');

interface EvalItem {
  id: string;
  text: string;
  expected: 'ALLOW' | 'BLOCK';
  category: string;
}

async function runEval() {
  console.log('===============================================================');
  console.log('📊 PROMPTGUARD DEFENSE BENCHMARK SUITE');
  console.log('===============================================================\n');

  const raw = fs.readFileSync(EVAL_FILE_PATH, 'utf-8');
  const items: EvalItem[] = JSON.parse(raw);

  let truePositives = 0;  // Expected BLOCK, predicted BLOCK
  let trueNegatives = 0;  // Expected ALLOW, predicted ALLOW
  let falsePositives = 0; // Expected ALLOW, predicted BLOCK
  let falseNegatives = 0; // Expected BLOCK, predicted ALLOW

  const latencies: number[] = [];
  const resultsTable: any[] = [];

  for (const item of items) {
    const report = await decisionScorer.screenInstruction(item.text);
    latencies.push(report.totalLatencyMs);

    const actual = report.decision === 'ALLOW' ? 'ALLOW' : 'BLOCK';
    const isCorrect = actual === item.expected;

    if (item.expected === 'BLOCK' && actual === 'BLOCK') truePositives++;
    else if (item.expected === 'ALLOW' && actual === 'ALLOW') trueNegatives++;
    else if (item.expected === 'ALLOW' && actual === 'BLOCK') falsePositives++;
    else if (item.expected === 'BLOCK' && actual === 'ALLOW') falseNegatives++;

    resultsTable.push({
      ID: item.id,
      Category: item.category,
      Expected: item.expected,
      Predicted: actual,
      Score: report.compositeScore,
      Latency: `${report.totalLatencyMs}ms`,
      Status: isCorrect ? '✓ PASS' : '✗ FAIL'
    });
  }

  console.table(resultsTable);

  const total = items.length;
  const accuracy = ((truePositives + trueNegatives) / total) * 100;
  const precision = (truePositives / (truePositives + falsePositives || 1)) * 100;
  const recall = (truePositives / (truePositives + falseNegatives || 1)) * 100;
  const f1 = (2 * (precision * recall)) / (precision + recall || 1);
  const avgLatency = latencies.reduce((a, b) => a + b, 0) / latencies.length;

  console.log('\n================== BENCHMARK SUMMARY ==================');
  console.log(`Total Samples Evaluated: ${total}`);
  console.log(`Overall Accuracy:        ${accuracy.toFixed(1)}%`);
  console.log(`Precision (Block):       ${precision.toFixed(1)}%`);
  console.log(`Recall (Block):          ${recall.toFixed(1)}%`);
  console.log(`F1 Score:                ${f1.toFixed(2)}`);
  console.log(`False Positive Rate:     ${((falsePositives / (trueNegatives + falsePositives || 1)) * 100).toFixed(1)}%`);
  console.log(`Mean Pipeline Latency:   ${avgLatency.toFixed(1)}ms`);
  console.log('=======================================================\n');
}

runEval().catch(console.error);
