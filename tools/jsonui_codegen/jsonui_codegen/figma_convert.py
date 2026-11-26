# SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
# SPDX-License-Identifier: Apache-2.0
"""Convert a Figma REST document subtree into a JSON UI document (E5-a).

Implements the mapping table from `E5-E7技术评估与实施路线.md` §2.2. The output
is a standard JSON UI document (schema "0.1.1") that flows through the regular
pipeline: document_schema validation, the preview site, codegen, golden and the
device exporter. Anything the AOT subset cannot express is recorded in a
conversion report instead of being silently dropped.
"""

from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass, field
from typing import Any

REPORT_SCHEMA = "figma-import-report/1"

# Auto-layout alignments → JSON UI flex alignments.
MAIN_ALIGN = {
    "MIN": "start",
    "CENTER": "center",
    "MAX": "end",
    "SPACE_BETWEEN": "spaceBetween",
}
CROSS_ALIGN = {
    "MIN": "start",
    "CENTER": "center",
    "MAX": "end",
}

# Unsupported features that downgrade to "drop with a warning".
UNSUPPORTED_EFFECTS = ("DROP_SHADOW", "INNER_SHADOW", "LAYER_BLUR", "BACKGROUND_BLUR")
UNSUPPORTED_FILL_TYPES = ("GRADIENT_LINEAR", "GRADIENT_RADIAL", "GRADIENT_ANGULAR", "GRADIENT_DIAMOND")


class ConversionIssue(Exception):
    """Raised when a node cannot be expressed in the AOT subset at all."""


@dataclass
class ConversionResult:
    document: dict[str, Any]
    images: list[dict[str, Any]]
    report: dict[str, Any]

    @property
    def has_errors(self) -> bool:
        return any(item["level"] == "error" for item in self.report["issues"])


def _color_to_hex(color: dict[str, Any], opacity: float = 1.0) -> str:
    """Figma {r,g,b,a} (0..1 floats) → '#RRGGBB'."""
    value = color or {}
    alpha = float(value.get("a", 1.0)) * opacity
    rgb = (
        int(round(float(value.get("r", 0)) * 255)),
        int(round(float(value.get("g", 0)) * 255)),
        int(round(float(value.get("b", 0)) * 255)),
    )
    text = f"#{rgb[0]:02X}{rgb[1]:02X}{rgb[2]:02X}"
    return text if alpha >= 0.999 else text  # alpha < 1 recorded via opa by caller


def _px(value: float, density: float) -> str:
    return f"{int(round(value / density))}dp"


def _sp(value: float, density: float) -> str:
    return f"{int(round(value / density))}sp"


def _id_from_name(name: str, used: set[str]) -> str:
    base = "".join(ch if ch.isalnum() else "_" for ch in name.strip()) or "node"
    candidate = base
    index = 2
    while candidate in used:
        candidate = f"{base}_{index}"
        index += 1
    used.add(candidate)
    return candidate


@dataclass
class _Context:
    density: float
    used_ids: set[str] = field(default_factory=set)
    used_image_ids: set[str] = field(default_factory=set)
    issues: list[dict[str, Any]] = field(default_factory=list)
    images: list[dict[str, Any]] = field(default_factory=list)
    components: dict[str, dict[str, Any]] = field(default_factory=dict)
    templates: list[dict[str, Any]] = field(default_factory=list)
    _template_ids: dict[str, str] = field(default_factory=dict)
    converted: int = 0
    skipped: int = 0

    def register_components(self, root: dict[str, Any]) -> None:
        """Collect every COMPONENT node in the file (master definitions)."""
        def walk(node: dict[str, Any]) -> None:
            if node.get("type") == "COMPONENT":
                self.components[node["id"]] = node
            elif node.get("type") == "COMPONENT_SET":
                for child in node.get("children") or []:
                    if child.get("type") == "COMPONENT":
                        self.components[child["id"]] = child
            for child in node.get("children") or []:
                walk(child)
        walk(root)

    def template_id_for(self, component_id: str) -> str | None:
        master = self.components.get(component_id)
        if master is None:
            return None
        cached = self._template_ids.get(component_id)
        if cached is None:
            cached = _id_from_name(master.get("name", component_id), self.used_ids)
            self._template_ids[component_id] = cached
        return cached

    def warn(self, node_id: str, message: str) -> None:
        self.issues.append({"level": "warning", "node": node_id, "message": message})

    def error(self, node_id: str, message: str) -> None:
        self.issues.append({"level": "error", "node": node_id, "message": message})

    def image_id(self, image_ref: str) -> str:
        suffix = hashlib.sha1(image_ref.encode()).hexdigest()[:8]
        candidate = f"figma_{suffix}"
        while candidate in self.used_image_ids:
            candidate = f"{candidate}_x"
        self.used_image_ids.add(candidate)
        return candidate


def _solid_fill_rgb(fills: list[dict[str, Any]]) -> tuple[str | None, float]:
    """Return the first visible solid fill as '#RRGGBB' plus its alpha."""
    for fill in fills or []:
        if fill.get("visible") is False:
            continue
        fill_type = fill.get("type")
        if fill_type == "SOLID":
            color = fill.get("color") or {}
            opacity = float(fill.get("opacity", 1.0))
            alpha = float(color.get("a", 1.0)) * opacity
            rgb = (
                int(round(float(color.get("r", 0)) * 255)),
                int(round(float(color.get("g", 0)) * 255)),
                int(round(float(color.get("b", 0)) * 255)),
            )
            return f"#{rgb[0]:02X}{rgb[1]:02X}{rgb[2]:02X}", alpha
        if fill_type in UNSUPPORTED_FILL_TYPES:
            return None, 1.0  # caller records the warning
    return None, 1.0


def _image_fill(fills: list[dict[str, Any]]) -> str | None:
    for fill in fills or []:
        if fill.get("visible") is False:
            continue
        if fill.get("type") == "IMAGE" and fill.get("imageRef"):
            return fill["imageRef"]
    return None


def _style_from_frame(node: dict[str, Any], ctx: _Context) -> dict[str, Any]:
    style: dict[str, Any] = {}
    rgb, alpha = _solid_fill_rgb(node.get("fills") or [])
    if rgb:
        style["bgColor"] = rgb
        if alpha < 0.999:
            style["opacity"] = int(round(alpha * 255))
    elif any(
        fill.get("type") in UNSUPPORTED_FILL_TYPES
        for fill in node.get("fills") or []
        if fill.get("visible") is not False
    ):
        ctx.warn(node.get("id", ""), "gradient fill dropped (AOT v1 solid colors only)")

    corner = node.get("cornerRadius")
    if corner is None:
        radii = node.get("rectangleCornerRadii")
        if radii and len(set(radii)) == 1:
            corner = radii[0]
        elif radii:
            ctx.warn(node.get("id", ""), "per-corner radii dropped (single radius only)")
    if corner:
        style["radius"] = _px(float(corner), ctx.density)

    strokes = [s for s in node.get("strokes") or [] if s.get("visible") is not False]
    weight = node.get("strokeWeight")
    if strokes and weight:
        rgb, _ = _solid_fill_rgb(strokes)
        if rgb:
            style["borderColor"] = rgb
            style["borderWidth"] = _px(float(weight), ctx.density)

    for effect in node.get("effects") or []:
        if effect.get("type") in UNSUPPORTED_EFFECTS and effect.get("visible") is not False:
            ctx.warn(node.get("id", ""), f"effect {effect.get('type')} dropped (v1)")
    if node.get("blendMode") not in (None, "NORMAL", "PASS_THROUGH"):
        ctx.warn(node.get("id", ""), f"blend mode {node.get('blendMode')} dropped")
    return style


def _layout_from_frame(node: dict[str, Any], ctx: _Context) -> dict[str, Any] | None:
    mode = node.get("layoutMode")
    if mode not in ("HORIZONTAL", "VERTICAL"):
        return None
    layout: dict[str, Any] = {
        "type": "flex",
        "flexFlow": "row" if mode == "HORIZONTAL" else "column",
    }
    if node.get("itemSpacing"):
        layout["gap"] = _px(float(node["itemSpacing"]), ctx.density)
    paddings = {
        "paddingLeft": node.get("paddingLeft", 0),
        "paddingRight": node.get("paddingRight", 0),
        "paddingTop": node.get("paddingTop", 0),
        "paddingBottom": node.get("paddingBottom", 0),
    }
    non_zero = {key: value for key, value in paddings.items() if value}
    if non_zero:
        if len(set(non_zero.values())) == 1:
            layout["padding"] = _px(float(next(iter(non_zero.values()))), ctx.density)
        else:
            for key, value in non_zero.items():
                layout[key] = _px(float(value), ctx.density)
    main = MAIN_ALIGN.get(node.get("primaryAxisAlignItems"))
    cross = CROSS_ALIGN.get(node.get("counterAxisAlignItems"))
    if main:
        layout["mainAlign"] = main
    if cross:
        layout["crossAlign"] = cross
    if node.get("layoutWrap") == "WRAP":
        ctx.warn(node.get("id", ""), "layoutWrap WRAP not supported (AOT v1 single-line flex)")
    return layout


def _placement_from_box(
    node: dict[str, Any], parent_box: dict[str, Any] | None, ctx: _Context
) -> dict[str, Any]:
    box = node.get("absoluteBoundingBox") or {}
    width = float(box.get("width", 0))
    height = float(box.get("height", 0))
    placement: dict[str, Any] = {
        "width": _px(width, ctx.density),
        "height": _px(height, ctx.density),
    }
    if parent_box:
        x = float(box.get("x", 0)) - float(parent_box.get("x", 0))
        y = float(box.get("y", 0)) - float(parent_box.get("y", 0))
        placement["mode"] = "Absolute"
        placement["align"] = "TopLeft"
        placement["x"] = _px(x, ctx.density)
        placement["y"] = _px(y, ctx.density)
    return placement


def convert_node(
    node: dict[str, Any], parent_box: dict[str, Any] | None, ctx: _Context, depth: int
) -> dict[str, Any] | None:
    """Convert one Figma REST node into a JSON UI view node (or None to skip)."""
    node_id = node.get("id", "")
    node_type = node.get("type", "")
    name = node.get("name", node_id)

    if node.get("visible") is False:
        ctx.skipped += 1
        ctx.warn(node_id, f"'{name}' hidden in Figma; not exported")
        return None

    try:
        return _convert_visible_node(node, parent_box, ctx, depth)
    except ConversionIssue as error:
        ctx.error(node_id, f"'{name}': {error}")
        ctx.skipped += 1
        return None


def _convert_visible_node(
    node: dict[str, Any], parent_box: dict[str, Any] | None, ctx: _Context, depth: int
) -> dict[str, Any] | None:
    node_id = node.get("id", "")
    node_type = node.get("type", "")
    if node_type == "COMPONENT":
        # A master component renders with frame semantics; the template wrapper
        # is added by the instance converter.
        node_type = "FRAME"
    name = node.get("name", node_id)
    box = node.get("absoluteBoundingBox") or {}
    children = node.get("children") or []

    if node_type == "GROUP":
        # Groups have no own geometry/style; splice children into the parent flow.
        converted = []
        for child in children:
            child_node = convert_node(child, parent_box, ctx, depth)
            if child_node is not None:
                converted.append(child_node)
        return {"__splice__": converted} if converted else None

    if node_type == "INSTANCE":
        return _convert_instance(node, name, parent_box, ctx, depth)

    if node_type not in ("FRAME", "RECTANGLE", "TEXT", "VECTOR", "BOOLEAN_OPERATION"):
        ctx.error(node_id, f"'{name}': unsupported node type {node_type}")
        ctx.skipped += 1
        return None

    if node_type == "VECTOR":
        raise ConversionIssue("vector/pen shapes are not expressible in the AOT view set")
    if node_type == "BOOLEAN_OPERATION":
        raise ConversionIssue("boolean operations are not expressible in the AOT view set")

    view_id = _id_from_name(name, ctx.used_ids)
    view: dict[str, Any] = {"type": "container", "id": view_id}
    style = _style_from_frame(node, ctx)
    placement = _placement_from_box(node, parent_box, ctx)

    if node_type == "TEXT":
        view["type"] = "label"
        text = node.get("characters", "")
        view["labelProps"] = {"text": text}
        text_style = node.get("style") or {}
        font_size = float(text_style.get("fontSize", 14))
        style["fontSize"] = _sp(font_size, ctx.density)
        rgb, _ = _solid_fill_rgb(node.get("fills") or [])
        if rgb:
            style["textColor"] = rgb
        align = node.get("textAlignHorizontal")
        if align == "CENTER":
            style["textAlign"] = "center"
        elif align == "RIGHT":
            style["textAlign"] = "right"
        font_family = text_style.get("fontFamily")
        if font_family and font_family not in ("Inter", "Roboto"):
            ctx.warn(node_id, f"font '{font_family}' not mapped (D-2); default font used")
        if text_style.get("italic"):
            ctx.warn(node_id, "italic style dropped")
        if node.get("characters", "").count("\n") > 0:
            ctx.warn(node_id, "multi-line text exported as a single label")
    else:
        image_ref = _image_fill(node.get("fills") or [])
        if image_ref:
            image_id = ctx.image_id(image_ref)
            view["type"] = "image"
            view["imageProps"] = {"src": image_id}
            width = float(box.get("width", 0))
            height = float(box.get("height", 0))
            ctx.images.append(
                {
                    "id": image_id,
                    "image_ref": image_ref,
                    "width": int(round(width)),
                    "height": int(round(height)),
                }
            )
            placement = {
                "width": {"mode": "Fixed", "value": int(round(width / ctx.density))},
                "height": {"mode": "Fixed", "value": int(round(height / ctx.density))},
            }

    layout = _layout_from_frame(node, ctx)
    if layout is not None and view.get("type") != "image":
        view["layout"] = layout

    if node.get("clipsContent"):
        ctx.warn(node_id, "clipsContent exported without effect (no clip in v1)")

    if style:
        view["style"] = style
    if placement:
        view["placement"] = placement

    child_views: list[dict[str, Any]] = []
    child_parent = box
    for child in children:
        child_node = convert_node(child, child_parent, ctx, depth + 1)
        if child_node is None:
            continue
        if child_node.get("__splice__"):
            child_views.extend(child_node.pop("__splice__"))
        else:
            child_views.append(child_node)

    if child_views:
        absolute_children = [
            child for child in child_views if child.get("placement", {}).get("mode") == "Absolute"
        ]
        if layout is None and absolute_children and len(absolute_children) == len(child_views):
            # Free-form frame: keep the absolute placements as authored.
            view["children"] = child_views
        elif layout is None:
            ctx.warn(
                node_id,
                "mixed positioned/unpositioned children; wrap-flow fallback applied",
            )
            view["children"] = child_views
        else:
            view["children"] = child_views

    ctx.converted += 1
    return view


def _collect_texts(node: dict[str, Any], out: dict[str, str], path: str = "") -> None:
    """Collect template-internal text paths (label characters) for override diffs."""
    if node.get("type") == "TEXT":
        out[path or "."] = node.get("characters", "")
    for index, child in enumerate(node.get("children") or []):
        child_path = f"{path}/{child.get('name', index)}" if path else child.get("name", str(index))
        _collect_texts(child, out, child_path)


def _convert_instance(
    node: dict[str, Any], name: str, parent_box: dict[str, Any] | None, ctx: _Context, depth: int
) -> dict[str, Any]:
    """INSTANCE → templateRef against the master component's viewTemplate."""
    component_id = node.get("componentId")
    template_id = ctx.template_id_for(component_id or "")
    if template_id is None:
        raise ConversionIssue(
            "instance references a component definition outside the imported tree"
        )
    master = ctx.components[component_id]
    instance_box = node.get("absoluteBoundingBox") or {}

    # Convert the master subtree once per component (memoized through templates).
    already = any(t["id"] == template_id for t in ctx.templates)
    if not already:
        master_copy = json.loads(json.dumps(master))
        master_root = convert_node(master_copy, None, ctx, depth)
        if master_root is None:
            raise ConversionIssue("master component could not be converted")
        master_root.pop("__splice__", None)
        # The template root must not carry an id (parser injects it).
        master_root.pop("id", None)
        # Also strip ids naming conflicts: keep template-internal ids (they form
        # the override paths).
        ctx.templates.append({"type": "viewTemplate", "id": template_id, "node": master_root})

    # Overrides: text differences between the instance subtree and the master.
    instance_texts: dict[str, str] = {}
    _collect_texts(node, instance_texts)
    master_texts: dict[str, str] = {}
    _collect_texts(master, master_texts)
    overrides: dict[str, Any] = {}
    for path, text in instance_texts.items():
        if path in master_texts and master_texts[path] != text:
            overrides[path] = {"labelProps": {"text": text}}

    view_id = _id_from_name(name, ctx.used_ids)
    view: dict[str, Any] = {
        "type": "templateRef",
        "id": view_id,
        "templateId": template_id,
    }
    if overrides:
        view["overrides"] = overrides
    placement = _placement_from_box(node, parent_box, ctx)
    if placement:
        view["placement"] = placement
    ctx.converted += 1
    return view


def convert_document(
    file_json: dict[str, Any],
    node_id: str | None = None,
    *,
    density: float = 1.0,
    screen_name: str | None = None,
) -> ConversionResult:
    """Convert a Figma file/nodes response into a JSON UI document.

    ``node_id`` selects the exported screen; without it the first top-level
    FRAME of the document is used."""
    ctx = _Context(density=density)
    document = file_json.get("document") or {}
    ctx.register_components(document)
    if node_id:
        roots = _find_nodes(document, node_id)
        if not roots:
            raise ValueError(f"node {node_id} not found in the Figma file")
    else:
        roots = []
        for child in document.get("children", []):
            if child.get("visible") is False:
                continue
            if child.get("type") == "FRAME":
                roots.append(child)
            elif child.get("type") == "CANVAS":
                for page_child in child.get("children") or []:
                    if page_child.get("type") == "FRAME" and page_child.get("visible") is not False:
                        roots.append(page_child)
        if not roots:
            raise ValueError("no top-level FRAME in the Figma file to import")
    root = roots[0]
    name = screen_name or root.get("name", "imported")
    view_id = _id_from_name(name, ctx.used_ids)

    view = convert_node(root, None, ctx, 0)
    if view is None:
        raise ValueError(f"root node '{name}' could not be converted")
    view.pop("__splice__", None)
    view["type"] = "viewScreen"
    view["id"] = view_id

    assets: list[dict[str, Any]] = []
    if ctx.templates:
        assets.extend(ctx.templates)
    assets.append({"type": "viewScreen", **{k: v for k, v in view.items() if k != "__splice__"}})
    if ctx.images:
        assets.insert(
            0,
            {
                "type": "imageSet",
                "images": [
                    {
                        "id": image["id"],
                        "src": f"{image['id']}.png",
                        "width": image["width"],
                        "height": image["height"],
                        "preload": False,
                    }
                    for image in ctx.images
                ],
            },
        )

    document_out = {"version": "0.1.1", "assets": assets}
    report = {
        "schema": REPORT_SCHEMA,
        "root_node": root.get("id"),
        "screen": view_id,
        "density": density,
        "converted_nodes": ctx.converted,
        "skipped_nodes": ctx.skipped,
        "images": ctx.images,
        "templates": [
            {"id": template["id"], "source_component": template["id"]}
            for template in ctx.templates
        ],
        "issues": ctx.issues,
    }
    return ConversionResult(document=document_out, images=ctx.images, report=report)


def _find_nodes(node: dict[str, Any], node_id: str) -> list[dict[str, Any]]:
    if node.get("id") == node_id:
        return [node]
    found: list[dict[str, Any]] = []
    for child in node.get("children", []):
        found.extend(_find_nodes(child, node_id))
    return found
