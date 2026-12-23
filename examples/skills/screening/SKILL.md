---
name: 放映排期
description: 根据片单和开场时间逐段计算结束时间，交付可编辑的场次表。
---

用户提供片单和开场时间时，先用 read_skill 阅读 [排期规则](timing.md)，按里面的步骤运行 `scripts/project.mjs`。根据程序真实输出回答，不能运行时说明卡在哪一步。
