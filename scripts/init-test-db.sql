-- Creates an isolated test database for integration tests on fresh Postgres volumes
SELECT 'CREATE DATABASE reachinbox_test'
WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'reachinbox_test')\gexec
