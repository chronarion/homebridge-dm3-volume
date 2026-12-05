'use strict';

const { DM3VolumePlatform, PLATFORM_NAME } = require('./lib/platform');

module.exports = (api) => {
  api.registerPlatform(PLATFORM_NAME, DM3VolumePlatform);
};
