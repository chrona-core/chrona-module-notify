# notify 源码与检查

本仓库维护应用源码及应用私有测试。Chrona 主仓提供通用 kernel、宿主、CLI、SDK（含 `applicationCall`、`readItems`、`ModelError` 等公共辅助函数）与合同。设置工具由 Web 的声明式表单展示。应用间组合测试放在拥有者的 `integration/`，使用同级 `chrona-module-*` checkout；通用 kernel/宿主测试依赖使用同级 `Chrona/` checkout。这些路径用于开发组合，不是自动安装或运行应用的入口。

Notify 的 `admin: true` 用于内核审批。渠道用 `module-callback.mount` 为 Notify 挂载自己的投递工具，可另挂载只读状态工具，然后用 `notify.channel` 登记对应回调 ID。Notify 验证挂载归属和投递合同，按用户设置提交投递队列或读取状态。回调仅对指定接收应用开放，渠道版本切换后新版本须重新注册。

```sh
chrona package prepare . --cache ../build-cache
chrona package build . ../release/notify --cache ../build-cache
bun test ./continuity.bun.test.ts
```
