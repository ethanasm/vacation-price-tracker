/**
 * expo-router stub for component tests: `useRouter()` returns one shared
 * router whose `push` calls are recorded on `pushed` (reset it per test).
 */
const pushed = [];
const router = {
  push(href) {
    pushed.push(href);
  },
  replace() {},
  back() {},
};

module.exports = {
  pushed,
  useRouter() {
    return router;
  },
};
