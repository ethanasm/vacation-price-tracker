#!/usr/bin/env bash
# Job-started hook for the self-hosted runner on the production host: fail any
# job that is not deploy.yml from main, before one of its steps runs.
#
# The repo is public and a pull request can name any runner label in its own
# copy of a workflow, so the label alone does not keep its code off this host.
# Install a root-owned copy and set ACTIONS_RUNNER_HOOK_JOB_STARTED to its path
# in the runner's .env. See docs/mobile-cicd.md.
set -euo pipefail

ALLOWED="ethanasm/vacation-price-tracker/.github/workflows/deploy.yml@refs/heads/main"

if [ "${GITHUB_WORKFLOW_REF:-}" != "$ALLOWED" ]; then
  echo "::error::this runner only runs $ALLOWED, not ${GITHUB_WORKFLOW_REF:-an unknown workflow}"
  exit 1
fi
