// Vite `?raw` 导入的类型声明（F42）
// 本项目 tsconfig 没有引入 vite/client 类型，直接用 `import text from "./x.txt?raw"`
// 会报 TS2307。这里为文本类资源补一条最小声明，避免在业务代码里用 @ts-ignore。
// 只声明 "*.txt?raw"，与 vite/client 的 "*?raw" 不冲突；以后接上 vite/client 可以删掉本文件。

declare module "*.txt?raw" {
  const content: string;
  export default content;
}
