# ChangeLog

## Unreleased

### Breaking Changes:

- break(storage): `Storage::resolve_file_system_path()` now returns `std::expected<lib_utils::Path, std::string>` instead of `std::filesystem::path`.
- break(fs): on ESP, `FSRename` with a directory-qualified (trailing `/` or `/.`) source or destination is now explicitly rejected instead of being passed to VFS rename. ESP VFS backends (FATFS) ignore trailing separators in rename and offer no public API to hold the volume lock across the type check and rename, so the directory constraint cannot be enforced atomically; rename directories with plain paths, noting the plain-path form does not enforce the constraint under concurrent modification. Host/POSIX builds are unchanged (kernel-enforced in the rename syscall).

### Enhancements:

- refactor(fs): replace `std::filesystem` operations with POSIX/VFS equivalents (stat/lstat-free on ESP, opendir traversal, mkdir/rename/unlink) and `lib_utils::Path`; `weakly_canonical` on ESP remains lexical normalization as before.


## v0.8.4 - 2026-11-10

### Bug Fixes:

- fix(logging): omit stored values from key-value write logs and deserialization errors.

## v0.8.3 - 2026-08-05

### Bug Fixes:

- fix(filesystem): use lexical path normalization on ESP to avoid unsafe flash metadata access.

## v0.8.2 - 2026-07-27

### Enhancements:

- chore(build): migrate storage service code and tests to the lightweight utility APIs.

## v0.8.1 - 2026-07-13

### Enhancements:

- feat(service): register a description for Manager metadata queries.
- feat(storage): add file-system discovery, capacity, file operations, and stable key-value naming.
- feat(scheduler): support manager-owned secondary workers and configurable private workers.
- feat(service): register the component version for centralized Manager service queries.
- chore(scheduler): remove the Worker suffix from default thread names on ESP and PC.

### Bug Fixes:

- fix(build): use `idf_component.yml` as the single component version source on PC.
- fix(filesystem): reject paths outside mount roots and paths containing symbolic links.

## v0.8.0 - 2026-06-28

### Breaking Changes:

- break(repo): rename NVS service to Storage service and publish it under the system service category

### Enhancements:

- feat(storage): add ESP and PC build split for the renamed Storage service component
- feat(storage): keep namespace key-value APIs while integrating system storage workflows

### Documentation:

- docs(readme): refresh Storage README and test app documentation for the renamed component

## v0.7.4 - 2026-05-02

### Bug Fixes:

- fix(storage): run flash setup and teardown on an internal-RAM stack when required

## v0.7.3 - 2026-04-10

### Enhancements:

- feat(docs): add Doxygen documentation to public types and methods in `service_nvs.hpp` and `macro_configs.h`
- feat(build): enable `MINIMAL_BUILD` in test apps `CMakeLists.txt`; add `PRIV_REQUIRES unity esp_psram` to `main/CMakeLists.txt`

### Bug Fixes:

- fix(test): replace `BROOKESIA_CHECK_FALSE_RETURN` with `TEST_ASSERT_TRUE_MESSAGE` for proper Unity test failure reporting
- fix(test): increase `CALL_FUNCTION_SYNC_TIMEOUT_MS` from 20 ms to 100 ms to reduce timing-sensitive test failures

## v0.7.2 - 2026-02-02

### Enhancements:

- feat(Kconfig): add `BROOKESIA_SERVICE_NVS_ENABLE_AUTO_REGISTER` option for automatic plugin registration
- feat(Kconfig): rename default worker name from `SrvNVSWorker` to `SvcNVSWorker`
- feat(Kconfig): change default worker poll interval from 5ms to 10ms
- feat(repo): update `brookesia_service_helper` dependency to `0.7.*`

## v0.7.1 - 2025-12-10

## Enhancements

- feat(test_apps): add test cases for service helper NVS functions
- feat(nvs): auto use custom task scheduler if Service Manager uses external stack
- feat(docs): update README

### Bug Fixes

- fix(nvs): use `KeyValueMap` instead of `KeyValuePair`
- fix(nvs): use object instead of array for `set` function parameter

## v0.7.0 - 2025-12-07

### Initial Release

- feat(repo): Add NVS (Non-Volatile Storage) service for ESP-Brookesia ecosystem
- feat(namespace): Support namespace-based key-value pair storage with multiple independent storage spaces
- feat(data_types): Support three basic data types (Boolean, Integer, String)
- feat(persistent_storage): Store data in NVS partition with persistence after power loss
- feat(functions): Implement list function to list all key-value pairs in a namespace with metadata
- feat(functions): Implement set function to batch set multiple key-value pairs
- feat(functions): Implement get function to retrieve values of specified keys or all keys in a namespace
- feat(functions): Implement erase function to delete specified keys or clear entire namespace
- feat(nvs_init): Automatic NVS flash initialization with partition erase and version handling
- feat(thread_safety): Optional asynchronous task scheduling based on `TaskScheduler` for thread safety
- feat(default_namespace): Support default namespace "storage" when namespace is not specified
