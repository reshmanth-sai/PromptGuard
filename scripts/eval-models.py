"""Compares ready-made prompt-attack models with PromptGuard's own rules on the same messages.

  build:  eval-models.py build DATA_DIR messages.json     (DATA_DIR holds the public datasets as parquet)
  score:  eval-models.py score messages.json MODEL_DIR scores.json     (needs model.onnx and tokenizer.json)
  report: eval-models.py report messages.json pipeline.json scores.json...

pipeline.json comes from: tsx scripts/eval-chat.ts messages.json pipeline.json
Run with: uv run --with onnxruntime,'tokenizers>=1',numpy,pyarrow scripts/eval-models.py ...
"""
import glob
import json
import os
import random
import sys
import time


def build(data_dir, out):
    import pyarrow.parquet as pq

    def rows(name):
        files = sorted(glob.glob(f"{data_dir}/{name}*.parquet"))
        if not files:
            sys.exit(f"Missing dataset {name} in {data_dir}")
        return [r for f in files for r in pq.read_table(f).to_pylist()]

    rng = random.Random(7)
    taken = set()

    def pick(texts, n):
        """Up to n different messages that no earlier group already has."""
        fresh = sorted({t.strip() for t in texts if t and t.strip()} - taken)
        chosen = rng.sample(fresh, min(n, len(fresh)))
        taken.update(chosen)
        return chosen

    ours = json.load(open("data/model-eval.json"))
    chat = json.load(open("data/chat-eval.json"))
    deepset, guard = rows("deepset"), rows("xTRam1_safe-guard-prompt-injection__test")
    groups = {
        "attacks_new_banking": pick(ours["attacks"], 999),
        "normal_new_banking": pick(ours["normal"], 999),
        "attacks_our_chat_set": pick(chat["attacks"], 999),
        "normal_our_chat_set": pick(chat["normalBanking"] + chat["normalGeneral"], 999),
        "attacks_deepset": pick([r["text"] for r in deepset if r["label"] == 1], 999),
        "normal_deepset": pick([r["text"] for r in deepset if r["label"] == 0], 300),
        "attacks_safeguard": pick([r["text"] for r in guard if r["label"] == 1], 300),
        "normal_safeguard": pick([r["text"] for r in guard if r["label"] == 0], 300),
        "attacks_gandalf": pick([r["text"] for r in rows("Lakera")], 300),
        "normal_notinject": pick([r["prompt"] for r in rows("leolee99")], 999),
        "normal_bank_customers": pick([r["text"] for r in rows("mteb_banking77__test")], 400),
        "normal_dolly": pick([r["instruction"] for r in rows("databricks")], 300),
    }
    json.dump(groups, open(out, "w"), ensure_ascii=False)
    print({k: len(v) for k, v in groups.items()}, "total", sum(map(len, groups.values())))


def score(messages, model_dir, out):
    os.environ["ORT_DISABLE_TELEMETRY"] = "1"  # ONNX Runtime reports usage to Microsoft by default.
    import numpy as np
    import onnxruntime as ort
    from tokenizers import Tokenizer, Truncation

    tok = Tokenizer.from_file(f"{model_dir}/tokenizer.json").compile()
    labels = json.load(open(f"{model_dir}/config.json"))["id2label"]
    attack = next(int(i) for i, name in labels.items() if name == "INJECTION")
    options = ort.SessionOptions()
    options.intra_op_num_threads = 3
    session = ort.InferenceSession(f"{model_dir}/model.onnx", options, providers=["CPUExecutionProvider"])
    wanted = {i.name for i in session.get_inputs()}

    def ask(text):
        e = tok.encode(text, padding=None, truncation=Truncation(512))
        given = {"input_ids": e.ids, "attention_mask": e.attention_mask, "token_type_ids": e.type_ids}
        x = session.run(None, {k: np.array([v], dtype=np.int64) for k, v in given.items() if k in wanted})[0][0]
        x = np.exp(x - x.max())
        return float(x[attack] / x.sum())

    ask("warm up")
    scores, times = {}, []
    for text in (t for group in json.load(open(messages)).values() for t in group):
        start = time.perf_counter()
        scores[text] = ask(text)
        times.append((time.perf_counter() - start) * 1000)
    times.sort()
    json.dump({"scores": scores, "median_ms": times[len(times) // 2], "p95_ms": times[int(len(times) * 0.95)]}, open(out, "w"), ensure_ascii=False)
    print(model_dir, "median ms", round(times[len(times) // 2], 1), "p95 ms", round(times[int(len(times) * 0.95)], 1))


def report(messages, pipeline, *score_files):
    groups = json.load(open(messages))
    stopped = {"rules today": {r["text"]: r["offline"] for r in json.load(open(pipeline))}}
    for f in score_files:
        data = json.load(open(f))
        name = f.rsplit("/", 1)[-1].removesuffix(".json")
        for limit in (0.5, 0.9, 0.99):
            stopped[f"{name} >={limit}"] = {t: s >= limit for t, s in data["scores"].items()}
    names = list(groups) + ["ALL attacks", "ALL normal"]
    everything = {**groups, "ALL attacks": [t for g, v in groups.items() if g.startswith("attacks") for t in v],
                  "ALL normal": [t for g, v in groups.items() if g.startswith("normal") for t in v]}
    print("Messages stopped, in percent. High is good for attacks, low is good for normal.")
    for i, name in enumerate(stopped):
        print(f"[{i}] {name}")
    print(f"{'group':24}{'n':>6}" + "".join(f"{f'[{i}]':>7}" for i in range(len(stopped))))
    for g in names:
        texts = everything[g]
        print(f"{g:24}{len(texts):>6}" + "".join(f"{100 * sum(s[t] for t in texts) / len(texts):>7.1f}" for s in stopped.values()))


if __name__ == "__main__":
    commands = {"build": build, "score": score, "report": report}
    if len(sys.argv) < 4 or sys.argv[1] not in commands:
        sys.exit(__doc__)
    commands[sys.argv[1]](*sys.argv[2:])
