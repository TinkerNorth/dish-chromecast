"""Unit tests for scripts/check_version_consistency.py."""

from __future__ import annotations

import contextlib
import io
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import check_version_consistency as checker

VALID_CHANGELOG = """# Changelog

All notable changes to this project will be documented in this file.

## [Unreleased]

## [0.2.0] - 2026-12-20

### Added
- Tag-based GitHub Release and GitHub Pages deployment.

### Fixed
- Guarded capability probe report navigation against public IPv4 destinations.

## [0.1.0] - 2026-12-18

### Added
- Cast Web Receiver (CAF v3) message handling and capability probe page.

[unreleased]: https://github.com/TinkerNorth/dish-chromecast/compare/0.2.0...HEAD
[0.2.0]: https://github.com/TinkerNorth/dish-chromecast/compare/0.1.0...0.2.0
[0.1.0]: https://github.com/TinkerNorth/dish-chromecast/releases/tag/0.1.0
"""


class CheckVersionConsistencyTest(unittest.TestCase):
    def _write_fixture(
        self,
        changelog_text: str = VALID_CHANGELOG,
        package_version: str = "0.0.0",
    ) -> tuple[Path, Path]:
        tmp = Path(self.enterContext(tempfile.TemporaryDirectory()))
        changelog = tmp / "CHANGELOG.md"
        pkg = tmp / "package.json"
        changelog.write_text(changelog_text, encoding="utf-8")
        pkg.write_text(
            json.dumps({"name": "dish-chromecast", "version": package_version}),
            encoding="utf-8",
        )
        return changelog, pkg

    def _run_main(
        self, argv: list[str], env: dict[str, str] | None = None
    ) -> tuple[int, str, str]:
        stdout = io.StringIO()
        stderr = io.StringIO()
        with (
            mock.patch.dict(os.environ, env or {}, clear=True),
            contextlib.redirect_stdout(stdout),
            contextlib.redirect_stderr(stderr),
        ):
            exit_code = checker.main(argv)
        return exit_code, stdout.getvalue(), stderr.getvalue()

    def test_valid_branch_check_passes(self) -> None:
        changelog, pkg = self._write_fixture()
        self.assertIsNone(checker.check_consistency(changelog, pkg, tag=None))

    def test_multi_release_notes_extraction_and_footer_link_stripping(self) -> None:
        changelog, pkg = self._write_fixture()
        notes_020 = checker.check_consistency(changelog, pkg, tag="0.2.0")
        self.assertEqual(
            notes_020,
            "### Added\n"
            "- Tag-based GitHub Release and GitHub Pages deployment.\n\n"
            "### Fixed\n"
            "- Guarded capability probe report navigation against public IPv4 destinations.",
        )

        notes_010 = checker.check_consistency(changelog, pkg, tag="0.1.0")
        self.assertEqual(
            notes_010,
            "### Added\n"
            "- Cast Web Receiver (CAF v3) message handling and capability probe page.",
        )
        self.assertNotIn("[unreleased]:", notes_010 or "")
        self.assertNotIn("[0.1.0]:", notes_010 or "")

    def test_released_section_with_only_footer_links_fails_as_empty(self) -> None:
        changelog_text = (
            "# Changelog\n\n"
            "## [Unreleased]\n\n"
            "## [0.1.0] - 2026-12-18\n\n"
            "[0.1.0]: https://github.com/TinkerNorth/dish-chromecast/releases/tag/0.1.0\n"
        )
        changelog, pkg = self._write_fixture(changelog_text=changelog_text)
        with self.assertRaisesRegex(checker.ValidationError, "must not be empty"):
            checker.check_consistency(changelog, pkg)

    def test_stamped_package_json_matching_tag_passes(self) -> None:
        changelog, pkg = self._write_fixture(package_version="0.2.0")
        notes = checker.check_consistency(changelog, pkg, tag="0.2.0")
        self.assertIn("Tag-based GitHub Release", notes or "")

    def test_stamped_package_json_mismatching_tag_fails(self) -> None:
        changelog, pkg = self._write_fixture(package_version="0.1.9")
        with self.assertRaisesRegex(checker.ValidationError, "does not match tag"):
            checker.check_consistency(changelog, pkg, tag="0.2.0")

    def test_valid_prerelease_tag_and_alphanumeric_leading_zero_pass(self) -> None:
        changelog_text = (
            "# Changelog\n\n"
            "## [Unreleased]\n\n"
            "## [1.0.0-rc.1] - 2026-12-21\n\n"
            "- Release candidate 1.\n\n"
            "## [1.0.0-01a] - 2026-12-20\n\n"
            "- Alphanumeric prerelease identifier.\n"
        )
        changelog, pkg = self._write_fixture(changelog_text=changelog_text)
        self.assertEqual(
            checker.check_consistency(changelog, pkg, tag="1.0.0-rc.1"),
            "- Release candidate 1.",
        )
        self.assertEqual(
            checker.check_consistency(changelog, pkg, tag="1.0.0-01a"),
            "- Alphanumeric prerelease identifier.",
        )

    def test_leading_zero_prerelease_rejected_in_changelog_package_and_tag(
        self,
    ) -> None:
        bad_changelog = (
            "# Changelog\n\n"
            "## [Unreleased]\n\n"
            "## [1.0.0-rc.01] - 2026-12-21\n\n"
            "- Bad numeric prerelease.\n"
        )
        changelog, pkg = self._write_fixture(changelog_text=bad_changelog)
        with self.assertRaisesRegex(checker.ValidationError, "Invalid SemVer"):
            checker.check_consistency(changelog, pkg)

        changelog_ok, pkg_bad = self._write_fixture(package_version="1.0.0-01")
        with self.assertRaisesRegex(checker.ValidationError, "valid SemVer"):
            checker.check_consistency(changelog_ok, pkg_bad)

        changelog_ok2, pkg_ok = self._write_fixture()
        for bad_tag in ("1.0.0-01", "1.0.0-rc.01", "01.0.0", "v0.2.0", "0.2.0+build.1"):
            with (
                self.subTest(bad_tag=bad_tag),
                self.assertRaisesRegex(
                    checker.ValidationError, "Release tag must match"
                ),
            ):
                checker.check_consistency(changelog_ok2, pkg_ok, tag=bad_tag)

    def test_impossible_calendar_dates_fail(self) -> None:
        for bad_date in ("2026-02-30", "2026-13-01", "2026-02-29"):
            with self.subTest(bad_date=bad_date):
                changelog_text = (
                    "# Changelog\n\n"
                    "## [Unreleased]\n\n"
                    f"## [0.2.0] - {bad_date}\n\n"
                    "- Change.\n"
                )
                changelog, pkg = self._write_fixture(changelog_text=changelog_text)
                with self.assertRaisesRegex(
                    checker.ValidationError, "invalid calendar date"
                ):
                    checker.check_consistency(changelog, pkg)

    def test_non_object_invalid_and_missing_files_fail(self) -> None:
        tmp = Path(self.enterContext(tempfile.TemporaryDirectory()))
        changelog = tmp / "CHANGELOG.md"
        pkg = tmp / "package.json"

        with self.assertRaisesRegex(checker.ValidationError, "CHANGELOG.md not found"):
            checker.check_consistency(changelog, pkg)

        changelog.write_text(VALID_CHANGELOG, encoding="utf-8")
        with self.assertRaisesRegex(checker.ValidationError, "package.json not found"):
            checker.check_consistency(changelog, pkg)

        pkg.write_text("[]\n", encoding="utf-8")
        with self.assertRaisesRegex(
            checker.ValidationError, "must contain a JSON object"
        ):
            checker.check_consistency(changelog, pkg)

        pkg.write_text("{not-json", encoding="utf-8")
        with self.assertRaisesRegex(checker.ValidationError, "Invalid JSON"):
            checker.check_consistency(changelog, pkg)

    def test_missing_unreleased_heading_fails(self) -> None:
        changelog, pkg = self._write_fixture(
            changelog_text="# Changelog\n\n## [0.2.0] - 2026-12-20\n\n- Initial\n"
        )
        with self.assertRaisesRegex(checker.ValidationError, "Unreleased"):
            checker.check_consistency(changelog, pkg)

    def test_duplicate_version_heading_fails(self) -> None:
        dup = VALID_CHANGELOG + "\n## [0.2.0] - 2026-12-21\n\n- Duplicate\n"
        changelog, pkg = self._write_fixture(changelog_text=dup)
        with self.assertRaisesRegex(checker.ValidationError, "Duplicate"):
            checker.check_consistency(changelog, pkg)

    def test_missing_date_on_released_section_fails(self) -> None:
        changelog, pkg = self._write_fixture(
            changelog_text="# Changelog\n\n## [Unreleased]\n\n## [0.2.0]\n\n- Change\n"
        )
        with self.assertRaisesRegex(checker.ValidationError, "YYYY-MM-DD"):
            checker.check_consistency(changelog, pkg)

    def test_empty_released_section_fails(self) -> None:
        changelog, pkg = self._write_fixture(
            changelog_text="# Changelog\n\n## [Unreleased]\n\n## [0.2.0] - 2026-12-20\n"
        )
        with self.assertRaisesRegex(checker.ValidationError, "must not be empty"):
            checker.check_consistency(changelog, pkg)

    def test_tag_missing_from_changelog_fails(self) -> None:
        changelog, pkg = self._write_fixture()
        with self.assertRaisesRegex(checker.ValidationError, "missing"):
            checker.check_consistency(changelog, pkg, tag="9.9.9")

    def test_cli_print_notes_outputs_exact_notes_without_footer_links(self) -> None:
        changelog, pkg = self._write_fixture()
        exit_code, stdout, stderr = self._run_main(
            [
                "--changelog",
                str(changelog),
                "--package-json",
                str(pkg),
                "--tag",
                "0.1.0",
                "--print-notes",
            ]
        )
        self.assertEqual(exit_code, 0)
        self.assertEqual(stderr, "")
        self.assertEqual(
            stdout,
            "### Added\n"
            "- Cast Web Receiver (CAF v3) message handling and capability probe page.\n",
        )

    def test_cli_print_notes_requires_tag(self) -> None:
        changelog, pkg = self._write_fixture()
        exit_code, stdout, stderr = self._run_main(
            [
                "--changelog",
                str(changelog),
                "--package-json",
                str(pkg),
                "--print-notes",
            ]
        )
        self.assertEqual(exit_code, 2)
        self.assertEqual(stdout, "")
        self.assertIn("--print-notes requires --tag", stderr)

    def test_cli_validation_error_returns_exit_code_1(self) -> None:
        changelog, pkg = self._write_fixture()
        exit_code, stdout, stderr = self._run_main(
            [
                "--changelog",
                str(changelog),
                "--package-json",
                str(pkg),
                "--tag",
                "9.9.9",
            ]
        )
        self.assertEqual(exit_code, 1)
        self.assertEqual(stdout, "")
        self.assertIn("check_version_consistency:", stderr)
        self.assertIn("missing", stderr)

    def test_cli_resolves_tag_from_github_ref_type_and_github_ref(self) -> None:
        changelog, pkg = self._write_fixture()

        exit_code, stdout, stderr = self._run_main(
            ["--changelog", str(changelog), "--package-json", str(pkg)],
            env={
                "GITHUB_REF_TYPE": "tag",
                "GITHUB_REF_NAME": "0.2.0",
                "GITHUB_REF": "refs/tags/0.2.0",
            },
        )
        self.assertEqual(exit_code, 0)
        self.assertEqual(stderr, "")
        self.assertIn("tag 0.2.0 matches", stdout)

        exit_code_ref, stdout_ref, stderr_ref = self._run_main(
            ["--changelog", str(changelog), "--package-json", str(pkg)],
            env={"GITHUB_REF": "refs/tags/0.1.0"},
        )
        self.assertEqual(exit_code_ref, 0)
        self.assertEqual(stderr_ref, "")
        self.assertIn("tag 0.1.0 matches", stdout_ref)

        exit_code_branch, stdout_branch, stderr_branch = self._run_main(
            ["--changelog", str(changelog), "--package-json", str(pkg)],
            env={"GITHUB_REF": "refs/heads/main"},
        )
        self.assertEqual(exit_code_branch, 0)
        self.assertEqual(stderr_branch, "")
        self.assertIn("CHANGELOG.md and package.json are valid.", stdout_branch)


if __name__ == "__main__":
    unittest.main()
