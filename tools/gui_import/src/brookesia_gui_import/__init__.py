# SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
# SPDX-License-Identifier: Apache-2.0
"""Import third-party GUI designer exports into ESP-Brookesia projects.

Public extension points:
- backends: ``register_backend`` / ``HostSpec`` (cli ``--tool`` + ``--plugin``)
- boards/displays: ``BoardSpec`` / ``register_board`` / ``load_board_profile``
"""

from brookesia_gui_import.boards import (  # noqa: F401
    BoardSpec,
    load_board_profile,
    register_board,
)
from brookesia_gui_import.pipeline import (  # noqa: F401
    BACKENDS,
    load_plugin,
    load_plugins,
    register_backend,
)
from brookesia_gui_import.skeleton import HostSpec  # noqa: F401

__version__ = "0.1.0"
