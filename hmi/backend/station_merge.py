"""Combine two stations that describe the same machine, one run by steps and one by an external program."""
from __future__ import annotations

import copy
import hashlib
import json
import re
import shutil
from datetime import datetime
from typing import Literal
from uuid import uuid4

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from . import line, plc, project_variables as pv, sequences, vsim_validation as sim, vsims

router = APIRouter(prefix="/api/plc/vsims")
_REFERENCE = re.compile(rf"(?:T|TIME)#[0-9A-Za-z_.]+|{sim._WORD}(?:\.{sim._WORD})?", re.I)
# Parameters that name another device, as paths inside `params`.
_LINKS = (("reject", "conveyor"), ("cut", "strip"), ("cut", "carriage"), ("pickFrom", "device"), ("dropTo", "device"),
          ("spawn", "outfeed"), ("master", "conveyor"), ("conveyor",))

# Names inside a group such as spawn or reject, where the shared label would mislead.
_NESTED = {"at": "位置 (mm)", "interval": "间隔 (ms)", "jitter": "抖动 (ms)", "maxParts": "数量上限", "defects": "不良属性"}


class Merge(BaseModel):
    source: str = Field(pattern=r"^[0-9a-f]{12}$")
    parameters: Literal["target", "source"] = "target"
    dryRun: bool = True
    revision: str = ""


def _ports(device: dict):
    """Port paths and names, without the photoeyes of a conveyor."""
    kinds = sim.KINDS[device["kind"]]
    return [(field, device.get(field)) for group in kinds for field in group]


def _unique(name: str, taken, limit=64) -> str:
    result, number = name, 2
    while result.lower() in taken:
        suffix = f"_{number}"
        result, number = name[:limit - len(suffix)] + suffix, number + 1
    return result


def _pairs(target: list[dict], source: list[dict]) -> dict[str, dict]:
    """Source device id to the target device it stands for: same id, or the only one with that name."""
    pairs, used = {}, set()
    by_id = {sim._key(d["id"]): d for d in target}
    for d in source:
        match = by_id.get(sim._key(d["id"]))
        if match and match["kind"] == d["kind"]:
            pairs[sim._key(d["id"])] = match
            used.add(match["id"])
    for d in source:
        if sim._key(d["id"]) in pairs:
            continue
        rows = [t for t in target if t["id"] not in used and t["kind"] == d["kind"] and t["name"].strip() == d["name"].strip()]
        if len(rows) == 1:
            pairs[sim._key(d["id"])] = rows[0]
            used.add(rows[0]["id"])
    return pairs


def _photoeye(eye: dict, rows: list[dict]) -> dict | None:
    same = [row for row in rows if sim._key(row["id"]) == sim._key(eye["id"])] or \
        [row for row in rows if row["at"] == eye["at"] and row.get("when") == eye.get("when")]
    return same[0] if len(same) == 1 else None


def _differences(target: dict, source: dict, prefix="") -> list[dict]:
    rows = []
    for key in dict.fromkeys([*target, *source]):
        if key == "sensors" or target.get(key) == source.get(key):
            continue
        a, b = target.get(key), source.get(key)
        label = prefix + ((_NESTED.get(key) if prefix else None) or vsims._PARAMETER.get(key, key))
        if isinstance(a, dict) and isinstance(b, dict):
            rows += _differences(a, b, label + " · ")
        else:
            rows.append({"label": label, "target": a, "source": b})
    return rows


class _Merger:
    def __init__(self, target, source, target_sequence, source_sequence, parameters):
        self.target, self.source = target, source
        self.sequence = copy.deepcopy(target_sequence)
        self.shared = target["sequenceId"] == source["sequenceId"]
        self.variables = {sim._key(v["name"]): v for v in self.sequence["variables"]}
        self.source_variables = {sim._key(v["name"]): v for v in source_sequence.get("variables", [])}
        self.pairs = _pairs(target["devices"], source["devices"])
        self.parameters = parameters
        self.names: dict[str, str] = {}
        self.added: list[str] = []
        # Inputs that a target device already writes cannot be written twice.
        self.written = {sim._key(name) for d in sim.VSim.model_validate(target).devices
                        for _, name, direction, _ in sim.device_ports(d) if direction == "write" and name}
        for probe in ((target["scene"].get("spatial") or {}).get("probes") or []):
            self.written |= {sim._key(probe.get("input")), sim._key(probe.get("analog"))} - {""}
        ids = {sim._key(d["id"]) for d in target["devices"]}
        self.ids = {}
        for d in source["devices"]:
            key = sim._key(d["id"])
            if key in self.pairs:
                self.ids[key] = self.pairs[key]["id"]
            else:
                self.ids[key] = _unique(d["id"], ids)
                ids.add(self.ids[key].lower())

    def name(self, name: str | None, writes=False) -> str | None:
        """The target signal for a source signal. It is added when the target has no equivalent."""
        key = sim._key(name)
        if not key or key in self.names:
            return self.names.get(key, name)
        row = self.source_variables.get(key)
        if row is None:
            return name
        existing = self.variables.get(key)
        fits = existing and existing["dir"] == row["dir"] and existing["type"] == row["type"]
        if fits and not (writes and key in self.written):
            self.names[key] = existing["name"]
        else:
            fresh = _unique(row["name"], self.variables) if existing else row["name"]
            added = {**row, "name": fresh, "address": ""}
            self.sequence["variables"].append(added)
            self.variables[fresh.lower()] = added
            self.names[key] = fresh
            self.added.append(fresh)
        if writes:
            self.written.add(sim._key(self.names[key]))
        return self.names[key]

    def expression(self, text: str) -> str:
        def swap(match):
            word = match[0]
            if "#" in word or word.upper() in sim.sequence_engine.KEYWORDS:
                return word
            if "." in word:
                head, field = word.split(".", 1)
                return self.ids.get(head.lower(), head) + "." + field
            return self.name(word)
        return _REFERENCE.sub(swap, text)

    def relink(self, params: dict) -> None:
        for path in _LINKS:
            node = params
            for part in path[:-1]:
                node = node.get(part) if isinstance(node, dict) else None
            if isinstance(node, dict) and isinstance(node.get(path[-1]), str):
                node[path[-1]] = self.ids.get(sim._key(node[path[-1]]), node[path[-1]])

    def run(self) -> dict:
        source_devices = copy.deepcopy(self.source["devices"])
        # Ports of the same device are the same signal, whatever each sequence calls it.
        for d in source_devices:
            twin = self.pairs.get(sim._key(d["id"]))
            if not twin:
                continue
            for field, name in _ports(d):
                if name and twin.get(field):
                    self.names.setdefault(sim._key(name), twin[field])
            if d["kind"] == "conveyor":
                for eye in d["params"].get("sensors", []):
                    same = _photoeye(eye, twin["params"].get("sensors", []))
                    if same:
                        self.names.setdefault(sim._key(eye["input"]), same["input"])
        devices = copy.deepcopy(self.target["devices"])
        matched, new_devices = [], []
        for d in source_devices:
            twin = self.pairs.get(sim._key(d["id"]))
            row = next(x for x in devices if x["id"] == twin["id"]) if twin else None
            before = copy.deepcopy(d["params"])
            self.relink(d["params"])
            if d["kind"] == "signal" and d["params"].get("mode") == "follow" or d["kind"] == "sensor":
                d["params"]["expr"] = self.expression(d["params"]["expr"])
            writes = set(sim.KINDS[d["kind"]][2] + sim.KINDS[d["kind"]][3])
            for field, name in _ports(d):
                if name and not (row and row.get(field)):
                    d[field] = self.name(name, field in writes)
            eyes = d["params"].get("sensors", []) if d["kind"] == "conveyor" else []
            if row is None:
                for eye in eyes:
                    eye["input"] = self.name(eye["input"], True)
                d["id"] = self.ids[sim._key(d["id"])]
                devices.append(d)
                new_devices.append(d["name"])
                continue
            differences = _differences(row["params"], before)
            old_eyes = row["params"].get("sensors", []) if eyes or row["kind"] == "conveyor" else []
            merged = [dict(eye) for eye in old_eyes]
            for eye in eyes:
                same = _photoeye(eye, old_eyes)
                if same:
                    if any(same.get(key) != eye.get(key) for key in ("at", "when")):
                        differences.append({"label": "光电 " + same["id"], "target": {k: same.get(k) for k in ("at", "when")},
                                            "source": {k: eye.get(k) for k in ("at", "when")}})
                        if self.parameters == "source":
                            merged[old_eyes.index(same)] = {**eye, "id": same["id"], "input": same["input"]}
                else:
                    merged.append({**eye, "id": _unique(eye["id"], {sim._key(x["id"]) for x in merged}),
                                   "input": self.name(eye["input"], True)})
            for field, name in _ports(d):
                if name and not row.get(field):
                    row[field] = d[field]
            if self.parameters == "source":
                row["params"] = d["params"]
            if row["kind"] == "conveyor":
                row["params"]["sensors"] = merged
            matched.append({"id": row["id"], "name": row["name"], "differences": differences})
        result = {**copy.deepcopy(self.target), "devices": devices}
        self._rules(result)
        return {"config": result, "matched": matched, "addedDevices": new_devices}

    def _rules(self, result: dict) -> None:
        def extend(key, rows, same, fix):
            kept = result.setdefault(key, [])
            for row in copy.deepcopy(rows):
                fix(row)
                if not any(same(row) == same(old) for old in kept):
                    kept.append({**row, "id": _unique(row["id"], {sim._key(x["id"]) for x in kept})})

        def lock(row):
            row["never"] = self.expression(row["never"])

        def fault(row):
            key = sim._key(row["target"])
            if key in self.ids:
                row["target"] = self.ids[key]
            else:
                row["target"] = self.name(row["target"])
            # Alarm steps are step numbers of the other sequence.
            row["alarmSteps"] = []

        extend("interlocks", self.source.get("interlocks", []), lambda r: "".join(r["never"].split()).lower(), lock)
        extend("faults", self.source.get("faults", []), lambda r: (r["kind"], sim._key(r["target"])), fault)
        if self.source.get("quality"):
            extend("quality", self.source["quality"], lambda r: "".join(r["expr"].split()).lower(), lambda row: None)


def _station(doc: line.Stored, target: str, source: str, names: dict[str, str], ports: set[str]):
    """The external bindings of the combined station, and the target entry they replace."""
    rows = {s.vsimId: s for s in doc.plan.stations} if doc.plan else {}
    own, other = rows.get(target), rows.get(source)
    if other is None:
        return own
    signals = list(own.signals) if own else []
    bound, used = {s.port.lower() for s in signals}, {s.id for s in signals}
    for signal in other.signals:
        port = names.get(signal.port.lower(), signal.port)
        if port.lower() in ports and port.lower() not in bound and signal.id not in used:
            signals.append(signal.model_copy(update={"port": port}))
            bound.add(port.lower())
            used.add(signal.id)
    return (own or other).model_copy(update={"vsimId": target, "signals": signals}) if signals else None


def _plain(sequence: dict) -> bool:
    """A sequence that only lists signals and has no logic of its own."""
    return len(sequence.get("steps", [])) <= 1 and not sequence.get("transitions") and not sequence.get("rules") and \
        not any(step.get("actions") for step in sequence.get("steps", []))


def _token(*values) -> str:
    return hashlib.sha256(json.dumps(values, ensure_ascii=False, sort_keys=True).encode()).hexdigest()[:24]


@router.post("/{vid}/merge")
def merge(vid: str, body: Merge):
    """Preview or save the station `vid` with everything the station `source` adds to it."""
    if body.source == vid:
        raise HTTPException(422, "请选择另一个工站")
    with plc.lock:
        folders = [vsims._folder(vid), vsims._folder(body.source)]
        stored = [vsims._read(folder / "vsim.json") for folder in folders]
        steps = [vsims._sequence(data["sequenceId"]) for data in stored]
        for data, step in zip(stored, steps, strict=True):
            if step is None:
                raise HTTPException(422, f"「{data['name']}」的逻辑不可用，请先修复")
        configs = []
        for data in stored:
            config, shape = sim.structure(data)
            if config is None:
                raise HTTPException(422, f"「{data['name']}」· {shape['issues'][0]['text']}")
            configs.append(config.dump())
        doc = line.current()
        revision = _token(*[d.get("updatedAt") for d in stored], *[s.get("updated_at") for s in steps], doc.nonce, body.parameters)
        merger = _Merger(*configs, *steps, body.parameters)
        merged = merger.run()
        config, sequence = merged["config"], merger.sequence
        notes = []
        scene_from = None
        if (folders[1] / vsims.scene.FILE_NAME).is_file() and configs[1]["scene"].get("file"):
            if config["scene"].get("file"):
                notes.append(f"保留「{stored[0]['name']}」的 3D 场景。「{stored[1]['name']}」的场景仍在项目中，可在工站的「搭建」中选用，或在工程清单中删除。")
            elif any(key != value.lower() for key, value in [*merger.ids.items(), *merger.names.items()]):
                notes.append("设备或信号名称有变化，3D 场景没有带入。合并后请在工站的「搭建」中重新选择。")
            else:
                config["scene"], scene_from = copy.deepcopy(configs[1]["scene"]), folders[1] / vsims.scene.FILE_NAME
                notes.append(f"使用「{stored[1]['name']}」的 3D 场景。")
        plain = _plain(steps[1])
        if not merger.shared and not plain:
            notes.append(f"「{steps[1]['name']}」的步、转移和常驻逻辑不会并入，该逻辑仍保留在 PLC 下。")
        others = [row for row in vsims.list_vsims(sequenceId=stored[1]["sequenceId"])["vsims"] if row["id"] not in (vid, body.source)]
        drop_sequence = plain and not merger.shared and not others
        if len(sequence["variables"]) > sequences.MAX_VARIABLES:
            raise HTTPException(422, f"合并后逻辑变量将超过 {sequences.MAX_VARIABLES} 个")
        checked, check = vsims._checked(config, sequence)
        ports = {sim._key(name): direction for device in sim.VSim.model_validate(checked).devices
                 for _, name, direction, _ in sim.device_ports(device) if name}
        for probe in ((config["scene"].get("spatial") or {}).get("probes") or []):
            ports |= {sim._key(name): "write" for name in (probe.get("input"), probe.get("analog")) if name}
        for row in config["interlocks"] + [d["params"] for d in config["devices"] if "expr" in d["params"]]:
            for ref in sim.expression_references(row.get("never") or row.get("expr")) if not check["errors"] else []:
                if merger.variables.get(ref.lower(), {}).get("dir") == "output":
                    ports.setdefault(ref.lower(), "read")
        station = _station(doc, vid, body.source, merger.names, set(ports))
        bound = {s.port.lower() for s in station.signals} if station else set()
        spelling = {key: row["name"] for key, row in merger.variables.items()}
        missing = sorted(spelling.get(key, key) for key, direction in ports.items() if direction == "read" and key not in bound)
        answer = {
            "dryRun": body.dryRun, "revision": revision, "name": stored[0]["name"], "source": stored[1]["name"],
            "matched": merged["matched"], "addedDevices": merged["addedDevices"], "addedSignals": merger.added,
            "renamed": [{"from": merger.source_variables[key]["name"], "to": value} for key, value in merger.names.items()
                        if key in merger.source_variables and value.lower() != key],
            "binding": {"count": len(station.signals), "missing": missing} if station else None,
            "removedSequence": steps[1]["name"] if drop_sequence else "", "notes": notes, "check": check,
        }
        if body.dryRun:
            return answer
        if body.revision != revision:
            raise HTTPException(409, "工站、逻辑或外部绑定已变化，请重新预览合并结果")
        if check["errors"]:
            raise HTTPException(422, next(i["text"] for i in check["issues"] if i["level"] == "error"))
        _apply(vid, body.source, folders, config, sequence, steps, merger, station, doc, scene_from, drop_sequence)
        return answer


def _apply(vid, source, folders, config, sequence, steps, merger, station, doc, scene_from, drop_sequence):
    stamp = f"{datetime.now():%Y%m%d-%H%M%S-%f}"
    sid = config["sequenceId"]
    sequence_file, line_file = sequences._path(sid), pv.data_path(line.LINE_FILE)
    scene_file = folders[0] / vsims.scene.FILE_NAME
    originals = {path: path.read_bytes() if path.is_file() else None
                 for path in (folders[0] / "vsim.json", sequence_file, line_file)}
    # The previous version of the kept station stays recoverable beside deleted stations.
    trash = plc.automation_path("vsims", ".trash")
    saved = trash / f"{vid}-{stamp}-before-merge"
    saved.mkdir(parents=True)
    shutil.copyfile(folders[0] / "vsim.json", saved / "vsim.json")
    shutil.copyfile(sequence_file, saved / "sequence.json")
    if originals[line_file] is not None:
        shutil.copyfile(line_file, saved / "line.json")
    try:
        if merger.added:
            with line.follow(sequence=sid):
                sequences._write(sid, sequences.Sequence.model_validate(sequence), steps[0].get("created_at"))
        if scene_from:
            shutil.copyfile(scene_from, scene_file)
        vsims._write(folders[0] / "vsim.json", vsims._record(vid, config))
        current = line.current()
        if current.plan:
            rows = [s for s in current.plan.stations if s.vsimId not in (vid, source)]
            at = min((i for i, s in enumerate(current.plan.stations) if s.vsimId in (vid, source)), default=len(rows))
            if station:
                try:
                    station = line.restamp(station, line.station_catalog(vid)) or station
                except HTTPException:
                    pass  # The binding page lists what is still missing.
                rows.insert(at, station)
            plan = line.Plan(periodMs=current.plan.periodMs, stations=rows) if rows else None
            if plan != current.plan:
                pv.write(line_file, line.Stored(version=1, nonce=uuid4().hex[:24], plan=plan).model_dump())
        shutil.move(str(folders[1]), trash / f"{source}-{stamp}")
    except (HTTPException, OSError, ValueError) as exc:
        for path, data in originals.items():
            if data is None:
                path.unlink(missing_ok=True)
            else:
                path.write_bytes(data)
        if scene_from:
            scene_file.unlink(missing_ok=True)
        if isinstance(exc, HTTPException):
            raise
        raise HTTPException(422, "合并没有完成，两个工站保持原样。" + (str(exc) if isinstance(exc, ValueError) else "")) from exc
    if drop_sequence:
        sequences.discard(steps[1]["id"])
