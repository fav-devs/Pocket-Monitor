// Hand-off to AI Cut (docs/clip-metadata.md §6): what the iOS app needs to reach AI Cut's inbox.
//
// - Info.plist `LSApplicationQueriesSchemes` += `sondr` (canOpenURL("sondr://")), and
//   `PocketHandoffAppGroup` = the App Group the native module looks for.
// - The App Group entitlement, only when this build can be signed with it: the group must be
//   registered to the Apple team that signs both Pocket Monitor and AI Cut. It is added when the
//   plugin's `entitlement` option is true, or when `ios.appleTeamId` is set and `entitlement` is not
//   false, or when POCKET_SONDR_APP_GROUP=1 at prebuild. Without it the app builds and signs as
//   before and the hand-off falls back to the share sheet (Settings → Media says so).
//   The entitlement goes on the app target only (withEntitlementsPlist), not on the widget.
//
// Android needs nothing here: `<queries><package android:name="video.sondr.app"/></queries>` is in
// modules/pocket-native's manifest and the files go through expo-sharing's FileProvider.
const { withEntitlementsPlist, withInfoPlist } = require('expo/config-plugins');

const DEFAULT_APP_GROUP = 'group.video.sondr.shared';
const GROUPS_KEY = 'com.apple.security.application-groups';

function wantsEntitlement(config, options) {
  if (process.env.POCKET_SONDR_APP_GROUP === '1') return true;
  if (options.entitlement === true) return true;
  if (options.entitlement === false) return false;
  return Boolean(config.ios && config.ios.appleTeamId);
}

module.exports = function withSondrHandoff(config, options = {}) {
  const appGroup = (options.appGroup || DEFAULT_APP_GROUP).trim();
  config = withInfoPlist(config, (cfg) => {
    const schemes = new Set(cfg.modResults.LSApplicationQueriesSchemes || []);
    schemes.add('sondr');
    cfg.modResults.LSApplicationQueriesSchemes = [...schemes];
    cfg.modResults.PocketHandoffAppGroup = appGroup;
    return cfg;
  });
  if (wantsEntitlement(config, options)) {
    config = withEntitlementsPlist(config, (cfg) => {
      const groups = new Set(cfg.modResults[GROUPS_KEY] || []);
      groups.add(appGroup);
      cfg.modResults[GROUPS_KEY] = [...groups];
      return cfg;
    });
  }
  return config;
};
