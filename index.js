/**
 * NiceShoply App 入口（React Native）。
 * 仅负责向 AppRegistry 注册根组件，业务装配在 src/app/App.tsx。
 *
 * @format
 */
import { AppRegistry } from 'react-native';
import App from './src/app/App';
import { name as appName } from './app.json';

AppRegistry.registerComponent(appName, () => App);
