# Agent 执行状态、轨迹与本机测量

## 怎样判断当前步骤

运行记录与项目工具共用一行式标题。[状态表](../desktop/src/shared/components/presentation.js) 负责 Lucide 图标、状态文字和单个播报区的提示。展开记录只展示公开事件，读者自行决定是否收起。

消息区按源文件复用上游实现，保留原生 `details / summary` 和已有的按帧更新。没有为每条消息挂载 React。以下链接固定到本次移植的版本，MIT 许可随[样式](../desktop/src/product-polish.css)分发。

- [shadcn/ui AI Elements Tool](https://github.com/shadcn-ui/ui/blob/b37b8de86abf8da35698ac8a0249118959330ed6/apps/v4/examples/base/tool-demo.tsx#L60-L107) 与 [Trace](https://github.com/shadcn-ui/ui/blob/b37b8de86abf8da35698ac8a0249118959330ed6/apps/v4/registry/bases/base/ui/trace.tsx#L24-L107) 的图标、标题、说明和状态由 [agentSummary](../desktop/src/shared/components/message.js) 生成。原生 `summary` 同时承担触发器和 `TraceLine` 的职责。未收到结果与明确失败使用不同的提示。
- [assistant-ui tw-shimmer](https://github.com/assistant-ui/assistant-ui/blob/47cc85f61369b2c92b40826115550cd0ad29d1ac/packages/tw-shimmer/src/index.css#L141-L210) 的文字遮罩、渐变和位移只在等待时播放一遍。正文接管后停止，减少动态效果或强制颜色下保留静态文字。
- [assistant-ui ToolFallback](https://github.com/assistant-ui/assistant-ui/blob/47cc85f61369b2c92b40826115550cd0ad29d1ac/packages/ui/src/components/react/assistant-ui/elements/tool-fallback.aui.tsx#L112-L118) 的计时格式用中文显示。模型生成期间折叠时跳过隐藏计时更新，展开前同步。运行结束后保留十分之一秒精度。
- 连续调用参考 [AI Elements Queue](https://ui.shadcn.com/docs/ai-elements/base/queue) 和 [assistant-ui ToolGroup](https://www.assistant-ui.com/elements/tool-group)。收到第二次相邻调用时，已有工具行进入同一份有序列表。当前步骤标记为 `aria-current="step"`，只展示真实收到的事件。说明文字会分开前后两组工具。
- [assistant-ui RunActivity](https://github.com/assistant-ui/assistant-ui/blob/051af3400680fbbdf0aa84365359320d0f903ac3/packages/ui/src/components/react/assistant-ui/elements/run-activity.tsx#L13-L115) 的运行摘要、有序步骤和独立答复区适配到现有的原生折叠控件。只有消息以一组相邻调用开头、之后有非空答复且全部结果可核验时，完成的工具行才移入运行记录。展开后复用原来的报告入口。用户已展开、聚焦或选中工具内容时，记录保持展开。

单次调用、穿插说明的调用、失败、停止、导入记录、摘要缺失或截断、检查范围未确认或不完整、检查含阻断规则和条目报错均保留在原位置。旧版会话正在阅读的工具也应保持可见。相应的[阅读连续性测试](../tests/conversation-continuity.test.mjs)覆盖翻页期间完成、恢复旧会话和主动收起。Windows 原生验收另检查折叠时最终答复可读，展开可访问两份结果。

| 收到的信号 | 用户看到的状态 |
| --- | --- |
| 等待正文或仅收到空白 | 等待模型回复。工具返回后显示等待模型继续回复 |
| 开始接收参数 | 工具准备中。参数片段不会触发重绘或逐片播报 |
| 收到有效参数 | 请求本机执行，等待本机返回结果 |
| 工具返回有效摘要 | 显示成功、摘要条目数和核验入口。导入记录保留未核验提示 |
| 明确的参数或工具错误 | 该工具失败，首次展开错误说明。末尾工具与整轮报错完全相同时只在工具内展示原因，允许重试时按钮始终在折叠区外 |
| 停止或断流时工具仍未返回 | 卡片显示未收到结果。整轮可标为已停止或失败，已返回的其他结果仍保留 |
| 收到非空白正文 | 切到静态铅笔。继续输出时复用图标，终态移除撰写提示 |

## 离线检查

```sh
node --test tests/agent-stream.test.mjs tests/agent-stream-diagnostics.test.mjs tests/conversation-continuity.test.mjs
```

[版本化轨迹](../tests/fixtures/agent-trajectories-v1.json) 固定先生成清单、再查询规则。OpenAI、Anthropic、Google 各跑默认保密、第二步失败、第二步中止和授权分享四个场景。检查工具顺序和参数、每次发给模型的摘要、已返回的结果、正文和终态。模型响应和本机执行器使用受控夹具，SDK、服务端事件流和桌面解析器走正式代码。此测试验证协议行为，线上模型是否选对工具需另行评测。可参考 [Agent Evals 的轨迹比较](https://docs.langchain.com/oss/python/langchain/test/evals)。

## 可选的本机测量

两个观测点各自计时。应用没有增加请求、落盘、标准输出日志或上报。测量结果只包含数值、空值和有限状态，不含输入、正文、参数、报告、路径、原始错误或标识符。

### 桌面

在开发窗口的控制台中执行第一行，再发起一轮模型对话。结束后执行第二行查看最近一轮的 [User Timing](https://developer.mozilla.org/en-US/docs/Web/API/Performance/measure) 记录。最后两行关闭后续采样并清理记录。

```js
performance.mark('weapp-shipmate.agent.observe')
performance.getEntriesByName('weapp-shipmate.agent.render', 'measure').at(-1)?.detail
performance.clearMarks('weapp-shipmate.agent.observe')
performance.clearMeasures('weapp-shipmate.agent.render')
```

- `chunks` 计入正文增量。`batches` 只计已挂载消息的增量更新，包括工具或终态到来时的同步补刷。整页重挂不计批次。
- `firstTextMs` 从本轮开始算到非空白正文首次写入已挂载的 DOM，含翻回最新页。未挂载过正文时为 `null`。屏幕实际呈现时间需要单独测量。
- `maxQueueMs` 表示一批文字从首个增量到开始更新的最大等待时间。`renderMs` 和 `maxRenderMs` 分别表示这些更新的总耗时和最长耗时，单位毫秒。
- `workspaceWrites` 取本轮开始到结束时已确认的工作区版本差，包含同期其他编辑，可能早于末次异步保存。临时会话返回 `null`。分析实际写入次数需同时检查持久化调用。

### 项目工具服务

在同一 Node 进程中用 [diagnostics_channel](https://nodejs.org/api/diagnostics_channel.html) 订阅 `weapp-shipmate.agent.run`。可运行上面的诊断测试查看订阅和解除订阅的[完整示例](../tests/agent-stream-diagnostics.test.mjs)。仅在已通过参数检查的请求开始时检查订阅状态，调试结束要解除订阅。

每轮记录终态、受限错误类别、上游请求数、工具调用数、各次本机执行耗时、首个非空白正文事件时间和总耗时。时间单位均为毫秒，中断中的工具只计至中断。服务与桌面没有共用追踪 ID，两端的首字时间起点不同，不能直接相减推算网络时间。
