import React, { useEffect, useRef } from 'react';
import katex from 'katex';

interface KatexNodeProps {
  formula: string;
  displayMode: boolean;
}

function KatexNode({ formula, displayMode }: KatexNodeProps) {
  const ref = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    try {
      katex.render(formula, el, {
        displayMode,
        throwOnError: false,
        strict: false,
        trust: false,
      });
    } catch {
      el.textContent = displayMode ? `$$${formula}$$` : `$${formula}$`;
    }
  }, [formula, displayMode]);

  return (
    <span
      ref={ref}
      className={displayMode ? 'block my-2 overflow-x-auto text-center' : 'inline-block align-baseline'}
    />
  );
}

function renderInlineSegments(text: string, keyPrefix: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  // Match $$...$$, $...$, or **bold**
  const tokenRegex = /(\$\$[\s\S]*?\$\$|\$[^$\n]+?\$|\*\*[^*\n]+?\*\*)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let partIdx = 0;

  while ((match = tokenRegex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith('$$') && token.endsWith('$$')) {
      nodes.push(
        <KatexNode
          key={`${keyPrefix}-dm-${partIdx++}`}
          formula={token.slice(2, -2).trim()}
          displayMode={true}
        />,
      );
    } else if (token.startsWith('$') && token.endsWith('$')) {
      nodes.push(
        <KatexNode
          key={`${keyPrefix}-im-${partIdx++}`}
          formula={token.slice(1, -1).trim()}
          displayMode={false}
        />,
      );
    } else if (token.startsWith('**') && token.endsWith('**')) {
      nodes.push(
        <strong key={`${keyPrefix}-b-${partIdx++}`} className="font-semibold text-slate-900 dark:text-white">
          {renderInlineSegments(token.slice(2, -2), `${keyPrefix}-bi-${partIdx}`)}
        </strong>,
      );
    }
    lastIndex = tokenRegex.lastIndex;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }

  return nodes;
}

function parseTableRows(lines: string[]): { headers: string[]; rows: string[][] } | null {
  if (lines.length < 2) return null;
  const splitRow = (line: string) =>
    line
      .trim()
      .replace(/^\|/, '')
      .replace(/\|$/, '')
      .split('|')
      .map((cell) => cell.trim());

  const headers = splitRow(lines[0]);
  const sep = splitRow(lines[1]);
  const isSeparator = sep.every((cell) => /^:?-{2,}:?$/.test(cell));
  if (!isSeparator) return null;

  const rows = lines.slice(2).map(splitRow);
  return { headers, rows };
}

interface MathTextProps {
  text: string;
  className?: string;
}

export function MathText({ text, className = '' }: MathTextProps) {
  if (!text) return null;

  const lines = text.split('\n');
  const blocks: React.ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Check for multi-line $$ ... $$ block
    if (line.trim().startsWith('$$') && !line.trim().slice(2).includes('$$')) {
      const mathLines = [line.trim().slice(2)];
      i++;
      while (i < lines.length && !lines[i].includes('$$')) {
        mathLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) {
        const closingLine = lines[i];
        const endIdx = closingLine.indexOf('$$');
        mathLines.push(closingLine.slice(0, endIdx));
        i++;
      }
      blocks.push(
        <KatexNode
          key={`block-math-${blocks.length}`}
          formula={mathLines.join('\n').trim()}
          displayMode={true}
        />,
      );
      continue;
    }

    // Check for Markdown table
    if (line.trim().startsWith('|') && i + 1 < lines.length && lines[i + 1].trim().startsWith('|')) {
      const tableLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('|')) {
        tableLines.push(lines[i]);
        i++;
      }
      const table = parseTableRows(tableLines);
      if (table) {
        blocks.push(
          <div key={`table-${blocks.length}`} className="overflow-x-auto my-2">
            <table className="study-table">
              <thead>
                <tr>
                  {table.headers.map((h, hIdx) => (
                    <th key={hIdx}>{renderInlineSegments(h, `th-${blocks.length}-${hIdx}`)}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {table.rows.map((row, rIdx) => (
                  <tr key={rIdx}>
                    {table.headers.map((_h, cIdx) => (
                      <td key={cIdx}>
                        {renderInlineSegments(row[cIdx] ?? '', `td-${blocks.length}-${rIdx}-${cIdx}`)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>,
        );
        continue;
      } else {
        // Fallback as normal lines if not valid separator
        for (const tl of tableLines) {
          blocks.push(
            <p key={`p-${blocks.length}`} className="leading-relaxed">
              {renderInlineSegments(tl, `line-${blocks.length}`)}
            </p>,
          );
        }
        continue;
      }
    }

    if (!line.trim()) {
      blocks.push(<div key={`sp-${blocks.length}`} className="h-2" />);
      i++;
      continue;
    }

    blocks.push(
      <p key={`p-${blocks.length}`} className="leading-relaxed">
        {renderInlineSegments(line, `line-${blocks.length}`)}
      </p>,
    );
    i++;
  }

  return <div className={`space-y-1 break-words ${className}`}>{blocks}</div>;
}
