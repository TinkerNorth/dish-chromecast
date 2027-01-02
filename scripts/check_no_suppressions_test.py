"""Unit tests for scripts/check_no_suppressions.py."""

from __future__ import annotations

import contextlib
import io
import tempfile
import unittest
from pathlib import Path

import check_no_suppressions as checker


class CheckNoSuppressionsTest(unittest.TestCase):
    def _run_main(self, argv: list[str]) -> tuple[int, str, str]:
        stdout = io.StringIO()
        stderr = io.StringIO()
        with (
            contextlib.redirect_stdout(stdout),
            contextlib.redirect_stderr(stderr),
        ):
            exit_code = checker.main(argv)
        return exit_code, stdout.getvalue(), stderr.getvalue()

    def test_clean_files_and_false_positive_boundaries_pass(self) -> None:
        tmp = Path(self.enterContext(tempfile.TemporaryDirectory()))
        (tmp / "clean.ts").write_text(
            "export const answer: number = 42;\n"
            "// The receiver has any number of probes.\n"
            "// Stryker runs mutation tests on pure domain modules.\n"
            "// Node coverage runs via Vitest V8.\n"
            "const label = 'as anything';\n"
            "/* eslint no-console: 'error' */\n",
            encoding="utf-8",
        )
        (tmp / "clean.py").write_text(
            "noqa_var = 'safe'\n# pragma: strict\ndef answer() -> int:\n    return 42\n",
            encoding="utf-8",
        )
        (tmp / "clean.html").write_text(
            "<p>Use &lt;any&gt; or <any> in non-TS markup</p>\n",
            encoding="utf-8",
        )
        (tmp / "clean.sh").write_text(
            "#!/usr/bin/env bash\nset -euo pipefail\necho ok\n",
            encoding="utf-8",
        )
        (tmp / "ci.yml").write_text(
            "name: CI\non: [push]\njobs: {}\n# <any> is ignored in YAML\n",
            encoding="utf-8",
        )
        self.assertEqual(checker.scan_files((tmp,)), [])
        exit_code, stdout, stderr = self._run_main([str(tmp)])
        self.assertEqual(exit_code, 0)
        self.assertIn("zero lint or type suppressions found", stdout)
        self.assertEqual(stderr, "")

    def test_detects_js_ts_css_and_formatting_suppressions(self) -> None:
        tmp = Path(self.enterContext(tempfile.TemporaryDirectory()))
        bad_ts = tmp / "bad.ts"
        bad_ts.write_text(
            "// eslint-disable-next-line\n"
            "/* eslint no-console: 0 */\n"
            "/* eslint eqeqeq: 'off' */\n"
            '/* eslint prefer-const: ["off"] */\n'
            "// prettier-ignore\n"
            "// @ts-expect-error bad\n"
            "// @ts-ignore bad\n"
            "// @ts-nocheck\n"
            "const x = value as any;\n"
            "const y = <any>value;\n",
            encoding="utf-8",
        )
        bad_css = tmp / "bad.css"
        bad_css.write_text(
            "/* stylelint-disable */\nbody { color: red; }\n",
            encoding="utf-8",
        )
        violations = checker.scan_files((tmp,))
        self.assertEqual(
            violations,
            [
                f"{bad_css}:1: forbidden suppression 'stylelint-disable'",
                f"{bad_ts}:1: forbidden suppression 'eslint-disable'",
                f"{bad_ts}:2: forbidden suppression 'eslint inline off'",
                f"{bad_ts}:3: forbidden suppression 'eslint inline off'",
                f"{bad_ts}:4: forbidden suppression 'eslint inline off'",
                f"{bad_ts}:5: forbidden suppression 'prettier-ignore'",
                f"{bad_ts}:6: forbidden suppression '@ts-expect-error'",
                f"{bad_ts}:7: forbidden suppression '@ts-ignore'",
                f"{bad_ts}:8: forbidden suppression '@ts-nocheck'",
                f"{bad_ts}:9: forbidden suppression 'as any'",
                f"{bad_ts}:10: forbidden suppression '<any>'",
            ],
        )
        exit_code, stdout, stderr = self._run_main([str(tmp)])
        self.assertEqual(exit_code, 1)
        self.assertEqual(stdout, "")
        self.assertIn("found 11 forbidden suppression(s)", stderr)

    def test_detects_multiline_as_any_and_multiline_inline_eslint_off(self) -> None:
        tmp = Path(self.enterContext(tempfile.TemporaryDirectory()))
        bad_mts = tmp / "multiline.mts"
        bad_mts.write_text(
            "const a = 1;\n"
            "const b = value as\n"
            "  any;\n"
            "/* eslint\n"
            '  no-console: "off"\n'
            "*/\n"
            "const c = < any >value;\n",
            encoding="utf-8",
        )
        violations = checker.scan_files((tmp,))
        self.assertEqual(
            violations,
            [
                f"{bad_mts}:2: forbidden suppression 'as any'",
                f"{bad_mts}:4: forbidden suppression 'eslint inline off'",
                f"{bad_mts}:7: forbidden suppression '<any>'",
            ],
        )

    def test_detects_double_cast_through_unknown(self) -> None:
        tmp = Path(self.enterContext(tempfile.TemporaryDirectory()))
        bad_ts = tmp / "cast.ts"
        bad_ts.write_text(
            "const ok = value as unknown;\n"
            "const alsoOk = value as unknownShape as Shape;\n"
            "const bad = value as unknown as Shape;\n"
            "const multi = value as\n"
            "  unknown\n"
            "  as Shape;\n",
            encoding="utf-8",
        )
        bad_js = tmp / "cast.js"
        bad_js.write_text("// value as unknown as Shape\n", encoding="utf-8")
        violations = checker.scan_files((tmp,))
        self.assertEqual(
            violations,
            [
                f"{bad_js}:1: forbidden suppression 'as unknown as'",
                f"{bad_ts}:3: forbidden suppression 'as unknown as'",
                f"{bad_ts}:4: forbidden suppression 'as unknown as'",
            ],
        )
        exit_code, _, stderr = self._run_main([str(tmp)])
        self.assertEqual(exit_code, 1)
        self.assertIn("found 3 forbidden suppression(s)", stderr)

    def test_detects_coverage_and_gitleaks_suppressions(self) -> None:
        tmp = Path(self.enterContext(tempfile.TemporaryDirectory()))
        bad_cjs = tmp / "coverage.cjs"
        bad_cjs.write_text(
            "/* v8 ignore next */\n"
            "/* c8 ignore start */\n"
            "/* istanbul ignore else */\n"
            "/* node:coverage ignore next */\n"
            "/* node:coverage disable */\n"
            "// Stryker disable next-line ArithmeticOperator\n"
            "/* stryker disable all */\n"
            "const token = 'demo'; // gitleaks:allow\n",
            encoding="utf-8",
        )
        violations = checker.scan_files((tmp,))
        self.assertEqual(
            violations,
            [
                f"{bad_cjs}:1: forbidden suppression 'v8 ignore'",
                f"{bad_cjs}:2: forbidden suppression 'c8 ignore'",
                f"{bad_cjs}:3: forbidden suppression 'istanbul ignore'",
                f"{bad_cjs}:4: forbidden suppression 'node:coverage'",
                f"{bad_cjs}:5: forbidden suppression 'node:coverage'",
                f"{bad_cjs}:6: forbidden suppression 'Stryker disable'",
                f"{bad_cjs}:7: forbidden suppression 'Stryker disable'",
                f"{bad_cjs}:8: forbidden suppression 'gitleaks:allow'",
            ],
        )

    def test_detects_python_shell_and_workflow_suppressions(self) -> None:
        tmp = Path(self.enterContext(tempfile.TemporaryDirectory()))
        bad_py = tmp / "bad.py"
        bad_py.write_text(
            "import os  # noqa: F401\n"
            "import sys  # NOQA\n"
            "a: int = 'oops'  # type: ignore[assignment]\n"
            "b: int = 'oops'  # pyright: ignore[reportAssignmentType]\n"
            "# mypy: ignore-errors\n"
            "# mypy: disable-error-code=assignment\n"
            "if False:  # pragma: no cover\n"
            "    pass  # pragma: no branch\n"
            "x = 1  # PRAGMA: NOCOVER\n",
            encoding="utf-8",
        )
        bad_sh = tmp / "bad.sh"
        bad_sh.write_text(
            "#!/usr/bin/env bash\n# shellcheck disable=SC2086\necho $foo\n",
            encoding="utf-8",
        )
        workflow = tmp / "workflow.yml"
        workflow.write_text(
            "steps:\n  - run: |\n      # shellcheck disable=SC2034\n      unused=1\n",
            encoding="utf-8",
        )
        violations = checker.scan_files((tmp,))
        self.assertEqual(
            violations,
            [
                f"{bad_py}:1: forbidden suppression 'noqa'",
                f"{bad_py}:2: forbidden suppression 'noqa'",
                f"{bad_py}:3: forbidden suppression 'type: ignore'",
                f"{bad_py}:4: forbidden suppression 'pyright: ignore'",
                f"{bad_py}:5: forbidden suppression 'mypy: ignore-errors'",
                f"{bad_py}:6: forbidden suppression 'mypy: disable-error-code'",
                f"{bad_py}:7: forbidden suppression 'pragma: no cover/branch'",
                f"{bad_py}:8: forbidden suppression 'pragma: no cover/branch'",
                f"{bad_py}:9: forbidden suppression 'pragma: no cover/branch'",
                f"{bad_sh}:2: forbidden suppression 'shellcheck disable'",
                f"{workflow}:3: forbidden suppression 'shellcheck disable'",
            ],
        )
        exit_code, _, stderr = self._run_main([str(tmp)])
        self.assertEqual(exit_code, 1)
        self.assertIn("found 11 forbidden suppression(s)", stderr)

    def test_scans_additional_js_ts_extensions_and_skips_node_modules(self) -> None:
        tmp = Path(self.enterContext(tempfile.TemporaryDirectory()))
        cts_file = tmp / "mod.cts"
        cts_file.write_text("const v = <any>1;\n", encoding="utf-8")
        tsx_file = tmp / "view.tsx"
        tsx_file.write_text(
            "// @ts-ignore\nexport const x = <any>null;\n",
            encoding="utf-8",
        )
        jsx_file = tmp / "view.jsx"
        jsx_file.write_text(
            "// prettier-ignore\nexport const y = 1;\n", encoding="utf-8"
        )
        nm_file = tmp / "node_modules" / "pkg" / "index.ts"
        nm_file.parent.mkdir(parents=True)
        nm_file.write_text("// eslint-disable\nconst z = x as any;\n", encoding="utf-8")

        violations = checker.scan_files((tmp,))
        self.assertEqual(
            violations,
            [
                f"{cts_file}:1: forbidden suppression '<any>'",
                f"{jsx_file}:1: forbidden suppression 'prettier-ignore'",
                f"{tsx_file}:1: forbidden suppression '@ts-ignore'",
            ],
        )

    def test_default_targets_include_pre_commit_hook(self) -> None:
        self.assertIn(Path(".githooks/pre-commit"), checker.DEFAULT_TARGETS)
        tmp = Path(self.enterContext(tempfile.TemporaryDirectory()))
        hook = tmp / "pre-commit"
        hook.write_text(
            "#!/usr/bin/env sh\n# shellcheck disable=SC2086\n", encoding="utf-8"
        )
        violations = checker.scan_files((hook,))
        self.assertEqual(
            violations,
            [f"{hook}:2: forbidden suppression 'shellcheck disable'"],
        )

    def test_nonexistent_cli_target_returns_exit_code_2(self) -> None:
        tmp = Path(self.enterContext(tempfile.TemporaryDirectory()))
        missing = tmp / "does-not-exist.ts"
        exit_code, stdout, stderr = self._run_main([str(missing)])
        self.assertEqual(exit_code, 2)
        self.assertEqual(stdout, "")
        self.assertIn("target path does not exist", stderr)
        self.assertIn(str(missing), stderr)

    def test_unknown_cli_flag_exits_with_code_2(self) -> None:
        stderr = io.StringIO()
        with (
            contextlib.redirect_stderr(stderr),
            self.assertRaises(SystemExit) as ctx,
        ):
            checker.main(["--bogus"])
        self.assertEqual(ctx.exception.code, 2)
        self.assertIn("unrecognized arguments: --bogus", stderr.getvalue())

    def test_skips_checker_and_checker_test_files(self) -> None:
        scripts_dir = Path(__file__).resolve().parent
        collected = {path.resolve() for path in checker.iter_files((scripts_dir,))}
        self.assertNotIn(Path(checker.__file__).resolve(), collected)
        self.assertNotIn(Path(__file__).resolve(), collected)
        self.assertEqual(
            checker.iter_files((Path(checker.__file__).resolve(),)),
            [],
        )


if __name__ == "__main__":
    unittest.main()
