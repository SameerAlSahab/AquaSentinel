"""Learned pattern classifier for the temporal role.

A RandomForest is trained at start-up (about 1 s on CPU) on *synthetic, physics-shaped
episodes* – never on ground_truth_tag. Each episode simulates one DMA-day relative to its
own baseline:

  normal           noise only
  physical_leak    extra loss L added to inflow (metered unchanged); night flow rises
                   by L x U(1.5, 4) (leakage is pressure-dependent, larger at night)
  billing_artifact metered consumption jumps, inflow unchanged -> apparent loss negative
  demand_surge     consumption AND inflow rise together, night flow flat
  leak_and_surge   both of the above

Features are the same deviation features the rule engine uses (see temporal.FEATURES),
so the model and rules can be compared, and disagreement lowers confidence.
The real sample rows (with ground_truth_tag) are used only by /api/v1/validation.
"""
from __future__ import annotations

import threading
import time

import numpy as np

from .. import config
from ..logging_setup import log_event

CLASSES = ["normal", "physical_leak", "billing_artifact", "demand_surge", "leak_and_surge"]
FEATURES = ["nf_pct", "nf_z", "cons_pct", "cons_z", "inflow_pct", "inflow_z", "loss_share", "loss_z", "billing_flag"]
SIG = {"nf": 0.022, "cons": 0.012, "inflow": 0.012, "loss": 0.06}
Z_CLIP = 50.0
PCT_CLIP = (-1.0, 3.0)


class ModelUnavailable(RuntimeError):
    pass


def clip_features(vec: list[float]) -> list[float]:
    out = []
    for name, value in zip(FEATURES, vec):
        if name.endswith("_z"):
            out.append(float(np.clip(value, -Z_CLIP, Z_CLIP)))
        elif name.endswith("_pct") or name == "loss_share":
            out.append(float(np.clip(value, *PCT_CLIP)))
        else:
            out.append(float(value))
    return out


def synthesize_training(n_per_class: int = 800, seed: int = 7) -> tuple[np.ndarray, np.ndarray]:
    rng = np.random.default_rng(seed)
    X, y = [], []
    for label, cls in enumerate(CLASSES):
        for _ in range(n_per_class):
            base_loss = rng.uniform(0.01, 0.06)          # apparent loss share of baseline inflow
            c0, l0 = 1.0 - base_loss, base_loss          # baseline inflow normalised to 1.0
            cons_change = rng.normal(0.0, SIG["cons"])
            nf_pct = rng.normal(0.0, SIG["nf"])
            leak = 0.0
            billing_shift = 0.0
            billing_flag = 0.0
            if cls in ("physical_leak", "leak_and_surge"):
                leak = rng.uniform(0.02, 0.35)
                nf_pct += leak * rng.uniform(1.5, 4.0)
            if cls in ("demand_surge", "leak_and_surge"):
                cons_change += rng.uniform(0.04, 0.25)
            if cls == "billing_artifact":
                billing_shift = rng.uniform(0.10, 0.60)
                billing_flag = 1.0 if rng.random() < 0.6 else 0.0
            true_cons = c0 * (1.0 + cons_change)
            loss = l0 * (1.0 + rng.normal(0.0, SIG["loss"])) + leak
            inflow = true_cons + loss
            metered = true_cons * (1.0 + billing_shift)
            apparent = inflow - metered
            cons_pct = metered / c0 - 1.0
            inflow_pct = inflow - 1.0
            loss_share = apparent - l0
            loss_sigma = max(l0 * SIG["loss"], 0.0015)
            vec = [
                nf_pct, nf_pct / SIG["nf"], cons_pct, cons_pct / SIG["cons"],
                inflow_pct, inflow_pct / SIG["inflow"], loss_share, loss_share / loss_sigma, billing_flag,
            ]
            X.append(clip_features(vec))
            y.append(label)
    return np.asarray(X, dtype=float), np.asarray(y, dtype=int)


class TemporalPatternModel:
    def __init__(self) -> None:
        self._clf = None
        self._lock = threading.Lock()
        self.version = config.MODEL_VERSION
        self.trained_at: float | None = None
        self.synthetic_holdout_accuracy: float | None = None
        self.train_seconds: float | None = None
        self.forced_down = False

    @property
    def available(self) -> bool:
        return self._clf is not None and not self.forced_down

    def train(self) -> None:
        from sklearn.ensemble import RandomForestClassifier
        from sklearn.model_selection import train_test_split

        start = time.perf_counter()
        X, y = synthesize_training()
        X_tr, X_te, y_tr, y_te = train_test_split(X, y, test_size=0.2, random_state=42, stratify=y)
        clf = RandomForestClassifier(n_estimators=100, max_depth=8, min_samples_leaf=3,
                                     random_state=42, n_jobs=1)
        clf.fit(X_tr, y_tr)
        acc = float((clf.predict(X_te) == y_te).mean())
        with self._lock:
            self._clf = clf
            self.synthetic_holdout_accuracy = round(acc, 4)
            self.trained_at = time.time()
            self.train_seconds = round(time.perf_counter() - start, 3)
        log_event("model.trained", model_version=self.version, synthetic_holdout_accuracy=acc,
                  train_seconds=self.train_seconds, n_samples=int(len(X)))

    def predict_proba(self, rows: list[list[float]]) -> list[dict[str, float]]:
        if not self.available:
            raise ModelUnavailable("temporal pattern model unavailable")
        with self._lock:
            clf = self._clf
        probs = clf.predict_proba(np.asarray([clip_features(r) for r in rows], dtype=float))
        out = []
        for p in probs:
            item = {cls: 0.0 for cls in CLASSES}
            for idx, label in enumerate(clf.classes_):
                item[CLASSES[int(label)]] = round(float(p[idx]), 4)
            out.append(item)
        return out

    def card(self) -> dict:
        return {
            "name": "Temporal pattern classifier",
            "algorithm": "RandomForestClassifier(n_estimators=100, max_depth=8)",
            "version": self.version,
            "classes": CLASSES,
            "features": FEATURES,
            "training_data": "synthetic physics-shaped episodes (4,000); no ground_truth_tag used",
            "synthetic_holdout_accuracy": self.synthetic_holdout_accuracy,
            "train_seconds": self.train_seconds,
            "available": self.available,
        }


model = TemporalPatternModel()
