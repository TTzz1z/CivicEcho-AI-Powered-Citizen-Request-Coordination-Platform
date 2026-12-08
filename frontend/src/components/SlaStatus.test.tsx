import { screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { renderApp } from '../test/render'
import { SlaStatus } from './SlaStatus'

describe('SlaStatus',()=>{
  it('shows a completed late result distinctly from an active overdue ticket',()=>{
    renderApp(<SlaStatus state="completed_late" remainingSeconds={-300}/>)
    expect(screen.getByLabelText('SLA 超时办结 · 超出 5 分钟')).toBeInTheDocument()
  })
  it('does not show a leftover countdown after an on-time completion',()=>{
    renderApp(<SlaStatus state="completed_on_time" remainingSeconds={3600}/>)
    expect(screen.getByLabelText('SLA 按时办结')).toBeInTheDocument()
    expect(screen.queryByText(/剩余/)).not.toBeInTheDocument()
  })
  it('shows rejected tickets as not applicable',()=>{
    renderApp(<SlaStatus state="not_applicable"/>)
    expect(screen.getByLabelText('SLA 不适用')).toBeInTheDocument()
  })
  it('shows an overdue duration in unbroken status and duration spans',()=>{
    const { container } = renderApp(<SlaStatus state="overdue" remainingSeconds={-3660}/>)
    expect(screen.getByLabelText('SLA 已超时 · 超出 1 小时 1 分钟')).toHaveTextContent('超出 1 小时 1 分钟')
    expect(container.querySelector('.ce-sla-state')).toHaveTextContent('已超时')
    expect(container.querySelector('.ce-sla-duration')).toHaveTextContent('超出 1 小时 1 分钟')
  })
  it('does not show a changing countdown while paused',()=>{renderApp(<SlaStatus state="paused" remainingSeconds={600}/>);expect(screen.getByLabelText('SLA 计时暂停')).toHaveTextContent('计时暂停');expect(screen.queryByText(/剩余/)).not.toBeInTheDocument()})
})
