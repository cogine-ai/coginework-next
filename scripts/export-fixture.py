"""Exercise an installed, local CogineWork tree with synthetic data only.

Invoked by test-upgrade.mjs inside a fresh directory. No Python library is
distributed with Next. The fixture only uses the real exporter and session
writer when their source checkout is explicitly supplied to the lab.
"""

import asyncio
import hashlib
import os
import runpy
from pathlib import Path
from zipfile import ZipFile

# Check the sandbox before importing any modules from the other checkout.
base = Path(os.environ["CW_UPGRADE_LAB"]).resolve(strict=True)
source = Path(os.environ["CW_UPGRADE_SOURCE"]).resolve(strict=True)
home = Path.home().resolve(strict=True)
if (
    Path.cwd() != base
    or not base.name.startswith("cw-upgrade-")
    or home != base / "home"
    or any(home.iterdir())
    or source.is_relative_to(base)
    or base.is_relative_to(source)
):
    raise RuntimeError("test-upgrade requires a private, empty home")

import coginework

if not Path(coginework.__file__).resolve().is_relative_to(source / "src"):
    raise RuntimeError("wrong CogineWork source")
from coginework.constant import WORKING_DIR, BACKUP_DIR, SECRET_DIR
from coginework.backup._ops.create import create_stream
from coginework.backup.models import CreateBackupRequest, BackupScope
from coginework.config.utils import load_config_readonly, save_config
from coginework.config.config import AgentProfileConfig, AgentProfileRef
from coginework.app.chats.models import ChatSpec, ChatsFile
from coginework.app.chats.repo.json_repo import JsonChatRepository
from coginework.app.chats.session import SafeJSONSession
from coginework.app.chats.conversation_store import ConversationStore

from agentscope.message import Msg, DataBlock, TextBlock

if any(
    not d.resolve().is_relative_to(home) for d in (WORKING_DIR, BACKUP_DIR, SECRET_DIR)
):
    raise RuntimeError("CogineWork did not honor its directory overrides")

# Reuse the old project's own batch constructors so its validation actually runs.
builders = runpy.run_path(
    str(source / "tests/unit/app/chats/test_conversation_store.py")
)
start_batch = builders["start_batch"]
displayed_item_batch = builders["displayed_item_batch"]
w = WORKING_DIR


async def setup(a, prefix):
    space = w / "workspaces" / a
    space.mkdir(parents=True)
    prof = AgentProfileConfig(
        id=a,
        name="华东审阅员",
        description=prefix + "复核退单",
        workspace_dir=str(space),
    )
    (space / "agent.json").write_text(prof.model_dump_json())
    (space / "PROFILE.md").write_text("个人样例记忆" + prefix)
    (space / "AGENTS.md").write_text("核对" + prefix + "，按门店分组。")
    source = home / a / "来源" / "四月 #100%.txt"
    source.parent.mkdir(parents=True)
    source.write_text(prefix + "合成输入 7732 订单")
    output = home / a / "成果" / "四月 #100%.txt"
    output.parent.mkdir(parents=True)
    output.write_text(prefix + "可交付结果 1190 元")
    chat = ChatSpec(
        id="same-chat-id",
        name=prefix + "退货复盘",
        session_id="console:april",
        user_id="user_25",
        channel="console",
        pinned=True,
    )
    await JsonChatRepository(space / "chats.json").save(ChatsFile(chats=[chat]))
    identity = (chat.session_id, chat.user_id, chat.channel)
    session = SafeJSONSession(str(space / "sessions"))
    store = ConversationStore(session, *identity)
    async with session.run_lease(*identity):
        first = start_batch()
        question = prefix + "请核对四月的退货清单"
        first["payload"]["input"] = [
            dict(
                id="user-visible",
                role="user",
                type="message",
                content=[
                    dict(index=0, type="text", text=question),
                    dict(
                        index=1, type="file", filename=source.name, file_url=str(source)
                    ),
                ],
            )
        ]
        first["payload"]["response"]["session_id"] = chat.session_id
        first["payload"]["input_msgs"] = [
            Msg(
                id="ask",
                name="user",
                role="user",
                content=[
                    TextBlock(id="ub-1", text=question),
                    DataBlock(
                        id="ub-2",
                        source=dict(
                            type="url", url=source.as_uri(), media_type="text/plain"
                        ),
                    ),
                ],
            ).model_dump(mode="json")
        ]
        answer = displayed_item_batch(1)
        answer["payload"]["display_ops"][1]["content"]["text"] = (
            prefix + "复核结果合计 1190 元"
        )
        result = displayed_item_batch(2)
        payload = result["payload"]
        payload["model_ops"][1]["block"] = DataBlock(
            id="block-0002",
            source={"type": "url", "url": output.as_uri(), "media_type": "text/plain"},
        ).model_dump(mode="json")
        payload["display_ops"][1]["content"] = {
            "index": 0,
            "type": "file",
            "file_url": str(output),
            "filename": output.name,
        }
        payload["source_refs"][0]["kind"] = "data"
        ended = {
            "batch_id": "end",
            "kind": "turn_ended",
            "run_id": "run",
            "turn_id": "turn",
            "revision_id": "turn",
            "payload": {"status": "completed"},
        }
        receipt = None
        for batch in [first, answer, result, ended]:
            receipt = await store.commit(
                batch, expected_head=receipt.head if receipt else None
            )
            # One agent exports a complete checkpoint. The other needs the post-checkpoint log.
            if batch is answer or (batch is ended and a == "default"):
                await store.checkpoint(expected_head=receipt.head)
    print(a, store.path.relative_to(w), store.log_path.stat().st_size)
    return AgentProfileRef(id=a, workspace_dir=str(space))


async def go():
    cfg = load_config_readonly()
    cfg.agents.profiles = {
        a: await setup(a, n) for a, n in [("default", "虹桥"), ("analyst", "徐汇")]
    }
    save_config(cfg)
    req = CreateBackupRequest(
        name="Next 合成样本",
        agents=["default", "analyst"],
        scope=BackupScope(
            include_agents=True,
            include_config=False,
            include_secrets=False,
            include_skill_pool=False,
        ),
    )
    async for event in create_stream(req):
        print("archive", event["type"])
        if event["type"] == "error":
            raise ValueError(event["message"])
    (z,) = list(BACKUP_DIR.glob("*.zip"))
    with ZipFile(z) as f:
        if f.testzip() is not None:
            raise RuntimeError("upstream produced an invalid archive")
        print(len(f.namelist()), [n for n in f.namelist() if n.endswith("index.json")])
    print(z.name, hashlib.sha256(z.read_bytes()).hexdigest())


asyncio.run(go())
