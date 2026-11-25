"""Plan resource registration and the preload tiers for the generated init."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from .common import c_string, sanitize_identifier
from .errors import fail

PRELOAD_TIERS = ("eager", "lazy", "ondemand")


def _collect_file_fonts(ir: dict[str, Any]) -> dict[str, dict[str, Any]]:
    """Collect (font id -> source + every size used by the document)."""
    fonts: dict[str, dict[str, Any]] = {}

    def add(font_id: Any, source: Any, size: Any) -> None:
        if not font_id or not source:
            return
        source_name = Path(str(source)).name
        item = fonts.setdefault(str(font_id), {"source": source_name, "sizes": set()})
        try:
            value = int(size or 0)
        except (TypeError, ValueError):
            value = 0
        if value > 0:
            item["sizes"].add(value)

    for font in ir.get("fonts", []):
        add(font.get("id"), font.get("primary_src"), font.get("image_font_height"))

    def walk(node: dict[str, Any]) -> None:
        style = node.get("style") or {}
        resolved = node.get("resolved_font") or {}
        size = style.get("font_size")
        if size is None:
            size = style.get("image_font_size")
        add(resolved.get("font_id"), resolved.get("primary_src"), size)
        for child in node.get("children") or []:
            walk(child)

    for screen in ir.get("screens", []):
        root = screen.get("root")
        if isinstance(root, dict):
            walk(root)
    return fonts


def _preload_map(
    ir: dict[str, Any], image_ids: set[str], font_ids: set[str]
) -> tuple[dict[str, str], dict[str, str]]:
    sidecar = ir.get("sidecar")
    raw = sidecar.get("preload") if isinstance(sidecar, dict) else None
    image_tiers: dict[str, str] = {}
    font_tiers: dict[str, str] = {}
    if not isinstance(raw, dict):
        return image_tiers, font_tiers

    if "images" in raw or "fonts" in raw:
        for key, target, known in (
            ("images", image_tiers, image_ids),
            ("fonts", font_tiers, font_ids),
        ):
            value = raw.get(key)
            if not isinstance(value, dict):
                continue
            for resource_id, tier in value.items():
                resource_id = str(resource_id)
                if resource_id not in known:
                    fail("E104", f"preload references unknown {key[:-1]} id: {resource_id!r}")
                target[resource_id] = str(tier)
        return image_tiers, font_tiers

    for resource_id, tier in raw.items():
        resource_id = str(resource_id)
        found = False
        if resource_id in image_ids:
            image_tiers[resource_id] = str(tier)
            found = True
        if resource_id in font_ids:
            font_tiers[resource_id] = str(tier)
            found = True
        if not found:
            fail("E104", f"preload references unknown resource id: {resource_id!r}")
    return image_tiers, font_tiers


def _validate_tiers(tiers: dict[str, str]) -> None:
    for resource_id, tier in tiers.items():
        if tier not in PRELOAD_TIERS:
            fail(
                "E103",
                f"unsupported preload tier {tier!r} for resource {resource_id!r}; "
                f"expected one of {', '.join(PRELOAD_TIERS)}",
            )


def _font_registration(font_id: str, source: str, size: int, indent: str) -> str:
    return (
        f'{indent}{{ char path[512]; snprintf(path, sizeof(path), "%s/%s", asset_path, '
        f"{c_string(source)}); jsonui_font_register_file({c_string(font_id)}, path, "
        f"{int(size)}); }}"
    )


def resource_plan(ir: dict[str, Any]) -> dict[str, Any]:
    fonts = _collect_file_fonts(ir)
    images: dict[str, str] = {}
    for image in ir.get("images", []):
        image_id = image.get("id")
        if image_id:
            images[str(image_id)] = "jsonui_image_" + sanitize_identifier(str(image_id))

    image_tiers, font_tiers = _preload_map(ir, set(images), set(fonts))
    _validate_tiers(image_tiers)
    _validate_tiers(font_tiers)

    plan: dict[str, Any] = {
        "externs": [],
        "eager_lines": [],
        "lazy_images": [],
        "lazy_fonts": [],
        "ondemand_images": [],
        "ondemand_fonts": [],
        "has_fonts": bool(fonts),
    }

    for image_id, symbol in images.items():
        plan["externs"].append(f"extern const lv_image_dsc_t {symbol};")
        tier = image_tiers.get(image_id, "lazy")
        if tier == "eager":
            plan["eager_lines"].append(
                f"    jsonui_image_register({c_string(image_id)}, &{symbol});"
            )
        elif tier == "lazy":
            plan["lazy_images"].append((image_id, symbol))
        else:
            plan["ondemand_images"].append((image_id, symbol))

    for font_id, font in fonts.items():
        source = font["source"]
        sizes = sorted(font["sizes"]) or [16]
        tier = font_tiers.get(font_id, "lazy")
        if tier == "eager":
            for size in sizes:
                plan["eager_lines"].append(_font_registration(font_id, source, size, "    "))
        elif tier == "lazy":
            plan["lazy_fonts"].append((font_id, source, sizes))
        else:
            plan["ondemand_fonts"].append((font_id, source, sizes))

    return plan
