import { defineConfig } from 'vite';

// 首载减负(C路): 游戏不用 Matter/Impact/Spine 物理与插件, 别名到官方
// phaser-arcade-physics 构建(比全量小 ~110KB), 其余 API 全量一致。
// Phaser+场景拆独立 scene chunk, 主包只剩 HUD/sim/i18n 先出目标条;
// scene 首帧后动态 import 下载执行, 不预加载(实测 prefetch/modulepreload
// 都会重复下载或先编译场景包堵住主包)。
export default defineConfig({
  base: './',
  resolve: {
    alias: [
      { find: /^phaser$/, replacement: 'phaser/dist/phaser-arcade-physics.min.js' },
    ],
  },
  build: {
    target: 'es2020',
    chunkSizeWarningLimit: 2048,
    modulePreload: false,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/phaser') || id.includes('/src/scenes/CafeScene')) {
            return 'scene';
          }
          // 其余源码钉在 app: 不钉的话 Rollup 会把 i18n/economy 等共享模块
          // 拉进 scene, 主包静态依赖 scene, 目标条照样等 Phaser(实测)。
          // audio/telemetry/sharecard 是动态 import 的懒加载块, 不钉。
          if (id.includes('/src/')
            && !/ui\/(audio|telemetry|sharecard)\.ts/.test(id)) {
            return 'app';
          }
          return undefined;
        },
      },
    },
  },
  esbuild: {
    drop: ['console', 'debugger'],
  },
});
