// Only known application diagnostics get a second rendering. Keep the original
// message and code for logs, older clients and machine consumers. Do not
// translate provider output, user content or arbitrary thrown errors.
const english: Record<string, string> = {
  当前会话已结束: 'This session has ended.',
  成果不属于本任务: 'This output belongs to a different task.',
  分页范围无效: 'Invalid page range.',
  '连接器有更新，请重试': 'The connector has changed. Try again.',
  没有找到指定版本: 'The requested version wasn’t found.',
  请先恢复任务或从旧记录分叉: 'Restore the task or branch from the earlier conversation first.',
  '请在主机上核对目录原件。': 'Check the original file on the host.',
  请从主机添加本地文件: 'Add local files from the host.',
  没有这个入口: 'This endpoint doesn’t exist.',
  请先停止当前工作: 'Stop the current task first.',
  消息不属于当前任务: 'This message belongs to a different task.',
  '技能已更改或停用，请重新选择': 'The skill has changed or is disabled. Select it again.',
  此服务未启用临时令牌: 'Temporary credentials aren’t enabled for this service.',
  '请选择小于 128 KB 的 SKILL.md': 'Choose a SKILL.md file smaller than 128 KB.',
  请保留成果的名称: 'Keep the output filename.',
  '请提供 60 万字以内的正文': 'Keep the body under 600,000 characters.',
  '只有 XLSX 支持选择工作表': 'Only XLSX files support sheet selection.',
  '请选择 PDF 文件': 'Choose a PDF file.',
  此文件没有单元格: 'This file has no cells.',
  资源不存在: 'Resource not found.',
  内容过大: 'Content too large.',
  '本轮已结束。': 'This turn has ended.',
  '本轮图片合计超过 14 MB，请分批提交': 'Images exceed 14 MB in total. Send them in separate batches.',
  '页面已换版，请按最新版本检查。': 'The page has changed. Check the latest version.',
  必须在写入事务里修改记录: 'Records can only be changed in a write transaction.',
  '请先从旧记录分叉，保留原始副本': 'Branch from the earlier conversation to keep the original copy.',
  '待办已更新。': 'The task list has changed.',
  '这条消息正在编辑，请先结束编辑': 'Finish editing this message first.',
  '此助手已归档，请先恢复': 'Restore this archived assistant first.',
  请先指定方法: 'Choose a method first.',
  方法已停用或不属于此助手: 'This method is disabled or belongs to another assistant.',
  '方法已更新，请重新选择并确认版本':
    'The method has changed. Select it again and confirm the version.',
  请选择来源任务中已生成的分组统计版本: 'Choose a grouped analysis generated in the source task.',
  请从已完成的最后一次尝试中选择统计结果: 'Choose an analysis from the last completed attempt.',
  请核对要保留的筛选条件: 'Check which filters to keep.',
  只能从这位助手的对话保存偏好: 'Save preferences from a conversation with this assistant.',
  '这位助手的偏好已经更新，请重新核对': 'Preferences have changed. Review them again.',
  请用一句话保存长期偏好: 'Write a lasting preference in one sentence.',
  请核对要替换的整条旧偏好: 'Check the full text of the preference to replace.',
  '长期偏好过长，请在助手设置中整理':
    'These preferences are too long. Shorten them in assistant settings.',
  '助手已更新，请刷新后再保存': 'The assistant has changed. Refresh before saving.',
  本轮助手提议已失效: 'This assistant proposal has expired.',
  请先确认本次助手变更: 'Confirm the assistant changes first.',
  请先恢复归档的助手: 'Restore the archived assistant first.',
  请保留默认助手: 'The default assistant must be kept.',
  此助手还有工作正在执行: 'This assistant still has work in progress.',
  请选择本助手完成的工作: 'Choose work completed by this assistant.',
  不能变更方法所属助手: 'A method can’t move to another assistant.',
  '方法有新版本，请刷新后再保存': 'There’s a newer version of this method. Refresh before saving.',
  '原统计方法的计算口径固定。修改后请另存为新方法':
    'The original calculation rules are fixed. Save your changes as a new method.',
  请将这次统计单独保存为新方法: 'Save this analysis as a separate method.',
  请用主机显示的本地地址打开: 'Open the local address shown on the host.',
  请从工作台发起操作: 'Start this action from the workspace.',
  客户端版本不匹配: 'The client version doesn’t match the host.',
  仅限本机工作台: 'Only available in the local workspace.',
  请在主机重新配对或连接: 'Pair or reconnect from the host.',
  此设备只能查看: 'This device has view-only access.',
  '请在本机工作台连接窗口。': 'Connect a window from the local workspace.',
  仅限本机启动的任务接口: 'Only available for tasks started locally.',
  请在本地主机导入旧版副本: 'Import a legacy copy on the host.',
  请在主机查看用量: 'View usage on the host.',
  请在主机读取独立副本: 'Read the independent copy on the host.',
  请在主机查看运行记录: 'View run history on the host.',
  未找到成果: 'Output not found.',
  请在主机检查交付记录: 'Check delivery history on the host.',
  请从主机查看工作目录改动: 'View working folder changes on the host.',
  请从主机查找本地文件: 'Find local files on the host.',
  请从主机选择工作目录: 'Select a working folder on the host.',
  '请在主机上确认观测样本。': 'Confirm the sample on the host.',
  主机已有固定的远程入口: 'The host already has a fixed remote endpoint.',
  只能从已完成的轮次分叉: 'Only completed turns can be branched.',
  请先停止正在执行的侧聊: 'Stop the running side conversation first.',
  '请提供飞书应用凭据和允许的发送人 open_id':
    'Provide Feishu app credentials and the allowed sender’s open_id.',
  '启用群聊需要群 chat_id 和机器人 open_id': 'Group chats require a chat_id and the bot’s open_id.',
  只支持私聊文件: 'Files are only supported in direct messages.',
  重复编号内容不一致: 'The same ID was used for different content.',
  无效的翻页位置: 'Invalid page cursor.',
  '渠道已断开，请先检查原始会话': 'The channel has disconnected. Check the original conversation.',
  该工作正在发往另一会话: 'This work is being sent to another conversation.',
  此渠道已更新: 'This channel has changed.',
  请先检查渠道配置: 'Check the channel configuration first.',
  该次投递已处理: 'This delivery has already been handled.',
  只有回执不明时才能人工确认收到: 'You can confirm receipt manually only when delivery is uncertain.',
  '原始关联已解除，不能恢复投递': 'The original link was removed. Delivery can’t resume.',
  渠道未开启文件投递: 'File delivery isn’t enabled for this channel.',
  该问题已结束: 'This question is closed.',
  请先设置远程入口: 'Set up a remote endpoint first.',
  主机正在检查入口: 'The host is checking the endpoint.',
  请先启用远程入口: 'Enable a remote endpoint first.',
  远程访问已暂停: 'Remote access is paused.',
  '邀请已使用、失效或过期，请重新扫码':
    'This invitation was used, revoked or has expired. Scan a new code.',
  此安装已有配对申请: 'This installation already has a pairing request.',
  远程入口已暂停: 'The remote endpoint is paused.',
  '申请无效、范围不符或已处理':
    'This request is invalid, has the wrong access level or has already been handled.',
  '设备状态或名称已变化，请重新核对': 'The device name or status has changed. Review it again.',
  '仅可为已配对的控制设备设置操作权限。':
    'Only paired control devices can be granted permission to act.',
  '设备权限已变化，请重新核对。': 'Device permissions have changed. Review them again.',
  '连接器或工具已变化，请重新核对。': 'The connector or tool has changed. Review it again.',
  '此技能需要使用模型。请选择模型后重试。': 'This skill requires a model. Choose one and try again.',
  '此方法需要使用模型。请选择模型后重试。': 'This method requires a model. Choose one and try again.',
  '指令与方法不匹配，请检查后重试。': 'The command doesn’t match the method. Check it and try again.',
  '请添加一份 CSV、TSV 或 XLSX 表格': 'Attach one CSV, TSV or XLSX spreadsheet.',
  '请选择视频、图片或 .cwcut.zip 工程包': 'Choose a video, image or .cwcut.zip project.',
  请选定一个短片工程: 'Select a video project.',
  '请在 /海报 后输入标题': 'Enter a title after /poster.',
  请写下笔记标题和内容: 'Add a note title and body.',
  请先添加要阅读的文件: 'Attach a file to read first.',
  请填写提醒内容: 'Enter the reminder text.',
  缺少模型服务: 'No model service is configured.',
  '请检查 CW_BASE_URL': 'Check CW_BASE_URL.',
  '操作没有完成，请检查主机日志': 'The action didn’t finish. Check the host logs.',
  主机暂时无法完成操作: 'The host can’t complete this action right now.',
  '执行未完成，请检查模型设置和主机日志': 'The run didn’t finish. Check model settings and host logs.',
  '复核发现反例，已保留初稿。': 'The review found a counterexample. Your draft has been kept.',
  '复核未能确认结果，已保留初稿。': 'The review couldn’t verify the result. Your draft has been kept.',
  '没有可见正文或已核验的交付文件。': 'No visible response or verified output was produced.',
  '任务已有新进展，请核对最近一轮后再继续。':
    'This task has progressed. Review the latest turn before continuing.',
  未找到此任务: 'Task not found.',
  需要独立的编辑器连接: 'A separate editor connection is required.',
  未找到该任务的成果版本: 'That output version wasn’t found in this task.',
  '此接口只支持任务提交、追问、回答问题和停止':
    'This endpoint only accepts new tasks, follow-ups, answers and stop requests.',
  不能从外部附加主机的私有资料: 'External clients can’t attach private material from the host.',
  请选择明确的轮次和尝试编号: 'Specify the turn and attempt number.',
  请先打开编辑器会话: 'Open an editor session first.',
  '此会话已有任务，请重新加载': 'The session already has a task. Reload it.',
  此消息不属于当前编辑器会话: 'This message belongs to another editor session.',
  此客户端找不到该会话: 'Session not found on this client.',
  编辑器需要提供绝对目录: 'The editor needs an absolute folder path.',
  请在会话所属目录打开: 'Open the folder this session belongs to.',
  消息不属于这个任务: 'This message belongs to another task.',
  '主机地址已损坏，请重启主机': 'The host address is invalid. Restart the host.',
  '请检查技能的 YAML 标头、正文和大小': 'Check the skill’s YAML header, body and size.',
  连接器配置文件过大: 'The connector configuration file is too large.',
  '扩展已变更，请重新检查': 'The extension has changed. Review it again.',
  '请先修复 extensions.json 并重新加载': 'Fix extensions.json and reload.',
  '扩展配置已变更，请重新加载后再操作':
    'The extension configuration has changed. Reload before continuing.',
  '该标识已使用，请换一个': 'This ID is in use. Choose another one.',
  没有找到可用技能: 'No available skill found.',
  没有找到连接器: 'Connector not found.',
  '技能目录已变化。': 'The skill folder has changed.',
  '技能说明已更改。': 'The skill instructions have changed.',
  '技能说明已更改，请重新载入。': 'The skill instructions have changed. Reload them.',
  '技能已变更或停用，请取消后重新选择。':
    'The skill has changed or is disabled. Cancel and select it again.',
  '同一操作仍待核对。请先查询实际状态并在工作台核对，勿重新提交。':
    'This action is still unverified. Check the actual result in the workspace before proceeding. Don’t resubmit it.',
  '上次操作已核对为未发生，请重新发起新工作':
    'The previous action was confirmed not to have run. Start a new task.',
  '没有收到可核实的回执。请核对目标系统后再继续，不要重试此操作。':
    'No verifiable receipt was received. Check the target system before continuing. Don’t retry this action.',
  '先读取完整列表再展开。': 'Read the full list before expanding it.',
  '找不到列表或列表太大，请分批查询。': 'The list is missing or too large. Query it in batches.',
  '筛选需要数值字段。': 'Filtering requires a numeric field.',
  '找不到稳定编号。': 'No stable ID found.',
  '请输入一行待查的原文字词。': 'Enter a single line of text to find in the original.',
  '请选择清单中的文字说明。程序和二进制文件不作为说明读取。':
    'Choose a text document from the list. Programs and binary files can’t be read as instructions.',
  '该引用不属于当前技能或版本已变，请重新查找。':
    'This reference belongs to another skill or version. Look it up again.',
  '请从技能清单中取得 id 和 version。': 'Get the ID and version from the skill list.',
  请使用用户指定的技能和版本: 'Use the skill and version requested by the user.',
  '请用 queries 或 from 其中一种方式。': 'Use either queries or from.',
  '每组独立参数最多 4000 字符。': 'Each parameter set can have up to 4,000 characters.',
  '批量查询只能使用只读工具。': 'Batch queries can only use read-only tools.',
  '查证助手只能读取材料。': 'A research assistant can only read materials.',
  '写入依据或权限有变化，未执行。请重新确认。':
    'Evidence or permissions have changed. Nothing was written. Confirm again.',
  '服务回执指向不同对象，请人工核对，勿重复提交。':
    'The receipt references another item. Check manually and don’t resubmit.',
  '工具入参必须是 JSON 对象': 'Tool arguments must be a JSON object.',
  连接器未启用: 'The connector is disabled.',
  请先在扩展设置中提供连接器凭据: 'Provide connector credentials in extension settings.',
  '连接器无法启动，请检查传输方式和服务地址':
    'The connector couldn’t start. Check the transport and service address.',
  连接器工具目录过大: 'The connector’s tool list is too large.',
  存在同名工具: 'Two tools share the same name.',
  无法读取连接器工具目录: 'Couldn’t read the connector’s tool list.',
  '工具定义有更新，请重新查询并确认': 'The tool definition has changed. Look it up and confirm again.',
  '只读服务未响应，请恢复连接后查原单。':
    'The read-only service didn’t respond. Reconnect and check the original request.',
  '外部工具报告错误，请核对执行情况':
    'The external tool returned an error. Check whether the action ran.',
  '请选择可信的 .mjs 入口文件': 'Select a trusted .mjs entry file.',
  缺少默认导出函数: 'The default export must be a function.',
  '请使用接口 v1 和可安全重试的只读工具': 'Use API v1 and read-only tools that are safe to retry.',
  同一插件里的工具名不能重复: 'Tool names must be unique within a plugin.',
  已有同名插件: 'A plugin with this name already exists.',
  未找到已启用的插件: 'No enabled plugin found.',
  '无法还原原单查询，请手动核对。': 'Couldn’t reconstruct the original query. Check it manually.',
  '原查询已停用或不再只读，未发送请求。':
    'The original query is disabled or no longer read-only. No request was sent.',
  '连接器或原查询定义已变化，未发送请求。':
    'The connector or query definition has changed. No request was sent.',
  '读取期间连接已更新，请核对。': 'Connection settings changed while reading. Review the result.',
  '查回的资料不完整，请打开原服务核对。':
    'The retrieved material is incomplete. Check it in the original service.',
  '查回的对象与原单不符，请手动核对。':
    'The retrieved item doesn’t match the original request. Check it manually.',
  技能目录中的项目过多: 'Too many items in the skill folder.',
  '请检查 SKILL.md。': 'Check SKILL.md.',
  未找到此版本技能的参考资料: 'No reference materials found for this skill version.',
  '参考资料已更改，请在扩展中重新加载后确认技能版本':
    'The references have changed. Reload them in Extensions and confirm the skill version.',
  '请只导入默认参考资料、正文引用的文件及其配套依赖。':
    'Only import default references, files linked from the instructions and their dependencies.',
  技能目录无效: 'Invalid skill folder.',
  '已存在同名技能，请更换标识或在主机上编辑原文件':
    'A skill with this name exists. Choose a new ID or edit the original on the host.',
  '请使用不重复的文件名，不要包含目录。': 'Use unique filenames without folders.',
  '请先在主机明确选择可运行的技能。': 'Select a runnable skill on the host first.',
  '请核对程序入口、参数和输入输出文件。':
    'Check the program entry point, arguments, inputs and outputs.',
  '仅能运行技能清单里的程序。': 'Only programs listed in the skill manifest can run.',
  '请传递相对文件名和单行参数。': 'Use relative filenames and single-line arguments.',
  '程序输入合计最多 30 MB。': 'Program inputs must total 30 MB or less.',
  '程序、输入或参数已变更，请重新确认。':
    'The program, inputs or arguments have changed. Confirm again.',
  '请选择已导入的程序文件。': 'Select an imported program file.',
  '输出路径已变化。': 'The output path has changed.',
  '未得到可读的常规文件。': 'No readable regular file was produced.',
  '输出文件仍在变化。': 'The output file is still changing.',
  方法正文为空: 'The method instructions are empty.',
  '有同名资料，请用成果 artifactId 读取最新版，附件用编号，目录文件用 workspace_files。':
    'Several items share this name. Use artifactId for the latest output, the attachment number for an attachment, or workspace_files for a folder.',
  '有多个目录。请用 workspace_files 指定 root 和 file。':
    'Several folders are available. Specify root and file in workspace_files.',
  请选择唯一的附件编号或文件标识: 'Choose a unique attachment number or file ID.',
  请先将此目录添加到本任务: 'Add this folder to the task first.',
  '本轮要求已变更，请重新检查': 'The instructions have changed. Review them again.',
  'target 与原路径不符，请只指定一份原件。':
    'The target doesn’t match the original path. Specify a single original file.',
  'target 只用于初次提交文本原件改稿。':
    'Use target only when first proposing changes to a text original.',
  '原件已有人修改，已保留。请核对后决定是否另存建议。':
    'Someone else edited the original. Those changes are safe. Review before saving a separate suggestion.',
  '原件不是 UTF-8 文本。请保留原件，询问是否另存。':
    'The original isn’t UTF-8 text. Keep it intact and ask about saving a copy.',
  '原件换行格式不一致，请保留原件。': 'The original uses mixed line endings. Keep it intact.',
  '修改后超过 512 KB，请减少改动。': 'The edited file exceeds 512 KB. Reduce the changes.',
  '文件未保存。请选择支持的文本扩展名，Word 用 .docx，演示用 .pptx。':
    'File not saved. Choose a supported text extension, .docx for Word or .pptx for slides.',
  '这份成果不是当前可沿用的交付目标，请核对任务和最新版本。':
    'This output can’t be reused for the current delivery. Check the task and latest version.',
  '须先用 read_material 完整读取这份最新成果。':
    'Read the entire latest output with read_material first.',
  '请提供最新正文中能核对要求的原文片段和沿用理由。':
    'Quote the relevant passages from the current text and explain why it can be reused.',
  '一次最多沿用 32 份文件。': 'Reuse up to 32 files at once.',
  '数值超过 Excel 有效精度，请换用更大单位或拆分':
    'The value exceeds Excel’s precision. Use larger units or split it up.',
  '第一行需为表头，后面至少有一条记录':
    'Use the first row as headers and include at least one data row.',
  '每次最多分析 2 万条记录': 'Analyze up to 20,000 rows at a time.',
  请删除重复分组或重复指标: 'Remove duplicate groups or metrics.',
  '分组名称超过 300 字，请换列分组': 'A group name exceeds 300 characters. Group by another column.',
  '超过 500 个分组，请先筛选或换列分组': 'Over 500 groups. Filter the rows or group by another column.',
  '没有符合条件的记录，请核对筛选值': 'No matching records. Check the filters.',
  '明细规模过大，请缩小筛选范围或减少计算列':
    'Too much detail. Narrow the filters or use fewer calculated columns.',
  请填写包含的文字: 'Enter the text to match.',
  '成果已更新，请先查看最新版本': 'The output has changed. Review its latest version.',
  '本轮要求已改变，请按最新要求重做':
    'The instructions have changed. Start again with the latest instructions.',
  '请通过已确认的写回记录撤销，不要另写文件。':
    'Undo the confirmed update from its history. Don’t write another file.',
  '未保存。正文与用户要求逐字保留的原文不同。请复制引号内的完整内容，保留原标点、空格和换行。':
    'Not saved. The text differs from the requested verbatim copy. Copy the full quoted text, keeping punctuation, spaces and line breaks.',
  '原问题或答复已有变化，请按当前要求处理，不再保存待答时的计划。':
    'The question or answer has changed. Follow the current instructions. The earlier plan won’t be saved.',
  '只读到了原件的部分内容。请用 edit_document 的 target 和唯一片段定点修改，避免覆盖未读内容。':
    'Only part of the original was read. Use target and a unique excerpt in edit_document to avoid overwriting unseen content.',
  '请只为选中的原件生成新改稿，保留之前的所有成果。':
    'Create a new draft for the selected original only. Keep all previous outputs.',
  '请使用这份改稿对应的原件。': 'Use the original that belongs to this draft.',
  请保留成果的格式和名称: 'Keep the output format and filename.',
  '待核对版本已有变化。': 'The version awaiting review has changed.',
  '成果已更新，请核对新版后再处理批注。':
    'The output has changed. Review the latest version before handling comments.',
  '找不到这条批注。': 'Comment not found.',
  请下载原件后编辑: 'Download the original to edit it.',
  '版本已有更新，请重新核对。': 'There’s a newer version. Review it again.',
  '当前版本不属于本轮助手操作。': 'This version wasn’t created by the assistant in this turn.',
  '这是本轮新建的文件，没有可恢复的旧版本。':
    'This file is new in this turn. There’s no previous version to restore.',
  '每处原文必须唯一，请带上字段名或相邻文字。':
    'Each excerpt must be unique. Include the field name or surrounding text.',
  '修改范围相互重叠，请合并为一处。': 'These edits overlap. Merge them into a single change.',
  只能定点修改文本成果: 'Only text outputs support targeted edits.',
  '仅阅读部分内容，请用 edit_document 定点修改。':
    'Only part of the text was read. Use edit_document for targeted edits.',
  '请保留成果格式。': 'Keep the output format.',
  '支持 MP4、MOV、WebM、PNG、JPEG 和 WebP': 'Supported formats are MP4, MOV, WebM, PNG, JPEG and WebP.',
  '短片素材合计请控制在 29 MB 以内': 'Keep video project assets under 29 MB in total.',
  '请选择 1 至 12 段素材，总时长最多 120 秒，每段字幕最多 120 字':
    'Select 1–12 clips, up to 120 seconds in total. Each caption can have up to 120 characters.',
  无法找到原工程版本: 'Original project version not found.',
  找不到指定的短片版本: 'Video version not found.',
  找不到指定片段: 'Clip not found.',
  '正在处理多份文件，请稍后再试': 'Several files are being processed. Try again shortly.',
  '读取超时，请拆分文档后再试': 'Reading timed out. Split the document and try again.',
  文档解析被中止: 'Document parsing was interrupted.',
  没有识别出文字: 'No text recognized.',
  预览范围无效: 'Invalid preview range.',
  无法预览文档: 'Couldn’t preview the document.',
  查询范围无效: 'Invalid search range.',
  查找关键词和读取单元格需要分两次进行: 'Search for keywords and read cells separately.',
  '请使用 A1 格式指定表格中的单元格': 'Use A1 notation for spreadsheet cells.',
  视频不支持文字查找: 'Videos don’t support text search.',
  无法定位原文: 'Couldn’t locate the original text.',
  '请选择 CSV、TSV 或 XLSX 表格': 'Choose a CSV, TSV or XLSX spreadsheet.',
  无法生成统计: 'Couldn’t generate the analysis.',
  无法生成报表: 'Couldn’t generate the report.',
  无法复算工作簿: 'Couldn’t recalculate the workbook.',
  无法排版文档: 'Couldn’t lay out the document.',
  无法校验排版: 'Couldn’t verify the layout.',
  '无法显示 PDF 页面': 'Couldn’t display the PDF page.',
  '无法填写 PDF': 'Couldn’t fill out the PDF.',
  找不到这个版本: 'Version not found.',
  请选择笔记或纯文本文件: 'Choose a note or a plain text file.',
  请选择要编辑的文件: 'Choose a file to edit.',
  '其他设备已更新这份文件。可以把你的修改另存为副本。':
    'Another device updated this file. You can save your changes as a copy.',
  找不到原始文件: 'Original file not found.',
  已取消文档操作: 'Document action canceled.',
  请选择文档操作: 'Choose a document action.',
  '排版文件须保留原始名称、格式': 'Keep the original filename and format when editing the layout.',
  '原文模式仅支持 512 KB 内的文本，不要指定单元格或工作表。':
    'Raw mode supports text up to 512 KB. Leave the cell and sheet fields blank.',
  '请核对原件的编码。需要 UTF-8 文本。': 'Check the original encoding. UTF-8 text is required.',
  '主机找不到 Git，请安装后重启工作台。':
    'Git wasn’t found on the host. Install it and restart the workspace.',
  '暂时无法核对 Git 暂存区。请检查目录或另存。':
    'Couldn’t check the Git staging area. Check the folder or save a copy.',
  '暂存区有未合并项或特殊文件，请先核对。':
    'The staging area contains unmerged or special files. Review them first.',
  '改动范围太大，请缩小工作目录或选择较小的文件。':
    'Too many changes. Narrow the working folder or choose smaller files.',
  'Git 读取超时，请选择更小的工作目录。': 'Reading Git timed out. Choose a smaller working folder.',
  '无法读取 Git 改动，请确认目录属于本机可读的 Git 工作区。':
    'Couldn’t read Git changes. Check that the folder is a readable local Git workspace.',
  '仓库设有自定义文件转换程序，请直接选择文件检查。':
    'This repository uses custom file converters. Choose the files directly for review.',
  '新文件太大，请直接添加原件。': 'The new file is too large. Attach the original directly.',
  '二进制文件请直接添加原件。': 'Attach binary files directly.',
  '改动列表已变化，请刷新后重新选择。': 'The change list has changed. Refresh and select again.',
  '文件无法按 UTF-8 显示，请直接添加原件。':
    'This file can’t be displayed as UTF-8. Attach the original directly.',
  '路径已变成多份差异，请刷新并选择单个文件。':
    'This path now has several diffs. Refresh and select one file.',
  '暂无可预览的文字差异，请刷新或直接添加原件。':
    'No text diff to preview. Refresh or attach the original directly.',
  '差异超过 12,000 行，请缩小改动范围。': 'The diff exceeds 12,000 lines. Reduce the scope of changes.',
  '文件已变化，请刷新并核对新版差异。': 'The file has changed. Refresh and review the latest diff.',
  '用到的表格须来自已读材料。同名时用材料 ID。':
    'Use a spreadsheet that was already read. For duplicate names, specify the material ID.',
  '引用行需用首列中唯一的原值，无法确定时省略 rows 并核对整表。':
    'Use a unique original value from the first column for row references. If uncertain, omit rows and check the entire sheet.',
  '单元格超出这张表的范围，请使用 A1 格式': 'The cell is outside this sheet. Use A1 notation.',
  请输入查找内容: 'Enter text to search for.',
  '请从当前工作目录选择一份原件，或取消运行。':
    'Choose an original from the current working folder or cancel the run.',
  '文档嵌套过深，请简化排版': 'The document is nested too deeply. Simplify the layout.',
  'Office 排版需要 1 至 18 万字符的正文，请分册处理':
    'Office layout requires 1–180,000 characters of body text. Split longer documents.',
  '表格共最多 4000 个单元格，请拆分后再试':
    'Tables can have up to 4,000 cells in total. Split them and try again.',
  '表格最多 12 列、共 4000 个单元格，请拆分后再试':
    'Tables can have up to 12 columns and 4,000 cells in total. Split them and try again.',
  '请输入正文，最多 3000 个段落': 'Provide body text with up to 3,000 paragraphs.',
  '只支持 UTF-8 公开文本。': 'Only public UTF-8 text is supported.',
  '请检查方法与 example 目录。': 'Check the method and example folders.',
  '请使用全新的目录，不会覆盖已有文件。': 'Choose a new folder. Existing files won’t be overwritten.',
  '方法目录已被修改，请核对。': 'The method folder has changed. Review it again.',
  '识别上限为 1600 万像素，请截取需要读取的部分':
    'Text recognition supports up to 16 megapixels. Crop the image to the area you need.',
  '没有识别到清晰的文字，请放大或裁剪图片': 'No clear text recognized. Enlarge or crop the image.',
  '演示超过 96 页，请分成几份生成': 'The presentation exceeds 96 slides. Split it into smaller decks.',
  '演示标题过长，请用一行一级标题概括':
    'The title is too long. Summarize it in a single first-level heading.',
  '一个表格行超过整页，请缩短内容或减少列数':
    'A table row is taller than a page. Shorten the text or use fewer columns.',
  '小节标题过长，请精简后重试': 'The section heading is too long. Shorten it and try again.',
  未能写出演示: 'Couldn’t write the presentation.',
  '直接修改仅支持 512 KB 内的 UTF-8 文本。请另存副本。':
    'Direct edits require UTF-8 text up to 512 KB. Save a copy instead.',
  '原件包含混合换行，请核对格式后另存。':
    'The original uses mixed line endings. Check the format and save a copy.',
  '请在工作结束后核对本轮原件。': 'Review this turn’s originals when work finishes.',
  '请先关联原件所在的工作目录。': 'Connect the working folder that contains the original.',
  '此原件已有更新的改稿，请打开最新轮次。':
    'A newer draft exists for this original. Open the latest turn.',
  '此项已处理或正在保存。请刷新后重新预览。':
    'This item has been handled or is being saved. Refresh and preview it again.',
  '原件和改稿不匹配。': 'The original and draft don’t match.',
  '当前版本没有可以撤销的写回记录。': 'No file update to undo for this version.',
  '原件已变化，请核对是否需要修改。': 'The original has changed. Check if it still needs editing.',
  '原件同一位置也被修改，已保留现场内容。请重新读取原件并调整改稿。':
    'The same area changed in the original. Its current contents are safe. Read the original again and revise the draft.',
  '改动过多，无法展示完整差异。请分次修改。':
    'Too many changes to show the full diff. Edit in smaller batches.',
  '请先核对最新改稿。': 'Review the latest draft first.',
  '原件和依据未变化，请重新查看差异。':
    'The original and the references are unchanged. Review the diff again.',
  '请先连接依据所在的工作目录。': 'Connect the working folder that contains the references.',
  '资料过多，请分组核对。': 'Too much material. Review it in batches.',
  '请重新查看最新改稿。': 'Review the latest draft again.',
  '原件或改稿已经变化，或暂存区更新，请重新预览差异。':
    'The original, draft or staging area has changed. Preview the diff again.',
  '原件列表或操作已变化，请重新预览整组差异。':
    'The list of originals or actions has changed. Preview the whole set of diffs again.',
  '文件或目录已改变，请重新预览。': 'A file or folder has changed. Preview it again.',
  'Git 暂存区已变化，已保留当前文件，请重新预览。':
    'The Git staging area has changed. Your file is intact. Preview it again.',
  '写入后未能确认原路径的内容，请先核对文件。':
    'Couldn’t confirm the contents at the original path after writing. Check the file first.',
  '请选择来自工作目录且不超过 512 KB 的文本原件。':
    'Choose a text original up to 512 KB from the working folder.',
  '有多份同名原件，请用完整相对路径或材料 ID。':
    'Several originals share this name. Specify the full relative path or material ID.',
  '原件不属于这次修改。': 'This original is outside the scope of this edit.',
  '本轮没有该原件的写回要求。请只传成果名。':
    'This turn doesn’t request an update to that original. Supply only the output filename.',
  '请先用 read_material 读取对应原件，target 填该相对路径或材料 ID。':
    'Read the original with read_material first. Set target to its relative path or material ID.',
  '请仅对用户提到的原件提出改稿，已有待办请从上次工作继续。':
    'Propose edits only to originals mentioned by the user. Resume previous work for outstanding items.',
  '已生成这个原件的改稿，请先读取成果再编辑。':
    'There’s already a draft for this original. Read the output before editing.',
  '未找到这个版本的交互页。': 'This interactive page version wasn’t found.',
  '请先确认新版页面的字段含义和单位。': 'Confirm field meanings and units on the new page first.',
  '个人进度空间已满，请清理不再需要的页面进度。':
    'Storage for personal progress is full. Clear progress for pages you no longer need.',
  找不到这一页: 'Page not found.',
  'PDF 页面尺寸无效': 'Invalid PDF page size.',
  '这一页的字段过多，请下载原文件查看':
    'This page has too many fields. Download the original to view them.',
  'PDF 字段重复或过多': 'Too many PDF fields or duplicate fields.',
  无法填写隐藏或不支持的字段: 'Hidden and unsupported fields can’t be filled.',
  '每个字段只可指定一次，一次最多修改 100 个字段':
    'Specify each field once. Edit up to 100 fields at a time.',
  '找不到目标字段，请重新读取当前版本': 'Field not found. Read the current version again.',
  未更改任何字段: 'No fields were changed.',
  '字段不可编辑或需要专用的 PDF 阅读器': 'The field is read-only or requires a specialized PDF reader.',
  字段长度超限或内容格式不符: 'The field value is too long or has the wrong format.',
  '请选择字段中列出的选项，并使用对应的导出值': 'Choose a listed option and use its export value.',
  '海报文字过多，请精简部分图层': 'Too much poster text. Shorten the text in some layers.',
  '海报最多放 6 张照片': 'A poster can contain up to six photos.',
  请选择有效的海报工程: 'Select a valid poster project.',
  '含图片的海报需要携带素材，请在原任务下载 .cw.zip 工程包':
    'This poster needs its images. Download the .cw.zip project from the original task.',
  请选择当前任务里的海报版本: 'Choose a poster version from this task.',
  找不到要替换的图片图层: 'Couldn’t find the image layer to replace.',
  '两端已修改同一图层属性，请先核对最新版本':
    'Both devices edited the same layer property. Review the latest version first.',
  找不到海报版本: 'Poster version not found.',
  '工程已更新，请查看最新版本': 'The project has changed. View its latest version.',
  '一次最多准备 8 份相互独立的草稿。': 'Prepare up to eight independent drafts at once.',
  '请指定每份准备稿的文件名。': 'Name each draft.',
  '请为每份准备稿指定可保存的文档名和扩展名。':
    'Give each draft a valid document filename and extension.',
  '不能重复声明同一份准备稿。': 'Each draft can only be declared once.',
  '请列出每份草稿的独立资料，来源不能重复。':
    'List each draft’s own source materials. Don’t reuse sources.',
  '等答复时只能准备彼此独立的草稿，请勿让一份依赖另一份。':
    'While waiting for a reply, only prepare drafts that are independent of each other.',
  '凭据同一条记录没有同时满足完整标识和要求的值。请核对原件，缺依据就先不出件。':
    'No single record contains both the complete identifier and the required value. Check the original before generating output.',
  '同一标识下的凭据不一致，请核对是否缺少标识，或向用户确认有效版本。':
    'Evidence for this identifier conflicts. Check for missing identifiers or ask which version is valid.',
  '多条不同记录都匹配，请补充能区分记录的标识。':
    'Several records match. Add an identifier that distinguishes them.',
  '原文中要求的字段和值没有对应，请核实同一条记录。':
    'The required field and value don’t match the original. Check the same record.',
  '凭据中的标识和相应列不一致。': 'The identifier doesn’t match the corresponding evidence column.',
  '标识缺少对应的原文值。请把全部实际编号或名称填入 keys，不混用列名与值。':
    'The identifier lacks its original value. Put actual IDs or names in keys without mixing them with column names.',
  '请分开填写对象标识和要满足的值。': 'Specify item identifiers and required values separately.',
  '用户要求同时核对多个标识，请将每项标识分开填入 keys。':
    'The user asked to verify multiple identifiers. Enter each one separately in keys.',
  '请传原单上的具体标识值，只给字段名无法区分对象。':
    'Use actual identifiers from the original. Field names alone can’t distinguish items.',
  '本次没有设置交付前提。': 'No delivery conditions were set.',
  '请核对用户要求和已读的独立原单，标识须在原单上一起出现。check_delivery 只列必须满足的条件，抄到文件里的其他信息不用填进 additional。不要从待核验的凭据反推对象。':
    'Check the instructions against a separate original you’ve read. The identifiers must appear together. List only required conditions in check_delivery. Omit copied information from additional, and don’t infer identity from the evidence under review.',
  '还没有核对交付条件。': 'Delivery conditions haven’t been checked.',
  '用户要求满足前提才能出件。尚无已核对的依据，未保存文件。缺少依据时直接说明缺什么。':
    'Delivery depends on conditions that haven’t been verified. No file was saved. Explain which evidence is missing.',
  '暂时无法打开，请选择完整的短片工程包':
    'Couldn’t open the video project. Choose a complete project archive.',
  '海报工程格式无效，请选择完整的 .cw.json 或 .cw.zip 文件':
    'Invalid poster project. Select a complete .cw.json or .cw.zip file.',
  '请选择有效的 JPEG、PNG 或 WebP 图片，单张不超过 1600 万像素':
    'Choose a valid JPEG, PNG or WebP image up to 16 megapixels.',
  '素材与原件不一致，请重新选择': 'The asset differs from the original. Select it again.',
  '海报图片合计不能超过 29 MB': 'Poster images must total 29 MB or less.',
  无法找到此版本的工程: 'This project version wasn’t found.',
  工程包已损坏或不支持此格式: 'The project archive is damaged or unsupported.',
  工程包缺少项目清单: 'The project manifest is missing.',
  '工程素材缺失或内容已变更，请重新导出': 'Project assets are missing or have changed. Export again.',
  素材格式与清单不符: 'The asset format doesn’t match the manifest.',
  同一素材编号指向多个文件: 'One asset ID points to multiple files.',
  '工程包含未使用的素材，请重新导出': 'The project contains unused assets. Export again.',
  请换一个常用文件名: 'Choose a standard filename.',
  请保留原文件的扩展名: 'Keep the original file extension.',
  请选择工作目录内的相对路径: 'Select a path relative to the working folder.',
  请检查成果及其版本: 'Check the output and version.',
  '原件校验不符，请从备份恢复': 'The original failed verification. Restore it from a backup.',
  目录已变更: 'The folder has changed.',
  '请检查本任务的保存记录。': 'Check this task’s save history.',
  '保存位置不可用。': 'The save location is unavailable.',
  已停止导出: 'Export stopped.',
  '主机需要安装 FFmpeg 和 ffprobe 才能导出 MP4。可先下载工程包。':
    'The host needs FFmpeg and ffprobe to export MP4. You can download the project archive now.',
  '无法解码或合成这段素材，请核对文件、入点和编码器。':
    'Couldn’t decode or render this clip. Check the file, start point and encoder.',
  '画面尺寸无效或超过 1600 万像素': 'Invalid frame size or more than 16 megapixels.',
  '字幕换行过多，请分成几段': 'Too many caption lines. Split them into shorter segments.',
  素材和选择的版本不一致: 'Assets don’t match the selected version.',
  '导出时长不完整，请缩短素材后重试': 'The export is incomplete. Shorten the clips and try again.',
  '成片超过 30 MB，请缩短后重试': 'The video exceeds 30 MB. Shorten it and try again.',
  请在本任务中选择已有的短片版本: 'Choose an existing video version from this task.',
  '已有两份短片正在合成，请稍后重试': 'Two videos are already rendering. Try again shortly.',
  请使用有效文件名: 'Use a valid filename.',
  图片格式和文件名不匹配: 'The image format and filename don’t match.',
  '单个文件最多 30 MB': 'Each file can be up to 30 MB.',
  '原件已丢失，请从备份恢复': 'The original is missing. Restore it from a backup.',
  '文件内容已改变，请核对原件': 'The file has changed. Check the original.',
  请选择本机现有目录: 'Select an existing folder on this computer.',
  请选择与应用数据分开的工作目录: 'Choose a working folder separate from app data.',
  请使用工作目录内的相对路径: 'Use a relative path inside the working folder.',
  '目录已改变，请重新连接': 'The folder has changed. Reconnect it.',
  文件已移动或路径不可访问: 'The file has moved or the path is inaccessible.',
  路径不属于所选目录: 'The path is outside the selected folder.',
  '文件、查询条件或目录已有变化，请从第一页重新查找。':
    'The file, filters or folder have changed. Start again from the first page.',
  请选择目录: 'Select a folder.',
  请选择普通文件: 'Choose a regular file.',
  '请选择 30 MB 以内的文件': 'Select a file up to 30 MB.',
  '读取期间文件有更新，请重新添加': 'The file changed while it was being read. Add it again.',
  没有读到表头: 'No column headers found.',
  没有读到关联表头: 'No headers found in the linked table.',
  '请给每一列唯一且非空的输出表头。': 'Give every output column a unique, nonempty header.',
  '排序还需要指定 orderBy 列。': 'Specify an orderBy column to sort.',
  '筛选结果超过 60 万字符，请缩小范围。':
    'The filtered result exceeds 600,000 characters. Narrow the selection.',
  '压缩文档展开后过大，请拆分后再试': 'The expanded document is too large. Split it and try again.',
  文档包含不支持的声明: 'The document contains an unsupported declaration.',
  '缺少工作表目录，请重新导出 XLSX': 'The sheet directory is missing. Export the XLSX file again.',
  '未找到可用的工作表，或工作表名称重复、数量过多':
    'No usable sheets found, duplicate sheet names or too many sheets.',
  工作表行号异常或超出范围: 'Invalid row number or row outside the sheet.',
  '表格列数过多，请拆分后再试': 'Too many columns. Split the table and try again.',
  '文本表格请限制在 5 MB 以内': 'Keep text-based tables under 5 MB.',
  '无法读取表格，请检查列数、引号和分隔符':
    'Couldn’t read the table. Check the column count, quotation marks and delimiters.',
  '表格最多 2 万行、180 列': 'A table can have up to 20,000 rows and 180 columns.',
  金额超出可复算范围: 'This amount is outside the range that can be recalculated.',
  汇总金额超出范围: 'The total is out of range.',
  请选择包含表头和有效数据的表格: 'Choose a table with headers and valid data rows.',
  '表头有重复列，请指定不同名称': 'Duplicate column headers. Give each column a distinct name.',
  '请提供金额列，或指定金额和退款的列名':
    'Include an amount column or specify the gross and refund column names.',
  '无法按地区筛选，表格缺少地区列': 'Can’t filter by region. The table has no region column.',
  没有符合筛选条件的记录: 'No records match these filters.',
  '分类超过 500 种，请选择更合适的分组列': 'More than 500 categories. Choose another grouping column.',
  '只支持修改工作台生成的订单净额工作簿。':
    'Only net order workbooks generated in the workspace can be edited here.',
  '这条订单与原件不符，请重新选择。': 'This order doesn’t match the original. Select it again.',
  金额未变化: 'The amount is unchanged.',
  '订单行数发生变化，请检查原件。': 'The order row count has changed. Check the original.',
  请打开当前任务生成的订单报表: 'Open an order report generated in this task.',
  '报表已有新版本，请先核对最新金额。': 'A newer report is available. Check the latest amounts.',
  '修改已撤销。': 'Change undone.',
  请选择订单报表: 'Select an order report.',
  '编辑结果缺少正文、幻灯片或工作表，请下载后检查':
    'The edited file is missing text, slides or sheets. Download it to inspect the result.',
  此格式仅支持下载原件: 'Only the original can be downloaded in this format.',
  '请提供非空的单行检索词。': 'Enter a nonempty search term on one line.',
  '请检查原任务。': 'Check the original task.',
  '待办已更新，请重新核对。': 'The task list has changed. Review it again.',
  '已暂停。': 'Paused.',
  '请确认待办仍在暂停。': 'Confirm that this item is still paused.',
  '请核对原操作后再结束。': 'Check the original action before closing.',
  '请先恢复等待或核对查询条件。': 'Resume waiting or check the query first.',
  '请先核对原单。': 'Check the original request first.',
  'GitHub 暂时限制了读取，稍后再试。': 'GitHub is temporarily limiting reads. Try again later.',
  '无法读取公开事项。请核对链接，私有事项可使用已配置的 MCP。':
    'Couldn’t read the public issue or pull request. Check the link. For private items, use a configured MCP connection.',
  来源没有返回可读内容: 'The source returned no readable content.',
  来源返回的单页内容过长: 'The source returned too much content for one page.',
  '暂时无法连接 GitHub，已保留上次核对的副本。':
    'Can’t reach GitHub. The last verified copy has been kept.',
  '来源返回的仓库、事项编号或类型与原链接不符。请核对原页面。':
    'The repository, item number or type differs from the original link. Check the original page.',
  来源没有返回标题: 'The source returned no title.',
  请先结束原有目标: 'End the previous goal first.',
  请等本轮结束后再设定新目标: 'Wait for this turn to finish before setting another goal.',
  目标已结束或已变更: 'This goal has ended or changed.',
  '目标有新进展，请核对后再试': 'The goal has progressed. Review it and try again.',
  请等本轮结束后再确认达成: 'Wait for this turn to finish before marking the goal complete.',
  请填写验收依据: 'Provide evidence that the goal was met.',
  请先等待当前工作完成: 'Wait for the current work to finish.',
  '一个目标最多尝试 20 次，请验收或结束后设定新目标':
    'Each goal allows up to 20 attempts. Accept or end this goal before starting another.',
  '已达到次数上限，请核对进展并明确追加次数':
    'Attempt limit reached. Review progress and specify how many attempts to add.',
  请先处理等待中的消息: 'Handle the pending messages first.',
  请先核对未确认的外部操作: 'Review unconfirmed external actions first.',
  自主推进需要选择对话模型: 'Choose a chat model for autonomous work.',
  请简要说明已核对的进展或当前阻塞: 'Briefly describe verified progress or the current blocker.',
  继续时需要明确下一项可执行工作: 'Specify the next action before resuming.',
  没有可用的编码方式: 'No supported encoding available.',
  无效的资源路径: 'Invalid resource path.',
  '没有找到工作台，请先构建 Web 版本': 'Workspace not found. Build the web app first.',
  请求格式无效: 'Invalid request format.',
  工作主机正在关闭: 'The host is shutting down.',
  请先关闭原有的局域网入口: 'Close the existing LAN endpoint first.',
  '本机网络已变化，请重新选择': 'The local network has changed. Select it again.',
  '无法监听此网卡，请检查网络或选择其他地址':
    'Couldn’t listen on this network interface. Check the network or choose another address.',
  '这次建议已经处理，或任务正在继续。': 'The suggestion has been handled or work has resumed.',
  '方法版本或项目已改变，请重新核对。': 'The method version or project has changed. Review it again.',
  '正在试用，请等这次比较结束。': 'A trial is running. Wait for the comparison to finish.',
  '尚未找到可以独立复用的局部改动。': 'No independently reusable change found yet.',
  '请先使用另一份材料比较两版，核对结果确有改善。':
    'Compare both versions on different material first and verify the improvement.',
  '先让助手提出改动。': 'Ask the assistant to propose a change first.',
  '请另给一份新材料。': 'Provide a new sample.',
  '请先确认本次方法和改动。': 'Confirm the method and proposed changes first.',
  '方法不属于本任务的助手。': 'This method belongs to a different assistant.',
  '请选择一个列出的方法或取消运行。': 'Choose a listed method or cancel the run.',
  '只允许在当前助手下查找已启用的方法。': 'Only enabled methods for this assistant are available.',
  '方法已更新或停用，请重新查找。': 'The method has changed or is disabled. Look it up again.',
  '备份条目过多，请按助手分开导出。':
    'The backup contains too many entries. Export assistants separately.',
  '备份内存在重复路径，无法确定原件。':
    'The backup contains duplicate paths. The original can’t be identified.',
  '未在 ZIP 中找到旧版 CogineWork 的 data/workspaces 目录。':
    'The ZIP file doesn’t contain a legacy CogineWork data/workspaces folder.',
  '请使用未加密、只含普通文件的备份。': 'Use an unencrypted backup containing only regular files.',
  '导入内容过大，请分批导出助手或使用目录副本。':
    'The import is too large. Export assistants in batches or use a folder copy.',
  '备份内容校验未通过，请使用完整副本。': 'Backup verification failed. Use a complete copy.',
  '无法读取 ZIP，请检查备份是否完整、是否包含异常路径。':
    'Couldn’t read the ZIP. Check the backup for missing data or invalid paths.',
  原件位置不可用: 'The original location is unavailable.',
  备份内缺少附件: 'An attachment is missing from the backup.',
  备份附件类型或长度不符: 'The type or size of a backup attachment doesn’t match.',
  旧附件内容校验未通过: 'A legacy attachment failed verification.',
  导入期间旧附件发生变化: 'A legacy attachment changed during import.',
  备份中只能包含普通文件: 'Backups can contain only regular files.',
  数据库完整性检查失败: 'Database integrity check failed.',
  请使用匹配的工作空间版本: 'Use a matching workspace version.',
  找不到文件关联的原件: 'The associated original couldn’t be found.',
  找不到所属的任务: 'Parent task not found.',
  '目标已存在，请为副本选择一个全新的目录':
    'The destination already exists. Choose a new folder for the copy.',
  '缺少 Pi 运行记录，不能恢复原有对话':
    'The original conversation can’t be restored without the Pi run history.',
  '请先完成或停止运行中的工作和等待中的提问，再关闭主机备份':
    'Finish or stop active work and pending questions, then shut down the host before making a backup.',
  数据库与备份清单不一致: 'The database and backup manifest don’t match.',
  '备份缺少 Pi 运行记录': 'The backup lacks Pi run history.',
  '会话已迁移，请从旧版导出 display_v1':
    'This session was migrated. Export display_v1 from the previous version.',
  '仅有执行日志，请先在旧版导出可见对话':
    'Only execution logs are available. Export the visible conversation from the previous version.',
  会话标识与任务不一致: 'The session ID doesn’t match the task.',
  可见历史范围无效: 'Invalid range for visible history.',
  '没有可读的显示快照，仅保留索引': 'No readable snapshot. Only the index was kept.',
  '无法识别的 chats.json 版本或结构，请先用旧版导出':
    'Unknown chats.json version or structure. Export it from the previous version first.',
  '同一助手内有重复任务编号，请核对来源':
    'This assistant contains duplicate task IDs. Check the source.',
  '存在重复的助手身份，请检查工作空间': 'Duplicate assistant identities found. Check the workspace.',
  未发现旧版助手数据: 'No legacy assistant data found.',
  '旧任务已经转换，不能自动修复':
    'This legacy task has already been converted and can’t be repaired automatically.',
  未找到指定助手: 'Assistant not found.',
  '网页导入限 512 MB，请通过 CLI 在本机导入。':
    'Web imports are limited to 512 MB. Use the CLI to import on the host.',
  '另一份备份正在读取，请稍后再试。': 'Another backup is being read. Try again shortly.',
  '网页导入限 512 MB。': 'Web imports are limited to 512 MB.',
  '请重新预览这份备份。': 'Preview this backup again.',
  '副本、来源或目标空间已有变动，请重新预览。':
    'The copy, source or destination workspace has changed. Preview it again.',
  旧助手编号和目录不一致: 'The legacy assistant ID doesn’t match its folder.',
  '专属技能的所属助手不匹配，已隔离':
    'This skill belongs to a different assistant and has been isolated.',
  '技能正文过长，未导入': 'The skill instructions were too long to import.',
  '技能标识重复，跳过额外记录': 'Duplicate skill ID. Additional records were skipped.',
  计划缺少可用正文: 'No usable instructions for this schedule.',
  计划标识重复: 'Duplicate schedule ID.',
  请用互不包含的来源目录和目标空间:
    'Choose source and destination folders that aren’t nested inside each other.',
  请选择旧版工作目录的只读副本: 'Choose a read-only copy of the legacy working folder.',
  跳过非本地文件名: 'Skipped a nonlocal filename.',
  请先导出符号链接指向的副本: 'Export a copy of the symbolic link target first.',
  请先用旧版导出可读的分段副本: 'Export a readable, segmented copy from the previous version.',
  '文件不是有效的 JSON': 'Invalid JSON file.',
  'JSON 需要一组扁平记录，最多两万条。': 'Use a JSON array of up to 20,000 flat records.',
  'JSON 数组中每一项都应为对象。': 'Each item in the JSON array must be an object.',
  '只支持普通字段。长编号请用字符串。':
    'Only simple fields are supported. Use strings for long identifiers.',
  '字段过多，请选择较小的观测文件。': 'Too many fields. Choose a smaller file to monitor.',
  '请选择不超过 5 MB 的 CSV、TSV、JSON 数组或 XLSX 表格。':
    'Choose a CSV, TSV, JSON array or XLSX file up to 5 MB.',
  '需要不重名、不留空的表头。': 'Each column needs a unique, nonempty header.',
  '跟踪列不能重复或使用编号列，离开条件时无需跟踪列。':
    'Tracked columns must be unique and exclude the ID column. They’re unnecessary when tracking rows that stop matching.',
  '缺少有效样本，请重新确认监控条件。': 'No valid sample. Confirm the monitoring conditions again.',
  '目前没有新命中的对象。': 'No new matches.',
  '试用已结束。': 'The trial has ended.',
  请重新核对偏好版本: 'Check the preference version again.',
  '请为助手的临时偏好选择截止日，长期习惯可写在上方。':
    'Choose an expiration date for the temporary preference. Enter lasting preferences above.',
  请选择一个工作目录: 'Choose a working folder.',
  请选择这个助手的任务: 'Choose a task for this assistant.',
  '临时和项目偏好已满，请先在助手设置中整理。':
    'Temporary and project preferences are full. Review them in assistant settings.',
  '同一范围有重复偏好。': 'Duplicate preference in this scope.',
  '偏好混入了项目文件中的具体取值。请保留用户原话里的通用做法，去掉代入的示例后再提交。':
    'The preference includes values from project files. Keep the user’s general instructions and remove example values.',
  '这条偏好只在今天有效，请核对主机日期。': 'This preference only applies today. Check the host date.',
  '请明确偏好的截止日，使用 YYYY-MM-DD。': 'Specify an expiration date in YYYY-MM-DD format.',
  '请确认偏好的截止日，使用 YYYY-MM-DD。': 'Confirm the expiration date in YYYY-MM-DD format.',
  '限定的目录与当前项目不匹配，请核对工作目录。':
    'The folder doesn’t match this project. Check the working folder.',
  '限定范围与当前项目不匹配。请核对任务或指定目录。':
    'The scope doesn’t match this project. Check the task or specify a folder.',
  '这条偏好有适用条件，请明确项目、任务或截止日。':
    'This preference is conditional. Specify a project, task or expiration date.',
  '请在同一范围内指定要替换的整条偏好。':
    'Specify the entire preference to replace within the same scope.',
  '请先在助手设置中整理项目偏好。': 'Review project preferences in assistant settings first.',
  '此范围内已有相同的偏好。': 'This scope already has the same preference.',
  原消息已不可用: 'The original message is unavailable.',
  无效的分页位置: 'Invalid page cursor.',
  请逐项回答本次问题: 'Answer each question.',
  '来源关联已更新，请刷新后再核对。': 'The source link has changed. Refresh and check again.',
  '单个任务最多关联 24 个不同事项。': 'Link up to 24 distinct items per task.',
  '此链接的事项标识已变化，未覆盖上次核对结果。':
    'The item ID at this link has changed. The previous result was kept.',
  '关联已更新，请重新核对': 'The link has changed. Review it again.',
  请在主机上核对外部事项: 'Check external items on the host.',
  请选择来源: 'Select a source.',
  读取请求已撤销: 'Read request canceled.',
  '请粘贴 github.com 上的 Issue 或 PR 完整链接。':
    'Paste the full github.com URL of an issue or pull request.',
  新任务不应携带旧版本: 'A new task can’t include a previous version.',
  同一请求不能换用不同的链接: 'The same request can’t use a different link.',
  '正在核对其他来源，请稍后再试': 'Other sources are being checked. Try again shortly.',
  '请提供 HTTPS 网站根地址和域名或 IPv4 地址':
    'Provide an HTTPS site root and a domain or IPv4 address.',
  站点与发布端口须不同: 'Use different ports for the site and publishing.',
  '请用 --cert 和 --key 指定站点证书链和私钥':
    'Specify the certificate chain and private key with --cert and --key.',
  站点证书与连接地址不匹配: 'The certificate doesn’t match the connection address.',
  站点证书尚未生效或已经到期: 'The certificate has expired or is not yet valid.',
  '数字超出范围或除数为零。': 'Number out of range or division by zero.',
  '请拆成较短的算式。': 'Split the expression into shorter ones.',
  '仅支持十进制数、时间、四则运算、百分比、比较和常用函数。请移除单位和变量。':
    'Only decimal numbers, times, basic arithmetic, percentages, comparisons and common functions are supported. Remove units and variables.',
  '嵌套层数太多。': 'Too many nested expressions.',
  '算式不完整。': 'Incomplete expression.',
  '括号未配对。': 'Unmatched parentheses.',
  '数字过长。': 'Number too long.',
  '请核对时刻。': 'Check the time.',
  '请提供明确的数字。': 'Provide a specific number.',
  '函数括号未配对。': 'Unmatched function parentheses.',
  '请检查函数及参数。hours(开始,结束) 仅支持同一天。':
    'Check the function and its arguments. hours(start, end) only supports times on the same day.',
  '每个条件需分别比较两个数。多个比较用 and、or 连接。':
    'Compare two numbers per condition. Join conditions with “and” or “or”.',
  '多个条件需要用 and、or 连接，例如 40>=10 and 40*3<=160。':
    'Join conditions with “and” or “or”, as in 40>=10 and 40*3<=160.',
  'JSON 指针中的 ~ 要写作 ~0，字段名内的 / 写作 ~1。':
    'In a JSON pointer, write ~ as ~0 and / in field names as ~1.',
  'at 应为 JSON 指针如 /total，或带原样占位符的唯一文字如“合计 {value} 元”。比较候选时只传 label 和 expression，不传 file 和 at。':
    'Use a JSON pointer like /total or unique text with the literal placeholder, such as “Total {value}”. To compare candidates, supply label and expression only. Omit file and at.',
  '请核对 JSON 字段路径。': 'Check the JSON field path.',
  '请提供文件中唯一出现的标签。': 'Provide a label that appears just once in the file.',
  '请核对唯一标签前的数值。': 'Check the value before the unique label.',
  '原文中没有找到该数值。': 'This value wasn’t found in the original.',
  '未读到可精确复算的数。': 'No number suitable for exact recalculation was read.',
  请从主机发起助手管理: 'Manage assistants from the host.',
  '修改请先查到助手 ID 和版本。新建用版本 0。':
    'Look up the assistant ID and version before editing. Use version 0 for a new assistant.',
  找不到工具对应的工作: 'No task found for this tool.',
  '原对话不可用，已保留工作记录':
    'The original conversation is unavailable. The work history was kept.',
  该任务已有关联对话: 'This task is already linked to a conversation.',
  无法定位分支的历史: 'Branch history not found.',
  只能从已完成的对话继续: 'Resume from a completed conversation.',
  '打开文件时只传 file，值为从根目录起的完整相对路径。':
    'To open a file, pass only file with its full path relative to the root.',
  '请核对表头，每项指标最多使用两列': 'Check the headers. Each metric can use up to two columns.',
  'target 仅用于原件，请勿同时传成果编号或版本。':
    'Use target for an original only. Leave out the output ID and version.',
  '修改成果请传已读的 artifactId 和 version。修改原件只传 target 和 edits。':
    'For outputs, specify the artifactId and version you read. For originals, pass only target and edits.',
  当前没有待推进的目标: 'No active goal.',
  原始渠道已解除: 'The original channel is disconnected.',
  请从工作目录添加要跟踪的文件: 'Add the file you want to track from the working folder.',
  请使用含时区的完整日期和时间: 'Use a full date and time with a time zone.',
  只能从主机的对话中主动保存: 'Only a conversation on the host can initiate saving.',
  '方法提议已更改。': 'The proposed method has changed.',
  '请在当前任务内自行查证。': 'Check the evidence yourself in this task.',
  '交付要求已更改。': 'Delivery requirements have changed.',
  '请按最新要求核对成果。': 'Check the output against the latest instructions.',
  '这次工作已经停止。': 'This work has stopped.',
  '没有读到完整的原表和表头。': 'The original table or its headers weren’t read in full.',
  '有多列能对应标识，请用 key 指定原表的标识列。':
    'Several columns could identify records. Use key to specify the original ID column.',
  '标识、原定状态和附带信息要用不同的列。':
    'Use separate columns for the identifier, planned status and additional information.',
  '请先核对本次是整份替换还是增补，不能混用。':
    'Decide whether to replace the whole file or add to it. The two modes can’t be combined.',
  '依据不完整，请分段核对原件或缩小范围。':
    'The evidence is incomplete. Check the original in sections or narrow the scope.',
  '请先读取唯一的原表并填写 source。': 'Read the single original table and specify source.',
  '参与比较的材料过长，请缩小核对范围。': 'There’s too much material to compare. Narrow the review.',
  '对象名须唯一，各状态不可为空或跨行。':
    'Item names must be unique. Each status must be nonempty and fit on one line.',
  '请根据最新要求重新核对。': 'Check again against the latest instructions.',
  '核对成果数字需要 file、at 和数值算式。试算候选或判断条件时省略 file 和 at。':
    'To verify a number in an output, provide file, at and a numeric expression. Omit file and at for trial calculations and conditions.',
  '要求已有变化，请重新核对。': 'The instructions have changed. Check again.',
  '本轮算式过多，请分批提交。': 'Too many expressions for one turn. Submit them in batches.',
  '请去掉空项，长清单按相同范围分段。': 'Remove empty entries. Split long lists into matching ranges.',
  '工作空间已有运行时。': 'A runtime already exists for this workspace.',
  '例外清单有重复或不在表中的 ID。请核对原表。':
    'The exceptions list has duplicate IDs or IDs missing from the table. Check the original.',
  '请给出两个不同的分组。': 'Provide two different groups.',
  '请列明例外组别。': 'Specify the exception group.',
  '请使用本轮已读取的 CSV、TSV 或 XLSX。': 'Use a CSV, TSV or XLSX file read during this turn.',
  '逐项清单一次处理 1 至 500 行，较大的汇总可使用表格分析。':
    'Process 1–500 records at a time. For larger summaries, use table analysis.',
  '原表有重复、过长或空的标识，请先确定唯一 ID 列。':
    'The original contains duplicate, long or empty identifiers. Choose a unique ID column first.',
  '逐项说明过长，请缩短理由或拆分。':
    'The itemized explanation is too long. Shorten the reasons or split the list.',
  '找不到对应版本的原件。': 'Original file for this version not found.',
  '项目约定较长，当前只提供了文件名。请先用 read_material 按路径读取 AGENTS.md 的相关段落。':
    'Only the filename is available for these long project instructions. Use read_material with the path to read the relevant sections of AGENTS.md.',
  '规则和原表是同一份时，请省略 basis。':
    'Omit basis when the rule and the original table come from the same file.',
  '请只用 rule 或 items 其中一种方式提交判定。': 'Use either rule or items for the decision.',
  'heading 是答复开头，不能填表格标题。请逐字照录本轮规则或用户要求中的那一行，无法确认时省略。':
    'The heading starts the response. Copy the corresponding line exactly from the current rules or user request. Omit it if uncertain.',
  '上一版逐项记录和依据不一致，需重新核对。':
    'The previous itemized record conflicts with the evidence. Check it again.',
  '请先读本任务交付的最新版单文件网页，再试用。':
    'Read the latest single-file page delivered in this task before trying it.',
  '任务已经继续或该次试用已经结束。': 'Work has resumed or the trial has ended.',
  '浏览器未完成操作，请重新试用。': 'The browser didn’t finish. Try the page again.',
  '请填写控件名称。只想观察时省略 expect。':
    'Specify a control name. Omit expect if you only want to observe.',
  没有找到已接收的输入: 'No accepted input found.',
  本轮没有可显示的回答: 'This turn has no visible response.',
  '只能读取本任务的批注。': 'Only comments in this task can be read.',
  '找不到指定版本。': 'Requested version not found.',
  '请重新读取本任务的最新版本。': 'Read this task’s latest version again.',
  '每条批注只答复一次。': 'Reply to each comment just once.',
  '批注不存在或已经确认，请用 recall 查阅。':
    'The comment is missing or already resolved. Check with recall.',
  '先据批注修改当前文件，再说明本版已处理的部分。':
    'Edit the current file based on the comments first, then explain which points this version addresses.',
  查证仍在进行: 'Research is still in progress.',
  '当前任务不允许委派。': 'Delegation is disabled in this task.',
  '同一版要求最多委派四个问题。': 'Delegate up to four questions per revision.',
  '请自行完成单一问题，只对多个互相独立的问题使用并行查证。':
    'Handle a single question directly. Use parallel research for independent questions.',
  '文件不存在或有重名，请按附件编号或原件 ID 分配。':
    'The file is missing or shares its name with another file. Assign it by attachment number or original ID.',
  '只可委派本轮附件或已读取的原件。':
    'Only attachments from this turn or originals already read can be delegated.',
  '查证记录不可用。': 'Research history unavailable.',
  '查证记录已读完。': 'End of research history.',
  '本轮没有这条已结束的查证。': 'This completed investigation wasn’t found in the current turn.',
  '无法连接模型服务，请核对地址和网络':
    'Can’t connect to the model service. Check the address and network.',
  '模型列表过大，请手动填写模型 ID': 'The model list is too large. Enter the model ID manually.',
  '请手动填写模型 ID': 'Enter the model ID manually.',
  '未能读取模型列表，可以手动填写模型 ID': 'Couldn’t load the model list. Enter a model ID manually.',
  无效的模型设置文件: 'Invalid model settings file.',
  '这个服务还有工作正在进行或排队，请结束后再试':
    'This service has active or queued work. Wait for it to finish and try again.',
  '模型设置已更新，请重新打开设置': 'Model settings have changed. Reopen settings.',
  已通过主机设置关闭本地发现: 'Local discovery is disabled in host settings.',
  '没有找到可用的本地模型，请确认 Ollama 已运行并已安装模型':
    'No local model found. Check that Ollama is running and a model is installed.',
  '这个地址和模型已经添加，可以直接选用':
    'This endpoint and model are already available. Select them directly.',
  请先移除暂时不用的连接: 'Remove an unused connection first.',
  未找到此连接: 'Connection not found.',
  '请用 read_material 读原表，source 用已读相对路径、材料 ID 或附件编号。':
    'Read the original table with read_material. Set source to its relative path, material ID or attachment number.',
  '只能核对此轮新生成的独立表格。不可替换人工版本、其他轮的成果、原件或准备稿。':
    'Only standalone tables created in this turn can be verified. Keep manual versions, earlier outputs, originals and draft work intact.',
  '这里只能生成独立成果。修改原件请读取后用 edit_document。':
    'Only standalone outputs can be created here. To edit an original, read it first and use edit_document.',
  'name 请用独立的 CSV 或 TSV 文件名。': 'Use a separate CSV or TSV filename for name.',
  '请为新交付的表格选用唯一文件名。': 'Give the new spreadsheet a unique filename.',
  '本轮还没有这份成果。生成时请省略 mode。':
    'This output doesn’t exist in the current turn yet. Omit mode when creating it.',
  '先用 mode=check 核对当前版，再用 mode=repair 和回执上的 version 修正。':
    'Verify the current version with mode=check, then use mode=repair and the version from the receipt.',
  '修正条件已变化，请先核对新版条件。':
    'Repair conditions have changed. Review the new conditions first.',
  '找不到这份成果，只能新建。': 'Output missing. Create a new one.',
  '版本已变，请用 mode=check 重新核对。': 'The version has changed. Verify again with mode=check.',
  '要求已变化，请重新核对。': 'The requirements have changed. Review them again.',
  '本轮没有连接窗口。': 'No window connected for this turn.',
  '请先重新读取窗口，敏感操作交由用户完成。':
    'Read the window again first. Let the user handle sensitive actions.',
  '当前控件或选项不唯一。用 inspect_window 按 query 或 choice 和 option 定位，无法区分请交还用户。':
    'The control or option is ambiguous. Use inspect_window with query or with choice and option. Return control to the user if uncertain.',
  '正在由用户操作窗口。': 'The user is controlling the window.',
  '界面已变更，未操作。': 'The interface changed. No action was taken.',
  '用户尚未交回。': 'The user hasn’t returned control yet.',
  '周期需要五个字段，最小单位为分钟': 'Use a five-field schedule with minute precision.',
  请检查执行周期或时区: 'Check the schedule and time zone.',
  '计划已修改，请刷新后再试': 'This schedule has changed. Refresh and try again.',
  '按对象观察需要开启有变化才执行。': 'To monitor individual records, enable running only on changes.',
  请指定一个执行时间或周期: 'Specify a run time or a recurrence.',
  请选择未来的时间: 'Choose a time in the future.',
  只有周期计划可以按文件变化触发: 'Only recurring schedules can run on file changes.',
  '预览后观测文件变了，请重新核对样本。':
    'The monitored file changed after the preview. Check the sample again.',
  请给出要查找的原话或关键词: 'Enter a phrase or keyword to find.',
  '请配置远程入口的源地址，不包含路径': 'Set the remote origin without a path.',
  '请提供完整的 TLS 证书和私钥配置': 'Provide the full TLS certificate and private key configuration.',
  '请只映射清单中的依赖。': 'Map only dependencies listed in the manifest.',
  '请重新检查方法版本。': 'Check the method version again.',
  '依赖没有变动。': 'No dependencies have changed.',
  '方法已更新或没有公开样例，请重新选择。':
    'The method has changed or lacks a public example. Select it again.',
  '请重新核对已绑定的技能。': 'Review the linked skills again.',
  已有主机打开此工作空间: 'Another host has this workspace open.',
  '该空间来自更新的应用，请升级后打开':
    'This workspace was created by a newer version. Update the app before opening it.',
  此连接只能查看: 'This connection has view-only access.',
  '工作空间已更改，请重新连接': 'The workspace has changed. Reconnect to it.',
  '同一命令不能更换内容，请重新发送':
    'A command can’t be reused with different content. Send a new one.',
  '原消息已恢复到草稿，不能重复送达。':
    'This message was restored to drafts and can’t be delivered twice.',
  '找不到这项内容，可能已被移除': 'Item not found. It may have been removed.',
  '请提供 Telegram webhook 密钥和允许的发送人 ID':
    'Provide the Telegram webhook secret and the allowed sender ID.',
  此发送人未启用: 'This sender is disabled.',
  渠道未授权: 'Channel access hasn’t been authorized.',
  '请选择最近 1 至 90 天': 'Choose a range of 1–90 days.',
  '请先关闭其他窗口连接。': 'Close the other window connection first.',
  '窗口已断开，请重新连接。': 'Window disconnected. Connect it again.',
  '已有工作台正在读取本窗口。': 'Another workspace is reading this window.',
  '该窗口请求已过期。': 'This window request has expired.',
  '用户正在接管窗口，请等待交还。': 'The user has taken over. Wait for control to return.',
  '该窗口仍在操作，请等待读回。': 'An action is still in progress. Wait for the result.',
  '请先读取当前界面。': 'Read the current window first.',
  '无法确认窗口状态，请用户核对，勿重复操作。':
    'Window state unconfirmed. Ask the user to verify it before taking any further action.',
  '请在主机上导入或映射方法。': 'Import or map methods on the host.',
  '请在主机上确认方法改动。': 'Confirm method changes on the host.',
  '请在主机上比较方法。': 'Compare methods on the host.',
  '请在主机试用公开样例。': 'Try public examples on the host.',
  请通过来源查询接口读取: 'Use the source query endpoint to read this.',
  请在主机上解除关联: 'Remove the link on the host.',
  请在主机上管理助手和方法: 'Manage assistants and methods on the host.',
  请在主机管理渠道: 'Manage channels on the host.',
  请在主机上管理计划: 'Manage schedules on the host.',
  请在主机上执行计划: 'Run schedules on the host.',
  请选择表格: 'Select a spreadsheet.',
  请在原任务中继续: 'Continue in the original task.',
  '只读查证已关联主任务。请在主任务继续或分叉。':
    'Read-only research is linked to its main task. Continue or branch from the main task.',
  请先恢复已归档的任务: 'Restore the archived task first.',
  '请在主机上管理续办。': 'Manage follow-ups on the host.',
  请从主机更改工作目录: 'Change the working folder on the host.',
  请先完成当前工作与排队消息: 'Finish the active work and queued messages first.',
  '工作目录已更新，请重新选择': 'The working folder has changed. Select it again.',
  请从主机收回副本: 'Withdraw the copy from the host.',
  请从主机保存文件: 'Save files on the host.',
  请从已完成的对话重新开始: 'Start again from a completed conversation.',
  请检查所选短片工程版本: 'Check the selected video project version.',
  文档操作需通过文档处理器完成: 'Use the document processor for this action.',
  复算需通过文档处理器完成: 'Use the document processor to recalculate.',
  '运行已更新，请确认当前工作': 'The run has changed. Check the current work.',
  '没有需要补查的项目。': 'Nothing needs a follow-up check.',
  '请在主机上重新读取目录原件。': 'Read the original from its folder on the host again.',
  请等待当前工作结束后再撤销: 'Wait for work to finish before undoing.',
  '请在主机上刷新后核对这项工作。': 'Refresh on the host and check this task.',
  '这份原件已有新进展，请查看当前待办。': 'This original has changed. View the current action item.',
  '原件状态已更新。': 'The status of the original has changed.',
  '请在最新结果中核对此待办。': 'Review this item in the latest results.',
  仅主机所有者可以核对操作: 'Only the host owner can verify this action.',
  操作不需要核对或仍在执行中: 'This action is still running or doesn’t need verification.',
  此消息已离开队列: 'This message has left the queue.',
  '另一处刚刚修改了排队消息，请核对后再试':
    'The queued message was edited elsewhere. Review it and try again.',
  '请在新消息中重新附上目标窗口，先核对上次操作。':
    'Reattach the window in a new message and check the previous action first.',
  '请根据复核意见补充新消息，避免重新执行已完成的步骤。':
    'Send a new message based on the review to avoid repeating completed steps.',
  只能重试未完成的工作: 'Only unfinished work can be retried.',
  请从最近一次失败的消息重试: 'Retry from the most recent failed message.',
  需要先核对上次操作: 'Check the previous action first.',
  '请用原模型比较两版。': 'Compare both versions with the original model.',
  '独立复核需要对话模型。': 'Independent review requires a chat model.',
  有补充要求的任务需要使用对话模型重试: 'Retry tasks with follow-up instructions using a chat model.',
  '此轮已经结束，请确认当前工作': 'This turn has ended. Check the current work.',
  '比较中两边要用相同的材料，请完成后再换样本。':
    'Both sides need identical materials for comparison. Wait until it finishes before changing the sample.',
  '初稿已完成，复核期间请把补充要求作为新消息发送。':
    'The draft is ready. Send additional instructions as a new message during review.',
  '这次修正已赶不上当前轮，请另发消息':
    'This correction arrived too late for the current turn. Send a new message.',
  '其他设备刚刚修改了要求，请刷新后再试':
    'Another device changed the instructions. Refresh and try again.',
  '本地工具不支持改口，请另发消息':
    'Local tools can’t change instructions mid-run. Send a new message.',
  '请先处理指定文件或新增资料。': 'Handle the selected files or new materials first.',
  '请输入内容、添加资料或更改交付文件': 'Enter text, attach materials or change the requested output.',
  '每轮合计最多 24 份资料，请分批提交': 'Attach up to 24 items per turn. Send larger sets in batches.',
  '本轮补充要求过长，请加入下一轮':
    'These follow-up instructions are too long. Include them in the next turn.',
  当前问题已经处理或已失效: 'This question has been answered or has expired.',
  '请在主机试用本次方法。': 'Try this method on the host.',
  '已经有一次试用正在进行。': 'A trial is already in progress.',
  '这个问题暂时不能继续准备，请先答复。': 'Answer this question before continuing preparation.',
  '还有交付前提，只能提前准备原要求中单独指定的草稿。':
    'Delivery is conditional. Only independent drafts specifically requested in the original instructions can be prepared in advance.',
  '服务没有接受密钥，请检查权限': 'The service rejected the key. Check its permissions.',
  '服务未返回模型列表，可以手动填写模型 ID':
    'The service didn’t return a list of models. Enter a model ID manually.',
  '另一处已保存了更新的进度，重新打开可查看。':
    'Newer progress was saved elsewhere. Reopen to view it.',
  请选择有效选项: 'Choose a valid option.',
  查证工作已有变化: 'The research task has changed.',
  请输入内容或添加资料: 'Enter text or attach material.',
  请使用能查看图片的模型: 'Choose a model that can view images.',
  请核对当前委派要求: 'Check the current delegation instructions.',
  '查证助手需要对话模型。': 'A research assistant needs a chat model.',
  '请在主任务中继续。': 'Continue in the main task.',
  请恢复任务后继续: 'Restore the task to continue.',
  '独立复核需要对话模型，请切换模型，或取消本次复核。':
    'Independent review requires a chat model. Switch models or cancel this review.',
  请在主机上添加工作目录: 'Add working folders on the host.',
  当前还有工作在执行或排队: 'Some work is still running or queued.',
  '队列已满，请处理待发消息': 'The queue is full. Handle pending messages first.',
  '请在本机选择空闲的对话任务操作窗口。':
    'Choose an idle chat task on this computer to control a window.',
  '另一个任务正在使用这个窗口，请先处理或停止该任务。':
    'Another task is using this window. Finish or stop that task first.',
  请先交回或释放当前窗口: 'Return control or release the current window first.',
  请在主机上指定本机技能: 'Choose local skills on the host.',
  '请选择对话模型，并且只指定一种方法或技能':
    'Choose a chat model and select just one method or skill.',
  '上次执行还在进行或等待回执，请先查看任务。':
    'The previous run is still active or waiting for a receipt. Check the task first.',
}
export function englishDiagnostic(message: string) {
  if (Object.hasOwn(english, message)) return english[message]
  const missing = /^模型 (.+) 当前不可用，请重新选择$/.exec(message)
  if (missing) return 'Model ' + missing[1] + ' is unavailable. Choose another model.'
}
