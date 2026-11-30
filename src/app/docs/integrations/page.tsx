import Link from "next/link";
export default function Integrations() {
  return (
    <div className="consent-page">
      <article className="documentation-card">
        <Link className="text-link" href="/">
          返回个人空间
        </Link>
        <div className="eyebrow">CLIENT INTEGRATIONS</div>
        <h1>让 AI 使用你的 context</h1>
        <p>
          本服务提供远程 MCP
          接口，通过浏览器授权访问所选范围。首次接入后，请实际获取一次上下文，检查返回的内容。
        </p>
        <h2>Codex</h2>
        <p>添加 HTTP MCP 服务，然后使用客户端的 MCP 登录入口完成授权。</p>
        <pre>
          {'[mcp_servers.personal_context]\nurl = "https://你的服务域名/mcp"'}
        </pre>
        <h2>Claude Code</h2>
        <pre>
          {
            "claude mcp add --transport http personal-context https://你的服务域名/mcp"
          }
        </pre>
        <p>在客户端打开 MCP 管理入口，完成浏览器登录和范围授权。</p>
        <h2>验证一次实际使用</h2>
        <pre>
          请获取我的工作
          context，并列出当前项目与未完成承诺。回答中注明信息来源。{`\n\n`}
          如果要保存新的决定，请提议更新我的
          context，附来源；不要声称待核对的变更已经生效。
        </pre>
        <h2>提供的工具</h2>
        <ul>
          <li>
            <code>get_task_context</code>：按任务、权限与预算提供当前上下文。
          </li>
          <li>
            <code>search_evidence</code>：查询授权范围内的原始证据。
          </li>
          <li>
            <code>propose_context_update</code>：提交变更，等待本人核对。
          </li>
        </ul>
        <h2>接入状态的含义</h2>
        <p>
          授权成功表示客户端获得了访问权；显示最近调用时间表示服务已返回过内容。客户端是否真正使用这些信息，需要通过任务验证。
        </p>
        <p>
          当前实现无状态 Streamable HTTP JSON、OAuth 授权码和
          PKCE。真实客户端的配对需要在部署后验证。缺少可用接口的系统可使用任务
          Markdown，或完整迁移包。
        </p>
        <h2>撤销和数据流向</h2>
        <p>
          在“连接与迁移”中撤销访问，下次请求即停止。AI 客户端读取 context
          后，通常会交给其模型服务；已经发送给外部平台的副本由对方管理。
        </p>
      </article>
    </div>
  );
}
