import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// 单测统一运行在 Node 环境：业务/状态层不依赖 React Native 原生运行时，
// 平台能力一律通过 src/platform 的适配接口注入内存实现。
export default defineConfig({
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    globals: false,
    restoreMocks: true,
  },
});
