# Client 桌面版发布

- **试打包**　在 [Desktop packages](https://github.com/sleepingzhao/mcp-client/actions/workflows/desktop-packages.yml) 选择 Run workflow 和目标分支。手动运行只生成保留 7 天的 Artifacts，上传后自动复核文件和 SHA-256，不写 Releases。
- **正式发布**　更新 pyproject.toml 的 project.version，运行 `python -m unittest discover -s tests`。推送对应 vX.Y.Z 标签后，Windows x64 和 macOS ARM64 两个平台全部通过解压、界面和 CLI 测试才会发布 2 个 ZIP 和 2 个 SHA-256 文件。已存在的附件不会被覆盖。
- **联合发布**　先发布 Client，再发布同版本 Generator。Full 版会读取 Client 同名标签。请按[完整发版步骤和重试说明](https://github.com/sleepingzhao/mcp-server-generator/blob/main/RELEASING.md)操作。

本仓库工作流固定了共享工作流和工具的 Generator 提交，仅升级打包工具时同步更新 uses 和 tools_sha。Client 产品源码始终来自本仓库触发本次运行的提交。
