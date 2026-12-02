import { ArrowRightOutlined, CalendarOutlined, RightOutlined } from '@ant-design/icons'
import { Link } from 'react-router-dom'
import { initiativeStageLabels, type InitiativeCounts } from '../utils/initiativeStage'
import '../styles/governance-overview.css'

const ledger = '/admin/initiatives'
const stages = ['draft', 'active', 'observing', 'closed'] as const

export function GovernanceOverview({ counts }: { counts?: InitiativeCounts }) {
  const total = counts && Object.values(counts).reduce((sum, count) => sum + count, 0)
  return <section className="gov-overview" aria-labelledby="gov-overview-title">
    <header>
      <h2 id="gov-overview-title">专项治理</h2>
      {total !== undefined && <span>共 {total} 项</span>}
      <Link to={ledger}>查看专项台账 <ArrowRightOutlined aria-hidden /></Link>
    </header>
    {counts ? <div className="gov-queues">
      <Link className={counts.review_due ? 'gov-priority has-due' : 'gov-priority'}
        to={ledger + '?stage=review_due'} aria-label={`到期复查 ${counts.review_due} 项`}>
        <CalendarOutlined className="gov-calendar" aria-hidden />
        <span><strong>到期复查</strong><small>{counts.review_due ? '观察期已满，待人工复查' : '当前没有到期专项'}</small></span>
        <b>{counts.review_due}</b><RightOutlined aria-hidden />
      </Link>
      <ul className="gov-stages">{stages.map(stage => <li key={stage}>
        <Link to={ledger + '?stage=' + stage} aria-label={`${initiativeStageLabels[stage]} ${counts[stage]} 项`}>
          <span className={`gov-stage-label gov-stage-${stage}`}>{initiativeStageLabels[stage]}</span>
          <b>{counts[stage]}</b>
        </Link>
      </li>)}</ul>
    </div> : <p>专项统计暂不可用，可进入台账查看。</p>}
  </section>
}
