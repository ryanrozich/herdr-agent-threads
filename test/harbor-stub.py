"""Runs test/harbor/report.py with stand-ins for Harbor, for test/harbor-report.test.js.

Usage: python -I harbor-stub.py <report.py> <folder> [sticky] [follows]
sticky: the model reads two helpers out of any export, one without them included.
follows: the session loader and the trace exporter read the helpers too.
"""
import importlib.metadata, json, runpy, subprocess, sys, types
from pathlib import Path

report, folder, *modes = sys.argv[1:]

class Node(types.SimpleNamespace):
    def __getattr__(self, name):
        return None

    def model_dump(self, exclude=()):
        return {k: v for k, v in self.raw.items() if k not in exclude}

def node(x):
    if isinstance(x, list):
        return [node(v) for v in x]
    if isinstance(x, dict):
        return Node(raw=x, **{k: node(v) for k, v in x.items()})
    return x

def messages(x, deep):
    helpers = x.get("subagent_trajectories", []) if deep else []
    return [s["message"] for s in x["steps"]] + [m for h in helpers for m in messages(h, deep)]

class Trajectory:
    @staticmethod
    def model_validate_json(text):
        x = json.loads(text)
        if "sticky" in modes:
            x["subagent_trajectories"] = json.loads((Path(folder) / "nest-claude.json").read_text())["subagent_trajectories"]
        return node(x)

class Loader:
    def __init__(self, logs_dir):
        pass

    def atif_to_native_trajectory(self, t, session):
        return messages(t.raw, "follows" in modes)

def exporter(path, meta):
    return messages(json.loads(path.read_text()), "follows" in modes)

def usage(t):
    return {"model": Node(n_output_tokens=t.final_metrics.total_completion_tokens)}

def module(name, **names):
    sys.modules[name] = types.ModuleType(name)
    sys.modules[name].__dict__.update(names)

for name in ["harbor", "harbor.agents", "harbor.agents.installed", "harbor.models", "harbor.utils"]:
    module(name)
module("harbor.agents.installed.claude_code", ClaudeCode=Loader)
module("harbor.agents.installed.codex", Codex=Loader)
module("harbor.models.trajectories", Trajectory=Trajectory)
module("harbor.utils.trajectory_utils", compute_model_usage=usage)
module("harbor.utils.traces_utils", extract_conversations_from_trajectory=exporter)
importlib.metadata.version = lambda name: "0.0.0"
# The checker is a process of its own: it rejects only the control with the broken step id.
subprocess.run = lambda args, **kw: Node(returncode=int(args[-1].endswith("bad-helper-step.json")), stdout="", stderr="")

sys.argv = [report, folder]
runpy.run_path(report, run_name="__main__")
