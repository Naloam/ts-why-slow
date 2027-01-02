# ts-why-slow

从 tsc --generateTrace 输出中定位最慢的 TypeScript 类型。

English docs: [README.md](README.md)

## 为什么需要它

TypeScript 大项目性能瓶颈常常来自复杂类型系统，但原始 trace 不易读。
ts-why-slow 会把原始 JSON 转成可执行结论：
- 最慢类型 Top 列表
- 对应位置线索（文件/行号，若可解析；支持 UTF-8 和带 BOM 的 UTF-8/UTF-16 源码）
- 可直接落地的优化建议
- 通过 types.json 做 type id 到可读类型名映射

## 安装

```bash
npm i -D ts-why-slow
```

## 用法

```bash
# 1) 先生成 trace
tsc --generateTrace ./trace-output

# 2) 再分析
npx ts-why-slow ./trace-output

# 3) 常用参数
npx ts-why-slow ./trace-output --top 20 --min-ms 5
npx ts-why-slow ./trace-output --format json > slow-types.json
npx ts-why-slow ./trace-output --format md --output ./slow-types-report.md
```

## 输出说明

默认表格会展示：
- Duration: 该类型累计耗时
- Share: 在总耗时中的占比
- Hits: 出现次数（用于判断是否是高频慢点）
- Heat: 直观热度条

使用项目引用时，可运行 `tsc -b --generateTrace ./trace-output`。CLI 会先用各编号 trace 对应的类型映射解析，再汇总耗时。

## CLI 参数

- --top <n>: 展示前 n 项（默认 10）
- --min-ms <n>: 过滤累计耗时低于阈值（毫秒）的类型（默认 1）
- --format <table|json|md>: 输出模式（默认 table）
- --output <file>: 将报告写入文件，不会覆盖 trace 输入文件或用于推断行号而读取的源码文件；禁止在 trace 目录创建编译器保留文件名，也不会写入悬空输出符号链接
- --no-color: 关闭彩色输出

## 推荐排查流程

1. 先看 Share 高且 Hits 高的类型。
2. 优先处理 DeepPartial、递归泛型、超大 union/intersection。
3. 重构后重新生成 trace，对比 json 输出变化。

## 开发与发布

```bash
npm run lint
npm test
npm run build
npm run prepublishOnly
```

使用仓库自身的 TypeScript 配置生成真实编译器 trace，不输出编译产物：

```bash
npm run trace-example
node dist/cli.js ./trace-output --format json
```

## 限制

- 不同 TypeScript 版本的 trace 字段可能有差异。
- 即使结合 types.json，仍有部分事件无法给出直接类型名。匿名标签（`<anonymous type>`、`{}`）按可用的文件、行、字符位置分别汇总；未知位置的事件单独汇总。具名类型仍跨位置汇总，并展示单次耗时最大的事件位置。累计耗时和占比基于过滤后的记录，嵌套事件可能重叠，不等同于实际编译用时。
- 建议为启发式规则，应结合真实回归数据验证。
