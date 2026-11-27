# ShipIt — Claude Code 入口

项目完整约束在 @AGENTS.md —— 与 Codex / Cursor / Copilot / Gemini CLI / Fabric 共用同一份正文，**不要在本文件写规则**。

若上面的导入未生效（版本不支持或路径解析失败），至少守住这几条红线：

1. **不主动提交/发布**：不做 `git add` / `git commit` / `amend` / 打 tag / `git push` / `npm publish` / 创建或修改 GitHub Release，除非当轮明确要求或明确确认过范围。
2. **类型单一来源**：领域类型只改 `src/shared/types.ts`；IPC 通道常量只改 `src/shared/ipc-channels.ts`；版本号唯一来源是 `package.json.version`。
3. **IPC 只是门面**：桌面能力的实体落在 `src/server/`，主进程 handler 只负责转发。
4. **颜色用 `var(--*)`**，禁止硬编码 hex。
