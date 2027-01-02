"""Unit tests for scripts/security-allowlist.py."""

from __future__ import annotations

import contextlib
import datetime
import importlib.util
import io
import sys
import tempfile
import tomllib
import unittest
import unittest.mock
from pathlib import Path
from types import ModuleType

SCRIPT_PATH = Path(__file__).resolve().with_name("security-allowlist.py")


def _load_allowlist_module() -> ModuleType:
    """Load scripts/security-allowlist.py as an importable Python module."""
    spec = importlib.util.spec_from_file_location("security_allowlist", SCRIPT_PATH)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


allowlist = _load_allowlist_module()


class SecurityAllowlistTest(unittest.TestCase):
    def _run_main(self, argv: list[str]) -> tuple[int, str, str]:
        stdout = io.StringIO()
        stderr = io.StringIO()
        orig_check = allowlist.check

        def _capture_check(path: str, out: io.TextIOBase | None = None) -> int:
            result = orig_check(path, stdout if out is None else out)
            assert isinstance(result, int)
            return result

        with (
            unittest.mock.patch.object(sys, "argv", ["security-allowlist.py", *argv]),
            unittest.mock.patch.object(allowlist, "check", side_effect=_capture_check),
            contextlib.redirect_stdout(stdout),
            contextlib.redirect_stderr(stderr),
        ):
            code = allowlist.main()
        assert isinstance(code, int)
        return code, stdout.getvalue(), stderr.getvalue()

    def _valid_yaml(self, expires: str) -> str:
        return (
            "exceptions:\n"
            "  - cve: GHSA-1111-2222-3333\n"
            '    reason: "Unreached codepath; upstream fix queued"\n'
            '    owner: "@maintainer"\n'
            f"    expires: {expires}\n"
        )

    def test_missing_and_empty_allowlists_pass(self) -> None:
        tmp = Path(self.enterContext(tempfile.TemporaryDirectory()))
        missing = tmp / "missing.yaml"
        code, stdout, stderr = self._run_main(["check", str(missing)])
        self.assertEqual(code, 0)
        self.assertIn("0 exception(s), all current.", stdout)
        self.assertEqual(stderr, "")

        empty = tmp / "empty.yaml"
        empty.write_text("", encoding="utf-8")
        code, stdout, _ = self._run_main(["check", str(empty)])
        self.assertEqual(code, 0)
        self.assertIn("0 exception(s), all current.", stdout)

        null_list = tmp / "null-list.yaml"
        null_list.write_text("exceptions:\n", encoding="utf-8")
        code, stdout, _ = self._run_main(["check", str(null_list)])
        self.assertEqual(code, 0)
        self.assertIn("0 exception(s), all current.", stdout)

    def test_malformed_top_level_and_exceptions_shapes_fail(self) -> None:
        tmp = Path(self.enterContext(tempfile.TemporaryDirectory()))
        not_mapping = tmp / "list.yaml"
        not_mapping.write_text("- item\n", encoding="utf-8")
        code, stdout, _ = self._run_main(["check", str(not_mapping)])
        self.assertEqual(code, 1)
        self.assertIn("top level must be a mapping", stdout)

        not_list = tmp / "bad-exc.yaml"
        not_list.write_text("exceptions: { a: 1 }\n", encoding="utf-8")
        code, stdout, _ = self._run_main(["check", str(not_list)])
        self.assertEqual(code, 1)
        self.assertIn("must be a list", stdout)

        bad_entry = tmp / "bad-entry.yaml"
        bad_entry.write_text("exceptions:\n  - not-a-dict\n", encoding="utf-8")
        code, stdout, _ = self._run_main(["check", str(bad_entry)])
        self.assertEqual(code, 1)
        self.assertIn("entry #0 is not a mapping", stdout)

    def test_expiry_parsing_and_boundary_validation(self) -> None:
        today = datetime.date.today()
        self.assertEqual(allowlist.expiry_of({"expires": today}), today)
        self.assertEqual(
            allowlist.expiry_of({"expires": today.isoformat()}),
            today,
        )
        self.assertIsNone(allowlist.expiry_of({"expires": "2026-02-30"}))
        self.assertIsNone(allowlist.expiry_of({"expires": 20260101}))

        tmp = Path(self.enterContext(tempfile.TemporaryDirectory()))
        exact_today = tmp / "today.yaml"
        exact_today.write_text(
            self._valid_yaml(f'"{today.isoformat()}"'), encoding="utf-8"
        )
        code, stdout, _ = self._run_main(["check", str(exact_today)])
        self.assertEqual(code, 0)
        self.assertIn("1 exception(s), all current.", stdout)

        at_max = tmp / "max.yaml"
        max_date = (today + datetime.timedelta(days=90)).isoformat()
        at_max.write_text(self._valid_yaml(max_date), encoding="utf-8")
        code, stdout, _ = self._run_main(["check", str(at_max)])
        self.assertEqual(code, 0)
        self.assertIn("1 exception(s), all current.", stdout)

    def test_missing_fields_expired_invalid_and_far_future_dates_fail(self) -> None:
        today = datetime.date.today()
        yesterday = (today - datetime.timedelta(days=1)).isoformat()
        too_far = (today + datetime.timedelta(days=91)).isoformat()
        tmp = Path(self.enterContext(tempfile.TemporaryDirectory()))
        bad = tmp / "bad.yaml"
        bad.write_text(
            "exceptions:\n"
            "  - reason: missing cve and others\n"
            "  - cve: CVE-2026-0001\n"
            "    reason: bad date\n"
            '    owner: "@a"\n'
            '    expires: "not-a-date"\n'
            "  - cve: CVE-2026-0002\n"
            "    reason: past date\n"
            '    owner: "@a"\n'
            f"    expires: {yesterday}\n"
            "  - cve: CVE-2026-0003\n"
            "    reason: too far out\n"
            '    owner: "@a"\n'
            f"    expires: {too_far}\n",
            encoding="utf-8",
        )
        code, stdout, _ = self._run_main(["check", str(bad)])
        self.assertEqual(code, 1)
        self.assertIn("entry #0: missing required field 'cve'", stdout)
        self.assertIn("entry #0: missing required field 'owner'", stdout)
        self.assertIn("entry #0: missing required field 'expires'", stdout)
        self.assertIn("CVE-2026-0001: expires must be a YYYY-MM-DD date", stdout)
        self.assertIn(f"CVE-2026-0002: expired on {yesterday}", stdout)
        self.assertIn(
            f"CVE-2026-0003: expires {too_far} is more than 90 days out",
            stdout,
        )

    def test_osv_config_renders_valid_toml_and_merges_clean_base(self) -> None:
        today = datetime.date.today()
        future = (today + datetime.timedelta(days=30)).isoformat()
        tmp = Path(self.enterContext(tempfile.TemporaryDirectory()))
        al = tmp / "allowlist.yaml"
        al.write_text(self._valid_yaml(future), encoding="utf-8")

        base = tmp / "base.toml"
        base.write_text(
            '[[PackageOverrides]]\nname = "demo"\necosystem = "npm"\n',
            encoding="utf-8",
        )

        code, stdout, stderr = self._run_main(
            ["osv-config", "--base", str(base), str(al)]
        )
        self.assertEqual(code, 0)
        self.assertIn("1 exception(s), all current.", stderr)
        parsed = tomllib.loads(stdout)
        self.assertEqual(len(parsed["PackageOverrides"]), 1)
        self.assertEqual(len(parsed["IgnoredVulns"]), 1)
        vuln = parsed["IgnoredVulns"][0]
        self.assertEqual(vuln["id"], "GHSA-1111-2222-3333")
        self.assertEqual(vuln["effectiveUntil"], today + datetime.timedelta(days=30))
        self.assertEqual(vuln["reason"], "Unreached codepath; upstream fix queued")

        code_empty, stdout_empty, _ = self._run_main(
            ["osv-config", str(tmp / "none.yaml")]
        )
        self.assertEqual(code_empty, 0)
        self.assertEqual(stdout_empty, "")

    def test_osv_config_rejects_invalid_allowlist_and_hidden_vulns_in_base(
        self,
    ) -> None:
        today = datetime.date.today()
        expired = (today - datetime.timedelta(days=2)).isoformat()
        tmp = Path(self.enterContext(tempfile.TemporaryDirectory()))
        bad_al = tmp / "expired.yaml"
        bad_al.write_text(self._valid_yaml(expired), encoding="utf-8")

        code, stdout, stderr = self._run_main(["osv-config", str(bad_al)])
        self.assertEqual(code, 1)
        self.assertEqual(stdout, "")
        self.assertIn("expired on", stderr)

        empty_al = tmp / "empty.yaml"
        empty_al.write_text("exceptions: []\n", encoding="utf-8")

        for name, toml_text, expected in (
            (
                "ignored_vulns.toml",
                '[[IgnoredVulns]]\nid = "CVE-1"\n',
                "[[IgnoredVulns]] belongs in",
            ),
            (
                "override_ignore.toml",
                '[[PackageOverrides]]\nname = "x"\nignore = true\n',
                "may not hide vulnerabilities",
            ),
            (
                "override_vuln_ignore.toml",
                '[[PackageOverrides]]\nname = "x"\n[PackageOverrides.vulnerability]\nignore = true\n',
                "may not hide vulnerabilities",
            ),
            (
                "override_ignore_until.toml",
                '[[PackageOverrides]]\nname = "x"\nignoreUntil = 2027-01-01\n',
                "may not hide vulnerabilities",
            ),
        ):
            with self.subTest(case=name):
                base = tmp / name
                base.write_text(toml_text, encoding="utf-8")
                code, stdout, stderr = self._run_main(
                    ["osv-config", "--base", str(base), str(empty_al)]
                )
                self.assertEqual(code, 1)
                self.assertEqual(stdout, "")
                self.assertIn(expected, stderr)

    def test_toml_string_escapes_special_characters(self) -> None:
        encoded = allowlist.toml_string('quote " and slash \\ and newline\n')
        parsed = tomllib.loads(f"v = {encoded}\n")
        self.assertEqual(parsed["v"], 'quote " and slash \\ and newline\n')


if __name__ == "__main__":
    unittest.main()
