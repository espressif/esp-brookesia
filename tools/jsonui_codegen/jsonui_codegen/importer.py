"""Safe ui-studio runtime ZIP importer (`import-runtime`).

The importer only unpacks, validates and generates a manifest; it then calls
the existing `export_project` logic. It never rewrites emitter/codegen output.

ZIP safety (fail-fast, exit code 2):
- only `.zip`; nested compressed archives are rejected;
- entries are validated before any byte is written: no absolute paths, no `..`
  traversal, no symlinks, no device/FIFO/socket files, UTF-8 + POSIX separators;
- duplicate paths, case-insensitive collisions and root ambiguity are errors;
- per-file and total uncompressed size limits (default 256 MiB, configurable);
- `studio.meta.json` is ignored; `*.aot.json` is preserved;
- `root.json` must be unique and `version` must be a supported `0.1.1`;
- referenced assets must exist inside the runtime tree (no out-of-bounds
  paths) and unknown asset types are rejected.

Full Project ZIPs are extracted to `workdir/`, Runtime ZIPs to
`workdir/runtime/`; only `workdir/runtime/` is handed to codegen.
"""

from __future__ import annotations

import hashlib
import json
import os
import shutil
import stat
import tempfile
import zipfile
from dataclasses import dataclass, field
from pathlib import Path, PurePosixPath

from .errors import CodegenError

SUPPORTED_RUNTIME_VERSION = "0.1.1"
DEFAULT_MAX_ARCHIVE_BYTES = 256 * 1024 * 1024  # 256 MiB
DEFAULT_MAX_FILE_BYTES = 256 * 1024 * 1024  # 256 MiB

ROOT_JSON_NAME = "root.json"
STUDIO_META_NAME = "studio.meta.json"
RUNTIME_DIR_NAME = "runtime"
IMPORT_MANIFEST_NAME = "import-manifest.json"

# Reject nested compressed archives by extension.
NESTED_ARCHIVE_SUFFIXES = {
    ".zip", ".jar", ".war", ".apk", ".aar", ".tar", ".tgz", ".tar.gz",
    ".gz", ".bz2", ".xz", ".7z", ".rar", ".zst", ".lz4", ".lzma", ".cab",
    ".iso", ".img",
}

# Asset `type` values understood by the parser (`gui_interface`). Anything else
# is a fail-fast "unknown asset type". Plain string asset references and known
# files are not required to carry a `type`.
KNOWN_ASSET_TYPES = {
    "constant",
    "constants",
    "font",
    "fontSet",
    "image",
    "imageSet",
    "interactionTemplate",
    "screen",
    "screenFlow",
    "style",
    "styleSet",
    "theme",
    "view",
    "viewScreen",
    "viewTemplate",
}

# Directories that must be preserved recursively into `design/` + littlefs.
ASSET_DIRECTORIES = (
    "constants",
    "styles",
    "templates",
    "screens",
    "flows",
    "images",
    "fonts",
)


class ImportError_(CodegenError):
    """Import-time validation failure (alias kept simple)."""


def _fail(code: str, message: str) -> None:
    raise CodegenError(code, message)


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(65536), b""):
            digest.update(chunk)
    return digest.hexdigest()


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


@dataclass
class ImportedAsset:
    path: str
    sha256: str
    size: int
    type: str | None = None

    def to_json(self) -> dict:
        entry = {"path": self.path, "sha256": self.sha256, "size": self.size}
        if self.type:
            entry["type"] = self.type
        return entry


@dataclass
class ImportResult:
    runtime_root: Path
    kind: str
    manifest: dict
    assets: list[ImportedAsset] = field(default_factory=list)
    font_set: str | None = None


def _is_nested_archive(name: str) -> bool:
    lower = name.lower()
    if lower.endswith(".tar.gz"):
        return True
    return PurePosixPath(lower).suffix in NESTED_ARCHIVE_SUFFIXES


def _normalize_entry_name(raw_name: str) -> str | None:
    """Return a safe POSIX relative path, or None for directory entries.

    Fails fast on absolute paths, `..` traversal, drive/UNC roots, empty
    components and NUL bytes. Backslashes are normalized to `/`.
    """
    if not raw_name or "\x00" in raw_name:
        _fail("E300", f"unsafe ZIP entry name: {raw_name!r}")
    name = raw_name.replace("\\", "/")
    # collapse duplicate slashes
    while "//" in name:
        name = name.replace("//", "/")
    if name.startswith("/"):
        _fail("E301", f"absolute path in ZIP is not allowed: {raw_name!r}")
    # Windows drive letters / UNC
    if len(name) >= 2 and name[1] == ":":
        _fail("E301", f"drive-letter path in ZIP is not allowed: {raw_name!r}")
    if raw_name.startswith("\\\\") or raw_name.startswith("//"):
        _fail("E301", f"UNC path in ZIP is not allowed: {raw_name!r}")
    is_dir = name.endswith("/")
    if is_dir:
        name = name.rstrip("/")
    if name in ("", "."):
        return None if is_dir else _fail("E300", f"unsafe ZIP entry name: {raw_name!r}")
    parts = name.split("/")
    for part in parts:
        if part in ("", "."):
            continue
        if part == "..":
            _fail("E301", f"path traversal in ZIP is not allowed: {raw_name!r}")
    normalized_parts = [part for part in parts if part not in ("", ".")]
    normalized = "/".join(normalized_parts)
    if not normalized:
        return None if is_dir else _fail("E300", f"unsafe ZIP entry name: {raw_name!r}")
    if normalized == ".." or normalized.startswith("../"):
        _fail("E301", f"path traversal in ZIP is not allowed: {raw_name!r}")
    return None if is_dir else normalized


def _check_file_type(info: zipfile.ZipInfo) -> None:
    mode = info.external_attr >> 16
    file_type = stat.S_IFMT(mode)
    if file_type == 0:
        return  # some tools don't set unix mode; treat as regular
    if info.is_dir():
        if file_type and file_type != stat.S_IFDIR:
            _fail("E302", f"non-directory entry flagged as directory: {info.filename!r}")
        return
    if stat.S_ISLNK(mode):
        _fail("E302", f"symlink entries are not allowed: {info.filename!r}")
    if file_type not in (stat.S_IFREG, stat.S_IFDIR):
        _fail(
            "E302",
            f"non-regular file in ZIP is not allowed (device/fifo/socket): {info.filename!r}",
        )


def _extract_one(
    zf: zipfile.ZipFile,
    info: zipfile.ZipInfo,
    dest_root: Path,
    relative: str,
    *,
    max_file_size: int,
    remaining_total: int,
) -> tuple[Path, int]:
    target = dest_root / relative
    # defense in depth: ensure resolved target stays inside dest_root
    resolved_root = dest_root.resolve()
    resolved_target = (dest_root / relative).resolve()
    try:
        resolved_target.relative_to(resolved_root)
    except ValueError:
        _fail("E301", f"path traversal in ZIP is not allowed: {info.filename!r}")
    target.parent.mkdir(parents=True, exist_ok=True)
    written = 0
    with zf.open(info, "r") as src, open(target, "wb") as dst:
        while True:
            chunk = src.read(65536)
            if not chunk:
                break
            written += len(chunk)
            if written > max_file_size:
                _fail(
                    "E310",
                    f"ZIP entry exceeds per-file size limit {max_file_size}: {info.filename!r}",
                )
            if written > remaining_total:
                _fail("E310", "ZIP total uncompressed size exceeds limit")
            dst.write(chunk)
    return target, written


def _load_json(path: Path, what: str) -> dict:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        _fail("E303", f"invalid {what} at {path}: {exc}")
        raise  # unreachable
    if not isinstance(data, dict):
        _fail("E303", f"invalid {what} at {path}: expected JSON object")
    return data


def _validate_reference(
    ref: str,
    runtime_root: Path,
    *,
    base_dir: Path | None = None,
    must_exist: bool = True,
) -> Path:
    if not isinstance(ref, str) or not ref:
        _fail("E304", f"asset reference must be a non-empty string: {ref!r}")
    if "\x00" in ref:
        _fail("E304", f"asset reference contains NUL: {ref!r}")
    if ref.startswith("$") or "${" in ref:
        _fail(
            "E304",
            f"dynamic/reference asset path is not supported in runtime ZIP import: {ref!r}",
        )
    if ref.startswith(("\\\\", "//")):
        _fail("E304", f"asset reference must be relative inside the runtime: {ref!r}")
    posix = ref.replace("\\", "/")
    if posix.startswith("/") or (len(posix) >= 2 and posix[1] == ":"):
        _fail("E304", f"asset reference must be relative inside the runtime: {ref!r}")
    anchor = base_dir if base_dir is not None else runtime_root
    resolved_root = runtime_root.resolve()
    resolved = (anchor / posix).resolve()
    try:
        resolved.relative_to(resolved_root)
    except ValueError:
        _fail("E304", f"asset reference escapes runtime root (out-of-bounds): {ref!r}")
    if base_dir is None:
        for part in posix.split("/"):
            if part == "..":
                _fail("E304", f"asset reference escapes runtime root (out-of-bounds): {ref!r}")
    if must_exist and not resolved.is_file():
        _fail("E304", f"referenced asset is missing: {ref!r} (expected {resolved})")
    return resolved


def _normalize_parser_key(object_key: str) -> str:
    """Mirror C++ parser_json.cpp key_equals_normalized()."""
    out: list[str] = []
    for ch in object_key:
        if "A" <= ch <= "Z":
            if out:
                out.append("_")
            out.append(ch.lower())
        else:
            out.append(ch)
    return "".join(out)


def _matches_parser_key(object_key: str, query: str) -> bool:
    """Mirror C++ parser_json.cpp find_key_in_object()."""
    if object_key == query:
        return True
    if "_" in query:
        parts = query.split("_")
        camel = parts[0] + "".join(p[:1].upper() + p[1:] for p in parts[1:])
        if object_key == camel:
            return True
    return _normalize_parser_key(object_key) == query


def _iter_matching_values(obj: dict, query: str) -> list[object]:
    """Return every value whose key matches ``query`` under parser normalization."""
    return [
        val for key, val in obj.items()
        if isinstance(key, str) and _matches_parser_key(key, query)
    ]


def _find_parser_value(obj: dict, query: str, default: object = None) -> object:
    """Return the first value matching ``query`` under parser normalization."""
    if query in obj:
        return obj[query]
    matches = _iter_matching_values(obj, query)
    return matches[0] if matches else default


def _validate_font_manifest(payload: dict, base_dir: Path, runtime_root: Path) -> None:
    """Validate file references inside a fontSet inside the runtime tree.

    For ``kind == 'file'`` fonts, system font lookup (e.g. NotoSansSC / Telex)
    remains allowed so the TTF need not exist inside the ZIP, but absolute
    paths, Windows drive/UNC paths, and traversal outside ``runtime_root`` are
    rejected fail-fast. For ``imageFont`` glyphs, the referenced files must
    exist inside ``runtime_root``.
    """
    for fonts in _iter_matching_values(payload, "fonts"):
        if not isinstance(fonts, list):
            continue
        for font in fonts:
            if not isinstance(font, dict):
                continue
            kind = _find_parser_value(font, "kind", "file")
            if kind == "file":
                for src in _iter_matching_values(font, "src"):
                    if isinstance(src, str) and src:
                        _validate_reference(src, runtime_root, base_dir=base_dir, must_exist=False)
            elif kind == "imageFont":
                glyph_groups: list[list] = []
                for glyphs in _iter_matching_values(font, "glyphs"):
                    if isinstance(glyphs, list):
                        glyph_groups.append(glyphs)
                for sizes in _iter_matching_values(font, "sizes"):
                    if isinstance(sizes, list):
                        for size_entry in sizes:
                            if not isinstance(size_entry, dict):
                                continue
                            for glyphs in _iter_matching_values(size_entry, "glyphs"):
                                if isinstance(glyphs, list):
                                    glyph_groups.append(glyphs)
                for glyphs in glyph_groups:
                    for glyph in glyphs:
                        if not isinstance(glyph, dict):
                            continue
                        for src in _iter_matching_values(glyph, "src"):
                            if isinstance(src, str) and src:
                                _validate_reference(
                                    src, runtime_root, base_dir=base_dir, must_exist=True
                                )


def _validate_asset_object(payload: dict, base_dir: Path, runtime_root: Path) -> None:
    asset_type = _find_parser_value(payload, "type")
    if asset_type is not None and asset_type not in KNOWN_ASSET_TYPES:
        _fail(
            "E308",
            f"unknown asset type {asset_type!r}; known: {sorted(KNOWN_ASSET_TYPES)}",
        )
    if asset_type not in ("font", "fontSet"):
        for field_name in ("src", "path", "asset"):
            for ref in _iter_matching_values(payload, field_name):
                if isinstance(ref, str):
                    _validate_reference(ref, runtime_root, base_dir=base_dir, must_exist=True)
    image_lists = _iter_matching_values(payload, "images")
    if asset_type == "imageSet" or any(isinstance(v, list) for v in image_lists):
        for images in image_lists:
            if images is None:
                continue
            if not isinstance(images, list):
                _fail("E307", f"imageSet 'images' must be a list under {base_dir}")
            for image in images:
                if not isinstance(image, dict):
                    _fail("E307", f"imageSet entry must be an object: {image!r}")
                for src in _iter_matching_values(image, "src"):
                    if not isinstance(src, str) or not src:
                        continue
                    if src.startswith(("http://", "https://")):
                        continue
                    _validate_reference(src, runtime_root, base_dir=base_dir, must_exist=True)
    if asset_type == "fontSet" or _iter_matching_values(payload, "fonts"):
        _validate_font_manifest(payload, base_dir, runtime_root)


def _validate_asset_list(assets: object, runtime_root: Path, owner: str) -> None:
    if assets is None:
        return
    if not isinstance(assets, list):
        _fail("E307", f"{owner} 'assets' must be a list")
    for entry in assets:
        if isinstance(entry, str):
            referenced = _validate_reference(entry, runtime_root)
            nested = _load_json(referenced, "referenced asset")
            _validate_asset_object(nested, referenced.parent, runtime_root)
        elif isinstance(entry, dict):
            _validate_asset_object(entry, runtime_root, runtime_root)
        else:
            _fail("E307", f"asset entry must be a string or object: {entry!r}")


def _validate_root_json(runtime_root: Path) -> Path:
    root_json = runtime_root / ROOT_JSON_NAME
    if not root_json.is_file():
        _fail("E305", f"root.json not found in runtime tree: {runtime_root}")
    document = _load_json(root_json, "root.json")
    version = _find_parser_value(document, "version")
    if version != SUPPORTED_RUNTIME_VERSION:
        _fail(
            "E306",
            f"unsupported runtime version {version!r}; supported: {SUPPORTED_RUNTIME_VERSION}",
        )
    return root_json


def _validate_assets(root_json: Path, runtime_root: Path) -> None:
    document = _load_json(root_json, "root.json")
    for asset_list in _iter_matching_values(document, "assets"):
        _validate_asset_list(asset_list, runtime_root, f"root.json ({root_json})")
    for variants in _iter_matching_values(document, "variants"):
        if variants is None:
            continue
        if not isinstance(variants, list):
            _fail("E307", f"root.json 'variants' must be a list: {root_json}")
        for index, variant in enumerate(variants):
            if not isinstance(variant, dict):
                _fail("E307", f"root.json 'variants[{index}]' must be an object: {root_json}")
            for variant_assets in _iter_matching_values(variant, "assets"):
                _validate_asset_list(
                    variant_assets, runtime_root, f"root.json variants[{index}]"
                )
    archive_font_set = runtime_root / "fontSet.json"
    if archive_font_set.is_file():
        _validate_font_manifest(
            _load_json(archive_font_set, "fontSet.json"),
            archive_font_set.parent,
            runtime_root,
        )


def _collect_assets(runtime_root: Path) -> list[ImportedAsset]:
    assets: list[ImportedAsset] = []
    for path in sorted(runtime_root.rglob("*")):
        if not path.is_file():
            continue
        if path.name == STUDIO_META_NAME:
            continue
        relative = path.relative_to(runtime_root).as_posix()
        asset_type = None
        if path.suffix == ".json":
            try:
                loaded = json.loads(path.read_text(encoding="utf-8"))
                if isinstance(loaded, dict) and isinstance(loaded.get("type"), str):
                    asset_type = loaded["type"]
            except (OSError, json.JSONDecodeError):
                asset_type = None
        assets.append(
            ImportedAsset(
                path=relative,
                sha256=sha256_file(path),
                size=path.stat().st_size,
                type=asset_type,
            )
        )
    return assets


def _swap_in_workdir(staging: Path, workdir: Path) -> Path | None:
    """Publish ``staging`` at ``workdir`` by rename, keeping a rollback backup.

    The live output directory is never ``rmtree``-ed first: it is moved aside
    into a uniquely-named sibling container, then ``staging`` is renamed into
    place. The returned backup container must be committed (removed) or
    rolled back (restored) by the caller once the whole import – including an
    optional export – has succeeded or failed.
    """
    if not workdir.exists():
        staging.rename(workdir)
        return None
    parent = workdir.parent
    backup_dir = Path(tempfile.mkdtemp(prefix=f".{workdir.name}.jsonui-backup-", dir=parent))
    backup = backup_dir / "previous"
    try:
        os.rename(workdir, backup)
        os.rename(staging, workdir)
    except BaseException:
        if backup.exists() and not workdir.exists():
            os.rename(backup, workdir)
        shutil.rmtree(backup_dir, ignore_errors=True)
        raise
    return backup_dir


def _commit_workdir(backup_dir: Path | None) -> None:
    """Drop the rollback backup once the full import has succeeded."""
    if backup_dir is not None:
        shutil.rmtree(backup_dir, ignore_errors=True)


def _rollback_workdir(backup_dir: Path | None, workdir: Path) -> None:
    """Restore the previous live output (and its sentinel) after a failure."""
    if backup_dir is None:
        if workdir.exists():
            shutil.rmtree(workdir, ignore_errors=True)
        return
    backup = backup_dir / "previous"
    if workdir.exists():
        shutil.rmtree(workdir, ignore_errors=True)
    restored = not backup.exists()
    if backup.exists() and not workdir.exists():
        os.rename(backup, workdir)
        restored = workdir.exists()
    if restored:
        shutil.rmtree(backup_dir, ignore_errors=True)


def _validate_out_dir(workdir: Path, archive: Path, *, replace: bool) -> None:
    """Refuse dangerous or non-empty output directories.

    A non-empty ``--out`` is only replaced with explicit authorization
    (``replace=True`` / CLI ``--replace-out``). Dangerous paths (filesystem
    root, home, repository roots, ancestors of the archive or the current
    directory) are always refused, even with authorization.
    """
    resolved = workdir.resolve()
    archive_resolved = archive.resolve()
    cwd = Path.cwd().resolve()
    if resolved == Path(resolved.anchor):
        _fail("E312", f"refusing filesystem root as output directory: {workdir}")
    if resolved == Path.home().resolve():
        _fail("E312", f"refusing home directory as output directory: {workdir}")
    if archive_resolved.is_relative_to(resolved):
        _fail(
            "E312",
            f"output directory {workdir} contains the source archive {archive}; "
            "refusing to delete the import source",
        )
    if cwd.is_relative_to(resolved):
        _fail(
            "E312",
            f"output directory {workdir} is an ancestor of the current directory; "
            "refusing destructive replacement",
        )
    if (resolved / ".git").exists():
        _fail("E312", f"output directory looks like a repository root (.git): {workdir}")
    if workdir.exists():
        if not workdir.is_dir():
            _fail("E312", f"output path exists and is not a directory: {workdir}")
        if any(workdir.iterdir()) and not replace:
            _fail(
                "E312",
                f"output directory is not empty: {workdir}; "
                "pass --replace-out to explicitly authorize replacement",
            )


def extract_runtime_archive(
    archive: Path,
    workdir: Path,
    *,
    max_file_size: int = DEFAULT_MAX_FILE_BYTES,
    max_total_size: int = DEFAULT_MAX_ARCHIVE_BYTES,
    font_set: Path | None = None,
    name: str | None = None,
    replace: bool = False,
    _txn: dict[str, object] | None = None,
) -> ImportResult:
    """Safely extract a runtime/full-project ZIP into ``workdir`` and validate.

    Extraction happens in a staging directory next to ``workdir`` and is only
    swapped into place after all validation passes, so a failed import never
    leaves a half-written output or destroys an existing one. The swap keeps a
    rollback backup; a caller that also runs ``export_project`` can defer the
    commit until the export succeeds by passing ``_txn``.
    """
    archive = Path(archive)
    if not archive.is_file():
        _fail("E300", f"archive not found: {archive}")
    if archive.suffix.lower() != ".zip":
        _fail("E300", f"only .zip archives are accepted: {archive}")
    workdir = Path(workdir)
    _validate_out_dir(workdir, archive, replace=replace)

    try:
        zf = zipfile.ZipFile(archive)
    except zipfile.BadZipFile as exc:
        _fail("E300", f"not a valid ZIP archive: {archive}: {exc}")
        raise  # unreachable

    infos = zf.infolist()
    # ---- validate everything BEFORE writing any byte ----
    seen: set[str] = set()
    seen_casefold: set[str] = set()
    normalized_entries: list[tuple[zipfile.ZipInfo, str]] = []
    total_size = 0
    for info in infos:
        _check_file_type(info)
        relative = _normalize_entry_name(info.filename)
        if info.is_dir():
            if relative is not None:
                normalized_entries.append((info, relative + "/"))
            continue
        if relative is None:
            continue
        if _is_nested_archive(relative):
            _fail("E300", f"nested compressed archives are not allowed: {info.filename!r}")
        key = relative
        key_casefold = relative.casefold()
        if key in seen or key_casefold in seen_casefold:
            _fail("E309", f"duplicate or case-conflicting ZIP entry: {info.filename!r}")
        seen.add(key)
        seen_casefold.add(key_casefold)
        # size limits (claimed uncompressed size)
        if info.file_size > max_file_size:
            _fail(
                "E310",
                f"ZIP entry exceeds per-file size limit {max_file_size}: {info.filename!r} "
                f"({info.file_size} bytes)",
            )
        total_size += info.file_size
        if total_size > max_total_size:
            _fail("E310", f"ZIP total uncompressed size exceeds limit {max_total_size}")
        normalized_entries.append((info, relative))

    # ---- root layout detection ----
    # Only the two archive entry layouts (`root.json` at top-level or
    # `runtime/root.json`) define the runtime entry; nested files named
    # `root.json` (e.g. `views/root.json`) are ordinary screen/asset files.
    file_names = {rel for info, rel in normalized_entries if not rel.endswith("/")}
    has_top_root = ROOT_JSON_NAME in file_names
    has_runtime_root = f"{RUNTIME_DIR_NAME}/{ROOT_JSON_NAME}" in file_names
    if has_top_root and has_runtime_root:
        _fail("E305", "root ambiguity: both top-level root.json and runtime/root.json present")
    if not has_top_root and not has_runtime_root:
        _fail("E305", "root.json not found at archive root or runtime/root.json")
    kind = "full-project" if has_runtime_root else "runtime"

    # ---- safe extraction into a staging dir; swap only after validation ----
    workdir.parent.mkdir(parents=True, exist_ok=True)
    staging = Path(tempfile.mkdtemp(prefix=".jsonui-import-", dir=workdir.parent))
    try:
        actual_total = 0
        for info, relative in normalized_entries:
            if relative.endswith("/"):
                (staging / relative).mkdir(parents=True, exist_ok=True)
                continue
            if PurePosixPath(relative).name == STUDIO_META_NAME:
                continue  # ignore studio.meta.json
            _, written = _extract_one(
                zf,
                info,
                staging,
                relative,
                max_file_size=max_file_size,
                remaining_total=max_total_size - actual_total,
            )
            actual_total += written
        zf.close()

        # Runtime ZIPs are extracted *into* runtime/; Full ZIPs already carry runtime/.
        runtime_root = staging / RUNTIME_DIR_NAME
        if kind == "runtime":
            runtime_root.mkdir(parents=True, exist_ok=True)
            for child in list(staging.iterdir()):
                if child.name == RUNTIME_DIR_NAME:
                    continue
                shutil.move(str(child), str(runtime_root / child.name))

        _validate_root_json(runtime_root)
        root_json = runtime_root / ROOT_JSON_NAME
        _validate_assets(root_json, runtime_root)
        _apply_external_font_set(runtime_root, font_set)

        assets = _collect_assets(runtime_root)
    except BaseException:
        zf.close()
        shutil.rmtree(staging, ignore_errors=True)
        raise

    backup_dir = _swap_in_workdir(staging, workdir)
    if _txn is None:
        _commit_workdir(backup_dir)
    else:
        _txn["workdir_backup"] = backup_dir
        _txn["swapped"] = True
    runtime_root = workdir / RUNTIME_DIR_NAME
    font_set_path = runtime_root / "fontSet.json"
    font_set_rel = "fontSet.json" if font_set_path.is_file() else None
    archive_sha = sha256_file(archive)
    manifest = {
        "schema": "import-manifest/1",
        "name": name,
        "kind": kind,
        "source_archive": str(archive),
        "source_archive_sha256": archive_sha,
        "root_json": (PurePosixPath(RUNTIME_DIR_NAME) / ROOT_JSON_NAME).as_posix(),
        "runtime_root": runtime_root.as_posix(),
        "runtime_version": SUPPORTED_RUNTIME_VERSION,
        "font_set": (PurePosixPath(RUNTIME_DIR_NAME) / font_set_rel).as_posix() if font_set_rel else None,
        "assets": [a.to_json() for a in assets],
        "sha256": {a.path: a.sha256 for a in assets},
        "asset_count": len(assets),
    }
    return ImportResult(
        runtime_root=runtime_root,
        kind=kind,
        manifest=manifest,
        assets=assets,
        font_set=font_set_rel,
    )


def _stage_external_font_resource(src: str, source_root: Path, runtime_root: Path) -> None:
    """Copy a validated font resource from an external fontSet directory into staging."""
    if not isinstance(src, str) or not src:
        return
    if src.startswith(("\\\\", "//")) or "\x00" in src:
        _fail("E311", f"external font source must be a relative path: {src!r}")
    posix = src.replace("\\", "/")
    candidate = PurePosixPath(posix)
    if candidate.is_absolute() or (len(posix) >= 2 and posix[1] == ":") or ".." in candidate.parts:
        _fail("E311", f"external font source must be a relative path without '..': {src!r}")

    resolved_source_root = source_root.resolve()
    found: Path | None = None
    for variant in (posix, candidate.name):
        probe = source_root / variant
        if not probe.is_file():
            continue
        resolved = probe.resolve()
        try:
            resolved.relative_to(resolved_source_root)
        except ValueError:
            _fail("E311", f"external font source escapes fontSet directory: {src!r}")
        found = resolved
        break
    if found is None:
        return  # system fonts (e.g. NotoSansSC / Telex) are resolved later by export_project

    dest = runtime_root / posix
    resolved_runtime = runtime_root.resolve()
    resolved_dest = dest.resolve()
    try:
        resolved_dest.relative_to(resolved_runtime)
    except ValueError:
        _fail("E311", f"external font destination escapes runtime root: {src!r}")
    if dest.exists():
        return  # archive-shipped font files retain precedence
    dest.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(found, dest)


def _apply_external_font_set(runtime_root: Path, font_set: Path | None) -> None:
    """Copy an explicitly-provided fontSet.json and its relative font files if absent."""
    if font_set is None:
        return
    font_set = Path(font_set)
    if not font_set.is_file():
        _fail("E311", f"font set not found: {font_set}")
    target = runtime_root / "fontSet.json"
    if target.is_file():
        return  # ui-studio ships its own fontSet; explicit path is a fallback
    payload = _load_json(font_set, "external fontSet")
    source_root = font_set.resolve().parent
    fonts = payload.get("fonts")
    if isinstance(fonts, list):
        for font in fonts:
            if not isinstance(font, dict):
                continue
            kind = font.get("kind", "file")
            if kind == "file":
                src = font.get("src")
                if isinstance(src, str) and src:
                    _stage_external_font_resource(src, source_root, runtime_root)
            elif kind == "imageFont":
                glyph_groups: list[list] = []
                if isinstance(font.get("glyphs"), list):
                    glyph_groups.append(font["glyphs"])
                if isinstance(font.get("sizes"), list):
                    for size_entry in font["sizes"]:
                        if isinstance(size_entry, dict) and isinstance(size_entry.get("glyphs"), list):
                            glyph_groups.append(size_entry["glyphs"])
                for glyphs in glyph_groups:
                    for glyph in glyphs:
                        if isinstance(glyph, dict) and isinstance(glyph.get("src"), str):
                            _stage_external_font_resource(glyph["src"], source_root, runtime_root)
    shutil.copy2(font_set, target)


def import_runtime(
    archive: Path,
    workdir: Path,
    *,
    name: str | None = None,
    export: bool = True,
    board: str = "esp32_p4x_function_ev",
    env: str | None = None,
    force: bool = False,
    repo: Path | None = None,
    export_out: Path | None = None,
    font_set: Path | None = None,
    theme: Path | None = None,
    image_set: Path | None = None,
    max_file_size: int = DEFAULT_MAX_FILE_BYTES,
    max_total_size: int = DEFAULT_MAX_ARCHIVE_BYTES,
    replace_out: bool = False,
) -> ImportResult:
    """Safe-unpack + validate + manifest, then call existing export logic.

    The workdir swap and the optional export form one transaction: if any step
    after the swap fails, the previous output directory (including user
    sentinels) is restored from the rollback backup before the error escapes.
    """
    workdir = Path(workdir)
    txn: dict[str, object] = {"workdir_backup": None, "swapped": False}
    try:
        result = extract_runtime_archive(
            Path(archive),
            workdir,
            max_file_size=max_file_size,
            max_total_size=max_total_size,
            font_set=font_set,
            name=name,
            replace=replace_out,
            _txn=txn,
        )
        # write manifest
        manifest_path = workdir / IMPORT_MANIFEST_NAME
        manifest_path.write_text(
            json.dumps(result.manifest, indent=2, sort_keys=True, ensure_ascii=False) + "\n",
            encoding="utf-8",
        )
        if export:
            from .export_project import export_project  # local import: no cycle

            out = Path(export_out) if export_out is not None else workdir / "exported"
            out_resolved = out.resolve()
            workdir_resolved = workdir.resolve()
            runtime_resolved = result.runtime_root.resolve()
            if (
                out_resolved == runtime_resolved
                or runtime_resolved.is_relative_to(out_resolved)
                or out_resolved.is_relative_to(runtime_resolved)
            ):
                _fail("E312", f"export output directory {out} overlaps runtime tree {result.runtime_root}")

            export_kwargs: dict[str, object] = {
                "name": name,
                "board": board,
                "repo": repo,
                "env": env,
                "force": force,
                "font_set": (result.runtime_root / "fontSet.json")
                if (result.runtime_root / "fontSet.json").is_file()
                else None,
                "theme": theme,
                "image_set": image_set,
                "_confinement_roots": [result.runtime_root],
            }
            if out_resolved.is_relative_to(workdir_resolved):
                # When exporting inside workdir (including the default
                # `<out>/exported`), read preserved `user/` and `design/` ONLY
                # from the pre-swap backup so repeat imports keep user edits
                # and untrusted Full Project ZIP entries are never adopted.
                rel_out = out_resolved.relative_to(workdir_resolved)
                backup_dir = txn["workdir_backup"]
                previous_export: Path | None = None
                if isinstance(backup_dir, Path):
                    prev_workdir = backup_dir / "previous"
                    candidate = prev_workdir / rel_out
                    prev_import_manifest = prev_workdir / IMPORT_MANIFEST_NAME
                    trusted_previous = False
                    if prev_import_manifest.is_file():
                        try:
                            prev_meta = json.loads(prev_import_manifest.read_text(encoding="utf-8"))
                            trusted_previous = bool(
                                isinstance(prev_meta, dict)
                                and prev_meta.get("exported_project") == out_resolved.as_posix()
                            )
                        except (OSError, json.JSONDecodeError):
                            trusted_previous = False
                    elif (candidate / "export-manifest.json").is_file():
                        trusted_previous = True
                    if candidate.is_dir() and trusted_previous:
                        previous_export = candidate
                export_kwargs["_previous_out"] = previous_export

            export_project(
                result.runtime_root / ROOT_JSON_NAME,
                out,
                **export_kwargs,
            )
            result.manifest["exported_project"] = out.resolve().as_posix()
            manifest_path.write_text(
                json.dumps(result.manifest, indent=2, sort_keys=True, ensure_ascii=False) + "\n",
                encoding="utf-8",
            )
    except BaseException:
        if txn["swapped"]:
            _rollback_workdir(txn["workdir_backup"], workdir)
        raise
    _commit_workdir(txn["workdir_backup"])
    return result
