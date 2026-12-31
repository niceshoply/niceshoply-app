// API 层配置入口：复用 platform/config 的环境校验（避免页面直接读取环境变量）。

export {
  APP_ENVS,
  AppConfigError,
  createAppConfig,
  findSecretLikeKeys,
  readConfigFromEnv,
  validateAppConfig,
} from '../platform/config';
export type { AppConfig, AppConfigInput, AppEnv, ConfigValidationResult } from '../platform/config';
