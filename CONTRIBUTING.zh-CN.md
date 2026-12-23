# 参与开发

欢迎用中文或英文提交问题、文档改进、公开样例和代码。初次参与可以先试[两次交接](docs/methods.md)，记录哪一步和预期不同。涉及个人数据或可能影响安全的问题请[私下报告](SECURITY.md)。

[English](CONTRIBUTING.md) · [项目首页](README.zh-CN.md) · [贡献与许可](#贡献与许可)

## 从一件工作开始

1. [从源码启动](README.zh-CN.md#从源码开始)，先用临时主机完成 `npm run test:source`。不需要模型或云账号。
2. 复制 [dispatch](examples/dispatch) 到新目录，换成自己构造的样本和可人工复算的答案。给出容易误判的反例，例如相似状态、零值或列顺序变更。无需先写插件。
3. 在新的工作空间导入、试跑、换材料。[分享方法](docs/methods.md)前确认只带入公开材料。指出哪里仍需人工判断，别用示例答案代替新输入的计算。
4. 改动主机或界面时，记录请求、结果文件、读回内容，以及重启或更换设备后发生什么。用最小数据复现，不提交真实工作资料、凭据、用户目录或服务日志。

## 找到该改的位置

- [协议](src/protocol/)定义客户端和主机共用的动作与视图。[主机](src/host/)持有工作状态和文件。[运行时](src/host/runtime/)连接 Pi 与工具。模型回复不能替代真实的文件或服务回执。
- [工作台](web/)同时供桌面和手机使用。跨端变化请同时考虑窄屏、重新载入和断开后继续。使用 [Web 回归](e2e/)验证。
- [架构](docs/architecture.md)与[来源说明](docs/sources.md)介绍既有选择。新增第三方代码、素材或依赖请列明来源、版本和条件。

## 提交改动

- 从当前默认分支新建分支，每个请求集中解决一个问题。大范围协议或数据迁移改动，建议先发 Issue 讨论兼容性和恢复路径。
- 写清原问题、预期变化、复现步骤和验证情况。修复缺陷时，尽量提供修复前会失败的用例。界面调整可以附上只包含虚构材料的前后截图。
- 讨论围绕证据和设计取舍。尊重不同语言和经验的参与者。不要公开他人信息或进行人身攻击。维护者可隐藏含隐私或骚扰的内容。
- 界面改动请同时提供简体中文和英文。在 [web/i18n](web/i18n/) 对应的词表里添加文案，渲染时调用该模块的 `tr`，把文件名等动态内容作为参数传入。请保留协议标识、用户原文和模型输出。[语言测试](e2e/language.spec.ts)包含编辑过程中切换语言的用例。

## 验证

```sh
npm ci --ignore-scripts
npm run check
npm run test:source
npm run test:lifecycle
npm run sources
```

`npm run check` 依次检查类型、主机测试和构建。`npm run sources` 将本次安装的声明写入新目录，重复执行时换一个输出位置。界面变更还要按[验收说明](.agents/skills/verify-coginework/SKILL.md)准备浏览器，再跑 `npm run test:web`。有模型参与时分别说明真实模型和模拟响应覆盖了哪些步骤。未验证的设备、服务和结果请明写。

## 贡献与许可

请只提交你有权贡献的内容，列出带入的第三方材料及其许可。根据 [Apache License 2.0 第 5 条](LICENSE)，除非你明确另有说明，为纳入本项目而有意提交的贡献按同一许可提供。与项目许可方另行签署的协议仍按其约定执行。

Only submit work you have the right to contribute. Identify third-party material and its license. Under section 5 of the [Apache License 2.0](LICENSE), contributions intentionally submitted for inclusion are licensed on those terms unless explicitly stated otherwise. Separate agreements with the licensor remain in effect.
