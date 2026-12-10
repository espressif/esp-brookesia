/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Host test for brookesia/lib_utils/path.hpp (no ESP-IDF dependencies).
 * Build & run:
 *   g++ -std=c++17 -Wall -Wextra -Werror -I ../../include \
 *       path_host_test.cpp -o /tmp/path_host_test && /tmp/path_host_test
 */
#include <atomic>
#include <cassert>
#include <cstdlib>
#include <iostream>
#include <new>
#include <string>
#include <string_view>
#include <unordered_set>
#include <vector>

#include "brookesia/lib_utils/path.hpp"

using esp_brookesia::lib_utils::Path;

namespace {
std::atomic<bool> g_forbid_allocations{false};
std::atomic<size_t> g_allocation_count{0};
} // namespace

void *operator new (std::size_t size)
{
    g_allocation_count.fetch_add(1, std::memory_order_relaxed);
    if (g_forbid_allocations.load(std::memory_order_relaxed)) {
        std::abort();
    }
    if (void *ptr = std::malloc(size == 0 ? 1 : size)) {
        return ptr;
    }
    std::abort();
}

void operator delete (void *ptr) noexcept
{
    std::free(ptr);
}

void operator delete (void *ptr, std::size_t) noexcept
{
    std::free(ptr);
}

static void expect_components(const Path &path, const std::vector<std::string> &expect)
{
    std::vector<std::string> got;
    for (const auto &part : path) {
        got.push_back(part.string());
    }
    assert(got == expect);
}

static void test_decomposition()
{
    assert(Path("/a/b/c.txt").filename() == Path("c.txt"));
    assert(Path("/a/b/c.txt").extension() == Path(".txt"));
    assert(Path("/a/b/c.txt").stem() == Path("c"));
    assert(Path("/a/.hidden").extension() == Path(""));
    assert(Path("/a/b.tar.gz").extension() == Path(".gz"));
    assert(Path("/a/b.tar.gz").stem() == Path("b.tar"));
    assert(Path("/a/b/c").parent_path() == Path("/a/b"));
    assert(Path("/a/b/").parent_path() == Path("/a/b"));
    assert(Path("/a").parent_path() == Path("/"));
    assert(Path("foo").parent_path() == Path());
    assert(Path("/a/b").has_parent_path());
    assert(!Path("foo").has_parent_path());
    assert(Path("/a/b").is_absolute());
    assert(!Path("a/b").is_absolute());
}

static void test_joins()
{
    assert((Path("/a/b") / "c") == Path("/a/b/c"));
    assert((Path("/a/b/") / "c") == Path("/a/b/c"));
    assert((Path("/") / "c") == Path("/c"));
    assert((Path("") / "c") == Path("c"));
    assert((Path("/a") / "/abs") == Path("/abs"));
    Path p("/a");
    p /= "b";
    assert(p == Path("/a/b"));

    // Self-append must not observe the mutated separator in rhs.
    Path self("a");
    self /= self;
    assert(self == Path("a/a"));
    assert(!self.filename().empty());
    assert(self.filename() == Path("a"));

    Path self_abs("/a");
    self_abs /= self_abs;
    assert(self_abs == Path("/a"));

    Path self_trailing("a/");
    self_trailing /= self_trailing;
    assert(self_trailing == Path("a/a/"));
}

static void test_lexically_normal()
{
    assert(Path("/a/./b/../c").lexically_normal() == Path("/a/c"));
    assert(Path("a//b///c").lexically_normal() == Path("a/b/c"));
    assert(Path("../a/./b").lexically_normal() == Path("../a/b"));
    assert(Path("/../a").lexically_normal() == Path("/a"));
    assert(Path("a/../../b").lexically_normal() == Path("../b"));
    assert(Path("").lexically_normal() == Path(""));
    assert(Path(".").lexically_normal() == Path("."));
    assert(Path("/").lexically_normal() == Path("/"));
    assert(Path("/littlefs/").lexically_normal() == Path("/littlefs"));
}

static void test_lexically_relative()
{
    assert(Path("/a/b/c").lexically_relative(Path("/a/b")) == Path("c"));
    assert(Path("/a/x/y").lexically_relative(Path("/a/b")) == Path("../x/y"));
    assert(Path("/a/b").lexically_relative(Path("/a/b")) == Path("."));
    assert(Path("a/b").lexically_relative(Path("/a")) == Path(""));
    assert(Path("/a/b").lexically_relative(Path("a")) == Path(""));
    assert(Path("a/b/c").lexically_relative(Path("a")) == Path("b/c"));
    assert(Path("a").lexically_relative(Path("..")) == Path(""));
    assert(Path("a").lexically_relative(Path("../../b")) == Path(""));
    assert(Path(".").lexically_relative(Path("..")) == Path(""));
    assert(Path("a").lexically_relative(Path("b")) == Path("../a"));
    assert(Path("..").lexically_relative(Path("..")) == Path("."));
    assert(Path("../a").lexically_relative(Path("..")) == Path("a"));
    assert(Path("a").lexically_relative(Path("../b")) == Path("a"));
}

static void test_iteration()
{
    expect_components(Path("/a/b"), {"/", "a", "b"});
    expect_components(Path("/"), {"/"});
    expect_components(Path("a/b"), {"a", "b"});
    expect_components(Path("/a//b/"), {"/", "a", "b"});
    expect_components(Path(""), {});
    expect_components(Path("a/../b"), {"a", "..", "b"});
}

static void test_windows_drive_paths()
{
    assert(Path("C:/gui/main.json").is_absolute());
    assert(Path("c:/gui/main.json").is_absolute());
    assert(Path("C:/").is_absolute());
    assert(!Path("C:").is_absolute());
    assert(!Path("C:gui/main.json").is_absolute());

    assert(Path("C:/gui/main.json").lexically_normal() == Path("C:/gui/main.json"));
    assert(Path("C:/gui/./sub/../main.json").lexically_normal() == Path("C:/gui/main.json"));
    assert(Path("C:/gui/../../main.json").lexically_normal() == Path("C:/main.json"));
    assert(Path("C:/../gui/main.json").lexically_normal() == Path("C:/gui/main.json"));
    assert(Path("C:/").lexically_normal() == Path("C:/"));
    assert(Path("C:///").lexically_normal() == Path("C:/"));

    assert(Path("C:/gui/main.json").parent_path() == Path("C:/gui"));
    assert(Path("C:/gui/").parent_path() == Path("C:/gui"));
    assert(Path("C:/main.json").parent_path() == Path("C:/"));
    assert(Path("C:/").parent_path() == Path("C:/"));
    assert(Path("C:/gui/main.json").filename() == Path("main.json"));
    assert(Path("C:/main.json").filename() == Path("main.json"));
    assert(Path("C:/").filename() == Path(""));

    assert((Path("C:/gui") / "images/logo.png") == Path("C:/gui/images/logo.png"));
    assert((Path("C:/") / "images/logo.png") == Path("C:/images/logo.png"));
    assert((Path("C:/gui") / "C:/gui/images/logo.png") == Path("C:/gui/images/logo.png"));
    assert((Path("C:/gui") / "D:/other/logo.png") == Path("D:/other/logo.png"));
    assert((Path("/posix/base") / "C:/gui/main.json") == Path("C:/gui/main.json"));

    Path self_win("C:/gui");
    self_win /= self_win;
    assert(self_win == Path("C:/gui"));

    assert(Path("C:/gui/images/logo.png").lexically_relative(Path("C:/gui")) == Path("images/logo.png"));
    assert(Path("C:/a.png").lexically_relative(Path("C:/gui")) == Path("../a.png"));
    assert(Path("C:/").lexically_relative(Path("C:/")) == Path("."));
    assert(Path("C:/gui/a.png").lexically_relative(Path("D:/gui")) == Path(""));
    assert(Path("C:/gui/a.png").lexically_relative(Path("/gui")) == Path(""));
    assert(Path("C:/gui/a.png").lexically_relative(Path("gui")) == Path(""));

    assert(Path("C:/gui/main.json").root_path() == Path("C:/"));
    assert(Path("C:/gui/main.json").relative_path() == Path("gui/main.json"));
    assert(Path("C:/").root_path() == Path("C:/"));
    assert(Path("C:/").relative_path() == Path(""));
    assert(Path("/a/b").root_path() == Path("/"));
    assert(Path("/a/b").relative_path() == Path("a/b"));
    assert(Path("a/b").root_path() == Path(""));
    assert(Path("a/b").relative_path() == Path("a/b"));

    expect_components(Path("C:/gui/main.json"), {"C:", "/", "gui", "main.json"});
    expect_components(Path("C:/gui//main.json/"), {"C:", "/", "gui", "main.json"});
    expect_components(Path("C:/"), {"C:", "/"});
}

static void test_hash_set()
{
    std::unordered_set<Path> set;
    set.insert(Path("/a/b"));
    set.insert(Path("/a/b"));
    set.insert(Path("/a/c"));
    assert(set.size() == 2);
    assert(set.count(Path("/a/b")) == 1);

    // Hashing a long Path (exceeding SSO) must never allocate heap memory.
    const std::string long_text =
        "/littlefs/very/deep/directory/hierarchy/with/a/long/path/segment/name/"
        "that/exceeds/small/string/optimization/thresholds/sample_file_name.json";
    const Path long_path(long_text);
    const size_t expected_hash = std::hash<std::string_view> {}(long_text);
    const size_t allocs_before = g_allocation_count.load(std::memory_order_relaxed);
    g_forbid_allocations.store(true, std::memory_order_relaxed);
    const size_t actual_hash = std::hash<Path> {}(long_path);
    g_forbid_allocations.store(false, std::memory_order_relaxed);
    assert(g_allocation_count.load(std::memory_order_relaxed) == allocs_before);
    assert(actual_hash == expected_hash);
}

int main()
{
    test_decomposition();
    test_joins();
    test_lexically_normal();
    test_lexically_relative();
    test_iteration();
    test_windows_drive_paths();
    test_hash_set();
    std::cout << "path_host_test: ALL PASS\n";
    return 0;
}
