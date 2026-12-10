# ChangeLog

## Unreleased

### Enhancements:

- feat(path): add `brookesia/lib_utils/path.hpp`, a minimal header-only `Path` replacement for `std::filesystem::path` (join/decompose/normalize/iterate/hash, supporting POSIX `/` and Windows drive `X:/` roots) to avoid linking libstdc++ filesystem.
- feat(check): `BROOKESIA_CHECK_EXCEPTION_*` macros degrade to plain execution in `-fno-exceptions` translation units; signal, FunctionGuard and describe helpers gained no-exceptions paths (strtoull/strtoll parsing, noexcept disconnect semantics preserved).
- feat(build): provide a weak `boost::throw_exception()` fallback (`src/no_exceptions.cpp`) for `-fno-exceptions` translation units instantiating Boost headers; abort semantics per Boost contract.


## v0.8.5 - 2026-11-26

### Enhancements:

- feat(screen): publish `ScreenRegistry` so Registry consumers can resolve the AOT screen header.

### Bug Fixes:

- fix(screen): restore an owner's last main page instead of an overlay shown during `show_group`.

## v0.8.4 - 2026-11-19

### Enhancements:

- feat(platform): add `can_read_local_files()` so the parser and the image loader share one gate for
  direct filesystem reads on PC and PSRAM-XIP targets.

## v0.8.3 - 2026-11-10

### Enhancements:

- feat(signal): report whether disconnect has drained in-flight callbacks so callers can defer captured-object cleanup.
- feat(signal): support tracked callback owners and nonblocking disconnection.

### Bug Fixes:

- fix(signal): destroy disconnected callbacks outside list locks and wait for active calls outside callbacks.
- fix(cmake): read only the root component version so pinned dependency versions do not break version parsing.
- fix(wasm): provide the Boost recursive-mutex compatibility header for Wasm builds.

## v0.8.2 - 2026-07-22

### Breaking Changes:

- break(abi): require rebuilding binary consumers after the `TaskScheduler` PImpl and public value-type migration.
- break(task_scheduler): remove the backend-specific executor and future accessors from the public scheduler API.
- break(headers): require the opt-in `task_scheduler_describe.hpp` and `thread_config_describe.hpp` headers for reflection metadata.
- break(log): require `log_describe.hpp`, `describe_helpers.hpp`, or a formatter specialization for non-primitive log arguments.

### Enhancements:

- feat(cmake): add shared C++ compile job-pool and IPA-clone tuning for first-party examples, test apps, host tests, and the PC simulator.
- feat(task_scheduler): hide Asio, Boost.Thread, timers, futures, and worker state behind a private implementation.
- feat(task_scheduler): move scheduler value types and describe metadata into lightweight and opt-in headers.
- feat(log): keep Boost.Format, JSON, and describe helpers out of the base logging header and add an extensible argument formatter.

### Bug Fixes:

- fix(log): keep plain-enum formatting numeric and independent of optional describe includes across translation units.
- fix(log): preserve the full contents of non-null-terminated string-view arguments.

## v0.8.1 - 2026-07-13

### Enhancements:

- feat(cmake): add shared helpers for parsing and defining component versions.
- feat(task_scheduler): expose worker and serialized group execution-context queries.
- feat(task_scheduler): reserve worker capacity for nested synchronous service calls.

## v0.8.0 - 2026-06-28

### Enhancements:

- feat(utils): add signal, logging, describe helper, scheduler, and WASM utility updates.

### Documentation:

- docs(release): align component metadata, README content, and API documentation for v0.8.0.

## v0.7.9 - 2026-05-28

### Enhancements:

- feat(test): add a Unity and Boost.Test adapter for cross-platform test apps
- feat(tools): add a reusable PC quality-check script for static analysis, ASan, and heaptrack

## v0.7.8 - 2026-05-02

### Enhancements:

- feat(build): split ESP-IDF and PC CMake logic into platform-specific files and expose `brookesia::lib_utils` for PC builds
- feat(build): add PC-side cache options for Brookesia utility Kconfig defaults and compile definitions
- feat(describe_helpers): add flexible described-enum parsing with snake_case alias matching
- feat(plugin): add `BROOKESIA_PLUGIN_REGISTER_PRE_MAIN_FUNCTION` and reuse it for plugin auto-registration
- feat(thread): add runtime stack-cache safety detection for flash-sensitive operations
- feat(test): add concurrent formatted logging repro coverage and parallel blocking task scheduler coverage

### Bug Fixes:

- fix(log): serialize formatted logging on ESP targets to avoid concurrent `boost::format` runtime corruption
- fix(log): avoid unused source-location warnings when optional log metadata is disabled
- fix(memory_profiler): avoid unused parameter warnings when heap metrics are unavailable
- fix(task_scheduler): warm up Asio timer services before worker polling to avoid startup races @tomlt (#102)

## v0.7.7 - 2026-04-20

### Bug Fixes:

- fix(memory_profiler): compare `*FreePercent` thresholds by byte ratio to avoid integer-truncation false positives

## v0.7.6 - 2026-04-10

### Breaking Changes:

- break(state_machine): `StateMachine::add_state()` signature changed — removed the separate `name` parameter; the state name is now derived from the `StatePtr` itself (was `add_state(name, state)`, now `add_state(state)`)
- break(state_machine): `StateMachine::start()` signature changed — now accepts a single `Config` struct instead of separate `task_scheduler` and `initial_state` parameters
- break(state_machine): `StateMachine` constructor changed from `explicit StateMachine(group_name)` to default `StateMachine()` (configuration moved to `Config`)
- break(task_scheduler): `PreExecuteCallback` signature extended with a leading `const Group &` parameter (was `void(TaskId, TaskType)`, now `void(const Group &, TaskId, TaskType)`)
- break(task_scheduler): `PostExecuteCallback` signature extended with a leading `const Group &` parameter (was `void(TaskId, TaskType, bool)`, now `void(const Group &, TaskId, TaskType, bool)`)

### Enhancements:

- feat(state_machine): add `StateMachine::Config` struct encapsulating `task_scheduler`, `task_group_name`, `task_group_config`, and `initial_state`
- feat(task_scheduler): add `pre_execute_callback` and `post_execute_callback` fields to `StartConfig` and `GroupConfig` structs
- feat(task_scheduler): change Boost includes from broad umbrella headers (`<boost/asio.hpp>`, `<boost/thread.hpp>`) to fine-grained per-component headers for faster build times
- feat(deps): upgrade `esp-boost` dependency from `0.4.*` to `0.5.*`
- feat(docs): add comprehensive Doxygen documentation to all public types and methods across `task_scheduler.hpp`, `state_machine.hpp`, `check.hpp`, `describe_helpers.hpp`, `function_guard.hpp`, `log.hpp`, `memory_profiler.hpp`, `plugin.hpp`, `thread_config.hpp`, `thread_profiler.hpp`, `time_profiler.hpp`, and umbrella header `lib_utils.hpp`
- feat(build): enable `MINIMAL_BUILD` in all test app `CMakeLists.txt` files

## v0.7.5 - 2026-02-25

#### Enhancements:

* feat(describe_helpers): add support for 'std::queue' and 'std::list' serialization/deserialization
* feat(task_scheduler): add 'parent_group' support in 'GroupConfig' to allow child groups to use parent group's strand
* feat(task_scheduler): improve log format consistency (use 'Task[%1%]' format) and adjust log levels

#### Bug Fixes:

* fix(task_scheduler): fix race condition in promise fulfillment by removing 'promise_fulfilled' atomic flag and protecting promise operations under mutex
* fix(state_machine): remove unnecessary 'is_running()' check in 'force_transition_to()' method

## v0.7.4 - 2026-01-18

#### Breaking Changes:

* break(plugin): change the order of parameters in `BROOKESIA_PLUGIN_REGISTER_SINGLETON_WITH_SYMBOL()`
* break(state_machine): rename `is_updating()` to `has_transition_running()` and `has_state_updating()`

#### Enhancements:

* feat(describe_helpers): add support for types derived from 'std::variant'
* feat(describe_helpers): add support for 'std::span'
* feat(describe_helpers): add flexible JSON key matching (PascalCase/camelCase to snake_case)
* feat(state_machine): optimize locking using `shared_mutex` for read operations
* feat(task_scheduler): add `restart_timer()` method for resetting delayed/periodic task timers
* feat(thread_config): modify default name to 'Thread'
* feat(repo): update 'esp-boost' dependency to '0.4.*'

### Bug Fixes:

* fix(task_scheduler): check if the task scheduler is running before performing any operations

## v0.7.3~1 - 2026-01-15

#### Enhancements:

* feat(plugin): add support for custom symbol name
* feat(time_profiler): add support for statistics reporting

## v0.7.3 - 2025-12-29

#### Enhancements:

* feat(plugin): add support for linker -u option for plugin registration

#### Bug Fixes:

* fix(log): fix 'BROOKESIA_LOG_TRACE_GUARD()' macro not working correctly

## v0.7.2 - 2025-12-24

#### Enhancements:

* feat(task_scheduler): add 'get_executor()' and 'get_task_count()' methods
* fix(task_scheduler): rename 'enable_post_execute_in_order' to 'enable_serial_execution' in 'GroupConfig'
* fix(task_scheduler): avoid any type of task from being executed in parallel when the group is structured with 'enable_serial_execution'
* feat(state_machine): add 'is_updating()' method
* feat(describe_helpers): optimize pointer serialization and deserialization support
* feat(describe_helpers): add support for 'std::monostate'
* feat(repo): update 'esp-boost' dependency to '>=0.4.2,<0.5.0'
* feat(repo): add README

#### Bug Fixes:

* fix(task_scheduler): avoid periodic task from being executed repeatedly
* fix(function_guard): add exception handling in destructor
* fix(log): fix garbled display issue for 'uint8_t/int8_t *'

## v0.7.1 - 2025-12-07

#### Enhancements:

* feat(describe_helpers): Add describe helpers for converting between any type and string (JSON format), JSON and any type
* feat(describe_helpers): Add support for 'std::variant', 'std::function'
* feat(state_machine): Add 'wait_all_transitions()', 'force_transition_to()' methods
* feat(task_scheduler): Add 'dispatch()' method

#### Bug Fixes:

* fix(log): Fix garbled display issue for 'int8_t'

## v0.7.0 - 2025-11-28

### Initial Release

- feat(repo): Add task scheduler (based on Boost.Asio) supporting multi-threaded task management, including immediate, delayed, and periodic tasks
- feat(repo): Support thread configuration (name, priority, stack size, stack location, CPU binding configuration)
- feat(repo): Add performance analysis tools (memory, thread, and time profilers)
- feat(repo): Support logging system (ESP_LOG and standard printf, boost::format)
- feat(repo): Support state base class and state machine for managing complex state transitions
- feat(repo): Add plugin mechanism to support modular capability extension
- feat(repo): Add helper utilities (false/nullptr/exception/value_range checking, function guard, object description)
