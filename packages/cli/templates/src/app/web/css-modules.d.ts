// 模块构建 esbuild 对 css import 外置产物（build/module-build.ts emit asset→manifests css 注入）；
// tsc 侧仅声明 side-effect import 合法（TS2882）。
//
// 前端面专属：必须落在 src/app/web/（web 面）——本文件是模块（带 declare module），
// 两侧工程谁也不会因为自带它而多算一个源文件；放 src/ 根则同时被 api/web 两工程
// include，会被 tsconfig 覆盖不变量判为「重复检查」。
declare module "*.css";
