import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import { createTripFormStore, type TextStorage } from '@/lib/trip-form-store';
import { createWayBackStore } from '@/lib/way-back';

/** The browser build has no secure storage. */
const browser: TextStorage = {
  read: async (key) => globalThis.localStorage.getItem(key),
  write: async (key, value) => globalThis.localStorage.setItem(key, value),
  remove: async (key) => globalThis.localStorage.removeItem(key),
};
const phone: TextStorage = {
  read: (key) => SecureStore.getItemAsync(key),
  write: (key, value) => SecureStore.setItemAsync(key, value),
  remove: (key) => SecureStore.deleteItemAsync(key),
};

export const textStorage = Platform.OS === 'web' ? browser : phone;
export const formStore = createTripFormStore(textStorage);
export const wayBackStore = createWayBackStore(textStorage);
