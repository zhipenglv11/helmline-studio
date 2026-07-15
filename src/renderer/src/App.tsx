const stages = ['目标与上下文', '产品契约', '架构方案', '开发实施', '测试验收', '发布']

export function App(): React.JSX.Element {
  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">HELM<span>LINE</span></div>
        <nav>
          <button className="active">我的工作</button>
          <button>Cases</button>
          <button>流程设计</button>
          <button>决策与异常</button>
          <button>规则与能力</button>
          <button>集成</button>
        </nav>
      </aside>
      <main>
        <header>
          <div>
            <p className="eyebrow">HELM-CASE-001</p>
            <h1>报告重新生成能力</h1>
            <p>让人掌舵，让 Agent 在标准化生产线上执行。</p>
          </div>
          <button className="primary">创建决策</button>
        </header>
        <section className="stage-line" aria-label="Case 流程">
          {stages.map((stage, index) => (
            <div className={index < 3 ? 'stage done' : index === 3 ? 'stage current' : 'stage'} key={stage}>
              <span>{index + 1}</span>
              <strong>{stage}</strong>
            </div>
          ))}
        </section>
        <section className="workspace-grid">
          <article className="panel focus">
            <p className="eyebrow">当前工作</p>
            <h2>架构方案需要确认</h2>
            <p>报告生成耗时不稳定，需要决定采用同步接口还是异步任务。</p>
            <div className="choice"><strong>建议：异步任务</strong><span>需要架构师决定</span></div>
          </article>
          <article className="panel">
            <p className="eyebrow">交付契约</p>
            <h2>12 / 14 项已明确</h2>
            <p>权限规则和失败兜底仍需补全，完成后才能生成开发 Work Unit。</p>
          </article>
          <article className="panel">
            <p className="eyebrow">质量证据</p>
            <h2>等待开发交接</h2>
            <p>代码实现将在 Claude Code、Claude Desktop 或 Codex 中完成。</p>
          </article>
        </section>
      </main>
    </div>
  )
}

