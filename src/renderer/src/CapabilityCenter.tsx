import { useEffect, useMemo, useState } from 'react'
import {
  Check,
  ChevronRight,
  CircleAlert,
  LoaderCircle,
  PackageOpen,
  RefreshCw,
  Search,
  Terminal,
  UserRound,
  Wrench,
  X
} from 'lucide-react'

interface CapabilityCenterProps {
  open: boolean
  onClose: () => void
  installations: CliInstallation[]
  selectedCli: CliInstallation | null
}

type CapabilityTab = 'tools' | 'skills'

export function CapabilityCenter({ open, onClose }: CapabilityCenterProps): React.JSX.Element | null {
  const bridge = window.helmline
  const [tab, setTab] = useState<CapabilityTab>('tools')
  const [snapshot, setSnapshot] = useState<CapabilitySnapshot | null>(null)
  const [loading, setLoading] = useState(false)
  const [operation, setOperation] = useState<string | null>(null)
  const [notice, setNotice] = useState<{ tone: 'success' | 'error' | 'info'; text: string } | null>(null)
  const [search, setSearch] = useState('')
  const [expandedSkills, setExpandedSkills] = useState<string[]>([])

  const filteredSkills = useMemo(() => {
    const keyword = search.trim().toLowerCase()
    if (!keyword) return snapshot?.skills ?? []
    return (snapshot?.skills ?? []).filter((skill) =>
      `${skill.name} ${skill.description}`.toLowerCase().includes(keyword)
    )
  }, [search, snapshot?.skills])

  async function refresh(): Promise<void> {
    if (!bridge) return
    setLoading(true)
    try {
      setSnapshot(await bridge.getCapabilitySnapshot())
    } catch (error) {
      setNotice({ tone: 'error', text: error instanceof Error ? error.message : '无法读取本机能力状态。' })
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    if (!open) return
    void refresh()
  }, [open])

  if (!open) return null

  async function toggleSkill(skill: SkillCapability, target: SkillTarget): Promise<void> {
    if (!bridge) return
    const state = target === 'codex' ? skill.codexState : skill.claudeState
    if (state === 'installed' || state === 'different') {
      setNotice({
        tone: 'info',
        text: state === 'installed'
          ? `${target === 'codex' ? 'Codex' : 'Claude'} 中已经安装了内容相同的 Skill，无需重复链接。`
          : `${target === 'codex' ? 'Codex' : 'Claude'} 中已有另一个版本，Helmline 不会覆盖。`
      })
      return
    }
    const operationId = `skill:${skill.id}:${target}`
    setOperation(operationId)
    try {
      const result = await bridge.setSkillEnabled({ skillId: skill.id, target, enabled: state !== 'linked' })
      setNotice({
        tone: result.ok ? 'success' : 'error',
        text: result.ok
          ? `${skill.name} 已在 ${target === 'codex' ? 'Codex' : 'Claude'} 中${state === 'linked' ? '停用' : '启用'}。`
          : result.error ?? '操作失败。'
      })
      if (result.ok) await refresh()
    } finally {
      setOperation(null)
    }
  }

  return (
    <div className="capability-overlay" role="dialog" aria-modal="true" aria-label="能力中心">
      <div className="capability-panel">
        <header className="capability-header">
          <div className="capability-title-icon"><Wrench size={19} /></div>
          <div>
            <p>HELMLINE KERNEL</p>
            <h2>能力中心</h2>
          </div>
          <button className="icon-button" onClick={() => void refresh()} disabled={loading} title="刷新状态">
            <RefreshCw size={17} className={loading ? 'spin' : ''} />
          </button>
          <button className="icon-button" onClick={onClose} title="关闭"><X size={19} /></button>
        </header>

        <div className="capability-body">
          <aside className="capability-tabs">
            <button className={tab === 'tools' ? 'active' : ''} onClick={() => setTab('tools')}>
              <Terminal size={17} /><span><strong>CLI 工具</strong><small>本机状态与配置</small></span><ChevronRight size={15} />
            </button>
            <button className={tab === 'skills' ? 'active' : ''} onClick={() => setTab('skills')}>
              <PackageOpen size={17} /><span><strong>Skills</strong><small>独立能力包</small></span><ChevronRight size={15} />
            </button>
          </aside>

          <main className="capability-content">
            {notice && (
              <div className={`capability-notice ${notice.tone}`}>
                {notice.tone === 'success' ? <Check size={15} /> : notice.tone === 'error' ? <CircleAlert size={15} /> : <LoaderCircle size={15} />}
                <span>{notice.text}</span>
                <button onClick={() => setNotice(null)}><X size={14} /></button>
              </div>
            )}

            {loading && !snapshot ? (
              <div className="capability-loading"><LoaderCircle size={24} /><span>正在检测本机能力…</span></div>
            ) : tab === 'tools' ? (
              <section className="tool-detail">
                <div className="section-heading">
                  <div><p>CLI 工具</p><h3>飞书 CLI</h3></div>
                  <span className={`state-pill ${snapshot?.feishu.installed ? 'ready' : 'missing'}`}>
                    {snapshot?.feishu.installed ? <><Check size={13} /> 已安装</> : '未安装'}
                  </span>
                </div>
                <p className="section-description">Helmline 只读取本机已有的飞书 CLI 和当前默认配置，不安装、不修改配置，也不发起授权。</p>

                {snapshot?.feishu.installed ? (
                  <>
                    <div className="cli-facts read-only">
                      <div><span>版本</span><strong>{snapshot.feishu.version}</strong></div>
                      <div><span>命令路径</span><strong title={snapshot.feishu.path}>{snapshot.feishu.path}</strong></div>
                      <div><span>真实路径</span><strong title={snapshot.feishu.realpath}>{snapshot.feishu.realpath}</strong></div>
                    </div>

                    <section className="cli-config-card">
                      <div className="cli-config-heading">
                        <div><Terminal size={16} /><strong>当前默认配置</strong></div>
                        <span className={`state-pill ${snapshot.feishu.configurationStatus === 'ready' ? 'ready' : 'missing'}`}>
                          {snapshot.feishu.configurationStatus === 'ready' ? <><Check size={13} /> 已配置</> : '未配置'}
                        </span>
                      </div>
                      {snapshot.feishu.configuration ? (
                        <div className="config-facts">
                          <div><span>品牌</span><strong>{snapshot.feishu.configuration.brand ?? '未知'}</strong></div>
                          <div><span>Profile</span><strong>{snapshot.feishu.configuration.profile ?? '默认配置'}</strong></div>
                          <div><span>App ID</span><strong>{snapshot.feishu.configuration.appId ?? '未返回'}</strong></div>
                          <div><span>配置来源</span><strong>{snapshot.feishu.configuration.profileSource ?? '本机默认配置'}</strong></div>
                          {snapshot.feishu.configuration.workspace && <div><span>Workspace</span><strong>{snapshot.feishu.configuration.workspace}</strong></div>}
                        </div>
                      ) : (
                        <p className="config-empty">本机飞书 CLI 尚未完成配置。请在终端中自行配置后返回刷新。</p>
                      )}
                    </section>

                    <section className="cli-config-card">
                      <div className="cli-config-heading">
                        <div><UserRound size={16} /><strong>当前用户身份</strong></div>
                        <span className={`state-pill ${snapshot.feishu.accountStatus === 'ready' ? 'ready' : 'missing'}`}>
                          {snapshot.feishu.accountStatus === 'ready' ? <><Check size={13} /> 已授权</> : '未授权'}
                        </span>
                      </div>
                      {snapshot.feishu.account ? (
                        <div className="config-facts">
                          <div><span>用户</span><strong>{snapshot.feishu.account.userName ?? '当前飞书用户'}</strong></div>
                          <div><span>Open ID</span><strong>{snapshot.feishu.account.openId ?? '未返回'}</strong></div>
                          <div><span>Scope 数量</span><strong>{snapshot.feishu.account.scopeCount}</strong></div>
                          {snapshot.feishu.account.expiresAt && <div><span>有效期</span><strong>{snapshot.feishu.account.expiresAt}</strong></div>}
                        </div>
                      ) : (
                        <p className="config-empty">未检测到有效的用户授权。Helmline 不会在这里修改登录状态。</p>
                      )}
                    </section>
                  </>
                ) : (
                  <div className="cli-not-found"><Terminal size={22} /><div><strong>未检测到飞书 CLI</strong><p>Helmline 当前只检测现有安装，不会自动安装或配置。</p></div></div>
                )}
              </section>
            ) : (
              <section className="skills-detail">
                <div className="section-heading">
                  <div><p>独立能力包</p><h3>Skills</h3></div>
                  <span className="skills-count">{snapshot?.skills.length ?? 0} 个</span>
                </div>
                <p className="section-description">这里汇总 Codex、Claude 与 Helmline 目录中实际存在的 Skill。右侧显示各执行端真正加载的版本；Helmline 不会用自己的副本覆盖已有版本。</p>
                <div className="skill-search"><Search size={15} /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="搜索 Skill" /></div>
                <div className="skill-list">
                  {filteredSkills.map((skill) => (
                    <article className="skill-card" key={skill.id}>
                      <div className="skill-card-main">
                        <div className="skill-icon"><PackageOpen size={18} /></div>
                        <div className="skill-card-copy">
                          <h4>{skill.name}{skill.version && <small>v{skill.version}</small>}</h4>
                          <p className={expandedSkills.includes(skill.id) ? 'expanded' : ''}>{skill.description}</p>
                          {skill.description.length > 90 && (
                            <button
                              className="skill-description-toggle"
                              onClick={() => setExpandedSkills((current) => current.includes(skill.id)
                                ? current.filter((id) => id !== skill.id)
                                : [...current, skill.id])}
                            >
                              {expandedSkills.includes(skill.id) ? '收起描述' : '查看完整描述'}
                            </button>
                          )}
                          <span>{skill.sourceLabel}</span>
                        </div>
                      </div>
                      <div className="skill-targets">
                        {(['codex', 'claude'] as SkillTarget[]).map((target) => {
                          const state = target === 'codex' ? skill.codexState : skill.claudeState
                          const installedVersion = target === 'codex' ? skill.codexVersion : skill.claudeVersion
                          const busy = operation === `skill:${skill.id}:${target}`
                          const externallyManaged = state === 'installed' || state === 'different'
                          return (
                            <button className={`${state}`} key={target} onClick={() => void toggleSkill(skill, target)} disabled={busy || externallyManaged}>
                              {busy ? <LoaderCircle className="spin" size={13} /> : state === 'linked' || state === 'installed' ? <Check size={13} /> : <span className={`target-monogram ${target}`}>{target === 'codex' ? 'CX' : 'CL'}</span>}
                              {target === 'codex' ? 'Codex' : 'Claude'} · {state === 'linked'
                                ? `已启用${installedVersion ? ` v${installedVersion}` : ''}`
                                : state === 'installed'
                                  ? `已安装${installedVersion ? ` v${installedVersion}` : ''}`
                                  : state === 'different'
                                    ? `使用 v${installedVersion ?? '未知'}`
                                    : '启用'}
                            </button>
                          )
                        })}
                      </div>
                    </article>
                  ))}
                  {!filteredSkills.length && <div className="empty-skills">没有找到匹配的 Skill。</div>}
                </div>
              </section>
            )}
          </main>
        </div>
      </div>
    </div>
  )
}
