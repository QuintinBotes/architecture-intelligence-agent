#!/bin/sh
# Local pilot only: runs once, as the bootstrap superuser, when the database volume is empty.
# Creates the owning (migration) role and the application login role; passwords come from the
# environment, never from this file. Tables and grants are created later by `archintel migrate`.
set -eu
psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d postgres \
  -v owner_pw="$ARCHINTEL_OWNER_PASSWORD" -v app_pw="$ARCHINTEL_APP_PASSWORD" <<'SQL'
-- CREATEROLE only so `migrate` may run its idempotent CREATE ROLE archintel_app; not a superuser.
CREATE ROLE archintel_owner LOGIN CREATEROLE PASSWORD :'owner_pw';
CREATE DATABASE archintel OWNER archintel_owner;
-- Created as the owner: since PostgreSQL 16 only a role holding ADMIN on archintel_app may grant it,
-- and `migrate` (as the owner) grants it to archintel_purge.
SET ROLE archintel_owner;
CREATE ROLE archintel_app NOLOGIN;
RESET ROLE;
-- Query and worker steps log in as this role: no ownership, no BYPASSRLS, no DELETE.
CREATE ROLE archintel_svc LOGIN PASSWORD :'app_pw' IN ROLE archintel_app;
SQL
