# SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
# SPDX-License-Identifier: Apache-2.0
#
# Reproducible headless export/validation environment for brookesia-gui-import.
# Build (from the repository root):
#   docker build -t brookesia-gui-import -f tools/gui_import/Dockerfile .
# Run (mount your repo at /work and proprietary IDE installs if available):
#   docker run --rm -v "$PWD":/work -v /opt/GUIGuider:/opt/GUIGuider:ro \
#     -v "$HOME/Downloads/SquareLine_Studio_Linux_v1_6_3:/squareline:ro" \
#     -e SQUARELINE_STUDIO_BIN=/squareline/SquareLine_Studio.x86_64 \
#     -v "$HOME/.cache/brookesia-gui-import:/cache" \
#     brookesia-gui-import --check --tool guider --project "/work/path/to/project"
FROM ubuntu:24.04

ENV DEBIAN_FRONTEND=noninteractive \
    PYTHONPATH=/work/tools/gui_import/src:/opt/brookesia_gui_import/src \
    BROOKESIA_GUI_IMPORT_CACHE_DIR=/cache \
    SQUARELINE_STUDIO_BIN=

RUN apt-get update && apt-get install -y --no-install-recommends \
        python3 python3-pip git ca-certificates nodejs npm \
    && rm -rf /var/lib/apt/lists/* \
    && python3 -m pip install --break-system-packages --no-cache-dir Pillow PyYAML \
    && npm install -g lv_font_conv@1.5.3

COPY tools/gui_import/src /opt/brookesia_gui_import/src
RUN python3 -c "import brookesia_gui_import, brookesia_gui_import.bindings, brookesia_gui_import.font_conv" \
    && python3 -m brookesia_gui_import --list-versions >/dev/null

VOLUME ["/cache", "/work"]
WORKDIR /work
ENTRYPOINT ["python3", "-m", "brookesia_gui_import"]
