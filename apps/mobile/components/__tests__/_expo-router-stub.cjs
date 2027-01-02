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
  canGoBack: () => false,
  dismissAll() {},
  dismissTo(href) {
    pushed.push(`dismissTo ${href}`);
  },
};

/** The screen's options as last set, merged. */
const options = {};
const navigation = { setOptions: (next) => Object.assign(options, next) };

module.exports = {
  pushed,
  options,
  useNavigation: () => navigation,
  useIsFocused: () => true,
  useLocalSearchParams: () => module.exports.params,
  params: {},
  useRouter() {
    return router;
  },
};
