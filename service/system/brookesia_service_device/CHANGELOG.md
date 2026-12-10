# ChangeLog

## Unreleased

### Enhancements:

- feat(build): add opt-in `BROOKESIA_SERVICE_DEVICE_NO_EXCEPTIONS` (disabled by default on ESP-IDF; keeps RTTI) to build with `-fno-exceptions`.


## v0.8.3 - 2026-10-27

### Enhancements:

- feat(expansion): expose module information and state-change events through the Device service.

### Bug Fixes:

- fix(expansion): serialize event listener registration and service shutdown.
- fix(deps): require Service Helper `>=0.8.5,<0.9` and HAL Interface `>=0.8.3,<0.9` for expansion contracts.

## v0.8.2 - 2026-07-27

### Enhancements:

- chore(build): align the device service with the lightweight utility and scheduler APIs.

## v0.8.1 - 2026-07-13

### Enhancements:

- feat(service): register a description for Manager metadata queries.
- feat(logging): print the component version during service initialization.
- feat(service): register the component version for centralized Manager service queries.
- chore(scheduler): remove the Worker suffix from default thread names on ESP and PC.

### Bug Fixes:

- fix(build): use `idf_component.yml` as the single component version source.

## v0.8.0 - 2026-06-28

### Enhancements:

- feat(repo): move Device service into the system service category for grouped component publishing
- feat(deps): align first-party Brookesia dependencies with the v0.8 release train

### Documentation:

- docs(readme): refresh component README links for the reorganized programming guide

## v0.7.1 - 2026-05-28

### Enhancements:

- feat(storage): expose filesystem directory support metadata in `GetStorageFileSystems`
- feat(storage): add `GetStorageFileSystemCapacity` for dynamic total, used, and free byte queries
- feat(test): add storage filesystem metadata and capacity query coverage

## v0.7.0 - 2026-04-30

### Initial Release

- feat(repo): add `brookesia_service_device` component as the application-layer service gateway to HAL device capabilities
- feat(api): add capability discovery, board information, display backlight, audio player, storage file system, and power battery service functions
- feat(data): persist selected display and audio state through NVS when available
- feat(test): add board-aware test app coverage for display, audio, storage, board information, power battery, and capability queries
