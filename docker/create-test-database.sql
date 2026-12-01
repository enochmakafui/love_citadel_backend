-- Runs once, on first start of the container. The test suite wipes data freely,
-- so it gets its own database instead of sharing love_citadel_dev.
CREATE DATABASE love_citadel_test;
