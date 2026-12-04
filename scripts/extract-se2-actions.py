#!/usr/bin/env python3
"""Extract the shipped SE2 4.x input action and context catalogue from *.def JSON."""
from __future__ import annotations

import argparse
import json
from collections import defaultdict
from pathlib import Path


def load_def(path: Path) -> dict:
    data = json.loads(path.read_text(encoding="utf-8-sig"))
    return {"type": data.get("$Type", ""), **(data.get("$Value") or {})}


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("content", type=Path, help="GameData/Vanilla/Content folder")
    parser.add_argument("output", type=Path)
    args = parser.parse_args()

    files = sorted(args.content.rglob("*.def"))
    categories = {}
    actions = {}
    contexts = {}
    mappings = {}
    for path in files:
        try:
            item = load_def(path)
        except (json.JSONDecodeError, UnicodeDecodeError):
            continue
        kind = item["type"].rsplit(".", 1)[-1]
        if kind == "ActionCategoryDefinitionObjectBuilder":
            categories[item["Guid"]] = {"id": item["Guid"], "name": item.get("DisplayName", ""), "source": path.name}
        elif kind == "InputActionDefinitionObjectBuilder":
            actions[item["Guid"]] = {
                "id": item["Guid"], "name": item.get("Name", ""),
                "label": item.get("DisplayName", ""), "input_type": item.get("ExpectedInputType", "Unknown"),
                "category_id": item.get("Category"), "default_analog_value": item.get("DefaultAnalogValue"),
                "unfiltered": item.get("Unfiltered", False), "reactivate": item.get("Reactivate", False),
                "source": path.relative_to(args.content).as_posix(),
            }
        elif kind == "InputContextDefinitionObjectBuilder":
            contexts[item["Guid"]] = {
                "id": item["Guid"], "name": item.get("Name", path.stem),
                "layer": item.get("Layer", ""), "capture_all": item.get("CaptureAllInput", False),
                "passthrough_action_ids": item.get("PassthroughActions", []),
                "action_ids": item.get("Actions", []), "source": path.relative_to(args.content).as_posix(),
            }
        elif kind == "ActionControlMappingDefinitionObjectBuilder":
            mappings.update(item.get("ControlsPerAction", {}))

    action_contexts: dict[str, list[str]] = defaultdict(list)
    for context in contexts.values():
        for action_id in context["action_ids"]:
            action_contexts[action_id].append(context["id"])
    for action_id, action in actions.items():
        action["contexts"] = sorted(action_contexts.get(action_id, []))
        action["defaults"] = mappings.get(action_id, [])
        category = categories.get(action["category_id"])
        action["category"] = category["name"] if category else "Uncategorized"

    result = {
        "game": "Space Engineers 2",
        "source": "GameData/Vanilla/Content/**/*.def",
        "definitions_scanned": len(files),
        "category_count": len(categories),
        "action_count": len(actions),
        "context_count": len(contexts),
        "categories": sorted(categories.values(), key=lambda x: x["name"]),
        "actions": sorted(actions.values(), key=lambda x: (x["category"], x["name"])),
        "contexts": sorted(contexts.values(), key=lambda x: (str(x["layer"] or ""), x["name"])),
    }
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"Scanned {len(files)} definitions. Wrote {len(actions)} actions, {len(categories)} categories, {len(contexts)} contexts to {args.output}")


if __name__ == "__main__":
    main()
