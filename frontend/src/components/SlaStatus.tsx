const labels = { on_track: '时限正常', due_soon: '即将超时', overdue: '已超时', paused: '计时暂停', completed_on_time: '按时办结', completed_late: '超时办结', not_applicable: '不适用' } as const
const tones = { on_track: 'ok', due_soon: 'warn', overdue: 'err', paused: 'muted', completed_on_time: 'ok', completed_late: 'err', not_applicable: 'muted' } as const

export function SlaStatus({ state, remainingSeconds }: { state: keyof typeof labels; remainingSeconds?: number | null }) {
  const minutes = remainingSeconds == null ? null : Math.ceil(Math.abs(remainingSeconds) / 60)
  const duration = minutes == null ? '' : minutes < 60 ? `${minutes} 分钟` : `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分钟`
  const detail = minutes != null && state !== 'paused' && state !== 'completed_on_time'
    ? `${(remainingSeconds ?? 0) < 0 ? '超出' : '剩余'} ${duration}`
    : ''
  const label = detail ? `${labels[state]} · ${detail}` : labels[state]
  return (
    <span className={`ce-status-pill ce-sla-pill tone-${tones[state]}`} aria-label={`SLA ${label}`}>
      <span className="ce-sla-state">
        <span className="ce-status-dot" aria-hidden="true" />
        <span>{labels[state]}</span>
      </span>
      {detail ? <span className="ce-sla-duration">{detail}</span> : null}
    </span>
  )
}
