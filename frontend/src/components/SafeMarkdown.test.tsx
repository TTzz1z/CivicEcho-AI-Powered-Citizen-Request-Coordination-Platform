import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { SafeMarkdown } from './SafeMarkdown'

describe('SafeMarkdown', () => {
  it('renders headings, bold, italic, inline code, lists, quotes, and safe https links', () => {
    const md = [
      '## 8. 办理说明',
      '### 核心条件',
      '请携带**身份证**与*户口本*，并核对 `QT2026` 编号。',
      '',
      '- 第一项材料',
      '- 第二项材料',
      '',
      '1. 在线登记',
      '2. 窗口核验',
      '',
      '> 温馨提示：请按时提交。',
      '',
      '详见 [政务服务网](https://example.gov.cn/guide?id=1)。',
    ].join('\n')

    const { container } = render(<SafeMarkdown content={md} />)

    expect(screen.getByRole('heading', { name: '8. 办理说明' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '核心条件' })).toBeInTheDocument()
    expect(container.querySelector('strong')).toHaveTextContent('身份证')
    expect(container.querySelector('em')).toHaveTextContent('户口本')
    expect(container.querySelector('code')).toHaveTextContent('QT2026')
    expect(container.querySelectorAll('ul li')).toHaveLength(2)
    expect(container.querySelectorAll('ol li')).toHaveLength(2)
    expect(container.querySelector('blockquote')).toHaveTextContent('温馨提示：请按时提交。')

    const link = screen.getByRole('link', { name: '政务服务网' })
    expect(link).toHaveAttribute('href', 'https://example.gov.cn/guide?id=1')
    expect(link).toHaveAttribute('rel', 'noopener noreferrer')
    expect(container.textContent).not.toContain('##')
    expect(container.textContent).not.toContain('**')
  })

  it('neutralizes XSS payloads, raw HTML tags, and javascript/data URLs', () => {
    const payload = [
      '<script>window.__xss=1</script>',
      '<img src="x" onerror="alert(1)" />',
      '点击 [危险链接](javascript:alert(1)) 或 [数据链接](data:text/html,<script>alert(2)</script>)',
    ].join('\n')

    const { container } = render(<SafeMarkdown content={payload} />)

    expect(container.querySelector('script')).toBeNull()
    expect(container.querySelector('img')).toBeNull()
    expect(container.querySelector('a')).toBeNull()
    expect(container.textContent).toContain('危险链接')
    expect(container.textContent).toContain('数据链接')
  })

  it('renders trailing streaming cursor alongside partial markdown safely', () => {
    const { container } = render(
      <SafeMarkdown
        content={'**正在输出的半截粗体'}
        trailing={<span className="ce-streaming-cursor" data-testid="cursor" />}
      />,
    )
    expect(screen.getByTestId('cursor')).toBeInTheDocument()
    expect(container.textContent).toContain('正在输出的半截粗体')
  })
})
