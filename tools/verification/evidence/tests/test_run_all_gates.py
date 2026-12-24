"""The aggregate host gate must include every merged Must test owner."""

from __future__ import annotations

import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from tools.golden.run_all_gates import (
    HOST_BINARIES,
    host_test_commands,
    marker_verdict,
    run_gate_commands,
    super_startup_commands,
)
from tools.verification import check_commit_subjects as ccs


class HostGateCoverageTests(unittest.TestCase):
    def test_no_aot_contract_runs_right_after_app_model(self) -> None:
        names = list(HOST_BINARIES)
        self.assertIn("app_model_no_aot_test", names)
        self.assertEqual(
            names.index("app_model_no_aot_test"), names.index("app_model_test") + 1,
        )
        rendered = [" ".join(command) for command in host_test_commands()]
        self.assertTrue(any(item.endswith("app_model_no_aot_test") for item in rendered))

    def test_missing_declared_binary_fails_instead_of_skipping(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            missing = Path(tmp) / "app_model_no_aot_test"
            self.assertEqual(run_gate_commands([[str(missing)]]), 1)

    def test_super_startup_is_an_independent_super_on_variant(self) -> None:
        default = [" ".join(command) for command in host_test_commands()]
        self.assertFalse(any("super_startup_runtime_test" in item for item in default))
        commands = super_startup_commands(
            ["-DCMAKE_C_COMPILER=gcc-13"], [], "/tmp/lvgl", "/tmp/lv_conf.h",
        )
        configure = " ".join(commands[0])
        self.assertIn("-DBROOKESIA_GOLDEN_SYSTEM_SUPER=ON", configure)
        self.assertIn("build/golden/host2-super", configure)
        self.assertTrue(commands[-1][0].endswith("super_startup_runtime_test"))

    def test_clean_exit_with_no_data_marker_is_incomplete(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            commands = [[
                sys.executable, "-c",
                "print('[INCOMPLETE] 10-round numeric no-growth: NO_DATA (heap monitor unavailable)')",
            ]]
            self.assertEqual(run_gate_commands(commands, cwd=Path(tmp)), 2)

    def test_clean_exit_with_skip_marker_is_incomplete(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            commands = [[sys.executable, "-c", "print('[SKIP] sample: not built')"]]
            self.assertEqual(run_gate_commands(commands, cwd=Path(tmp)), 2)

    def test_unittest_runner_verdict_ignores_contract_fixture_markers(self) -> None:
        command = [sys.executable, "-m", "unittest", "discover", "-s", "tests"]
        self.assertIsNone(marker_verdict(command, "[INCOMPLETE] pkg: missing files: missing.py\nOK"))
        self.assertEqual(marker_verdict(command, "OK (skipped=2)"), "INCOMPLETE")

    def test_incomplete_step_does_not_abort_remaining_commands(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            marker = Path(tmp) / "continued"
            commands = [
                [sys.executable, "-c", "raise SystemExit(2)"],
                [sys.executable, "-c", f"from pathlib import Path; Path({str(marker)!r}).write_text('ok')"],
            ]
            self.assertEqual(run_gate_commands(commands, cwd=Path(tmp)), 2)
            self.assertEqual(marker.read_text(encoding="utf-8"), "ok")

    def test_failed_step_makes_aggregate_fail_even_if_others_pass(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            commands = [
                [sys.executable, "-c", "raise SystemExit(2)"],
                [sys.executable, "-c", "raise SystemExit(1)"],
                [sys.executable, "-c", "raise SystemExit(0)"],
            ]
            self.assertEqual(run_gate_commands(commands, cwd=Path(tmp)), 1)

    def test_aggregate_gate_runs_e_contracts_and_c_resource_lifecycle(self) -> None:
        commands = host_test_commands()
        rendered = [" ".join(command) for command in commands]
        self.assertTrue(any("tools/verification/evidence/tests" in item for item in rendered))
        self.assertTrue(any(item.endswith("jsonui_resource_test") for item in rendered))
        self.assertTrue(any(item.endswith("app_model_test") for item in rendered))
        self.assertTrue(any(item.endswith("jsonui_binding_parity_test") for item in rendered))

    def test_commit_subject_gate_uses_explicit_baseline_and_require_range(self) -> None:
        commands = host_test_commands(subject_base="origin/master")
        subject = [
            command for command in commands
            if "check_commit_subjects.py" in " ".join(command) and "--branches" in command
        ]
        self.assertEqual(len(subject), 1)
        self.assertEqual(subject[0][subject[0].index("--base") + 1], "origin/master")
        self.assertIn("--require-range", subject[0])

    def test_require_range_fails_closed_when_baseline_or_history_is_missing(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp)
            subprocess.run(["git", "-C", str(repo), "init", "-q"], check=True)
            subprocess.run(["git", "-C", str(repo), "config", "user.email", "test@example.com"], check=True)
            subprocess.run(["git", "-C", str(repo), "config", "user.name", "test"], check=True)
            (repo / "file.txt").write_text("one", encoding="utf-8")
            subprocess.run(["git", "-C", str(repo), "add", "file.txt"], check=True)
            subprocess.run(["git", "-C", str(repo), "commit", "-q", "-m", "feat: first"], check=True)
            # An unavailable baseline must not silently fall back to `-n 200`.
            with self.assertRaises(ccs.HistoryUnavailable):
                ccs.git_subjects(repo, "origin/does-not-exist", "HEAD", require_range=True)
            # A valid explicit baseline walks every commit in the range.
            (repo / "file.txt").write_text("two", encoding="utf-8")
            subprocess.run(["git", "-C", str(repo), "add", "file.txt"], check=True)
            subprocess.run(["git", "-C", str(repo), "commit", "-q", "-m", "docs: second E7-a task code"], check=True)
            subjects = ccs.git_subjects(repo, "HEAD~1", "HEAD", require_range=True)
            self.assertEqual(len(subjects), 1)
            self.assertTrue(ccs.tokens(subjects[0]))

    @staticmethod
    def _three_commit_repo(root: Path) -> tuple[Path, str]:
        """baseline (clean) -> violating commit -> compliant HEAD."""
        repo = root / "repo"
        repo.mkdir()
        subprocess.run(["git", "-C", str(repo), "init", "-q", "-b", "main"], check=True)
        subprocess.run(["git", "-C", str(repo), "config", "user.email", "test@example.com"], check=True)
        subprocess.run(["git", "-C", str(repo), "config", "user.name", "test"], check=True)
        file = repo / "file.txt"
        file.write_text("zero", encoding="utf-8")
        subprocess.run(["git", "-C", str(repo), "add", "file.txt"], check=True)
        subprocess.run(["git", "-C", str(repo), "commit", "-q", "-m", "chore: baseline"], check=True)
        base = subprocess.check_output(
            ["git", "-C", str(repo), "rev-parse", "HEAD"], text=True,
        ).strip()
        file.write_text("one", encoding="utf-8")
        subprocess.run(["git", "-C", str(repo), "add", "file.txt"], check=True)
        subprocess.run(["git", "-C", str(repo), "commit", "-q", "-m", "feat: first E7-a task code"], check=True)
        file.write_text("two", encoding="utf-8")
        subprocess.run(["git", "-C", str(repo), "add", "file.txt"], check=True)
        subprocess.run(["git", "-C", str(repo), "commit", "-q", "-m", "docs: second clean subject"], check=True)
        return repo, base

    def test_explicit_baseline_sha_works_without_local_master(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            repo, base = self._three_commit_repo(Path(tmp))
            branches = subprocess.check_output(
                ["git", "-C", str(repo), "branch", "--list", "master"], text=True,
            )
            self.assertEqual(branches.strip(), "")
            subjects = ccs.git_subjects(repo, base, "HEAD", require_range=True)
            self.assertEqual(len(subjects), 2)
            self.assertTrue(any(ccs.tokens(subject) for subject in subjects))

    def test_require_range_rejects_shallow_history_even_with_baseline_object(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            repo, base = self._three_commit_repo(root)
            # Full history detects the violating (earlier) subject.
            full = ccs.git_subjects(repo, base, "HEAD", require_range=True)
            self.assertEqual(len(full), 2)
            self.assertTrue(any(ccs.tokens(subject) for subject in full))
            # Depth-1 checkout of the compliant HEAD, then fetch ONLY the
            # baseline object.  `git log` and `rev-list --count` both see one
            # commit, so a count comparison cannot detect the truncation.
            shallow = root / "shallow"
            subprocess.run(
                ["git", "clone", "-q", "--depth", "1", "--no-local",
                 f"file://{repo}", str(shallow)], check=True,
            )
            subprocess.run(
                ["git", "-C", str(shallow), "fetch", "-q", "--depth", "1",
                 f"file://{repo}", base], check=True,
            )
            is_shallow = subprocess.check_output(
                ["git", "-C", str(shallow), "rev-parse", "--is-shallow-repository"], text=True,
            ).strip()
            self.assertEqual(is_shallow, "true")
            with self.assertRaises(ccs.HistoryUnavailable):
                ccs.git_subjects(shallow, base, "HEAD", require_range=True)

    def test_strict_gate_scans_diverged_full_history(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            repo = root / "repo"
            repo.mkdir()
            subprocess.run(["git", "-C", str(repo), "init", "-q", "-b", "main"], check=True)
            subprocess.run(["git", "-C", str(repo), "config", "user.email", "test@example.com"], check=True)
            subprocess.run(["git", "-C", str(repo), "config", "user.name", "test"], check=True)
            file = repo / "file.txt"
            file.write_text("zero", encoding="utf-8")
            subprocess.run(["git", "-C", str(repo), "add", "file.txt"], check=True)
            subprocess.run(["git", "-C", str(repo), "commit", "-q", "-m", "chore: baseline"], check=True)
            # Feature diverges from the OLD master with a violating subject.
            subprocess.run(["git", "-C", str(repo), "checkout", "-q", "-b", "feature"], check=True)
            file.write_text("one", encoding="utf-8")
            subprocess.run(["git", "-C", str(repo), "add", "file.txt"], check=True)
            subprocess.run(
                ["git", "-C", str(repo), "commit", "-q", "-m", "feat: add E9-z divergent viewer"],
                check=True,
            )
            # main advances independently: main is NOT an ancestor of feature.
            subprocess.run(["git", "-C", str(repo), "checkout", "-q", "main"], check=True)
            file.write_text("two", encoding="utf-8")
            subprocess.run(["git", "-C", str(repo), "add", "file.txt"], check=True)
            subprocess.run(["git", "-C", str(repo), "commit", "-q", "-m", "docs: main advanced"], check=True)
            ancestor = subprocess.run(
                ["git", "-C", str(repo), "merge-base", "--is-ancestor", "main", "feature"],
            )
            self.assertNotEqual(ancestor.returncode, 0)

            empty_allow = root / "empty_allow.txt"
            empty_allow.write_text("", encoding="utf-8")
            argv = [
                "--repo", str(repo), "--base", "main", "--branches", "feature",
                "--require-range", "--allow-file", str(empty_allow),
            ]
            # Strict mode must still scan the real merge-base..feature range and
            # FAIL (1), not bail out as INCOMPLETE (2) on the ancestor check.
            self.assertEqual(ccs.main(argv), 1)

    def test_strict_gate_uses_base_range_with_multiple_merge_bases(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp) / "repo"
            repo.mkdir()
            subprocess.run(["git", "-C", str(repo), "init", "-q", "-b", "main"], check=True)
            subprocess.run(["git", "-C", str(repo), "config", "user.email", "test@example.com"], check=True)
            subprocess.run(["git", "-C", str(repo), "config", "user.name", "test"], check=True)
            (repo / "seed.txt").write_text("seed", encoding="utf-8")
            subprocess.run(["git", "-C", str(repo), "add", "seed.txt"], check=True)
            subprocess.run(["git", "-C", str(repo), "commit", "-q", "-m", "chore: root"], check=True)

            # Two sibling branches, each with a forbidden historical subject.
            subprocess.run(["git", "-C", str(repo), "checkout", "-q", "-b", "f1"], check=True)
            (repo / "f1.txt").write_text("1", encoding="utf-8")
            subprocess.run(["git", "-C", str(repo), "add", "f1.txt"], check=True)
            subprocess.run(["git", "-C", str(repo), "commit", "-q", "-m", "feat: add E7-a on f1"], check=True)
            b1 = subprocess.check_output(["git", "-C", str(repo), "rev-parse", "HEAD"], text=True).strip()
            subprocess.run(["git", "-C", str(repo), "checkout", "-q", "-b", "f2", "main"], check=True)
            (repo / "f2.txt").write_text("2", encoding="utf-8")
            subprocess.run(["git", "-C", str(repo), "add", "f2.txt"], check=True)
            subprocess.run(["git", "-C", str(repo), "commit", "-q", "-m", "feat: add E7-b on f2"], check=True)
            b2 = subprocess.check_output(["git", "-C", str(repo), "rev-parse", "HEAD"], text=True).strip()

            # Each branch merges the OTHER's earlier tip -> criss-cross graph
            # with TWO best common ancestors (b1 and b2).
            subprocess.run(["git", "-C", str(repo), "checkout", "-q", "f1"], check=True)
            subprocess.run(["git", "-C", str(repo), "merge", "-q", "--no-ff", "-m", "chore: merge f2 tip", b2], check=True)
            subprocess.run(["git", "-C", str(repo), "checkout", "-q", "f2"], check=True)
            subprocess.run(["git", "-C", str(repo), "merge", "-q", "--no-ff", "-m", "chore: merge f1 tip", b1], check=True)
            bases = subprocess.check_output(
                ["git", "-C", str(repo), "merge-base", "--all", "f1", "f2"], text=True,
            ).splitlines()
            self.assertEqual(len(bases), 2)

            # f1..f2 contains only the compliant merge commit; scanning from a
            # single merge base would wrongly include f2's forbidden subject.
            plain = ccs.git_subjects(repo, "f1", "f2", require_range=False)
            self.assertEqual(len(plain), 1)
            self.assertFalse(ccs.tokens(plain[0]))
            empty_allow = Path(tmp) / "empty_allow.txt"
            empty_allow.write_text("", encoding="utf-8")
            self.assertEqual(ccs.main([
                "--repo", str(repo), "--base", "f1", "--branches", "f2",
                "--require-range", "--allow-file", str(empty_allow),
            ]), 0)


if __name__ == "__main__":
    unittest.main()
