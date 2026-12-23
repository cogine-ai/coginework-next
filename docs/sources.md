# License and third-party sources

The project’s own code, documentation and examples use the [Apache License 2.0](../LICENSE). See [NOTICE](../NOTICE) for attribution. Third-party code, language data and fonts retain their original licenses. [Additional license texts](../THIRD_PARTY_NOTICES.txt) include Pi, @nodable/entities, AWS SDK for JavaScript v3 and Tesseract data. The source archive does not include installed npm packages.

After building, run `npm run sources` in a clean checkout. Review `artifacts/sources/dependencies.json` for locked versions, package locations, integrity values, declared licenses and available texts. A `check` flag calls for reviewing the upstream text. `web-notices.txt` covers the web build. If you distribute a desktop app or container, verify the components actually shipped for each platform.

## 代码与依赖来源

CogineWork Next 的自有代码、随附文档和示例按 [Apache License 2.0](../LICENSE) 授权。项目归属见 [NOTICE](../NOTICE)，第三方组件、数据和字体保留原许可。贡献方式见[贡献指南](../CONTRIBUTING.zh-CN.md#贡献与许可)。

### 项目与第三方来源

- 团队开发的 Next 和原 CogineWork 由团队按自有项目管理，原项目权限依据由团队确认。设计对照、参考实现、实际引入的第三方文件分开记录。
- [架构对照](architecture.md#三份对照代码影响了哪些决定)中的 T3 Code、OpenCode，以及 OpenWork、Rakazo、Happy 等仅作参考。团队说明没有引入这些参考项目的代码。若以后带入实现、图标、模板或文档，应单独记录具体文件与许可。
- 真正的运行和开发依赖见 [package.json](../package.json) 与 [锁文件](../package-lock.json)。其中包括 Pi Durable、pi-ai、MCP 与 ACP SDK、React、电子表格和文档处理、OCR 数据及平台组件。工具和字体也可能进入浏览器构建，不能仅查看直接运行依赖。

[补充许可文本](../THIRD_PARTY_NOTICES.txt) 收录 Pi、@nodable/entities、AWS SDK for JavaScript v3 和 Tesseract 语言数据的上游文本及文件标识。Pi 使用 MIT 许可。OCR 数据的上游许可与分发这些数据的 npm 包声明分开核对。源码归档不带已安装的 npm 依赖。

### 复核一次实际构建

在干净的源码目录完成安装和构建后，执行 `npm run sources`。默认写入 `artifacts/sources`，也可用 `npm run sources -- <新目录>` 指定一个不存在的目录。脚本只读本地文件。

| 文件 | 用途 |
| --- | --- |
| `LICENSE`、`NOTICE` 和 `THIRD_PARTY_NOTICES.txt` | 与当前代码一起分发的授权与声明原文 |
| `dependencies.json` 与 `dependencies.tsv` | 逐项核对锁定位置、版本、下载地址、完整性、声明许可、当前平台安装情况和文本索引 |
| `texts/` | 按内容摘要去重的许可、归属和声明。少数项目取自包内说明 |
| `web-notices.txt` | 此次浏览器构建实际产生的声明 |

`check` 标记安装包内未找到完整文本的条目。先比对补充许可和同一上游项目的声明，仍缺少文本的条目需另行核对上游原件。只在其他平台安装的可选组件要在对应环境补查。OCR 语言数据、字体、预编译二进制和构建工具应分别确认。发布前按真正会交付的内容和目标平台再检查。源码、可下载程序、容器和托管服务可能包含不同的第三方内容。

工作台「设置」提供项目许可、声明和本次 Web 构建的第三方文本下载。构建浏览器扩展时随压缩包附上 `LICENSE` 和 `NOTICE`。桌面应用目录与容器另外包含补充许可文本。分发改动过的版本前，请核对 [Apache-2.0 第 4 条](https://www.apache.org/licenses/LICENSE-2.0)及各组件的条款。
