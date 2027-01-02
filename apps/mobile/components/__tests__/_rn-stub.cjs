/**
 * Minimal `react-native` shim used by component tests. Each "host"
 * primitive renders a tiny React.createElement so react-test-renderer
 * can build a tree we can introspect by `findAll`.
 *
 * Don't add behaviour here — keep stubs dumb and predictable so tests
 * stay focused on the component under test.
 */

const React = require('react');

function host(type) {
  return function StubComponent(props) {
    return React.createElement(type, props, props.children);
  };
}

const View = host('rn-view');
const Text = host('rn-text');
const ScrollView = host('rn-scrollview');
const TextInput = host('rn-textinput');
const Pressable = host('rn-pressable');
const ActivityIndicator = host('rn-activityindicator');
const KeyboardAvoidingView = host('rn-keyboardavoidingview');
const FlatList = host('rn-flatlist');
const SectionList = host('rn-sectionlist');
const Image = host('rn-image');
const Modal = host('rn-modal');
const Switch = host('rn-switch');

const StyleSheet = {
  create(styles) {
    return styles;
  },
  hairlineWidth: 1,
  absoluteFill: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 },
  flatten(s) {
    if (!s) return undefined;
    if (Array.isArray(s)) return Object.assign({}, ...s.filter(Boolean));
    return s;
  },
};

const Platform = {
  OS: 'ios',
  select(spec) {
    return spec.ios ?? spec.default;
  },
};

const Appearance = {
  getColorScheme: () => 'dark',
  addChangeListener: () => ({ remove() {} }),
};

const Dimensions = {
  get: () => ({ width: 375, height: 812, scale: 2, fontScale: 1 }),
  addEventListener: () => ({ remove() {} }),
};

function useWindowDimensions() {
  return { width: 375, height: 812, scale: 2, fontScale: 1 };
}

// Light by default so component tests render the light token set; a test can
// reassign `require('react-native').useColorScheme` to exercise dark.
function useColorScheme() {
  return 'light';
}

const UIManager = {
  hasViewManagerConfig: () => null,
};

// Screen-reader announcements land here so a test can assert on them.
const AccessibilityInfo = {
  announcements: [],
  isReduceMotionEnabled: () => Promise.resolve(true),
  sendAccessibilityEvent() {},
  announceForAccessibility(message) {
    AccessibilityInfo.announcements.push(message);
  },
};

const Keyboard = {
  addListener: () => ({ remove() {} }),
  dismiss() {},
  isVisible: () => false,
  metrics: () => undefined,
};

// Alerts land here so a test can assert on them.
const Alert = {
  shown: [],
  alert(...args) {
    Alert.shown.push(args);
  },
};

const settings = new Map();
const Settings = {
  get: (key) => settings.get(key),
  set: (values) => Object.entries(values).forEach(([key, value]) => settings.set(key, value)),
};

// Tests call `listeners` to bring the app back to the foreground.
const AppState = {
  listeners: new Set(),
  addEventListener(_event, listener) {
    AppState.listeners.add(listener);
    return { remove: () => AppState.listeners.delete(listener) };
  },
};

// Each started animation lands in `started` and jumps straight to its end.
class AnimatedValue {
  constructor(value) {
    this.value = value;
  }
  setValue(value) {
    this.value = value;
  }
  interpolate({ outputRange }) {
    return outputRange[outputRange.length - 1];
  }
}
const Animated = {
  started: [],
  Value: AnimatedValue,
  View: host('rn-animated-view'),
  ScrollView,
  timing(value, config) {
    return {
      start() {
        Animated.started.push({ from: value.value, ...config });
        value.setValue(config.toValue);
      },
    };
  },
};
const Easing = { cubic: (t) => t ** 3, out: (f) => (t) => 1 - f(1 - t) };

module.exports = {
  Alert,
  Animated,
  AppState,
  Settings,
  Easing,
  View,
  Text,
  ScrollView,
  TextInput,
  Pressable,
  ActivityIndicator,
  KeyboardAvoidingView,
  FlatList,
  SectionList,
  Image,
  Modal,
  Switch,
  StyleSheet,
  Platform,
  Appearance,
  Dimensions,
  UIManager,
  Keyboard,
  AccessibilityInfo,
  useWindowDimensions,
  useColorScheme,
};
