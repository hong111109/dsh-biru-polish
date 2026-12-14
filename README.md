<img src="docs/icon.png" alt="笔润" width="80" height="80">

# 笔润 · 在 DeepSeek Harness 里改文章和小说

**免费脱水，无需登录笔润。** 把鼠标移到回复下方的「润」，在「脱水」一栏选「文章」或「小说」。笔润会请当前会话模型再处理一次，模型服务商可能收费。

未选文字时，当前会话模型读取该回复并识别正文，可能额外计费。手动选中原文可以跳过识别。普通润色和增强润色共用笔润网页版的服务。卡片会显示脱水字数、排队情况和服务返回的进度，收到成稿片段后逐步显示。

## 复制链接安装 · v1.0.7

在 DSH 的 **插件 → 添加插件** 中粘贴下面这一行，确认来源后点 **安装 → 立即启用**。已在 DSH 0.3.0-rc.2 验证。插件代码会在宿主中运行，请只安装可信来源的插件。

```text
https://github.com/hong111109/dsh-biru-polish/releases/download/v1.0.7/dsh-biru-polish-1.0.7.tgz
```

打开一条已完成的回复，试试 20 至 8,000 字的非敏感中文样稿。没看到「润」时，请重启 DSH 并刷新窗口。无法访问 GitHub 时，可用下方的本地安装方式安装已下载的包。

![回复下的润字入口及文章、小说六项操作](docs/gallery/01-start.png)

## 稿件发给谁，怎么收费？

| 操作 | 稿件去向 | 费用 |
|---|---|---|
| 脱水 | 当前会话的模型再处理一次 | 无需登录笔润，笔润不扣字，模型服务商可能收费 |
| 润色 | 笔润接收原稿 | 需要登录及可用额度，按服务结算扣字 |
| 增强润色 | 当前会话模型先脱水，笔润接收精简稿 | 模型费用与笔润扣字分别计算 |

## 文件稿与再次润色

回复中有本地 Markdown 或 TXT 稿件链接时，插件可以识别候选。确认文件后，会话模型读取文件定位正文。文件重试时请重新选稿，选稿按钮同时确认本次费用。原文件保持不变。余额不足时会另行提示风险。

## 查看成稿与用量

完成后可在「更多」里查看用量、复制可用的请求号或收起正文。

成稿会出现在对话里，支持复制和下载 TXT。交稿前请核对事实、人名、数字和对白。以下界面使用演示文本与示例账号数据。

![修鞋摊示例，原文和脱水成稿对照](docs/gallery/02-result.png)

![账号概览与额度明细](docs/gallery/04-account.png)

## 一组朱雀检测截图

下面是同一题材两版文字的历史截图，已裁去正文。截图未记录处理工具或模式，与上面的修鞋摊示例无关。百分比仅描述该次检测的文本特征，无法证明作者身份，也不保证其他稿件得到相同结果。

![第一版显示 AI 特征 100%，第二版显示人工特征 100%](docs/gallery/03-comparison.png)

## 本地安装、更新与卸载

1. 请使用 DSH 0.3.0-rc.2。清单还允许 0.3.0-rc.1 和 0.2.3-alpha.2，本版未在旧版复验。仅安装可信来源的插件，插件代码在宿主中运行。下载 [v1.0.7](https://github.com/hong111109/dsh-biru-polish/releases/tag/v1.0.7) 中的 `dsh-biru-polish-1.0.7.tgz` 与 `SHA256SUMS`，在下载目录执行以下命令。Windows 用户可用 `Get-FileHash .\dsh-biru-polish-1.0.7.tgz` 与清单逐位比对后再解压。校验失败请停止安装。

```sh
shasum -a 256 -c SHA256SUMS
mkdir biru-1.0.7 && tar -xzf dsh-biru-polish-1.0.7.tgz -C biru-1.0.7
```

2. 在 DSH 的「插件 → 添加插件」填写 `biru-1.0.7/package` 的绝对路径，确认目录内有插件清单，安装并启用。保持该目录位置不变。重启宿主，刷新所有窗口。需要登录时打开「设置 → 笔润」。
3. 更新前保留旧包，处理完待签收的成稿，退出笔润账号。在插件页找到笔润，选择卸载并确认，再从新目录安装。回退时重复上述步骤装回旧包。仅暂时停用可关闭插件开关。卸载后本地目录及宿主链接可能保留。

## 隐私与故障处理

打开账号页会访问笔润正式站点。选择保持登录会把会话保存在 DSH 凭据服务。切换账号、退出或卸载不会清除旧对话、成稿及下载文件。请自行管理这些副本，勿分享验证码或设备关联码。仅提交获授权的内容，遵守法律和服务条款。使用前请同时了解会话模型服务商的数据处理政策。

断线或取消无法撤回已提交的文本，原单也可能已扣字。先用原账号在成稿卡查询结算或查看用量，避免重发造成重复计费。账务、账户及安装问题可联系 [笔润客服](mailto:support@biruistudio.cn)。请提供宿主与插件版本、操作步骤及必要的请求号，请勿附上稿件、密钥、验证码或含个人信息的截图。

[详细使用说明](docs/DETAIL.md) · [用户协议](https://www.biruistudio.cn/terms/) · [隐私政策](https://www.biruistudio.cn/privacy/) · [购买须知](https://www.biruistudio.cn/purchase/)

## English quick start

In DSH 0.3.0-rc.2, paste the release URL above into Plugins → Add plugin, then install and enable. For manual installation, verify the release archive against `SHA256SUMS` before extracting it. In Plugins → Add plugin, enter the absolute path of the extracted `package` folder, install and enable it. Keep that folder in place. Open Biru under a completed reply and select an article or fiction action. De-water calls your current chat model once more and may incur provider charges. Polish sends the draft to Biru for credits. Deep polish uses both services. Only submit content you have permission to share.

Sign out before removing Biru in Plugins. Keep the old archive for rollback. Chats and downloads may remain. Check settlement before retrying an interrupted request. For help, email support@biruistudio.cn with versions and an optional request ID. Never send a draft, token or login code. See the [bilingual guide](docs/DETAIL.md).

## 版权与分发

图标采用 [梦源宋体 Dream Han Serif CN W23](https://github.com/Pal3love/dream-han-cjk) 的「润」字轮廓。字体采用 SIL Open Font License 1.1，插件不包含字体文件。

[版本下载](https://github.com/hong111109/dsh-biru-polish/releases/tag/v1.0.7) · 保留所有权利。本次公开提供插件供安装使用，未授予开源许可。

All rights reserved. This release is available for installation and use. No open-source license is granted.
