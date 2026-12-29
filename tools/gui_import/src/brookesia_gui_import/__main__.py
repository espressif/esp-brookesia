# SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
# SPDX-License-Identifier: Apache-2.0
"""Entry point for ``python3 -m brookesia_gui_import``."""

import sys

from brookesia_gui_import.cli import main

if __name__ == "__main__":
    sys.exit(main())
