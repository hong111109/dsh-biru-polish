# 笔润使用说明

笔润用来润色改写已有文章和小说，不代写初稿。插件处理所选回复中的文稿。直接在回复下选「润 → 文章脱水」或「小说脱水」，无需注册、绑手机或购买订阅。默认每次 20 至 8,000 字，模型服务商可能计费。

## 选择正文

直接在朱砂红「润」印章中选择操作。未选文字时，当前会话模型会读取这一条回复，识别一篇连续正文。普通润色只让模型返回行号，由插件截取原文。脱水和增强润色在同一次模型调用中识别并精简。模型可能误判，也可能单独计费。

只想处理一部分时，先在原回复中选中至少 20 字再打开印章。普通润色直接提交选区，脱水和增强润色只精简选区。选区无法唯一匹配时请重选。模型未找到正文或返回无效范围时，插件停止处理，不向笔润送稿。付费操作沿用网页版润色服务，成稿逐步显示。断线后先查用量再重试。

## 文件成稿

回复中有 Markdown 本地文件链接时，插件最多列出 12 个候选，支持任意名称的 UTF-8 文本（md、markdown、txt，最多 512 KiB）。会话模型优先寻找回复中的正文，再根据交付说明和文件名推荐稿件。无法判断时请手选。模型若明确判断没有稿件或给出错误编号，操作会停止。插件不扫描目录。工作区外仅支持显式绝对路径，请核对完整路径。确认限 5 分钟。

确认后，当前会话模型会读取选中文件的全文，可能另行计费。普通润色由程序按模型给出的行号截取原文。增强润色和免费脱水在同一次文件内容调用中识别并精简正文。仅付费操作将截取的正文或精简稿送交笔润。文件选稿与正文识别合计通常调用两次会话模型。原文件保持不变。模型可能误判，含敏感材料的文件请勿提交。脱水字数上限按识别前输入计算。

## 安装与停用

插件默认连接笔润正式站点。打开账号页即会查询登录方式。安装后请保留解压目录，移走目录可能导致下次启动加载失败。

脱水和增强润色仅使用当前会话指定的服务商和模型完成精简。无法确认二者时停止，稿件不会改投全局默认模型。

插件清单允许 DeepSeek Harness 0.2.3-alpha.2、0.3.x（含 0.3.0-rc.1 起的候选版）。在「插件」中选择「添加插件」，填写已解压且含有插件清单的目录，核对来源，再安装并启用。若已装同名包，先退出笔润账号，保留原包，卸载后再安装。需要恢复时用同样步骤装回原包。

在「设置 → 笔润」登录，无需创建聊天会话。润色和增强润色需要登录并有可用额度。看到「注册」时，按提示验证邮箱与手机并设置密码。仅显示邮箱验证码时，新邮箱首次验证即注册，登录后按提示补绑手机。使用旧版服务时，已登录网页版可从账号菜单选「登录其他设备」，在插件中输入 5 分钟内有效的 8 位一次性码。

启用「受信任设备」后，每个账号最多有 3 个设备组，每组最多有 5 个在线入口。同一台电脑上的浏览器和插件可共用一个名额。在已登录的插件中打开「账号安全 → 受信任设备」，点「生成关联码」并确认。在另一入口的登录页选「关联已有设备」，手动输入 8 位码。也可以从已登录的网页版生成码，再到插件输入。关联码能直接登录账号，5 分钟内有效，只能使用一次。它无法证明两个入口在同一台电脑上，切勿分享。

名额已满时，第四台设备登录需要你主动选择要替换的设备并确认。确认后，所选设备上的所有浏览器和插件都会退出，未签收的成稿可能无法确认。你也可以返回登录页，用关联码共用已有名额。

「查看套餐」打开网页版价格页。登录后在「购买与开通」查看订阅。选择保持登录会在 DSH 凭据服务中保存会话。共用设备上请退出登录后再停用或卸载。停用后入口消失，既有对话记录仍可能保留成稿。

升级后请重启宿主并刷新所有窗口。若另一窗口换了账号，首次点击付费操作可能只打开账号页。核对当前账号后，再从原回复选择操作。窗口显示未更新时，请重新打开账号页。取消或换号无法撤回已发出的文本。退出或换号不会清除 DSH 的旧对话和成稿。

已登录后，若手工付费命令或旧版页面缺少本次登录的账号标记，插件会先停下，不发送稿件。请优先刷新页面后用「润」。手工操作可在核对账号后，于五分钟内在原会话执行提示中的确认命令一次。换号、修改原稿或重启后请重新发起。不要转发确认命令。

## 选择处理方式

在已完成的模型回复下找到「润」，悬停、聚焦或轻触展开。选择文章或小说，再根据需要选择操作。触屏先轻触查看说明，再次轻触执行。按 Esc 收起。

| 操作 | 稿件交给谁处理 | 可能产生的费用 |
|---|---|---|
| 脱水 | 当前会话模型额外处理一次 | 模型服务商可能计费，笔润不扣字 |
| 润色 | 自动识别后截取原文，或直接使用选区 | 自动识别可能产生模型费用，笔润按服务结算扣字 |
| 增强润色 | 当前会话模型先精简，再将精简稿交给笔润服务 | 模型用量和笔润实扣分别计算 |

完整成稿卡的「更多」中可查看用量、复制可用的请求号或收起正文。再次润色可能重新计费，文件稿在选稿时一并确认。余额不足时会另行提示模型费用风险。

「下载」会请求浏览器下载 UTF-8 纯文本，内容与「复制」一致。请查看下载记录，未下载时可直接复制。文件由你自行保管，退出账号不会删除。

请只处理你有权提供给相应服务的文本。核对成稿中的人名、数字与对白后再使用。账号页面提供用户协议与隐私政策。

若看到「确认收到并扣 N 字」，请先核对完整成稿与字数，再点击确认。5 分钟内未确认，预占字数将释放。增强润色的会话模型费用另计。若确认后没有收到应答，请在原卡重试确认或查询结算。重启后只能查账。旧服务仍按原规则结算。

## 断线后怎么查账

1. 先用提交时的账号打开原结果卡。若有「查询结算」，点击它核对原单，无需重发稿件。也可以点「查看用量」。
2. 「待核实」表示扣字情况尚未确认。若有「复制请求号」，可将请求号交给客服核查。请勿发送原稿、验证码或确认命令。
3. 查账无法恢复未收到的成稿。即使断线或取消，原单也可能已扣字。重新提交可能再次计费。

# Biru user guide

Biru revises existing drafts. Choose De-water to condense a reply without a Biru account, phone or subscription. The default range is 20 to 8,000 characters. Your model provider may charge for the call.

Opening the account panel contacts the production site by default.

The manifest allows DeepSeek Harness 0.2.3-alpha.2, 0.3.x (including 0.3.0 candidates from rc.1). In Plugins, choose Add plugin, enter the extracted package directory, check the source, then install and enable the plugin. Keep the extracted directory in place. Keep the previous package if you plan to roll back. To switch builds, sign out of Biru, uninstall the current package and install the desired one.

Open Settings → Biru to sign in without starting a chat. If registration is available, verify your email and phone and set a password. With email codes only, verifying a new email creates an account. Link your phone if prompted. On older services, choose Sign in on another device on Biru web and enter the eight-digit code in the plugin within five minutes.

When Trusted devices is enabled, each account can have up to 3 device groups, with up to 5 active browsers or plugins per group. To share a slot on the same computer, open Account security → Trusted devices in the signed-in plugin, choose Generate link code and confirm. On the other sign-in screen, choose Link existing device and enter the eight-digit code manually. You can also generate a code on Biru web and enter it in the plugin. The code signs you in once within five minutes. It cannot prove that both are on the same computer. Never share it.

When all slots are full, signing in on a fourth device requires you to select a device to replace and confirm. This signs out every browser and plugin in that group. You may lose the ability to confirm pending drafts. You can also return to sign-in and use a link code to share an existing slot.

View plans opens web pricing. Signed-in users can check Plans and top-ups. Staying signed in stores a session in DSH credentials. Sign out before disabling or removing the plugin on a shared device. Disabling removes the controls. Existing conversations may retain finished drafts.

After an upgrade, restart DSH and refresh every window. After an account switch, a paid action may open the account panel or stop. Reopen the panel, check the account and credits, then start again from the original reply. Cancelling or switching cannot recall submitted text. Earlier chats and drafts remain after sign-out or a switch.

A manual paid command or an older page may lack the current account marker. Biru stops before sending the draft. Refresh and use the menu, or check the account and run the displayed confirmation command once in the same chat within five minutes. Start over after changing accounts, editing the reply or restarting. Never share this command.

Open Biru under a completed reply and choose an article or fiction action. On touchscreens, tap once for a description and again to run. Press Esc to close.

De-water and Deep polish stop if the current chat’s provider or model cannot be identified. Polish and Deep polish require sign-in and available credits.

- De-water sends the reply to the current model once more. The model provider may charge for this request. Biru deducts no characters.
- Polish sends the exact selection to Biru. Without a selection the current chat model reads the reply and returns line numbers. The plugin extracts the original lines. Detection may cost extra. If no draft is found, no text goes to Biru.
- Deep polish sends the reply to the current model, then sends its condensed draft to Biru. Both costs can apply.

On a completed card, Download requests a UTF-8 text file with the same contents as Copy. Check your downloads. If the file is missing, copy the draft. Keep downloaded files safe. Signing out won’t delete them.

Only submit text you may share with the respective services. Check names, numbers and dialogue before using a draft. Terms and privacy information are available on the account page.

If you see “Confirm receipt and charge N chars”, check the full draft and amount before confirming. Unconfirmed reservations are released after five minutes. Your chat model may charge separately for Deep polish. If the response is lost, retry confirmation on the same card or check settlement. After a restart, only lookup is available. Older services retain their existing billing rules.

## After a connection loss

1. Sign in with the original account. On the original card, choose Check settlement if available. This checks the order without sending the draft again. You can also use View usage.
2. A pending charge is still unknown. If Copy request ID appears, use it to contact support. Keep drafts, verification codes and confirmation commands private.
3. Checking the order cannot recover a missing draft. A cancelled or interrupted request may have incurred a charge. Submitting again may incur another charge.
