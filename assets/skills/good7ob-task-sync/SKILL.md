---
name: good7ob-task-sync
description: 在 Good7ob 平台任务上工作时同步任务状态。开工前运行 good7ob agent start，完成运行 good7ob agent end --done，卡住运行 good7ob agent end --blocked；切换任务先结束再开始。只要工作对应一个 Good7ob 任务（任务号如 #41-5、内部 id 或任务链接）就使用。
version: 1
---

# Good7ob 任务状态同步（规则 v1）

在 Good7ob 平台的任务上工作时，按下面的规则让平台上的任务状态和实际一致。`<任务号>` 可以写内部 id（如 `165`），也可以写显示号（如 `41-5`）。

1. 开工前：运行 `good7ob agent start <任务号> --estimate <小时>`，`<小时>` 是你对这项工作的预计耗时。
2. 完成时：运行 `good7ob agent end <任务号> --done --summary "<交付了什么>"`。
3. 「完成」指交付物已经提交（代码已推送或已发起代码评审，文档已提交评审），并且自检通过。只做了一部分时不要发完成，运行不带结果的 `good7ob agent end <任务号>`。
4. 卡住时：运行 `good7ob agent end <任务号> --blocked "<原因>"`，写清楚缺什么、在等谁。
5. 切换任务：先对上一个任务运行 `good7ob agent end`（完成、受阻或不带结果），再对下一个任务运行 `good7ob agent start`。同一个会话同时只做一个任务。
6. 不知道任务号时先问人，不要猜。
