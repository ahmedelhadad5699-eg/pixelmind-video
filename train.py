#!/usr/bin/env python3
"""First training run on the PixelMind corpus.

Reads corpus/index.json + the local JPEGs, extracts cheap visual features,
trains a softmax (multinomial logistic) classifier over the six topics,
holds out 20% of the images, and writes model.json for the web tool.

The web tool uses model.json to guess the topic of the current video frame
and suggest an edit preset. Pure numpy, no downloads, runs in seconds.
"""
import json, os, sys, math
import numpy as np
from PIL import Image

ROOT = os.path.dirname(os.path.abspath(__file__))
CORPUS = os.path.join(ROOT, "corpus")
SIZE = 96

def features(path):
    im = Image.open(path).convert("RGB").resize((SIZE, SIZE), Image.BILINEAR)
    a = np.asarray(im, dtype=np.float32) / 255.0
    r, g, b = a[..., 0], a[..., 1], a[..., 2]
    mx, mn = a.max(2), a.min(2)
    sat = np.where(mx > 0, (mx - mn) / np.maximum(mx, 1e-6), 0)
    val = mx
    hue = np.zeros_like(mx)
    d = np.maximum(mx - mn, 1e-6)
    idx = (mx == r)
    hue[idx] = ((g - b)[idx] / d[idx]) % 6
    idx = (mx == g) & (mx != r)
    hue[idx] = ((b - r)[idx] / d[idx]) + 2
    idx = (mx == b) & (mx != r) & (mx != g)
    hue[idx] = ((r - g)[idx] / d[idx]) + 4
    hue = (hue / 6.0) % 1.0
    gray = 0.299 * r + 0.587 * g + 0.114 * b
    gx = np.abs(np.diff(gray, axis=1)).mean()
    gy = np.abs(np.diff(gray, axis=0)).mean()
    feats = []
    feats += [r.mean(), g.mean(), b.mean(), r.std(), g.std(), b.std()]
    feats += [sat.mean(), sat.std(), val.mean(), val.std(), gray.mean(), gray.std()]
    feats += list(np.histogram(hue, bins=12, range=(0, 1), weights=sat)[0] / (SIZE * SIZE))
    feats += list(np.histogram(val, bins=8, range=(0, 1))[0] / (SIZE * SIZE))
    feats += [gx, gy, math.sqrt(gx * gy), float((sat > 0.5).mean()), float((val < 0.2).mean())]
    # colourfulness (Hasler-Suesstrunk)
    rg = r - g; yb = 0.5 * (r + g) - b
    feats += [math.sqrt(rg.std() ** 2 + yb.std() ** 2) + 0.3 * math.sqrt(rg.mean() ** 2 + yb.mean() ** 2)]
    q = (a * 3).astype(np.int32).clip(0, 2)
    flat = q[..., 0] * 9 + q[..., 1] * 3 + q[..., 2]
    feats += list(np.bincount(flat.ravel(), minlength=27) / (SIZE * SIZE))
    return np.array(feats, dtype=np.float32)

def main():
    idx = json.load(open(os.path.join(CORPUS, "index.json")))
    X, y, names = [], [], []
    classes = sorted({it["topic"] for it in idx["items"]})
    cidx = {c: i for i, c in enumerate(classes)}
    for it in idx["items"]:
        p = os.path.join(CORPUS, it.get("file", ""))
        if not it.get("file") or not os.path.exists(p):
            continue
        try:
            X.append(features(p)); y.append(cidx[it["topic"]]); names.append(it["file"])
        except Exception as e:
            print("skip", it.get("file"), e, file=sys.stderr)
    X = np.stack(X); y = np.array(y, dtype=np.int64)
    mu, sd = X.mean(0), X.std(0) + 1e-6
    Xn = (X - mu) / sd

    rng = np.random.default_rng(7)
    k = len(classes)

    def fit(Xtr, ytr, lr=0.35, l2=1e-3, iters=800):
        n, d = Xtr.shape
        W = np.zeros((d, k)); bvec = np.zeros(k)
        Y = np.eye(k)[ytr]
        for _ in range(iters):
            z = Xtr @ W + bvec
            z -= z.max(1, keepdims=True)
            p = np.exp(z); p /= p.sum(1, keepdims=True)
            W -= lr * (Xtr.T @ (p - Y) / n + l2 * W)
            bvec -= lr * (p - Y).mean(0)
        return W, bvec

    def acc(W, bvec, Xs, ys):
        return float(((Xs @ W + bvec).argmax(1) == ys).mean())

    # 5-fold cross-validation, stratified
    folds = [[] for _ in range(5)]
    for c in range(k):
        ii = np.where(y == c)[0]; rng.shuffle(ii)
        for j, i in enumerate(ii):
            folds[j % 5].append(i)
    cv = []
    for f in range(5):
        te = np.array(folds[f]); tr = np.array([i for g in range(5) if g != f for i in folds[g]])
        Wf, bf = fit(Xn[tr], y[tr])
        cv.append(acc(Wf, bf, Xn[te], y[te]))
    cv_mean, cv_std = float(np.mean(cv)), float(np.std(cv))

    # final model on 80/20 holdout for the shipped weights
    train_idx, test_idx = [], []
    for c in range(k):
        ii = np.where(y == c)[0]; rng.shuffle(ii)
        cut = max(1, int(round(len(ii) * 0.8)))
        train_idx += list(ii[:cut]); test_idx += list(ii[cut:])
    train_idx, test_idx = np.array(train_idx), np.array(test_idx)
    Xtr, ytr, Xte, yte = Xn[train_idx], y[train_idx], Xn[test_idx], y[test_idx]
    W, bvec = fit(Xtr, ytr)
    tr_acc, te_acc = acc(W, bvec, Xtr, ytr), acc(W, bvec, Xte, yte)

    # per-topic palette from the corpus (used by the web tool for presets)
    palettes = {}
    for c, name in enumerate(classes):
        ii = np.where(y == c)[0]
        sub = X[ii][:, :6]
        palettes[name] = {"rgb": [round(float(v), 3) for v in sub[:, :3].mean(0)],
                          "sat": round(float(X[ii][:, 6].mean()), 3),
                          "val": round(float(X[ii][:, 8].mean()), 3),
                          "contrast": round(float(X[ii][:, 11].mean()), 3)}

    model = {
        "version": 1,
        "trainedAt": __import__("datetime").datetime.utcnow().isoformat() + "Z",
        "images": int(len(X)),
        "train": int(len(Xtr)), "test": int(len(Xte)),
        "classes": classes,
        "featureMean": [round(float(v), 6) for v in mu],
        "featureStd": [round(float(v), 6) for v in sd],
        "weights": [[round(float(v), 6) for v in row] for row in W],
        "bias": [round(float(v), 6) for v in bvec],
        "accuracy": {"train": round(tr_acc, 4), "test": round(te_acc, 4),
                     "cv5_mean": round(cv_mean, 4), "cv5_std": round(cv_std, 4),
                     "cv5_folds": [round(v, 3) for v in cv],
                     "chance": round(1.0 / len(classes), 4)},
        "palettes": palettes,
        "featureSpec": "meanRGB(3) stdRGB(3) sat mean/std val mean/std gray mean/std hueHist12*w satBin8 edgeGx edgeGy edgeGeo satFrac darkFrac colourfulness",
    }
    out = os.path.join(ROOT, "model.json")
    json.dump(model, open(out, "w"), ensure_ascii=False, indent=1)
    print("images %d train %d test %d" % (len(X), len(Xtr), len(Xte)))
    print("train acc %.3f  test acc %.3f  cv5 %.3f+-%.3f  chance %.3f" % (tr_acc, te_acc, cv_mean, cv_std, 1.0 / k))
    print("wrote", out, os.path.getsize(out), "bytes")

if __name__ == "__main__":
    main()
