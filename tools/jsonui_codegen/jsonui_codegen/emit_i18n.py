# SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
# SPDX-License-Identifier: Apache-2.0
"""Plan the generated i18n text table."""

from __future__ import annotations

from typing import Any

from .errors import fail


def i18n_plan(ir: dict[str, Any]) -> dict[str, Any] | None:
    sidecar = ir.get("sidecar")
    raw = sidecar.get("i18n") if isinstance(sidecar, dict) else None
    if not isinstance(raw, dict) or not raw:
        return None

    texts = raw.get("texts")
    if not isinstance(texts, dict):
        fail("E105", "i18n.texts must be an object")
    languages = raw.get("languages")
    if not isinstance(languages, list) or not languages:
        languages = []
        for value in texts.values():
            if isinstance(value, dict):
                for language in value:
                    if language not in languages:
                        languages.append(str(language))
    languages = [str(language) for language in languages]
    if not languages:
        fail("E105", "i18n requires at least one language")

    default = str(raw.get("default") or languages[0])
    if default not in languages:
        fail("E105", f"i18n default language {default!r} is not in languages")

    entries: list[tuple[str, list[str]]] = []
    for key, value in texts.items():
        if not isinstance(value, dict):
            fail("E105", f"i18n text {key!r} must map languages to strings")
        for language in value:
            if language not in languages:
                fail("E105", f"i18n text {key!r} uses unknown language {language!r}")
        missing = [language for language in languages if language not in value]
        if missing:
            fail("E105", f"i18n text {key!r} is missing languages: {', '.join(missing)}")
        entries.append((str(key), [str(value[language]) for language in languages]))

    if not entries:
        return None
    return {
        "languages": languages,
        "default": default,
        "default_index": languages.index(default),
        "entries": entries,
    }
