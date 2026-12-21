// Expo SDK 52 detects the npm workspace (monorepo) on its own
const { getDefaultConfig } = require('expo/metro-config');

module.exports = getDefaultConfig(__dirname);
