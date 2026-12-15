// 模块构建 esbuild 对 css import 外置产物（build/module-build.ts emit asset→manifests css 注入）；
// tsc 侧仅声明 side-effect import 合法（TS2882）。
declare module "*.css";
