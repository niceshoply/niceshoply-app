// Metro 打包配置：优先使用 @react-native/metro-config（RN 官方模板）；
// 若原生工具链未安装则回退到 metro-config 的默认配置，保证配置结构可被静态读取。
let mergeConfig;
let defaultConfig;

try {
  // eslint-disable-next-line import/no-unresolved
  const rnMetroConfig = require('@react-native/metro-config');
  mergeConfig = rnMetroConfig.mergeConfig;
  defaultConfig = rnMetroConfig.getDefaultConfig(__dirname);
} catch {
  const metroConfig = require('metro-config');
  mergeConfig = metroConfig.mergeConfig;
  defaultConfig = metroConfig.getDefaultConfig();
}

const appConfig = {
  resolver: {
    sourceExts: ['js', 'jsx', 'json', 'ts', 'tsx'],
  },
};

module.exports = mergeConfig(defaultConfig, appConfig);
