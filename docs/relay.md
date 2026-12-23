
# Connect 的个人转发入口

**先看是否需要。** 同一可信网络里可用[临时直连](connect.md)，已有 HTTPS 网关可直接用[固定入口](connect.md#用固定地址启动)。工作主机无法接收入站连接，但能主动访问自己的 Linux 服务器时，可以选择本文的单站点转发。软件包不带转发二进制，不依赖 Cogine 的账号服务。这个功能和配对使用同一个工作主机。

```text
手机浏览器 ── 站点 HTTPS ──► 自有服务器 443 ─► frps 8443
                                                │
                                 由工作主机向 7443 建立的连接
                                                │
工作主机的 Connect 127.0.0.1:4748 ◄──────────── frpc
工作主机的本机管理入口 127.0.0.1:4747    仅本机使用
```

手机验证的站点 HTTPS 在工作主机终止，转发机负责 TCP 转发。转发机可观察连接来源、时间和字节量，可影响连通性。域名、证书签发与设备系统仍在信任范围内。转发机没有工作数据库和设备配对决定权。工作主机关机时不能远程读历史。关闭转发不会叫停主机上的任务。

## 准备一个站点

1. 给单台工作主机准备域名及匹配的站点证书链和私钥。域名解析到你的转发机，示例用 `work.example.com`。设备应信任站点证书。请独立安排签发、续期、替换和主机重启。转发身份凭据与站点证书分开。
2. 准备 [frp v0.72.1](https://github.com/fatedier/frp/releases/tag/v0.72.1) 的对应系统和架构发布包，按发布信息校验。转发机使用 Linux 的 `frps`，工作主机使用 `frpc`。准备配置的机器需要项目构建产物和能运行 `req`、`x509` 的 OpenSSL。安装目录和工作文件均由各自管理员保管。
3. 在项目根目录执行下面的命令。只创建新的私有目录，不打开端口、下载二进制或更改工作空间。命令输出仅含两个目录和站点地址。每套部署独立生成。请在源码库、共享资料目录和同步盘之外保存。Windows 上另检查文件系统访问权限。

```sh
node dist/host/main.js prepare-relay https://work.example.com "$HOME/cw-personal"
```

会生成 `host/` 与 `relay/`。两者有独立的身份私钥，另有相同的发布凭据，分别用于 [frp 的双向 TLS](https://gofrp.org/en/docs/features/common/network/network-tls/)与[凭据文件](https://gofrp.org/en/docs/features/common/authentication/)。准备过程删除临时签发私钥。两端身份有效期 365 天，到期前或凭据泄露时生成新目录，停止两端服务，成对更换并重启。转发身份改变不会撤销已配对设备，需单独管理设备授权。

## 转发机

仅将 `relay/` 经可信方式送到自己的服务器，站点私钥和 `host/` 留在工作主机。将与转发机架构匹配的 `frps` 放入 `relay/image/frps`。镜像构建只读取 `image/`，配置和发布身份从只读目录挂载。以下在转发机的 `relay/` 中执行。先核对域名、端口占用和访问范围，最后的 `up` 会实际发布站点和发布者端口。

```sh
export CW_RELAY_UID="$(id -u)" CW_RELAY_GID="$(id -g)"
docker compose -p cw-personal config --quiet
docker compose -p cw-personal up --detach --build
docker compose -p cw-personal ps
```

默认站点 443 映射到容器 8443，发布者端口 7443 映射到容器 7443。只能转发一个固定端口，未开启管理面板。自定义站点端口写入 HTTPS 地址。生成时 `--relay-port` 指定发布者外部端口，`--connect-port` 指定工作主机的回环端口。避免工作主机本机管理端口及其他应用占用的端口。

## 工作主机

启动工作主机前先退出同一数据目录原来的主机。将证书路径改为真实路径。`--relay` 也可由 `CW_CONNECT_RELAY` 指定。这个模式从配置读取唯一地址和端口，强制绑定回环地址，要求站点证书与地址匹配。普通的 `--connect-url` 和 `--listen` 不要一起设置。

```sh
node dist/host/main.js serve --relay "$HOME/cw-personal/host" \
  --cert /path/to/fullchain.pem --key /path/to/site.key
```

确认工作主机已启动。另开终端在 `host/` 目录启动发布进程，保持该进程运行。下例假设已将 `frpc` 放入 PATH。配置路径相对于当前目录。

```sh
cd "$HOME/cw-personal/host"
frpc verify -c frpc.toml
frpc -c frpc.toml
```

回到项目根目录，执行 `node dist/host/main.js check-connect`，或在主机「设置 → 连接设备」点「检查入口」。主机通过已配置地址发一次探测，5 秒内要收到响应且自身的设备端要见到本次标记。不会发送配对凭证或跟随跳转。连接到了另一台正常主机也会失败。若内部网络不能访问自己的外部域名，或网关过滤自定义请求头，请再用另一网络的手机检查。探测不代表手机网络一定可用。

入口可达后，照[设备配对](connect.md)生成邀请码，在主机核对数字并批准。暂时停用可在主机点「暂停远程」。要下线地址，先停发布进程，在转发机用相同环境执行 `docker compose -p cw-personal down`。恢复普通模式时不带 `--relay` 或对应环境变量启动工作主机。更换域名或浏览器时，原站点的设备凭证不会自动转到新站点。

## 本地重演

可以只做本地验证。下面使用 Docker、OpenSSL、匹配 Docker 架构的 Linux frp 二进制和 POSIX 环境。在项目根目录运行。

```sh
npm run build
docker build -t coginework-next:local .
npm run test:relay -- coginework-next:local /path/to/frp_0.72.1_linux_arm64
```

[隔离网络测试](../scripts/test-relay.mjs)临时生成配置和站点证书，检查 Compose，实际构建转发镜像并用两个仅内部可达的 Docker 网络运行主机、发布者、转发机和[设备端](../scripts/relay-device.mjs)。不映射任何主机端口。检查无法直连、HTTPS、配对批准、上传、事件流、重启转发机、按原命令编号核对、下载表格、暂停和撤销。结果在 `$CW_EVIDENCE/relay/result.json`。测试不涉及真实 DNS、公网、防火墙、实体手机、运营商网络或生产证书续期。
