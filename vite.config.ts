import { defineConfig } from 'vite';

// 首载减负(C路): 游戏不用 Matter/Impact/Spine 物理与插件, 别名到官方
// phaser-arcade-physics 构建(比全量小 ~110KB), 其余 API 全量一致。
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
  },
  esbuild: {
    drop: ['console', 'debugger'],
  },
});
