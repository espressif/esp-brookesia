# SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
# SPDX-License-Identifier: Apache-2.0
"""Figma REST API client for the E5-a import pipeline.

Only the read endpoints the converter needs are implemented:
``GET /v1/files/:key``, ``GET /v1/files/:key/nodes`` and
``GET /v1/files/:key/images``. Authentication uses a personal access token
(``X-Figma-Token``); rate limits (HTTP 429) are retried with backoff.
"""

from __future__ import annotations

import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass
from typing import Any

BASE_URL = "https://api.figma.com"
MAX_RETRIES = 3
RETRY_BACKOFF_SECONDS = 5.0


@dataclass
class FigmaFileRef:
    """A parsed Figma file URL (``https://www.figma.com/(file|design)/<key>...``)."""

    file_key: str
    node_id: str | None = None


def parse_file_url(url: str) -> FigmaFileRef:
    """Extract the file key (and optional node-id) from a Figma URL."""
    parsed = urllib.parse.urlparse(url)
    parts = [part for part in parsed.path.split("/") if part]
    if len(parts) < 2 or parts[0] not in ("file", "design", "proto"):
        raise ValueError(f"not a Figma file/design URL: {url}")
    file_key = parts[1]
    node_id = None
    for key, value in urllib.parse.parse_qs(parsed.query).items():
        if key == "node-id" and value:
            node_id = value[0].replace("-", ":")
    return FigmaFileRef(file_key=file_key, node_id=node_id)


class FigmaClient:
    """Minimal read-only Figma REST client."""

    def __init__(self, token: str, base_url: str = BASE_URL, timeout: int = 60):
        if not token:
            raise ValueError("a Figma access token is required (X-Figma-Token)")
        self._token = token
        self._base_url = base_url.rstrip("/")
        self._timeout = timeout

    def _get(self, path: str, params: dict[str, str] | None = None) -> Any:
        url = f"{self._base_url}{path}"
        if params:
            url = f"{url}?{urllib.parse.urlencode(params)}"
        request = urllib.request.Request(url, headers={"X-Figma-Token": self._token})
        last_error: Exception | None = None
        for attempt in range(MAX_RETRIES):
            try:
                with urllib.request.urlopen(request, timeout=self._timeout) as response:
                    import json

                    return json.load(response)
            except urllib.error.HTTPError as error:
                if error.code == 429 and attempt + 1 < MAX_RETRIES:
                    # Rate limited: back off and retry.
                    retry_after = error.headers.get("Retry-After") if error.headers else None
                    delay = float(retry_after) if retry_after else RETRY_BACKOFF_SECONDS
                    time.sleep(delay)
                    last_error = error
                    continue
                raise RuntimeError(f"Figma API {path} failed: HTTP {error.code}") from error
            except urllib.error.URLError as error:
                last_error = error
                time.sleep(RETRY_BACKOFF_SECONDS * (attempt + 1))
        raise RuntimeError(f"Figma API {path} failed after retries: {last_error}")

    def get_file(
        self, file_key: str, *, depth: int | None = None, node_ids: list[str] | None = None
    ) -> dict[str, Any]:
        params: dict[str, str] = {}
        if depth is not None:
            params["depth"] = str(depth)
        if node_ids:
            params["ids"] = ",".join(node_ids)
        return self._get(f"/v1/files/{file_key}", params or None)

    def get_file_nodes(self, file_key: str, node_ids: list[str]) -> dict[str, Any]:
        return self._get(f"/v1/files/{file_key}/nodes", {"ids": ",".join(node_ids)})

    def get_image_fills(self, file_key: str) -> dict[str, str]:
        """Resolve image-fill ``imageRef`` values via ``GET /v1/files/:key/images``.

        The render endpoint ``/v1/images/:key`` takes node ids, not image refs.
        """
        result = self._get(f"/v1/files/{file_key}/images")
        meta = result.get("meta") or {}
        images = meta.get("images")
        if images is None:
            images = result.get("images") or {}
        return images

    def get_images(self, file_key: str, image_refs: list[str]) -> dict[str, str]:
        """Resolve ``imageRef`` values to (temporary) download URLs."""
        if not image_refs:
            return {}
        fills = self.get_image_fills(file_key)
        return {ref: fills[ref] for ref in image_refs if ref in fills}

    def download_binary(self, url: str) -> bytes:
        request = urllib.request.Request(url)
        last_error: Exception | None = None
        for attempt in range(MAX_RETRIES):
            try:
                with urllib.request.urlopen(request, timeout=self._timeout) as response:
                    return response.read()
            except (urllib.error.HTTPError, urllib.error.URLError) as error:
                last_error = error
                time.sleep(RETRY_BACKOFF_SECONDS * (attempt + 1))
        raise RuntimeError(f"download failed for {url}: {last_error}")
