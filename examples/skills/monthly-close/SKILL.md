---
name: 月结复核
description: 按指定的月结口径检查退款、币种和金额，给出有依据的差异清单。
---

先确认当前月份、币种与原始资料。需要判断退款入账时间时，用 read_skill 读取 references/refunds.md。请勿凭经验猜测。交付复核清单时按需读取 templates/review.csv，列出原始单号和依据。遇到缺少证明的退款，请明确标为待复核。
