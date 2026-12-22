#!/usr/bin/env bash
# Starts a throwaway Postgres 16 in Docker for the test suite.
set -euo pipefail
docker run -d --rm --name audit-test-db -e POSTGRES_HOST_AUTH_METHOD=trust -e POSTGRES_DB=audit_test -p 54329:5432 postgres:16 >/dev/null
echo "Test database on postgresql://postgres@localhost:54329/audit_test"
