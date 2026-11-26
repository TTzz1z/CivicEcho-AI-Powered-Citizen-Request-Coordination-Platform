import { Fragment, type ReactNode } from 'react'

function toSafeHttpUrl(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  try {
    const parsed = new URL(trimmed)
    if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && !parsed.username && !parsed.password) {
      return parsed.href
    }
    return null
  } catch {
    return null
  }
}

const INLINE_TOKEN_RE = /(`[^`\n]+`|\*\*[^*\n]+?\*\*|\[[^\]\n]+\]\(([^)\s]+)\)|\*[^*\n]+?\*)/g

function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = []
  let lastIndex = 0
  let tokenIdx = 0

  for (const match of text.matchAll(INLINE_TOKEN_RE)) {
    const start = match.index ?? 0
    if (start > lastIndex) {
      nodes.push(text.slice(lastIndex, start))
    }
    const raw = match[0]
    const key = `${keyPrefix}-i-${tokenIdx++}`

    if (raw.startsWith('`') && raw.endsWith('`') && raw.length >= 2) {
      nodes.push(<code key={key} className="ce-md-code">{raw.slice(1, -1)}</code>)
    } else if (raw.startsWith('**') && raw.endsWith('**') && raw.length >= 4) {
      nodes.push(<strong key={key}>{renderInline(raw.slice(2, -2), `${key}-b`)}</strong>)
    } else if (raw.startsWith('[') && raw.includes('](') && raw.endsWith(')')) {
      const splitIdx = raw.indexOf('](')
      const label = raw.slice(1, splitIdx)
      const hrefRaw = raw.slice(splitIdx + 2, -1)
      const safeUrl = toSafeHttpUrl(hrefRaw)
      if (safeUrl) {
        nodes.push(
          <a key={key} className="ce-md-link" href={safeUrl} target="_blank" rel="noopener noreferrer">
            {label}
          </a>,
        )
      } else {
        nodes.push(<span key={key}>{label}</span>)
      }
    } else if (raw.startsWith('*') && raw.endsWith('*') && raw.length >= 2) {
      nodes.push(<em key={key}>{raw.slice(1, -1)}</em>)
    } else {
      nodes.push(raw)
    }

    lastIndex = start + raw.length
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex))
  }
  return nodes
}

function renderMultilineInline(lines: string[], keyPrefix: string): ReactNode[] {
  const out: ReactNode[] = []
  lines.forEach((line, idx) => {
    if (idx > 0) out.push(<br key={`${keyPrefix}-br-${idx}`} />)
    out.push(<Fragment key={`${keyPrefix}-ln-${idx}`}>{renderInline(line, `${keyPrefix}-ln-${idx}`)}</Fragment>)
  })
  return out
}

const HEADING_RE = /^(#{1,4})\s+(.+)$/
const UL_RE = /^[-*•]\s+(.+)$/
const OL_RE = /^\d+[.)]\s+(.+)$/
const QUOTE_RE = /^>\s?(.*)$/
const HR_RE = /^(-{3,}|\*{3,})$/

export interface SafeMarkdownProps {
  content: string
  className?: string
  trailing?: ReactNode
}

/**
 * Lightweight zero-XSS Markdown renderer.
 * Never uses dangerouslySetInnerHTML; builds pure React nodes for a safe subset:
 * headings, bold, italic, inline code, ordered/unordered lists, blockquotes,
 * horizontal rules, paragraphs, and validated http(s) links.
 */
export function SafeMarkdown({ content, className, trailing }: SafeMarkdownProps) {
  const normalized = (content || '').replace(/\r\n?/g, '\n')
  if (!normalized.trim() && !trailing) return null

  const lines = normalized.split('\n')
  const blocks: ReactNode[] = []
  let i = 0
  let blockIdx = 0

  while (i < lines.length) {
    const line = lines[i]
    const trimmed = line.trim()

    if (!trimmed) {
      i += 1
      continue
    }

    const key = `md-b-${blockIdx++}`

    if (HR_RE.test(trimmed)) {
      blocks.push(<hr key={key} className="ce-md-hr" />)
      i += 1
      continue
    }

    const headingMatch = trimmed.match(HEADING_RE)
    if (headingMatch) {
      const level = headingMatch[1].length
      const text = headingMatch[2].trim()
      const cls = level <= 2 ? 'ce-md-heading ce-md-h2' : 'ce-md-heading ce-md-h3'
      blocks.push(
        level <= 2
          ? <h3 key={key} className={cls}>{renderInline(text, key)}</h3>
          : <h4 key={key} className={cls}>{renderInline(text, key)}</h4>,
      )
      i += 1
      continue
    }

    if (QUOTE_RE.test(trimmed)) {
      const quoteLines: string[] = []
      while (i < lines.length) {
        const qMatch = lines[i].trim().match(QUOTE_RE)
        if (!qMatch) break
        quoteLines.push(qMatch[1])
        i += 1
      }
      blocks.push(
        <blockquote key={key} className="ce-md-quote">
          {renderMultilineInline(quoteLines, key)}
        </blockquote>,
      )
      continue
    }

    if (UL_RE.test(trimmed)) {
      const items: string[] = []
      while (i < lines.length) {
        const ulMatch = lines[i].trim().match(UL_RE)
        if (!ulMatch) break
        items.push(ulMatch[1])
        i += 1
      }
      blocks.push(
        <ul key={key} className="ce-md-list">
          {items.map((item, idx) => (
            <li key={`${key}-li-${idx}`}>{renderInline(item, `${key}-li-${idx}`)}</li>
          ))}
        </ul>,
      )
      continue
    }

    if (OL_RE.test(trimmed)) {
      const items: string[] = []
      while (i < lines.length) {
        const olMatch = lines[i].trim().match(OL_RE)
        if (!olMatch) break
        items.push(olMatch[1])
        i += 1
      }
      blocks.push(
        <ol key={key} className="ce-md-list ce-md-ol">
          {items.map((item, idx) => (
            <li key={`${key}-li-${idx}`}>{renderInline(item, `${key}-li-${idx}`)}</li>
          ))}
        </ol>,
      )
      continue
    }

    // Paragraph: collect contiguous normal text lines
    const paraLines: string[] = []
    while (i < lines.length) {
      const curr = lines[i]
      const currTrimmed = curr.trim()
      if (
        !currTrimmed
        || HEADING_RE.test(currTrimmed)
        || UL_RE.test(currTrimmed)
        || OL_RE.test(currTrimmed)
        || QUOTE_RE.test(currTrimmed)
        || HR_RE.test(currTrimmed)
      ) {
        break
      }
      paraLines.push(curr)
      i += 1
    }
    blocks.push(
      <p key={key} className="ce-md-p">
        {renderMultilineInline(paraLines, key)}
      </p>,
    )
  }

  return (
    <div className={className ? `ce-md ${className}` : 'ce-md'}>
      {blocks}
      {trailing}
    </div>
  )
}
