# ChangeLog

## Unreleased

### Enhancements:

- feat(build): add opt-in `BROOKESIA_HAL_ADAPTOR_NO_EXCEPTIONS` (disabled by default on ESP-IDF; keeps RTTI); `audio/processor_impl`, `bluetooth/ble/backend`, `expansion/*`, and `system/ota_updater_impl` keep exceptions via per-file flags because their boost failure paths rely on catching, and `codec_recorder_impl` parses general gain via non-throwing `strtof`.
- feat(build): support `cmake/strip.cmake` (`esp_dl_strip_add`) for SR 2.5.3 operator requirements when projects locally override `esp-dl` to `>= 3.3.16` (with `CONFIG_ESPDL_COMPILE_STRIP=y`); managed dependencies remain pinned to `esp-dl` `3.3.13` (`compile_register.cmake`).
- refactor(storage): capacity estimation uses POSIX recursive traversal instead of `std::filesystem::recursive_directory_iterator`; OTA staged-file size uses `stat`.


## v0.8.6 - 2026-11-10

### Breaking Changes:

- break(esp-dl): additional model components must register operator/kernel requirements for pruned ESP-DL builds.

### Enhancements:

- feat(audio): upgrade to av_processor 0.7.0 with compatible GMF 1.0 and ESP-SR dependencies.
- feat(audio): make processor recording and AFE support optional for playback-only firmware.
- feat(wifi): query the actual connected SSID and identify enterprise networks in scan results.

### Bug Fixes:

- fix(audio): align playback codec format and processor metadata with the recorder for shared I2S clocks.
- fix(audio): drain playback callbacks and preallocate a cleanup worker so callback-initiated close can complete safely.
- fix(deps): omit video dependencies from audio-only builds and enable pipelines for HAL video codecs.
- fix(adc): adapt Board Manager and codec ADC integrations to ESP-IDF 6 channel-count APIs.
- fix(display): select the correct DPI frame callback across ESP-IDF 6.0 and 6.1.
- fix(touch): apply the stale-report timeout to P4X GT911 controllers and keep state per controller.
- fix(wifi): publish successful empty scans and distinguish failed scans from fresh results.
- fix(logging): omit station and SoftAP credentials from configuration and connection logs.
- fix(deps): require HAL Interface `>=0.8.4,<0.9` for the expanded Wi-Fi interfaces.
- fix(deps): require `esp_hosted >=2.13.1,<3.0` for ESP-IDF 6.2 Wi-Fi compatibility.

### Documentation:

- docs(deps): document audio formats, playback-only builds, model requirements, and dependency patches.

## v0.8.5 - 2026-10-27

### Enhancements:

- feat(expansion): add module discovery, state events, and managed camera sessions.
- feat(storage): add SPI NAND FATFS support for compatible boards.
- feat(power): add BQ27220 battery monitor support.
- chore(deps): require esp_board_manager >=0.5.15,<0.6 and constrain esp_video to 2.4.* where enabled.

### Bug Fixes:

- fix(camera): improve camera teardown and support UYVY capture.
- fix(hal): improve board resource cleanup and serialize managed hardware lifecycle operations.
- fix(display): drain pending SPI transfers before releasing borrowed draw buffers.
- fix(deps): require HAL Interface `>=0.8.3,<0.9` for expansion and lifecycle APIs.

## v0.8.4 - 2026-08-25

### Bug Fixes:

- fix(camera): enable the camera power rail before DVP clock and SCCB detect.

## v0.8.3 - 2026-07-27

### Enhancements:

- feat(bluetooth): add A2DP and BLE adaptor wiring for supported ESP targets.
- feat(deps): add conditional Bluetooth media dependencies for Classic Bluetooth builds.

## v0.8.2 - 2026-07-13

### Enhancements:

- feat(display): share the LCD group identifier across panel, touch, and backlight adaptors.

### Bug Fixes:

- fix(storage): roll back LittleFS and flash FATFS mounts when capacity queries fail.
- fix(build): tolerate whitespace-only differences while checking managed component patches.

## v0.8.1 - 2026-07-05

### Bug Fixes:

- fix(build): patch `media_lib_sal` TLS config initialization for ESP-IDF 6 compatibility.

## v0.8.0 - 2026-06-28

### Enhancements:

- feat(hal): add storage, network, video, HTTP, OTA, and board adaptation updates.

### Bug Fixes:

- fix(board): check board-manager hardware names before initializing board-backed HAL implementations.

### Documentation:

- docs(release): align component metadata, README content, and API documentation for v0.8.0.

## v0.7.4 - 2026-05-31

### Enhancements:

- feat(storage): add LittleFS and flash FATFS (wear-levelling) file systems to the general FS implementation
- feat(storage): implement file-system capacity query and directory-support reporting
- feat(kconfig): add LittleFS and flash FATFS mount options (base path, partition label, format-on-fail, max files)
- chore(kconfig): disable general device, board info, general FS, and SPIFFS by default; boards opt in through their own defaults
- chore(deps): make `esp_board_manager` optional and add optional `joltwallet/littlefs` dependency

## v0.7.3 - 2026-04-30

### Enhancements:

- feat(general): add `GeneralDevice` and `BoardInfo` HAL adaptor implementations
- feat(power): add `PowerDevice` with ADC and AXP2101 battery implementations
- feat(kconfig): add general and power device options, including ADC battery percentage voltage range configuration
- feat(test): refactor HAL adaptor tests to initialize and validate each enabled device independently

### Bug Fixes:

- fix(display): detect touch interrupt mode only when the configured interrupt GPIO is valid
- fix(storage): initialize flash-backed storage from an internal-RAM stack when required

## v0.7.2 - 2026-04-20

### Enhancements:

- feat(storage): resolve SD card via `ESP_BOARD_DEVICE_NAME_FS_SDCARD` instead of `ESP_BOARD_DEVICE_NAME_FS_FAT`
- feat(kconfig): expose LCD panel horizontal/vertical resolution at the CMake stage

## v0.7.1 - 2026-04-10

### Breaking Changes:

- break(repo): remove monolithic flat source files `src/audio_device.cpp/hpp` and `src/lcd_display_device.cpp/hpp`; source layout reorganized into `src/audio/`, `src/display/`, and `src/storage/` subdirectories
- break(kconfig): remove `BROOKESIA_HAL_ADAPTOR_AUDIO_DEVICE_ENABLE_AUTO_REGISTER` and `BROOKESIA_HAL_ADAPTOR_DISPLAY_DEVICE_ENABLE_AUTO_REGISTER` Kconfig options; replaced by structured `ENABLE_AUDIO_DEVICE` / `ENABLE_DISPLAY_DEVICE` / `ENABLE_STORAGE_DEVICE` menu items

### Enhancements:

- feat(api): add umbrella header `include/brookesia/hal_adaptor.hpp` exposing `AudioDevice`, `DisplayDevice`, and `StorageDevice` public interfaces
- feat(audio): add public `AudioDevice` singleton class (`include/brookesia/hal_adaptor/audio/device.hpp`) with `set_codec_player_info()` and `set_codec_recorder_info()` for runtime capability override
- feat(display): add public `DisplayDevice` singleton class (`include/brookesia/hal_adaptor/display/device.hpp`) with `set_ledc_backlight_info()` for runtime capability override
- feat(storage): add new `StorageDevice` singleton class (`include/brookesia/hal_adaptor/storage/device.hpp`) backed by `GeneralFsImpl` supporting SPIFFS and SD card (FATFS)
- feat(audio): volume API now maps external [0, 100] range to hardware [volume_min, volume_max] range; add Kconfig options `CODEC_PLAYER_VOLUME_DEFAULT/MIN/MAX`
- feat(display): backlight API now maps external [0, 100] range to hardware [brightness_min, brightness_max] range; add Kconfig options `LEDC_BACKLIGHT_BRIGHTNESS_DEFAULT/MIN/MAX`
- feat(audio): add Kconfig options for recorder: `CODEC_RECORDER_BITS/CHANNELS/SAMPLE_RATE/MIC_LAYOUT/GENERAL_GAIN/CHANNEL_GAINS`
- feat(kconfig): restructure Kconfig with granular per-subsystem debug log options for `AudioDevice`, `CodecPlayer`, `CodecRecorder`, `DisplayDevice`, `LedcBacklight`, `LcdPanel`, `LcdTouch`, `StorageDevice`, `GeneralFS`
- feat(kconfig): add `ENABLE_STORAGE_DEVICE` and `STORAGE_ENABLE_GENERAL_FS_IMPL` with `ENABLE_SPIFFS` / `ENABLE_SDCARD` sub-options
- feat(macro): expand `macro_configs.h` with all per-subsystem enable/debug macros for audio, display, and storage
- feat(test): restructure test apps with per-board configuration directories for `esp32_p4_function_ev`, `esp32_s3_korvo2_v3`, `esp_box_3`, `esp_sensair_shuttle`, `esp_vocat_board_v1_0/1_2`
- feat(test): add `idf_ext.py` for dynamic board config injection in test app builds
- feat(docs): update `README.md` and `README_CN.md` to reflect new architecture and usage

### Bug Fixes:

- fix(audio): rename log tag from `"HalAdaptor"` to `"HalAdpt"` to reduce log line width

## v0.7.0 - 2026-03-24

### Initial Release

- feat(repo): add `brookesia_hal_adaptor` component under `hal/`
- feat(audio): add `AudioDevice` plugin implementing `AudioCodecPlayerImpl` and `AudioCodecRecorderImpl`
- feat(display): add `LcdDisplay` plugin implementing `DisplayPanelIface` and `DisplayTouchIface`
- feat(board): integrate with `esp_board_manager` devices `audio_dac`, `audio_adc`, `display_lcd`, `lcd_brightness`, and `lcd_touch`
