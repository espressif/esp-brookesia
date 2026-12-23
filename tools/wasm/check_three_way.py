#!/usr/bin/env python3
"""Three-way JSON UI consistency check: host runtime, host AOT, wasm runtime.

The wasm leg uses a dedicated headless page at ``/dump.html?sample=<id>``.
Its contract is explicit: ``#status`` becomes ``ready`` once the sample is
mounted, and ``window.JsonUiKernel`` is the ABI-v1 adapter exposing
``frame/runtimeDump/width/height/buffer`` over the prebuilt WASM kernel. The
interactive editor shell (``index.html`` / ``main.js``) is not part of this
gate. Device output can be supplied with --device-dump; without it the device
leg is reported as SKIP unless --require-device is set.

This is the E0-d CI gate. It intentionally does not flash a device.
"""

from __future__ import annotations

import argparse
import base64
import json
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import urllib.parse
import urllib.request
from pathlib import Path

from websockets.sync.client import connect as ws_connect

ROOT = Path(__file__).resolve().parents[2]
DEFAULT_SAMPLES = "hello,free_layout,form,list,widgets,mixed"


def strip_ids(value: object) -> object:
    if isinstance(value, dict):
        return {key: strip_ids(item) for key, item in value.items() if key != "id"}
    if isinstance(value, list):
        return [strip_ids(item) for item in value]
    return value


GEOMETRY_TOLERANCE_KEYS = frozenset({"x", "y", "w", "h"})


def compare_trees(
    left: object,
    right: object,
    path: str = "",
    tolerance: int = 1,
    *,
    field_name: str | None = None,
) -> list[str]:
    diffs: list[str] = []
    if type(left) is not type(right):
        return [f"{path}: type {type(left).__name__} != {type(right).__name__}"]
    if isinstance(left, dict):
        for key in sorted(set(left) | set(right)):
            if key not in left:
                diffs.append(f"{path}/{key}: missing in left")
            elif key not in right:
                diffs.append(f"{path}/{key}: missing in right")
            else:
                diffs.extend(
                    compare_trees(
                        left[key], right[key], f"{path}/{key}", tolerance, field_name=key
                    )
                )
    elif isinstance(left, list):
        if len(left) != len(right):
            diffs.append(f"{path}: length {len(left)} != {len(right)}")
        for index, (a, b) in enumerate(zip(left, right)):
            diffs.extend(
                compare_trees(a, b, f"{path}[{index}]", tolerance, field_name=None)
            )
    elif left != right:
        if (
            field_name in GEOMETRY_TOLERANCE_KEYS
            and not isinstance(left, bool)
            and not isinstance(right, bool)
            and isinstance(left, (int, float))
            and isinstance(right, (int, float))
        ):
            if abs(left - right) <= tolerance:
                return diffs
        diffs.append(f"{path}: {left!r} != {right!r}")
    return diffs


def chrome_path(explicit: str | None) -> str:
    for candidate in [explicit, "google-chrome", "google-chrome-stable", "chromium", "chromium-browser"]:
        if candidate:
            found = shutil.which(candidate)
            if found:
                return found
    raise SystemExit("Chrome/Chromium not found; pass --chrome")


def free_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


class ChromeSession:
    """Minimal CDP client: one headless Chrome, one target per sample."""

    def __init__(self, chrome: str):
        self.tempdir = tempfile.TemporaryDirectory(
            prefix="jsonui-chrome-", ignore_cleanup_errors=True
        )
        self.port = free_port()
        self.process = subprocess.Popen(
            [
                chrome,
                "--headless=new",
                "--no-sandbox",
                "--disable-gpu",
                "--disable-dev-shm-usage",
                f"--remote-debugging-port={self.port}",
                f"--user-data-dir={self.tempdir.name}",
                "about:blank",
            ],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        self.endpoint = f"http://127.0.0.1:{self.port}"
        for _ in range(100):
            try:
                urllib.request.urlopen(f"{self.endpoint}/json/version", timeout=0.2).close()
                return
            except Exception:
                time.sleep(0.1)
        self.close()
        raise RuntimeError("headless Chrome did not start")

    def dump(self, url: str) -> dict[str, str]:
        request = urllib.request.Request(
            f"{self.endpoint}/json/new?{urllib.parse.quote('about:blank', safe='')}",
            method="PUT",
        )
        target = json.loads(urllib.request.urlopen(request, timeout=5).read())
        target_id = target["id"]
        try:
            with ws_connect(target["webSocketDebuggerUrl"], open_timeout=5) as socket_:
                socket_.send(json.dumps({"id": 100, "method": "Page.enable"}))
                socket_.send(json.dumps({
                    "id": 101,
                    "method": "Page.navigate",
                    "params": {"url": url},
                }))
                while True:
                    message = json.loads(socket_.recv(timeout=30))
                    if message.get("method") == "Page.loadEventFired":
                        break
                expression = """
                (async () => {
                  const deadline = Date.now() + 20000;
                  const statusNode = () => document.getElementById("status");
                  while ((!window.JsonUiKernel ||
                          !statusNode() ||
                          statusNode().textContent !== "ready") &&
                         Date.now() < deadline) {
                    await new Promise((resolve) => setTimeout(resolve, 100));
                  }
                  if (!window.JsonUiKernel || !statusNode() ||
                      statusNode().textContent !== "ready") {
                    return JSON.stringify({status: "timeout"});
                  }
                  const kernel = window.JsonUiKernel;
                  kernel.frame();
                  const dump = kernel.runtimeDump();
                  const width = kernel.width();
                  const height = kernel.height();
                  const pointer = kernel.buffer();
                  const bytes = window.Module.HEAPU8.subarray(pointer, pointer + width * height * 2);
                  let binary = "";
                  const chunk = 8192;
                  for (let offset = 0; offset < bytes.length; offset += chunk) {
                    binary += String.fromCharCode.apply(
                      null, bytes.subarray(offset, Math.min(offset + chunk, bytes.length))
                    );
                  }
                  return JSON.stringify({
                    status: "ok",
                    dump,
                    width,
                    height,
                    format: "rgb565",
                    bytes: bytes.length,
                    raw: btoa(binary),
                  });
                })()
                """
                socket_.send(json.dumps({
                    "id": 1,
                    "method": "Runtime.evaluate",
                    "params": {
                        "expression": expression,
                        "awaitPromise": True,
                        "returnByValue": True,
                    },
                }))
                while True:
                    message = json.loads(socket_.recv(timeout=30))
                    if message.get("id") == 1:
                        result = message.get("result", {}).get("result", {})
                        if "exceptionDetails" in message.get("result", {}):
                            raise RuntimeError(str(message["result"]["exceptionDetails"]))
                        return json.loads(result.get("value", "{}"))
        finally:
            urllib.request.urlopen(
                f"{self.endpoint}/json/close/{target_id}", timeout=5
            ).close()

    def close(self) -> None:
        self.process.terminate()
        try:
            self.process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            self.process.kill()
        self.tempdir.cleanup()


def start_server(wasm_dir: Path, port: int) -> tuple[subprocess.Popen, int]:
    # Port 0 picks a free port: a stray server on a well-known port must never
    # be mistaken for the staged dump site we just started.
    if port == 0:
        port = free_port()
    server = subprocess.Popen(
        [sys.executable, str(ROOT / "tools" / "wasm" / "serve.py"), str(wasm_dir), str(port)],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    for _ in range(100):
        if server.poll() is not None:
            raise RuntimeError("wasm preview server exited during startup")
        try:
            response = urllib.request.urlopen(
                f"http://127.0.0.1:{port}/dump.html", timeout=0.2
            )
            if response.status == 200:
                return server, port
        except Exception:
            pass
        time.sleep(0.1)
    server.terminate()
    raise RuntimeError("wasm preview server did not serve the dump entry")


def prepare_littlefs_root(host_build: Path, samples_root: Path, sample: str) -> Path:
    """Stage the sample's assets under the POSIX storage root the Storage
    service mounts (<exe-dir>/.brookesia/fs/littlefs), matching run_golden.py.
    """
    root = host_build / ".brookesia" / "fs" / "littlefs" / "golden" / sample
    root.parent.mkdir(parents=True, exist_ok=True)
    shutil.copytree(samples_root / sample, root, dirs_exist_ok=True)
    return root


def host_dump(
    executable: Path,
    sample: str,
    mode: str,
    doc: Path,
    screen: str,
    out: Path,
    *,
    asset_path: Path | None = None,
) -> dict:
    command = [str(executable), "--mode", mode, "--screen", screen, "--out", str(out)]
    if mode == "runtime":
        command += ["--doc", str(doc)]
    elif mode == "aot" and asset_path is not None:
        command += ["--asset-path", str(asset_path)]
    subprocess.run(command, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    return json.loads(out.with_suffix(".json").read_text(encoding="utf-8"))


def parse_host_meta(meta_path: Path) -> tuple[int, int, str]:
    """Parse width, height, and format from a host golden ``.meta`` file."""
    meta: dict[str, str] = {}
    for line in meta_path.read_text(encoding="utf-8").splitlines():
        key, sep, value = line.partition("=")
        if sep:
            meta[key.strip()] = value.strip()
    try:
        width = int(meta["width"])
        height = int(meta["height"])
    except (KeyError, ValueError) as exc:
        raise ValueError(f"invalid host meta {meta_path}: {exc}") from exc
    fmt = meta.get("format", "").lower()
    if width <= 0 or height <= 0:
        raise ValueError(f"invalid dimensions in {meta_path}: {width}x{height}")
    if fmt != "rgb565":
        raise ValueError(f"unsupported host frame format in {meta_path}: {fmt!r}")
    return width, height, fmt


def normalize_host_rgb565(
    raw: bytes,
    width: int,
    height: int,
    fmt: str = "rgb565",
) -> bytes:
    """Validate a host golden framebuffer and strip only known lv_color_t padding.

    Host golden stores RGB565 in 3-byte ``lv_color_t`` slots, so its full buffer
    is either exact packed RGB565 (``width*height*2``) or padded
    (``width*height*3``). Any other length is rejected rather than silently
    truncated.
    """
    if width <= 0 or height <= 0:
        raise ValueError(f"invalid frame dimensions: {width}x{height}")
    if fmt.lower() != "rgb565":
        raise ValueError(f"unsupported frame format: {fmt!r}")
    expected = width * height * 2
    padded = width * height * 3
    if len(raw) == expected:
        return raw
    if len(raw) == padded:
        return raw[:expected]
    raise ValueError(
        f"host raw length {len(raw)} does not match {width}x{height} rgb565 "
        f"(expected {expected} or {padded} bytes)"
    )


def validate_rgb565_frame(
    raw: bytes,
    *,
    expected_width: int,
    expected_height: int,
    width: int | None,
    height: int | None,
    fmt: str | None = "rgb565",
    declared_bytes: int | None = None,
    allow_host_padding: bool = False,
) -> bytes:
    """Validate frame dimensions, pixel format, and full byte length."""
    if expected_width <= 0 or expected_height <= 0:
        raise ValueError(f"invalid expected dimensions: {expected_width}x{expected_height}")
    if fmt is None or fmt.lower() != "rgb565":
        raise ValueError(f"unsupported frame format: {fmt!r} (expected 'rgb565')")
    if width is None or height is None:
        raise ValueError("frame metadata missing width or height")
    if width != expected_width or height != expected_height:
        raise ValueError(
            f"frame dimensions {width}x{height} != expected {expected_width}x{expected_height}"
        )
    expected_bytes = expected_width * expected_height * 2
    if declared_bytes is not None and declared_bytes != expected_bytes:
        raise ValueError(
            f"declared frame bytes {declared_bytes} != expected {expected_bytes}"
        )
    if allow_host_padding:
        return normalize_host_rgb565(raw, expected_width, expected_height, fmt)
    if len(raw) != expected_bytes:
        raise ValueError(
            f"frame byte length {len(raw)} != expected {expected_bytes} "
            f"({expected_width}x{expected_height} rgb565)"
        )
    return raw


def pixel_diff(
    host_raw: bytes,
    other_raw: bytes,
    *,
    expected_width: int | None = None,
    expected_height: int | None = None,
    other_width: int | None = None,
    other_height: int | None = None,
    other_format: str | None = "rgb565",
    other_declared_bytes: int | None = None,
    other_is_host: bool = False,
) -> tuple[int, int]:
    """Compare a host golden frame with an RGB565 host-AOT/wasm/device frame.

    When ``expected_width``/``expected_height`` are supplied (the standard path
    from host ``.meta``), every input is validated for exact width, height,
    format, and complete byte count; only the known 3-byte ``lv_color_t`` host
    buffer padding is stripped. Any truncation, dimension swap, or format
    mismatch fails closed. Returns ``(changed, total)``.
    """
    if expected_width is not None or expected_height is not None:
        if (
            expected_width is None
            or expected_height is None
            or expected_width <= 0
            or expected_height <= 0
        ):
            return 1, 1
        total_pixels = expected_width * expected_height
        try:
            host565 = normalize_host_rgb565(host_raw, expected_width, expected_height)
            other565 = validate_rgb565_frame(
                other_raw,
                expected_width=expected_width,
                expected_height=expected_height,
                width=other_width,
                height=other_height,
                fmt=other_format,
                declared_bytes=other_declared_bytes,
                allow_host_padding=other_is_host,
            )
        except ValueError:
            return total_pixels, total_pixels
        changed = sum(
            1 for index in range(0, len(other565), 2)
            if host565[index:index + 2] != other565[index:index + 2]
        )
        return changed, total_pixels

    if not other_raw or len(other_raw) % 2 != 0:
        return abs(len(host_raw) - len(other_raw)) or 1, max(len(host_raw), len(other_raw), 1)
    other_pixels = len(other_raw) // 2
    if len(host_raw) in (len(other_raw), other_pixels * 3):
        host565 = host_raw[:len(other_raw)]
        changed = sum(
            1 for index in range(0, len(other_raw), 2)
            if host565[index:index + 2] != other_raw[index:index + 2]
        )
        return changed, other_pixels
    return abs(len(host_raw) - len(other_raw)) or 1, max(len(host_raw), len(other_raw), 1)


def evaluate_three_way_sample(
    *,
    host_runtime_tree: dict,
    host_aot_tree: dict,
    wasm_tree: dict,
    host_runtime_raw: bytes,
    host_runtime_meta: tuple[int, int, str],
    host_aot_raw: bytes,
    host_aot_meta: tuple[int, int, str],
    wasm_raw: bytes,
    wasm_width: int | None,
    wasm_height: int | None,
    wasm_format: str | None = "rgb565",
    wasm_bytes: int | None = None,
    pixel_threshold: float = 0.001,
) -> dict:
    """Compare host runtime, host AOT, and WASM trees and full RGB565 frames."""
    width, height, fmt = host_runtime_meta
    runtime_diffs = compare_trees(host_runtime_tree, strip_ids(wasm_tree))
    aot_diffs = compare_trees(host_runtime_tree, host_aot_tree)

    wasm_changed, wasm_total = pixel_diff(
        host_runtime_raw,
        wasm_raw,
        expected_width=width,
        expected_height=height,
        other_width=wasm_width,
        other_height=wasm_height,
        other_format=wasm_format,
        other_declared_bytes=wasm_bytes,
    )
    aot_width, aot_height, aot_fmt = host_aot_meta
    aot_changed, aot_total = pixel_diff(
        host_runtime_raw,
        host_aot_raw,
        expected_width=width,
        expected_height=height,
        other_width=aot_width,
        other_height=aot_height,
        other_format=aot_fmt,
        other_is_host=True,
    )
    wasm_ratio = wasm_changed / wasm_total if wasm_total else 1.0
    aot_ratio = aot_changed / aot_total if aot_total else 1.0
    ok = (
        fmt == "rgb565"
        and not runtime_diffs
        and not aot_diffs
        and wasm_ratio <= pixel_threshold
        and aot_ratio <= pixel_threshold
    )
    return {
        "ok": ok,
        "runtime_diffs": runtime_diffs,
        "aot_diffs": aot_diffs,
        "wasm_changed": wasm_changed,
        "wasm_total": wasm_total,
        "wasm_ratio": wasm_ratio,
        "aot_changed": aot_changed,
        "aot_total": aot_total,
        "aot_ratio": aot_ratio,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--samples", default=DEFAULT_SAMPLES)
    parser.add_argument("--host-build", default=str(ROOT / "build" / "golden" / "host2"))
    parser.add_argument("--generated-root", default=str(ROOT / "build" / "generated"))
    parser.add_argument("--wasm-dir", default=str(ROOT / "tools" / "wasm" / "web"))
    parser.add_argument("--chrome")
    parser.add_argument("--port", type=int, default=0,
                        help="server port (0 = pick a free port)")
    parser.add_argument("--device-dump", help="optional device tree JSON path")
    parser.add_argument(
        "--device-frame",
        help="device RGB565 frame JSON (device_dump.py --frame-out) for the pixel leg",
    )
    parser.add_argument(
        "--require-device-pixel", action="store_true",
        help="fail instead of SKIP when a device frame is missing",
    )
    parser.add_argument("--require-device", action="store_true")
    args = parser.parse_args(argv)

    host_build = Path(args.host_build)
    generated_root = Path(args.generated_root)
    samples_root = ROOT / "tools" / "jsonui_codegen" / "samples"
    wasm_dir = Path(args.wasm_dir)
    samples = [item.strip() for item in args.samples.split(",") if item.strip()]
    if not samples:
        parser.error("--samples must specify at least one sample")
    chrome = chrome_path(args.chrome)

    for sample in samples:
        exe = host_build / f"jsonui_golden_{sample}"
        ir = generated_root / sample / "ir.json"
        if not exe.is_file() or not ir.is_file():
            raise SystemExit(f"missing host golden artifacts for {sample}: {exe} / {ir}")
        if (not (wasm_dir / "jsonui_wasm.js").is_file()
                or not (wasm_dir / "jsonui_wasm.wasm").is_file()
                or not (wasm_dir / "dump.html").is_file()
                or not (wasm_dir / "dump.js").is_file()
                or not (wasm_dir / "samples" / sample / "root.json").is_file()):
            raise SystemExit(f"missing wasm dump artifacts in {wasm_dir}")

    server, port = start_server(wasm_dir, args.port)
    chrome_session = ChromeSession(chrome)
    failures = 0
    host_trees: dict[str, dict] = {}
    host_raws: dict[str, bytes] = {}
    host_metas: dict[str, tuple[int, int, str]] = {}
    try:
        with tempfile.TemporaryDirectory(prefix="jsonui-three-way-") as tmp:
            out_dir = Path(tmp)
            for sample in samples:
                ir = json.loads((generated_root / sample / "ir.json").read_text(encoding="utf-8"))
                screen = ir["screens"][0]["id"]
                asset_dir = prepare_littlefs_root(host_build, samples_root, sample)
                doc = asset_dir / "root.json"
                exe = host_build / f"jsonui_golden_{sample}"
                runtime_out = out_dir / f"{sample}_runtime"
                aot_out = out_dir / f"{sample}_aot"
                host_runtime = host_dump(exe, sample, "runtime", doc, screen, runtime_out)
                host_aot = host_dump(
                    exe, sample, "aot", doc, screen, aot_out, asset_path=asset_dir
                )
                dump_url = f"http://127.0.0.1:{port}/dump.html?sample={sample}"
                dom = chrome_session.dump(dump_url)
                if not dom.get("status"):
                    # The first new target can answer before its document context exists.
                    time.sleep(0.5)
                    dom = chrome_session.dump(dump_url)
                status = dom.get("status", "")
                if status != "ok":
                    print(f"[FAIL] {sample}: {status or 'no dump status'}")
                    failures += 1
                    continue
                wasm = json.loads(dom.get("dump", ""))
                host_raw = runtime_out.with_suffix(".raw").read_bytes()
                host_meta = parse_host_meta(runtime_out.with_suffix(".meta"))
                aot_raw = aot_out.with_suffix(".raw").read_bytes()
                aot_meta = parse_host_meta(aot_out.with_suffix(".meta"))
                wasm_raw = base64.b64decode(dom.get("raw", ""))
                host_trees[sample] = host_runtime
                host_raws[sample] = host_raw
                host_metas[sample] = host_meta
                verdict = evaluate_three_way_sample(
                    host_runtime_tree=host_runtime,
                    host_aot_tree=host_aot,
                    wasm_tree=wasm,
                    host_runtime_raw=host_raw,
                    host_runtime_meta=host_meta,
                    host_aot_raw=aot_raw,
                    host_aot_meta=aot_meta,
                    wasm_raw=wasm_raw,
                    wasm_width=dom.get("width"),
                    wasm_height=dom.get("height"),
                    wasm_format=dom.get("format", "rgb565"),
                    wasm_bytes=dom.get("bytes"),
                )
                ok = verdict["ok"]
                runtime_diffs = verdict["runtime_diffs"]
                aot_diffs = verdict["aot_diffs"]
                print(
                    f"[{'PASS' if ok else 'FAIL'}] {sample} screen={screen} "
                    f"runtime_diffs={len(runtime_diffs)} aot_diffs={len(aot_diffs)} "
                    f"pixel_diff={verdict['wasm_changed']}/{verdict['wasm_total']} "
                    f"({verdict['wasm_ratio']:.6%}) "
                    f"aot_pixel_diff={verdict['aot_changed']}/{verdict['aot_total']} "
                    f"({verdict['aot_ratio']:.6%})"
                )
                for diff in (runtime_diffs + aot_diffs)[:8]:
                    print(f"    {diff}")
                if not ok:
                    print(
                        f"    host_raw[:12]={host_raw[:12].hex()} "
                        f"aot_raw[:12]={aot_raw[:12].hex()} "
                        f"wasm_raw[:12]={wasm_raw[:12].hex()}"
                    )
                    failures += 1
    finally:
        chrome_session.close()
        server.terminate()
        server.wait(timeout=5)

    if args.device_dump:
        device = json.loads(Path(args.device_dump).read_text(encoding="utf-8"))
        # Accepted forms: {sample: tree}, {"samples": {sample: tree}}, or one
        # tree when only one --samples value was requested.
        device_trees = device.get("samples", device) if isinstance(device, dict) else {}
        if not isinstance(device_trees, dict):
            device_trees = {}
        for sample in samples:
            tree = device_trees.get(sample)
            if tree is None and len(samples) == 1:
                tree = device
            if tree is None:
                print(f"[FAIL] device dump has no tree for {sample}")
                failures += 1
                continue
            diffs = compare_trees(host_trees.get(sample, {}), tree)
            print(f"[{'PASS' if not diffs else 'FAIL'}] device {sample} tree_diffs={len(diffs)}")
            for diff in diffs[:8]:
                print(f"    {diff}")
            if diffs:
                failures += 1
    elif args.require_device:
        print("[FAIL] device dump is required but --device-dump was not supplied")
        failures += 1
    else:
        print("[SKIP] device dump not supplied (use --device-dump/--require-device for hardware CI)")

    # Fourth leg, pixel parity. The device frame comes from the virtual
    # golden-size display (JSONUI_INTERACTION_VIRTUAL=1) so its RGB565 bytes are
    # directly comparable with the host golden framebuffer.
    if args.device_frame or args.require_device_pixel:
        frames: dict = {}
        unavailable: dict = {}
        if args.device_frame:
            frame_path = Path(args.device_frame)
            if not frame_path.is_file():
                raise SystemExit(f"device frame file not found: {frame_path}")
            document = json.loads(frame_path.read_text(encoding="utf-8"))
            frames = document.get("samples", {}) if isinstance(document, dict) else {}
            unavailable = document.get("unavailable", {}) or {}
        for sample in samples:
            entry = frames.get(sample)
            if not isinstance(entry, dict) or not entry.get("data"):
                reason = unavailable.get(sample, "no --device-frame supplied")
                verdict = "FAIL" if args.require_device_pixel else "SKIP"
                print(f"[{verdict}] device {sample} pixel: {reason}")
                failures += verdict == "FAIL"
                continue
            try:
                device_raw = base64.b64decode(entry["data"], validate=True)
            except (ValueError, TypeError) as error:
                print(f"[FAIL] device {sample} pixel: invalid base64 ({error})")
                failures += 1
                continue
            meta = host_metas.get(sample)
            if meta is None:
                print(f"[FAIL] device {sample} pixel: missing host frame metadata")
                failures += 1
                continue
            expected_width, expected_height, _ = meta
            changed, total = pixel_diff(
                host_raws.get(sample, b""),
                device_raw,
                expected_width=expected_width,
                expected_height=expected_height,
                other_width=entry.get("width"),
                other_height=entry.get("height"),
                other_format=entry.get("format"),
                other_declared_bytes=entry.get("bytes"),
            )
            ratio = changed / total if total else 1.0
            ok = ratio <= 0.001
            print(
                f"[{'PASS' if ok else 'FAIL'}] device {sample} "
                f"pixel_diff={changed}/{total} ({ratio:.6%})"
            )
            failures += not ok
    else:
        print("[SKIP] device pixel not supplied (use --device-frame for the fourth leg)")

    print("ALL PASS" if failures == 0 else f"{failures} FAILURES")
    return 0 if failures == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
