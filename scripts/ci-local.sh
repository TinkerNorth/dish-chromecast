#!/usr/bin/env sh
set -eu

cd "$(git rev-parse --show-toplevel)"

quick=0
allow_missing=0

for arg in "$@"; do
  case "$arg" in
    --quick)
      quick=1
      ;;
    --allow-missing)
      allow_missing=1
      ;;
    *)
      echo "Usage: sh scripts/ci-local.sh [--quick] [--allow-missing]" >&2
      exit 2
      ;;
  esac
done

step() {
  echo ""
  echo "==> $1"
}

step "GitHub Actions SHA-pin check"
sh scripts/check-action-pins.sh

step "Security allowlist expiry check"
python3 scripts/security-allowlist.py check

step "Zero lint and type suppressions check"
python3 scripts/check_no_suppressions.py

step "Version and CHANGELOG consistency check"
python3 scripts/check_version_consistency.py

step "Python helper script unit tests with >=95% branch coverage"
if python3 -m coverage --version >/dev/null 2>&1; then
  python3 -m coverage run --branch --include='scripts/*.py' --omit='scripts/*_test.py' -m unittest discover -s scripts -p '*_test.py'
  python3 -m coverage report -m --fail-under=95
elif [ "$allow_missing" -eq 1 ]; then
  echo "WARNING: coverage is not installed; running unittest without branch coverage (--allow-missing)."
  python3 -m unittest discover -s scripts -p '*_test.py'
else
  echo "ERROR: coverage is not installed. Run:" >&2
  echo "  python3 -m pip install --only-binary :all: --require-hashes -r scripts/requirements-lint.txt" >&2
  echo "or pass --allow-missing." >&2
  exit 1
fi

step "Shellcheck helper scripts and git hook"
if command -v shellcheck >/dev/null 2>&1; then
  shellcheck scripts/*.sh .githooks/pre-commit
elif [ "$allow_missing" -eq 1 ]; then
  echo "WARNING: shellcheck is not installed; skipping shell lint (--allow-missing)."
else
  echo "ERROR: shellcheck is not installed. Install it or pass --allow-missing." >&2
  exit 1
fi

step "Ruff and mypy --strict for Python helper scripts"
if python3 -m ruff --version >/dev/null 2>&1 && python3 -m mypy --version >/dev/null 2>&1; then
  python3 -m ruff check scripts/check_*.py scripts/security_allowlist_test.py
  python3 -m ruff format --check scripts/check_*.py scripts/security_allowlist_test.py
  MYPYPATH=scripts python3 -m mypy --strict --explicit-package-bases scripts/check_*.py scripts/security_allowlist_test.py
elif [ "$allow_missing" -eq 1 ]; then
  echo "WARNING: ruff or mypy is not installed; skipping Python lint (--allow-missing)."
else
  echo "ERROR: ruff or mypy is not installed. Run:" >&2
  echo "  python3 -m pip install --only-binary :all: --require-hashes -r scripts/requirements-lint.txt" >&2
  echo "or pass --allow-missing." >&2
  exit 1
fi

step "Prettier formatting check"
npm run format:check

step "ESLint (zero warnings)"
npm run lint:code

step "TypeScript strict typecheck"
npm run lint:ts

step "Stylelint CSS check"
npm run lint:css

step "Vitest unit tests with V8 coverage thresholds"
npm run test:coverage

step "Production Vite build"
npm run build

step "Bundle gzip budget and isolation check"
npm run check:bundle

step "Generated docs/TEST_MAP.md freshness check"
npm run check:test-map

if [ "$quick" -eq 1 ]; then
  echo ""
  echo "Quick local CI checks passed (skipped E2E and external security scanners)."
  exit 0
fi

step "Playwright real-Chromium E2E tests"
npm run test:e2e

step "OSV dependency vulnerability scan"
if command -v osv-scanner >/dev/null 2>&1; then
  bash scripts/osv-scan.sh -- .
elif [ "$allow_missing" -eq 1 ]; then
  echo "WARNING: osv-scanner is not installed; skipping OSV scan (--allow-missing)."
else
  echo "ERROR: osv-scanner is not installed. Install it or pass --allow-missing." >&2
  exit 1
fi

step "Gitleaks secret scan"
if command -v gitleaks >/dev/null 2>&1; then
  gitleaks git --config=.gitleaks.toml --redact --exit-code=1 .
  gitleaks git --pre-commit --staged --config=.gitleaks.toml --redact --exit-code=1
elif [ "$allow_missing" -eq 1 ]; then
  echo "WARNING: gitleaks is not installed; skipping secret scan (--allow-missing)."
else
  echo "ERROR: gitleaks is not installed. Install it or pass --allow-missing." >&2
  exit 1
fi

echo ""
echo "All local CI checks passed."
