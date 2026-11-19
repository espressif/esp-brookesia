# SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
#
# SPDX-License-Identifier: Apache-2.0

"""Synthetic serial-stream fixtures, generated at test time.

The MR carries no capture logs, so the parser and CLI tests exercise their
robustness against deterministic copies of the shapes a genuine P4 cold
boot emits: image-load banners, GuiIface load profiles, HeapTrace notes,
register-dump blocks with the deliberate 0xdeadc0de crash marker, random
debug lines, and a truncated final line - and not a single [BENCH] record.
"""


def coldboot_noise(rounds: int = 110) -> str:
    """A deterministic copy of a genuine P4 cold boot's line shapes."""
    lines = []
    state = {"t": 288}

    def stamp() -> int:
        state["t"] += 13
        return state["t"]

    lines.append(
        f"I ({stamp()}) esp_image: segment 1: paddr=00293608 vaddr=30100000"
        " size=000b8h (   184) load"
    )
    lines.append(
        f"I ({stamp()}) esp_image: segment 2: paddr=002936c8 vaddr=4ff00000"
        " size=0c950h ( 51536) load"
    )
    lines.append(
        f"I ({stamp()}) esp_image: segment 3: paddr=002a0020 vaddr=48000020"
        " size=67bce0h (6798560) map"
    )
    for _ in range(rounds):
        lines.append(f"I ({stamp()}) boot: esp_ros: Initializing SPI flash")
        lines.append(
            f"I ({stamp()}) GuiIface: : GUI runtime load profile:"
            " file(/littlefs/system/super/startup/root.json),"
            " stage(validate_document), elapsed_ms(0), total_ms(0)"
        )
        lines.append(
            f"I ({stamp()}) GuiIface: : [HeapTrace][gui.load.split] doc(1)"
            " stage(after tree move+validate (H_C)) psram_free(19936420)"
            " delta(-23464)"
        )
        lines.append("random debug line without marker")
        lines.append(
            "MSTATUS : 0x00001888  MTVEC   : 0x4ff00003  MCAUSE  : 0xdeadc0de"
            "  MTVAL   : 0xdeadc0de"
        )
        lines.append("MHARTID : 0x00000001")
        lines.append(
            "Please enable CONFIG_ESP_SYSTEM_USE_FRAME_POINTER option to"
            " have a full backtrace."
        )
    lines.append(
        f"I ({stamp()}) GuiIface: : GUI runtime load profile: doc(1),"
        " file(/littlefs/system/super/st"
    )
    return "\n".join(lines) + "\n"


def sample_device_stream() -> str:
    """The small mixed-quality capture sample the parser tests assert on."""
    return (
        "I (458) app: boot ok\n"
        "random debug line without marker\n"
        '[BENCH] {"record":"metadata","test_suite":"ESP-Brookesia-Perf",'
        '"app_id":"com.bench.app_a","runtime_type":"JSON_UI",'
        '"metadata":{"board_id":"esp32_p4x_function_ev","git_sha":"abc1234"}}\n'
        '[BENCH] {"record":"sample","scenario":"app_a_scroll",'
        '"sample_index":0,"metrics":{"first_frame_ms":91.0,"avg_fps":52.4}}\n'
        "not json noise\n"
        '[BENCH] {"record":"sample","scenario":"app_a_scroll",'
        '"sample_index":1,"metrics":{"first_frame_ms":93.5,"avg_fps":51.9}}\n'
    )
