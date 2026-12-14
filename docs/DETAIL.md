# 笔润使用说明

笔润用来润色改写已有文章和小说，不代写初稿。插件处理所选回复中的文稿。直接在回复下选「润 → 文章脱水」或「小说脱水」，无需注册、绑手机或购买订阅。默认每次 20 至 8,000 字，模型服务商可能计费。

## 选择正文

先选中回复中的一段文字，再移到「润」。浮板显示「已选」和字数。未选文字时，笔润会按标题、分隔线和附注识别正文。「整条回复」表示将处理这条回复的全部文本。点「调整范围」可查看原文并重新拖选，按「用这段」后再选操作。

多篇稿件、重复选文或格式不明确时，请先选出一段连续正文。正文与显示的字数以浮板为准，最终扣字以实际结算为准。会话模型 tokens 包含输入和输出。增强润色先核对额度，再调用会话模型脱水。普通润色和增强润色都使用网页版的润色服务。卡片显示当前阶段和服务返回的进度，收到成稿片段后逐步显示。失败后请先查原单，避免重复消耗。

## 安装与停用

插件默认连接笔润正式站点。打开账号页即会查询登录方式。安装后请保留解压目录，移走目录可能导致下次启动加载失败。

脱水和增强润色仅使用当前会话指定的服务商和模型完成精简。无法确认二者时停止，稿件不会改投全局默认模型。

插件清单允许 DeepSeek Harness 0.2.3-alpha.2、0.3.0-rc.1 和 0.3.0-rc.2。在「插件」中选择「添加插件」，填写已解压且含有插件清单的目录，核对来源，再安装并启用。若已装同名包，先退出笔润账号，保留原包，卸载后再安装。需要恢复时用同样步骤装回原包。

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
| 润色 | 笔润服务 | 按笔润服务结算扣字 |
| 增强润色 | 当前会话模型先精简，再将精简稿交给笔润服务 | 模型用量和笔润实扣分别计算 |

完整成稿卡上的「下载 TXT」会请求浏览器下载 UTF-8 纯文本，内容与「复制」一致。请查看下载记录，未下载时可直接复制。文件由你自行保管，退出账号不会删除。

请只处理你有权提供给相应服务的文本。核对成稿中的人名、数字与对白后再使用。账号页面提供用户协议与隐私政策。

若看到「确认收到并扣 N 字」，请先核对完整成稿与字数，再点击确认。5 分钟内未确认，预占字数将释放。增强润色的会话模型费用另计。若确认后没有收到应答，请在原卡重试确认或查询结算。重启后只能查账。旧服务仍按原规则结算。

## 断线后怎么查账

1. 先用提交时的账号打开原结果卡。若有「查询结算」，点击它核对原单，无需重发稿件。也可以点「查看用量」。
2. 「待核实」表示扣字情况尚未确认。若有「复制请求号」，可将请求号交给客服核查。请勿发送原稿、验证码或确认命令。
3. 查账无法恢复未收到的成稿。即使断线或取消，原单也可能已扣字。重新提交可能再次计费。

# Biru user guide

Biru revises existing drafts. Choose De-water to condense a reply without a Biru account, phone or subscription. The default range is 20 to 8,000 characters. Your model provider may charge for the call.

Opening the account panel contacts the production site by default.

The manifest allows DeepSeek Harness 0.2.3-alpha.2, 0.3.0-rc.1 and 0.3.0-rc.2. In Plugins, choose Add plugin, enter the extracted package directory, check the source, then install and enable the plugin. Keep the extracted directory in place. Keep the previous package if you plan to roll back. To switch builds, sign out of Biru, uninstall the current package and install the desired one.

Open Settings → Biru to sign in without starting a chat. If registration is available, verify your email and phone and set a password. With email codes only, verifying a new email creates an account. Link your phone if prompted. On older services, choose Sign in on another device on Biru web and enter the eight-digit code in the plugin within five minutes.

When Trusted devices is enabled, each account can have up to 3 device groups, with up to 5 active browsers or plugins per group. To share a slot on the same computer, open Account security → Trusted devices in the signed-in plugin, choose Generate link code and confirm. On the other sign-in screen, choose Link existing device and enter the eight-digit code manually. You can also generate a code on Biru web and enter it in the plugin. The code signs you in once within five minutes. It cannot prove that both are on the same computer. Never share it.

When all slots are full, signing in on a fourth device requires you to select a device to replace and confirm. This signs out every browser and plugin in that group. You may lose the ability to confirm pending drafts. You can also return to sign-in and use a link code to share an existing slot.

View plans opens web pricing. Signed-in users can check Plans and top-ups. Staying signed in stores a session in DSH credentials. Sign out before disabling or removing the plugin on a shared device. Disabling removes the controls. Existing conversations may retain finished drafts.

After an upgrade, restart DSH and refresh every window. After an account switch, a paid action may open the account panel or stop. Reopen the panel, check the account and credits, then start again from the original reply. Cancelling or switching cannot recall submitted text. Earlier chats and drafts remain after sign-out or a switch.

A manual paid command or an older page may lack the current account marker. Biru stops before sending the draft. Refresh and use the menu, or check the account and run the displayed confirmation command once in the same chat within five minutes. Start over after changing accounts, editing the reply or restarting. Never share this command.

Open Biru under a completed reply and choose an article or fiction action. On touchscreens, tap once for a description and again to run. Press Esc to close.

De-water and Deep polish stop if the current chat’s provider or model cannot be identified. Polish and Deep polish require sign-in and available credits.

- De-water sends the reply to the current model once more. The model provider may charge for this request. Biru deducts no characters.
- Polish sends the reply to Biru and uses your character quota as settled by the service.
- Deep polish sends the reply to the current model, then sends its condensed draft to Biru. Both costs can apply.

On a completed card, Download TXT requests a UTF-8 text file with the same contents as Copy. Check your downloads. If the file is missing, copy the draft. Keep downloaded files safe. Signing out won’t delete them.

Only submit text you may share with the respective services. Check names, numbers and dialogue before using a draft. Terms and privacy information are available on the account page.

If you see “Confirm receipt and charge N chars”, check the full draft and amount before confirming. Unconfirmed reservations are released after five minutes. Your chat model may charge separately for Deep polish. If the response is lost, retry confirmation on the same card or check settlement. After a restart, only lookup is available. Older services retain their existing billing rules.

## After a connection loss

1. Sign in with the original account. On the original card, choose Check settlement if available. This checks the order without sending the draft again. You can also use View usage.
2. A pending charge is still unknown. If Copy request ID appears, use it to contact support. Keep drafts, verification codes and confirmation commands private.
3. Checking the order cannot recover a missing draft. A cancelled or interrupted request may have incurred a charge. Submitting again may incur another charge.
