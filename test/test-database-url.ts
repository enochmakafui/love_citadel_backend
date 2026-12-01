// The local docker-compose test database. CI points TEST_DATABASE_URL at its
// own Postgres service instead.
const LOCAL_TEST_DATABASE_URL =
  'postgresql://love_citadel:love_citadel_local_only@localhost:54330/love_citadel_test';

export const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL ?? LOCAL_TEST_DATABASE_URL;
